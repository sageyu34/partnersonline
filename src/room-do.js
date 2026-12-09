import { createBrainService } from '../game/ai/brain-store.js';
import { createRoomApi, guestSession, ROOM_CODE } from '../game/room-api.js';
import { roomView } from '../game/room.js';
import { accountOf, recordGame, saveGameFor, statsCall } from './stats-client.js';

const VOICE_KINDS = ['hello', 'offer', 'answer', 'ice', 'bye'];
const IDLE_MS = 14 * 24 * 60 * 60 * 1000; // a room nobody touches for two weeks is deleted
const MAX_SOCKETS = 40;
// Cloudflare Realtime TURN: short-lived credentials, cached for an hour (they last a day). Set TURN_KEY_ID (var) and TURN_KEY_API_TOKEN (secret).
let turnCache = { servers: null, at: 0 };
async function cloudflareIce(env) {
  const id = env?.TURN_KEY_ID;
  const token = env?.TURN_KEY_API_TOKEN;
  if (!id || !token) return null;
  if (turnCache.servers && Date.now() - turnCache.at < 60 * 60 * 1000) return turnCache.servers;
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ttl: 86400 }),
  });
  if (!response.ok) { console.error('Partners TURN credentials failed', response.status); return null; }
  const { iceServers } = await response.json();
  if (!Array.isArray(iceServers) || !iceServers.length) return null;
  turnCache = { servers: iceServers, at: Date.now() };
  return iceServers;
}
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });

/**
 * One Durable Object per room (and one extra, named SHARED, that holds the two small shared rows).
 * It keeps the room, plays the bots with a timer (alarm), and pushes every change to the players' WebSockets,
 * so nobody has to poll. The plain HTTP API from game/room-api.js still works and is the fallback.
 */
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.rows = new Map();
    this.code = null;
    this.pendingCode = null;
    ctx.blockConcurrencyWhile?.(async () => { this.code = (await ctx.storage.get('code')) ?? null; });
    if (typeof WebSocketRequestResponsePair !== 'undefined') ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('ping', 'pong'));

    // Shared learning (how humans play + the Adaptive rung) is optional: it costs extra requests and CPU, so it is off unless switched on.
    const sharing = String(env?.PARTNERS_SHARED_LEARNING ?? 'off').toLowerCase() === 'on';
    this.api = createRoomApi(
      { get: key => this.rowGet(key), create: (key, state) => this.rowCreate(key, state), update: (key, version, state) => this.rowUpdate(key, version, state) },
      {
        brain: createBrainService(sharing ? this.sharedStore() : null, { learn: false }),
        observe: sharing,
        newCode: () => this.pendingCode,
        onUpdate: row => this.afterWrite(row),
        iceEnv: () => env?.PARTNERS_ICE_SERVERS,
        accounts: request => accountOf(env, request),
        onFinish: info => recordGame(env, info),
        saveGame: (account, payload) => saveGameFor(env, account, payload),
        iceResolver: () => cloudflareIce(env),
      },
    );
  }

  // ---- storage: rows shaped like the old database rows ({ code, version, state }) ----
  async rowGet(key) {
    if (this.rows.has(key)) return this.rows.get(key);
    const stored = await this.ctx.storage.get(`r:${key}`);
    if (!stored) return undefined;
    const row = { code: key, version: stored.version, state: stored.state };
    this.rows.set(key, row);
    return row;
  }

  async rowCreate(key, state) {
    if (await this.rowGet(key)) return undefined;
    const row = { code: key, version: 0, state };
    this.rows.set(key, row);
    try {
      await this.ctx.storage.put(`r:${key}`, { version: 0, state });
      if (ROOM_CODE.test(key)) {
        this.code = key;
        await this.ctx.storage.put('code', key);
        await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
      }
    } catch (error) {
      this.rows.delete(key);
      throw error;
    }
    return row;
  }

  async rowUpdate(key, version, state) {
    const current = await this.rowGet(key);
    if (!current || current.version !== version) return undefined;
    const row = { code: key, version: version + 1, state };
    this.rows.set(key, row); // before the write, so a second request in flight sees the new version straight away
    try {
      await this.ctx.storage.put(`r:${key}`, { version: version + 1, state });
    } catch (error) {
      this.rows.set(key, current);
      throw error;
    }
    return row;
  }

  /** The two small shared rows live in the one Durable Object named SHARED. */
  sharedStore() {
    const call = async (op, key, body) => {
      const stub = this.env.ROOMS.get(this.env.ROOMS.idFromName('SHARED'));
      const response = await stub.fetch(`https://store.internal/__store/${op}?key=${encodeURIComponent(key)}`,
        body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
      if (response.status === 404 || response.status === 409) { await response.body?.cancel(); return undefined; }
      if (!response.ok) throw new Error('shared store unavailable');
      return response.json();
    };
    return { get: key => call('get', key), create: (key, state) => call('create', key, { state }), update: (key, version, state) => call('update', key, { version, state }) };
  }

  async storeRequest(url, request) {
    const op = url.pathname.slice('/__store/'.length);
    const key = url.searchParams.get('key') ?? '';
    if (!/^[A-Za-z0-9-]{1,40}$/.test(key)) return json({ error: 'Bad key.' }, 400);
    if (op === 'get') {
      const row = await this.rowGet(key);
      return row ? json(row) : json({ error: 'None.' }, 404);
    }
    const body = await request.json().catch(() => null);
    if (op === 'create' && body) {
      const row = await this.rowCreate(key, body.state);
      return row ? json(row) : json({ error: 'Exists.' }, 409);
    }
    if (op === 'update' && body) {
      const row = await this.rowUpdate(key, body.version, body.state);
      return row ? json(row) : json({ error: 'Changed.' }, 409);
    }
    return json({ error: 'Not found.' }, 404);
  }

  // ---- requests ----
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/__store/')) return this.storeRequest(url, request);
    if (url.pathname === '/__admin/close') return this.closeRoom(); // only the Worker's admin route ever sends this
    const socket = url.pathname.match(/^\/api\/rooms\/([^/]+)\/ws\/?$/);
    if (socket) return this.connect(request, url, socket[1]);
    const hinted = request.headers.get('x-new-room-code');
    this.pendingCode = hinted && ROOM_CODE.test(hinted) ? hinted : null;
    return this.api(request);
  }

  async connect(request, url, code) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Expected a WebSocket.' }, 426);
    // The pushed view contains the seat's private hand, so only this site's own pages may open a socket.
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    const foreign = fetchSite ? fetchSite !== 'same-origin' : origin && origin !== url.origin;
    if (foreign) return json({ error: 'Cross-site connections are not allowed.' }, 403);
    const { guest, setCookie } = guestSession(request, url);
    if (setCookie) return json({ error: 'Open the room first.' }, 401); // no session yet: the page opens the room over HTTP before connecting
    const row = await this.rowGet(code);
    if (!row) return json({ error: 'Room not found.' }, 404);
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return json({ error: 'This room is full of viewers.' }, 503);
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ guest });
    server.send(JSON.stringify({ t: 'room', room: roomView(row, guest) }));
    if (row.state.botAt !== null) await this.ctx.storage.setAlarm(Math.max(row.state.botAt, Date.now())); // somebody is watching again: the bots carry on
    return this.upgrade(client);
  }

  upgrade(client) {
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---- pushing ----
  /** After every room write: set the timer (a bot's turn, or the idle clean-up) and tell everybody connected. */
  async afterWrite(row) {
    if (row.code !== this.code) return;
    const due = row.state.botAt;
    await this.ctx.storage.setAlarm(due !== null ? Math.max(due, Date.now()) : Date.now() + IDLE_MS);
    this.broadcast(row);
    this.noteRoom(row);
  }

  /** Tells the admin panel's room list about this room (when its phase changes, and at most once a minute otherwise). */
  noteRoom(row) {
    if (!this.env?.STATS || !ROOM_CODE.test(row.code)) return;
    const { game, seats } = row.state;
    const now = Date.now();
    if (this.reported && this.reported.phase === game.phase && now - this.reported.at < 60000) return;
    this.reported = { phase: game.phase, at: now };
    statsCall(this.env, '/room/report', {
      code: row.code, phase: game.phase, deals: game.deals, lv: game.lv,
      players: seats.map(seat => seat && { n: seat.name, b: seat.guest === null }), watching: this.ctx.getWebSockets().length,
    });
  }

  /** An admin closes the room: everyone is told, the sockets close, and everything stored for the room is deleted. */
  async closeRoom() {
    const code = this.code ?? (await this.ctx.storage.get('code')) ?? null;
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(JSON.stringify({ t: 'closed' }));
        socket.close(1000, 'closed');
      } catch {
        /* already gone */
      }
    }
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm?.();
    this.rows.clear();
    this.code = null;
    this.reported = null;
    return json({ closed: Boolean(code), code });
  }

  broadcast(row) {
    for (const socket of this.ctx.getWebSockets()) {
      const guest = socket.deserializeAttachment()?.guest;
      try {
        socket.send(JSON.stringify({ t: 'room', room: roomView(row, guest) }));
      } catch {
        /* a dead socket: its close event cleans it up */
      }
    }
  }

  async webSocketMessage(socket, message) {
    if (typeof message !== 'string' || message.length > 8192) return;
    if (message === 'ping') return socket.send('pong');
    let data;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    if (data?.t === 'voice') await this.relayVoice(socket, data);
  }

  /** Voice chat setup messages (offer/answer/ICE) go straight from one player's socket to the others'. Nothing is stored. */
  async relayVoice(socket, data) {
    if (!VOICE_KINDS.includes(data.kind) || !Number.isInteger(data.to) || data.to < -1 || data.to > 3) return;
    const row = this.code ? await this.rowGet(this.code) : undefined;
    if (!row) return;
    const seats = row.state.seats;
    const seatOf = guest => seats.findIndex(entry => entry?.guest === guest);
    const from = seatOf(socket.deserializeAttachment()?.guest);
    if (from < 0 || data.to === from) return;
    const payload = JSON.stringify({ t: 'voice', msg: { from, to: data.to, kind: data.kind, data: data.data ?? null } });
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === socket) continue;
      const seat = seatOf(peer.deserializeAttachment()?.guest);
      if (seat < 0 || seat === from || (data.to !== -1 && data.to !== seat)) continue;
      try {
        peer.send(payload);
      } catch {
        /* closed */
      }
    }
  }

  webSocketClose(socket) {
    try { socket.close(1000, 'bye'); } catch { /* already closed */ }
  }

  webSocketError(socket) {
    try { socket.close(1011, 'error'); } catch { /* already closed */ }
  }

  // ---- the timer: bots' turns, and deleting rooms nobody has used for a long time ----
  async alarm() {
    const code = this.code ?? (await this.ctx.storage.get('code'));
    if (!code) return;
    this.code = code;
    const row = await this.rowGet(code);
    const now = Date.now();
    if (!row) return;
    const due = row.state.botAt;
    if (due === null) { // idle for the whole period: nobody has acted since the timer was set
      await this.ctx.storage.deleteAll();
      this.rows.clear();
      this.code = null;
      statsCall(this.env, '/room/remove', { code });
      return;
    }
    if (this.ctx.getWebSockets().length === 0) { // nobody is watching: the match pauses (and resumes when somebody connects)
      await this.ctx.storage.setAlarm(now + IDLE_MS);
      return;
    }
    if (now < due) { await this.ctx.storage.setAlarm(due); return; }
    const after = await this.api.advance(code, now);
    if (after === row && after.state.botAt !== null) await this.ctx.storage.setAlarm(now + 500); // nothing moved (a clash with a player's action): try again
  }
}
