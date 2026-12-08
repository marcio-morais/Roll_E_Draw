// Roll & Draw (jogo dos pontinhos): static pages (landing at /, game at /jogar/),
// Facebook login (/auth/*, /api/*) and one Durable Object per online room.
import { DurableObject } from "cloudflare:workers";
import { cleanup, handleAuth } from "./auth.js";

const MAX_MSG = 64 * 1024;

// Coins and cards are private: each player only receives their own.
const PRIV = ["hand", "coins", "drawn"];

function seatOf(ws, st) {
  let a = null;
  try { a = ws.deserializeAttachment(); } catch {}
  const s = a && st && st.seats ? st.seats[a.id] : undefined;
  return typeof s === "number" ? s : -1;
}

function redact(p, seat) {
  if (!p || !p.st) return p;
  const st = { ...p.st };
  for (const k of PRIV) if (Array.isArray(st[k])) st[k] = st[k].map((v, q) => (q === seat ? v : null));
  if (st.cardFx && !st.cardFx.used && st.cardFx.p !== seat) st.cardFx = { ...st.cardFx, c: null };
  return { ...p, st };
}

// A client only knows its own private data, so keep everyone else's from the stored state.
// A new game (different gid) starts fresh and is taken as sent.
function merge(cur, p, sender) {
  if (!cur || !cur.st || cur.st.gid !== p.st.gid) return p;
  const st = { ...p.st };
  for (const k of PRIV) if (Array.isArray(st[k]) && Array.isArray(cur.st[k])) st[k] = st[k].map((v, q) => (q === sender && v != null ? v : cur.st[k][q]));
  if (st.cardFx && st.cardFx.c == null && cur.st.cardFx && cur.st.cardFx.id === st.cardFx.id) st.cardFx = cur.st.cardFx;
  return { ...p, st };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/ws\/([A-Z0-9]{4,6})$/i);
    if (m) {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
      const id = env.ROOMS.idFromName(m[1].toUpperCase());
      return env.ROOMS.get(id).fetch(request);
    }
    const auth = await handleAuth(request, env);
    if (auth) return auth;
    return new Response("Not found", { status: 404 }); // assets are served before the worker runs
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(cleanup(env));
  },
};

// A room relays messages between the players and keeps the latest game state,
// so someone who reloads or joins late gets the current board.
export class Room extends DurableObject {
  async fetch(request) {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length >= 10) return new Response("Room full", { status: 429 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server); // hibernation API: no cost while idle
    // the saved game is sent after the client says who it is ("me"), already filtered for its seat
    this.broadcastPeers(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== "string" || data.length > MAX_MSG) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg.t !== "string") return;
    // who is on this socket: the client id, used to find its seat in the game state
    if ((msg.t === "me" || msg.t === "hello") && msg.p && typeof msg.p.id === "string") {
      ws.serializeAttachment({ id: msg.p.id.slice(0, 40) });
      if (msg.t === "me") {
        this.broadcastPeers(null); // now everyone knows which player this socket is
        const saved = await this.ctx.storage.get("state");
        if (saved) try { ws.send(JSON.stringify({ t: "state", p: redact(saved, seatOf(ws, saved.st)) })); } catch {}
        else try { ws.send(JSON.stringify({ t: "nostate" })); } catch {} // closed (or never created) room
        return;
      }
    }
    if (msg.t === "state" && msg.p && msg.p.st) {
      const cur = await this.ctx.storage.get("state");
      const sender = seatOf(ws, msg.p.st);
      const full = merge(cur, msg.p, sender);
      if (!cur || (full.st.seq || 0) >= (cur.st?.seq || 0)) await this.ctx.storage.put("state", full);
      for (const other of this.ctx.getWebSockets()) if (other !== ws) {
        try { other.send(JSON.stringify({ t: "state", p: redact(full, seatOf(other, full.st)) })); } catch {}
      }
      return;
    }
    for (const other of this.ctx.getWebSockets()) if (other !== ws) { try { other.send(data); } catch {} }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch {}
    this.broadcastPeers(null);
    // everyone left: the room closes (a minute of grace, so a page reload does not lose the game)
    const open = this.ctx.getWebSockets().filter(s => s !== ws && s.readyState === 1).length;
    if (open === 0) await this.ctx.storage.setAlarm(Date.now() + 60 * 1000);
  }

  async webSocketError(ws) { await this.webSocketClose(ws); }

  async alarm() {
    if (this.ctx.getWebSockets().filter(s => s.readyState === 1).length === 0) await this.ctx.storage.deleteAll();
  }

  // n: open sockets; ids: client ids connected now (lets the game show which player is offline)
  broadcastPeers(joined) {
    const all = this.ctx.getWebSockets().filter(s => s.readyState === 1 || s === joined);
    const n = all.length;
    const ids = [];
    for (const s of all) { try { const a = s.deserializeAttachment(); if (a && a.id) ids.push(a.id); } catch {} }
    for (const s of all) { try { s.send(JSON.stringify({ t: "peers", n, ids, joined: !!joined && s !== joined })); } catch {} }
  }
}
