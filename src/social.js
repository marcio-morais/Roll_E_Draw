// Friends and challenges between Facebook friends who play Roll & Draw.
// Everything here works with our internal user ids; Facebook ids never leave the worker.
import { currentUser, ensureSchema, json, publicUser, randomToken } from "./auth.js";

const CHALLENGE_TTL = 10 * 60 * 1000; // a challenge waits 10 minutes
const MAX_PENDING = 3;                // open challenges sent by one player
const CREATE_PER_MIN = 5;             // challenges created per player per minute
const READ_PER_MIN = 30;              // list calls per player per minute (polling is every 15 s), counted in memory
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // same alphabet as room codes in the game

function roomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return Array.from(bytes, b => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

// Fixed one-minute window counter. Returns false when the limit is reached.
async function allow(env, key, limit) {
  const window = Math.floor(Date.now() / 60000);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window, count) VALUES (?, ?, 1)
     ON CONFLICT(key, window) DO UPDATE SET count = count + 1
     RETURNING count`
  ).bind(key, window).first();
  return row.count <= limit; // old windows are removed by the hourly cleanup (auth.js)
}

// Reads are only limited per worker instance, in memory: polling would otherwise write to D1
// every 15 s per player. It is a soft guard; writes (challenges) use the D1 counter above.
const readHits = new Map();
function allowRead(userId) {
  const window = Math.floor(Date.now() / 60000);
  const key = `${userId}:${window}`;
  const n = (readHits.get(key) || 0) + 1;
  readHits.set(key, n);
  if (readHits.size > 5000) for (const k of readHits.keys()) if (!k.endsWith(`:${window}`)) readHits.delete(k);
  return n <= READ_PER_MIN;
}

const person = row => publicUser({ id: row.uid, name: row.name, has_avatar: row.has_avatar, last_login: row.last_login });

async function listFriends(env, me) {
  const rows = await env.DB.prepare(
    `SELECT u.id AS uid, u.name, u.avatar IS NOT NULL AS has_avatar, u.last_login
       FROM friendships f JOIN users u ON u.id = f.friend_id
      WHERE f.user_id = ?
      ORDER BY u.name COLLATE NOCASE`
  ).bind(me.id).all();
  const sync = await env.DB.prepare("SELECT granted, synced_at FROM friend_syncs WHERE user_id = ?").bind(me.id).first();
  return json({
    granted: !!sync?.granted,
    syncedAt: sync ? sync.synced_at : null,
    friends: rows.results.map(person),
  });
}

async function listChallenges(env, me) {
  const now = Date.now();
  const incoming = await env.DB.prepare(
    `SELECT c.id, c.expires_at, u.id AS uid, u.name, u.avatar IS NOT NULL AS has_avatar, u.last_login
       FROM challenges c JOIN users u ON u.id = c.from_user
      WHERE c.to_user = ? AND c.status = 'pending' AND c.expires_at > ?
      ORDER BY c.created_at DESC`
  ).bind(me.id, now).all();
  const outgoing = await env.DB.prepare(
    `SELECT c.id, c.status, c.room_code, c.expires_at, u.id AS uid, u.name, u.avatar IS NOT NULL AS has_avatar, u.last_login
       FROM challenges c JOIN users u ON u.id = c.to_user
      WHERE c.from_user = ? AND c.created_at > ?
      ORDER BY c.created_at DESC LIMIT 10`
  ).bind(me.id, now - CHALLENGE_TTL).all();
  return json({
    incoming: incoming.results.map(r => ({ id: r.id, from: person(r), expiresAt: r.expires_at })),
    outgoing: outgoing.results.map(r => ({
      id: r.id,
      to: person(r),
      status: r.status === "pending" && r.expires_at <= now ? "expired" : r.status,
      code: r.room_code, // the challenger hosts the room, so they already know the code
      expiresAt: r.expires_at,
    })),
  });
}

async function createChallenge(request, env, me) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  const to = Number(body?.to);
  if (!Number.isSafeInteger(to) || to <= 0 || to === me.id) return json({ error: "bad request" }, 400);

  // only friends can challenge each other (checked here, never trusted from the client)
  const friend = await env.DB.prepare("SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?").bind(me.id, to).first();
  if (!friend) return json({ error: "not a friend" }, 403);

  if (!(await allow(env, `chal:${me.id}`, CREATE_PER_MIN))) return json({ error: "too many requests" }, 429);

  const now = Date.now();
  // the same friend already has an open challenge from me: reuse it
  const open = await env.DB.prepare(
    "SELECT id, room_code, expires_at FROM challenges WHERE from_user = ? AND to_user = ? AND status = 'pending' AND expires_at > ?"
  ).bind(me.id, to, now).first();
  if (open) return json({ id: open.id, code: open.room_code, expiresAt: open.expires_at });

  const pending = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM challenges WHERE from_user = ? AND status = 'pending' AND expires_at > ?"
  ).bind(me.id, now).first();
  if (pending.n >= MAX_PENDING) return json({ error: "too many pending" }, 429);

  const id = randomToken(12);
  const code = roomCode();
  await env.DB.prepare(
    "INSERT INTO challenges (id, from_user, to_user, room_code, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)"
  ).bind(id, me.id, to, code, now, now + CHALLENGE_TTL).run();
  return json({ id, code, expiresAt: now + CHALLENGE_TTL }, 201);
}

// Only the challenger can cancel, and only while nobody answered (e.g. they left the room).
async function cancelChallenge(env, me, id) {
  const row = await env.DB.prepare(
    "UPDATE challenges SET status = 'cancelled' WHERE id = ? AND from_user = ? AND status = 'pending' RETURNING id"
  ).bind(id, me.id).first();
  return row ? json({ ok: true }) : json({ error: "not found" }, 404);
}

async function answerChallenge(env, me, id, accept) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `UPDATE challenges SET status = ?
      WHERE id = ? AND to_user = ? AND status = 'pending' AND expires_at > ?
      RETURNING room_code`
  ).bind(accept ? "accepted" : "declined", id, me.id, now).first();
  if (!row) return json({ error: "not found" }, 404);
  return json(accept ? { ok: true, code: row.room_code } : { ok: true });
}

// Returns a Response for the friends/challenges routes, or null when the path is not one of them.
export async function handleSocial(request, env, url) {
  const p = url.pathname;
  const m = request.method;
  const isFriends = p === "/api/friends";
  const isList = p === "/api/challenges";
  const answer = p.match(/^\/api\/challenges\/([\w-]{8,40})\/(accept|decline|cancel)$/);
  if (!isFriends && !isList && !answer) return null;

  if (!env.DB) return json({ error: "not configured" }, 503);
  // writes must come from our own pages: browsers always send Origin on fetch POST
  if (m !== "GET" && request.headers.get("origin") !== url.origin) return json({ error: "forbidden" }, 403);
  await ensureSchema(env.DB);
  const me = await currentUser(request, env);
  if (!me) return json({ error: "not logged in" }, 401);

  if (m === "GET" && (isFriends || isList)) {
    if (!allowRead(me.id)) return json({ error: "too many requests" }, 429);
    return isFriends ? listFriends(env, me) : listChallenges(env, me);
  }
  if (m === "POST" && isList) return createChallenge(request, env, me);
  if (m === "POST" && answer && answer[2] === "cancel") return cancelChallenge(env, me, answer[1]);
  if (m === "POST" && answer) return answerChallenge(env, me, answer[1], answer[2] === "accept");
  return json({ error: "method not allowed" }, 405);
}
