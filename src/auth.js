// Facebook Login (OAuth 2.0 code flow), cookie sessions and user profiles in D1.
// Secrets (never in the repo): FB_APP_ID and FB_APP_SECRET, set with `npx wrangler secret put`.

import { handleSocial } from "./social.js";

const GRAPH = "https://graph.facebook.com/v26.0";
const DIALOG = "https://www.facebook.com/v26.0/dialog/oauth";
const SESSION_COOKIE = "rd_session";
const STATE_COOKIE = "rd_oauth";
const SESSION_DAYS = 60;
const MAX_AVATAR = 200 * 1024;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fb_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    avatar BLOB,
    avatar_type TEXT,
    created_at INTEGER NOT NULL,
    last_login INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS deletions (
    code TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  )`,
  // 0002: friends and challenges (same as migrations/0002_friends_challenges.sql)
  `CREATE TABLE IF NOT EXISTS friendships (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id)
  )`,
  `CREATE INDEX IF NOT EXISTS friendships_friend ON friendships(friend_id)`,
  `CREATE TABLE IF NOT EXISTS friend_syncs (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    granted INTEGER NOT NULL,
    synced_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS challenges (
    id TEXT PRIMARY KEY,
    from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    room_code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS challenges_to ON challenges(to_user, status)`,
  `CREATE INDEX IF NOT EXISTS challenges_from ON challenges(from_user, status)`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT NOT NULL,
    window INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (key, window)
  )`,
];

let schemaReady = null;
export function ensureSchema(db) {
  if (!schemaReady) schemaReady = db.batch(SCHEMA.map(s => db.prepare(s))).catch(e => { schemaReady = null; throw e; });
  return schemaReady;
}

const fbReady = env => !!(env.FB_APP_ID && env.FB_APP_SECRET && env.DB);

// ---------- small helpers ----------

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function redirect(location, cookies = []) {
  const h = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(null, { status: 302, headers: h });
}

function getCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function cookie(name, value, maxAge, secure) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

const isSecure = url => url.protocol === "https:";

export function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return b64url(a);
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return b64url(new Uint8Array(d));
}

async function hmacSha256(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

// Only same-site paths are allowed as the place to go back to after login.
function safeReturn(value) {
  return typeof value === "string" && /^\/(?!\/)[\w\-./?=&%]*$/.test(value) ? value : "/jogar/";
}

const firstName = name => String(name || "").trim().split(/\s+/)[0] || "Jogador";

// ---------- sessions ----------

export async function currentUser(request, env) {
  if (!env.DB) return null;
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  await ensureSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.avatar IS NOT NULL AS has_avatar, u.last_login
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256(token), Date.now()).first();
  return row || null;
}

export function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    firstName: firstName(u.name),
    avatar: u.has_avatar ? `/api/avatar/${u.id}?v=${u.last_login}-2` : null, // "-2": skip images cached before the BLOB fix
  };
}

async function startSession(env, userId, url) {
  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(token), userId, now + SESSION_DAYS * 86400 * 1000),
  ]);
  return cookie(SESSION_COOKIE, token, SESSION_DAYS * 86400, isSecure(url));
}

// ---------- Facebook ----------

function callbackUrl(url) {
  return `${url.origin}/auth/facebook/callback`;
}

async function login(request, env, url) {
  if (!fbReady(env)) return redirect("/?login=indisponivel");
  const state = randomToken(18);
  const back = safeReturn(url.searchParams.get("volta"));
  // ?amigos=1: ask for user_friends only when the player wants to challenge friends (incremental permission).
  // auth_type=rerequest shows the dialog again even if the permission was declined before.
  const friends = url.searchParams.get("amigos") === "1";
  const params = {
    client_id: env.FB_APP_ID,
    redirect_uri: callbackUrl(url),
    state,
    scope: friends ? "public_profile,user_friends" : "public_profile",
    response_type: "code",
  };
  if (friends) params.auth_type = "rerequest";
  const dialog = new URL(DIALOG);
  dialog.search = new URLSearchParams(params).toString();
  return redirect(dialog.toString(), [cookie(STATE_COOKIE, `${state}|${friends ? "f" : ""}|${back}`, 600, isSecure(url))]);
}

async function fetchAvatar(fbId, accessToken) {
  try {
    const r = await fetch(`${GRAPH}/${encodeURIComponent(fbId)}/picture?type=large&redirect=false&access_token=${encodeURIComponent(accessToken)}`);
    const info = await r.json();
    const src = info?.data?.url;
    if (!src || info.data.is_silhouette) return null;
    const img = await fetch(src);
    const type = img.headers.get("content-type") || "";
    if (!img.ok || !type.startsWith("image/")) return null;
    const buf = await img.arrayBuffer();
    return buf.byteLength <= MAX_AVATAR ? { buf, type } : null;
  } catch {
    return null;
  }
}

async function callback(request, env, url) {
  const clearState = cookie(STATE_COOKIE, "", 0, isSecure(url));
  const saved = getCookie(request, STATE_COOKIE) || "";
  const [state = "", flag = "", ...rest] = saved.split("|");
  const back = safeReturn(rest.join("|"));
  const wantsFriends = flag === "f";
  const fail = reason => redirect(`/?login=${reason}`, [clearState]);

  if (!fbReady(env)) return fail("indisponivel");
  if (url.searchParams.get("error")) {
    // said no on Facebook; when only the friends permission was asked, an existing session is kept
    if (wantsFriends) return redirect(withParam(back, "amigos", "negado"), [clearState]);
    return fail("cancelado");
  }
  const code = url.searchParams.get("code");
  if (!code || !state || url.searchParams.get("state") !== state) return fail("erro");

  // code -> user access token
  const tokenUrl = new URL(`${GRAPH}/oauth/access_token`);
  tokenUrl.search = new URLSearchParams({
    client_id: env.FB_APP_ID,
    client_secret: env.FB_APP_SECRET,
    redirect_uri: callbackUrl(url),
    code,
  }).toString();
  const tok = await fetch(tokenUrl).then(r => r.json()).catch(() => null);
  if (!tok?.access_token) return fail("erro");

  // who is this? (app-scoped id + name)
  const me = await fetch(`${GRAPH}/me?fields=id,name&access_token=${encodeURIComponent(tok.access_token)}`).then(r => r.json()).catch(() => null);
  if (!me?.id) return fail("erro");

  await ensureSchema(env.DB);
  const now = Date.now();
  const name = String(me.name || "Jogador").slice(0, 60);
  const avatar = await fetchAvatar(me.id, tok.access_token);
  const user = await env.DB.prepare(
    `INSERT INTO users (fb_id, name, avatar, avatar_type, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(fb_id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar, avatar_type = excluded.avatar_type, last_login = excluded.last_login
     RETURNING id`
  ).bind(me.id, name, avatar ? avatar.buf : null, avatar ? avatar.type : null, now, now).first();

  let target = back;
  if (wantsFriends) {
    // true / false / null (Graph error): links are only removed when Facebook clearly says "not granted"
    const granted = await hasPermission(tok.access_token, "user_friends");
    let result = "erro";
    if (granted === true) result = (await syncFriends(env, user.id, tok.access_token)) === null ? "erro" : "ok";
    else if (granted === false) {
      result = "negado";
      await env.DB.batch([ // permission declined or removed: forget the old links too
      env.DB.prepare("DELETE FROM friendships WHERE user_id = ? OR friend_id = ?").bind(user.id, user.id),
      env.DB.prepare(
        `INSERT INTO friend_syncs (user_id, granted, synced_at) VALUES (?, 0, ?)
         ON CONFLICT(user_id) DO UPDATE SET granted = 0, synced_at = excluded.synced_at`
        ).bind(user.id, Date.now()),
      ]);
    }
    target = withParam(back, "amigos", result);
  }
  // the access token is not stored anywhere: it is dropped here
  const session = await startSession(env, user.id, url);
  return redirect(target, [clearState, session]);
}

function withParam(path, key, value) {
  const u = new URL(path, "https://x");
  u.searchParams.set(key, value);
  return u.pathname + u.search;
}

// true = granted, false = declined or missing, null = Graph error (unknown: change nothing)
async function hasPermission(accessToken, name) {
  const r = await graphJson(`${GRAPH}/me/permissions?access_token=${encodeURIComponent(accessToken)}`);
  if (!r || !Array.isArray(r.data)) return null;
  return r.data.some(p => p.permission === name && p.status === "granted");
}

// Graph GET that returns null on network errors, non-2xx answers or { error } bodies.
async function graphJson(url) {
  try {
    const res = await fetch(url);
    const body = await res.json();
    return res.ok && body && !body.error ? body : null;
  } catch {
    return null;
  }
}

// Reads /me/friends (only friends who also use this app and granted user_friends) and stores the
// links both ways. Friendship is symmetric, so this user's old links are replaced in both directions.
// All pages are read first: if any page fails, nothing is changed and null is returned.
const MAX_FRIEND_PAGES = 50;
async function syncFriends(env, userId, accessToken) {
  const fbIds = [];
  let next = `${GRAPH}/me/friends?fields=id&limit=100&access_token=${encodeURIComponent(accessToken)}`;
  for (let page = 0; next && page < MAX_FRIEND_PAGES; page++) {
    const r = await graphJson(next);
    if (!r || !Array.isArray(r.data)) return null;
    for (const f of r.data) if (f && typeof f.id === "string") fbIds.push(f.id);
    next = typeof r.paging?.next === "string" && r.paging.next.startsWith("https://graph.facebook.com/") ? r.paging.next : null;
  }
  if (next) return null; // more than MAX_FRIEND_PAGES pages: do not store a partial list
  const friendIds = [];
  for (let i = 0; i < fbIds.length; i += 90) { // D1 allows 100 bound parameters per query
    const chunk = fbIds.slice(i, i + 90);
    const rows = await env.DB.prepare(`SELECT id FROM users WHERE fb_id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all();
    for (const row of rows.results) if (row.id !== userId) friendIds.push(row.id);
  }
  const now = Date.now();
  const stmts = [
    env.DB.prepare("DELETE FROM friendships WHERE user_id = ? OR friend_id = ?").bind(userId, userId),
    env.DB.prepare(
      `INSERT INTO friend_syncs (user_id, granted, synced_at) VALUES (?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET granted = 1, synced_at = excluded.synced_at`
    ).bind(userId, now),
  ];
  const ins = env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)");
  for (const f of friendIds) stmts.push(ins.bind(userId, f, now), ins.bind(f, userId, now));
  await env.DB.batch(stmts);
  return friendIds.length;
}

async function logout(request, env, url) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token && env.DB) {
    await ensureSchema(env.DB);
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  }
  return json({ ok: true }, 200, { "set-cookie": cookie(SESSION_COOKIE, "", 0, isSecure(url)) });
}

async function deleteUserBy(env, column, value) {
  await ensureSchema(env.DB);
  const u = await env.DB.prepare(`SELECT id FROM users WHERE ${column} = ?`).bind(value).first();
  if (!u) return;
  // D1 does not enforce foreign keys by default, so every table is cleaned explicitly
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
    env.DB.prepare("DELETE FROM friendships WHERE user_id = ? OR friend_id = ?").bind(u.id, u.id),
    env.DB.prepare("DELETE FROM friend_syncs WHERE user_id = ?").bind(u.id),
    env.DB.prepare("DELETE FROM challenges WHERE from_user = ? OR to_user = ?").bind(u.id, u.id),
    env.DB.prepare("DELETE FROM rate_limits WHERE key LIKE ?").bind(`%:${u.id}`),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id),
  ]);
}

// Facebook "Data Deletion Request Callback": POST with signed_request when someone removes the app.
async function dataDeletion(request, env, url) {
  if (!fbReady(env)) return json({ error: "not configured" }, 503);
  const form = await request.formData().catch(() => null);
  const signed = form?.get("signed_request");
  if (typeof signed !== "string" || !signed.includes(".")) return json({ error: "bad request" }, 400);
  const [sig, payload] = signed.split(".", 2);
  const expected = await hmacSha256(env.FB_APP_SECRET, payload);
  if (!timingSafeEqual(b64urlDecode(sig), expected)) return json({ error: "bad signature" }, 400);
  let data;
  try { data = JSON.parse(new TextDecoder().decode(b64urlDecode(payload))); } catch { return json({ error: "bad payload" }, 400); }
  if (!data?.user_id) return json({ error: "no user" }, 400);

  await deleteUserBy(env, "fb_id", String(data.user_id));
  const code = randomToken(9);
  await env.DB.prepare("INSERT INTO deletions (code, created_at) VALUES (?, ?)").bind(code, Date.now()).run();
  return json({ url: `${url.origin}/exclusao-de-dados/?codigo=${code}`, confirmation_code: code });
}

async function deletionStatus(env, code) {
  if (!env.DB || !code) return json({ found: false });
  await ensureSchema(env.DB);
  const row = await env.DB.prepare("SELECT created_at FROM deletions WHERE code = ?").bind(code).first();
  return json(row ? { found: true, done: true, at: row.created_at } : { found: false });
}

async function avatar(env, id) {
  if (!env.DB) return new Response("Not found", { status: 404 });
  await ensureSchema(env.DB);
  const row = await env.DB.prepare("SELECT avatar, avatar_type FROM users WHERE id = ?").bind(id).first();
  if (!row?.avatar) return new Response("Not found", { status: 404 });
  // D1 returns BLOB columns as an array of numbers, not as bytes
  const bytes = row.avatar instanceof ArrayBuffer ? new Uint8Array(row.avatar) : Uint8Array.from(row.avatar);
  return new Response(bytes, {
    headers: { "content-type": row.avatar_type || "image/jpeg", "cache-control": "public, max-age=86400" },
  });
}

// Same-origin check for state-changing calls (cookies are SameSite=Lax, this is a second guard).
export function sameOrigin(request, url) {
  const o = request.headers.get("origin");
  return !o || o === url.origin;
}

// Returns a Response for /auth/* and /api/* routes, or null when the path is not ours.
export async function handleAuth(request, env) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;

  // Only rollanddraw.com.br (without www) is registered at Meta, and redirect_uri is built from the origin.
  if (url.hostname.startsWith("www.") && (m === "GET" || m === "HEAD")) {
    url.hostname = url.hostname.slice(4);
    return Response.redirect(url.toString(), 301);
  }

  if (p === "/auth/facebook" && m === "GET") return login(request, env, url);
  if (p === "/auth/facebook/callback" && m === "GET") return callback(request, env, url);
  if (p === "/auth/facebook/delete" && m === "POST") return dataDeletion(request, env, url);
  if (p === "/auth/logout" && m === "POST") return sameOrigin(request, url) ? logout(request, env, url) : json({ error: "forbidden" }, 403);

  if (p === "/api/me" && m === "GET") {
    const u = await currentUser(request, env);
    // the app id is public (it shows up in every Facebook dialog URL); the secret never leaves the worker
    let friendsGranted = false;
    if (u) friendsGranted = !!(await env.DB.prepare("SELECT granted FROM friend_syncs WHERE user_id = ?").bind(u.id).first())?.granted;
    return json({ login: fbReady(env), appId: fbReady(env) ? env.FB_APP_ID : null, user: u ? publicUser(u) : null, friendsGranted });
  }
  if (p === "/api/me" && m === "DELETE") {
    if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
    const u = await currentUser(request, env);
    if (!u) return json({ error: "not logged in" }, 401);
    await deleteUserBy(env, "id", u.id);
    return json({ ok: true }, 200, { "set-cookie": cookie(SESSION_COOKIE, "", 0, isSecure(url)) });
  }
  const av = p.match(/^\/api\/avatar\/(\d{1,12})$/);
  if (av && m === "GET") return avatar(env, +av[1]);
  if (p === "/api/exclusao" && m === "GET") return deletionStatus(env, url.searchParams.get("codigo"));

  const social = await handleSocial(request, env, url);
  if (social) return social;

  if (p.startsWith("/auth/") || p.startsWith("/api/")) return json({ error: "not found" }, 404);
  return null;
}

// Cron Trigger (wrangler.jsonc "triggers"): hourly cleanup, so the privacy policy promises hold
// without depending on traffic.
export async function cleanup(env) {
  if (!env.DB) return;
  await ensureSchema(env.DB);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(now - 3600 * 1000),
    env.DB.prepare("DELETE FROM rate_limits WHERE window < ?").bind(Math.floor(now / 60000) - 5),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
  ]);
}
