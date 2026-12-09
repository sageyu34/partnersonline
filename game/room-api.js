import { createHash, randomBytes } from 'node:crypto';
import { makeAI } from './ai/brain.js';
import { createBrainService } from './ai/brain-store.js';
import { applyAction, canAdvance, createRoom, RoomError, roomView, savePayload, voiceOf } from './room.js';

const ROOM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE = /^[2-9A-HJ-NP-Z]{10}$/;
export const ROOM_ALPHABET_CHARS = ROOM_ALPHABET;
const COOKIE_NAME = 'partners_guest';
const VOICE_PATH = /^\/api\/rooms\/([^/]+)\/voice\/?$/;
const VOICE_KINDS = ['hello', 'offer', 'answer', 'ice', 'bye'];
const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** STUN by default. Set PARTNERS_ICE_SERVERS (a JSON array) to add a TURN server for networks that block direct calls. */
function iceServers(raw) {
  try {
    const configured = JSON.parse(raw ?? 'null');
    if (Array.isArray(configured) && configured.length) return configured;
  } catch {
    /* fall back to the public STUN servers */
  }
  return DEFAULT_ICE;
}

export function guestSession(request, url) {
  const cookie = request.headers.get('cookie') ?? '';
  let token = cookie.match(/(?:^|;\s*)partners_guest=([a-f0-9]{64})(?:;|$)/)?.[1];
  let setCookie;
  if (!token) {
    token = randomBytes(32).toString('hex');
    const secure = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
    setCookie = `${COOKIE_NAME}=${token}; Path=/api/rooms; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`;
  }
  return { guest: createHash('sha256').update(token).digest('hex'), setCookie };
}

async function readAction(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new RoomError(415, 'Send JSON for game actions.');
  }
  const body = await request.text();
  if (body.length > 2048) throw new RoomError(413, 'Game action is too large.');
  let action;
  try {
    action = JSON.parse(body);
  } catch {
    throw new RoomError(400, 'Invalid game action.');
  }
  if (!action || typeof action.type !== 'string' || !Number.isInteger(action.version)) {
    throw new RoomError(400, 'Invalid game action.');
  }
  return action;
}

export function createRoomApi(store, {
  brain = createBrainService(store, { log: (...m) => console.log('partners brain:', ...m) }),
  newCode,                                              // lets the host environment choose the code of a new room
  onUpdate,                                             // called with the new row after every successful room write (used to push it to connected players)
  observe = true,                                       // false: bots do not learn from human moves (saves CPU on hosts with tight limits)
  iceEnv = () => globalThis.process?.env?.PARTNERS_ICE_SERVERS,
  accounts,                                             // async (request) => { id, name } | null: the signed-in account behind a request
  onFinish,                                             // async ({ id, winner, seats, lv }) when a game ends (feeds the leaderboards)
  saveGame,                                             // async (account, payload) => { ok } | { limited } | null: keeps a player's one saved game
} = {}) {
  /** Voice signalling: small offer/answer/ICE messages between seated humans, kept in one extra row per room. */
  async function voice(request, url, code, respond, headers) {
    if (!ROOM_CODE.test(code)) return respond({ error: 'Room not found.' }, 404);
    if (!['GET', 'POST'].includes(request.method)) {
      headers.set('allow', 'GET, POST');
      return respond({ error: 'Method not allowed.' }, 405);
    }
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    const foreign = fetchSite ? fetchSite !== 'same-origin' : origin && origin !== url.origin;
    if (request.method === 'POST' && foreign) return respond({ error: 'Cross-site requests are not allowed.' }, 403);
    const { guest, setCookie } = guestSession(request, url);
    if (setCookie) headers.set('set-cookie', setCookie);
    try {
      const row = await store.get(code);
      if (!row) throw new RoomError(404, 'Room not found.');
      const seat = row.state.seats.findIndex(entry => entry?.guest === guest);
      if (seat < 0) throw new RoomError(403, 'Take a seat to use voice chat.');
      const key = `V${code}`; // eleven characters: never a valid room code, so no invite can reach it

      if (request.method === 'GET') {
        const after = Number(url.searchParams.get('after')) || 0;
        const signals = (await store.get(key))?.state ?? { n: 0, msgs: [] };
        const msgs = signals.msgs.filter(msg => msg.id > after && msg.from !== seat && (msg.to === seat || msg.to === -1));
        return respond({ msgs, last: signals.n, ice: iceServers(iceEnv()), voice: voiceOf(row.state) });
      }

      if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new RoomError(415, 'Send JSON.');
      const text = await request.text();
      if (text.length > 8192) throw new RoomError(413, 'Voice message is too large.');
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        throw new RoomError(400, 'Invalid voice message.');
      }
      if (!VOICE_KINDS.includes(msg?.kind) || !Number.isInteger(msg.to) || msg.to < -1 || msg.to > 3 || msg.to === seat) {
        throw new RoomError(400, 'Invalid voice message.');
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await store.get(key);
        const now = Date.now();
        const base = current?.state ?? { n: 0, msgs: [] };
        const id = base.n + 1;
        const next = { n: id, msgs: [...base.msgs.filter(old => now - old.t < 120000), { id, from: seat, to: msg.to, kind: msg.kind, data: msg.data ?? null, t: now }].slice(-80) };
        const saved = current ? await store.update(key, current.version, next) : await store.create(key, next);
        if (saved) return respond({ ok: true, id });
        await wait(10 + Math.random() * 50);
      }
      throw new RoomError(503, 'Voice is busy. Try again.');
    } catch (error) {
      if (error instanceof RoomError) return respond({ error: error.message }, error.status);
      console.error('Partners voice request failed');
      return respond({ error: 'Could not reach voice chat.' }, 503);
    }
  }

  /** Applies one action (a player's, or the server's own bot move) and stores the result. */
  async function commit(code, row, guest, action, now) {
    // The bots: the shared brain, what humans in every room have taught them, and the shared Adaptive rung.
    const shared = await brain.shared();
    const ai = makeAI({ net: await brain.net(), lv: row.state.game.lv, pressure: shared.pressure, style: shared.style });
    ai.trace = brain.learns !== false;
    if (!observe) ai.observe = undefined;
    const next = applyAction(row.state, guest, action, now, ai);
    if (next === row.state) return { row };
    const climbed = Boolean(next.learn?.pending && next.learn.climb);
    if (next.learn?.pending) {
      // The game just ended: the shared brain learns from it (if learning is on). Best effort and never blocks the game.
      await brain.learn(next.learn.trace, next.game.win);
      next.learn.pending = false;
      next.learn.climb = false;
      next.learn.trace = [];
    }
    const updated = await store.update(code, row.version, next);
    if (updated) {
      await brain.commitShared(shared, { climbed }); // only once the move really happened
      if (next.game.phase === 'over' && row.state.game.phase !== 'over') {
        await Promise.resolve(onFinish?.({ id: `${code}:${updated.version}`, winner: next.game.win, seats: next.seats, lv: next.game.lv })).catch(() => {}); // best effort: never holds up the game
      }
      await onUpdate?.(updated);
      return { row: updated };
    }
    return { row: await store.get(code), conflict: true };
  }

  /** The server plays a waiting bot's move (called by the room's timer). Returns the room row as it is afterwards. */
  async function advance(code, now = Date.now()) {
    const row = await store.get(code);
    if (!row || !canAdvance(row.state, now)) return row;
    const result = await commit(code, row, '#server', { type: 'advance', version: row.version }, now);
    return result.row;
  }

  async function handle(request) {
    const url = new URL(request.url);
    const voiceMatch = url.pathname.match(VOICE_PATH);
    const match = url.pathname.match(/^\/api\/rooms(?:\/([^/]+))?\/?$/);
    const code = match?.[1];
    const headers = new Headers({ 'cache-control': 'private, no-store' });
    const respond = (data, status = 200) => Response.json(data, { headers, status });
    if (voiceMatch) return voice(request, url, voiceMatch[1], respond, headers);
    if (!match || (code && !ROOM_CODE.test(code))) return respond({ error: 'Room not found.' }, 404);
    const allow = code ? 'GET, POST' : 'POST';
    if (!allow.split(', ').includes(request.method)) {
      headers.set('allow', allow);
      return respond({ error: 'Method not allowed.' }, 405);
    }
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    const foreign = fetchSite ? fetchSite !== 'same-origin' : origin && origin !== url.origin;
    if (request.method === 'POST' && foreign) {
      return respond({ error: 'Cross-site game actions are not allowed.' }, 403);
    }
    const { guest, setCookie } = guestSession(request, url);
    try {
      if (!code) {
        const action = await readAction(request);
        if (action.type !== 'create') throw new RoomError(400, 'Invalid game action.');
        for (let attempt = 0; attempt < 4; attempt++) {
          const generated = newCode?.() ?? Array.from(randomBytes(10), byte => ROOM_ALPHABET[byte % ROOM_ALPHABET.length]).join('');
          const row = await store.create(generated, createRoom(guest));
          if (row) {
            if (setCookie) headers.set('set-cookie', setCookie);
            return respond(roomView(row, guest), 201);
          }
        }
        throw new RoomError(503, 'Could not create a room. Try again.');
      }

      const row = await store.get(code);
      if (!row) throw new RoomError(404, 'Room not found. Check the invite code.');
      if (setCookie) headers.set('set-cookie', setCookie);
      if (request.method === 'GET') return respond(roomView(row, guest));

      const action = await readAction(request);
      delete action.account; // never trust one from the client
      if (action.type === 'sit' && accounts) action.account = (await accounts(request).catch(() => null)) ?? undefined;
      if (action.type === 'save') {
        const account = await accounts?.(request).catch(() => null);
        if (!account) throw new RoomError(401, 'Sign in with Google to save games.');
        if (!row.state.seats.some(entry => entry?.guest === guest)) throw new RoomError(403, 'Only players at the table can save the game.');
        if (!row.state.game.rec?.length) throw new RoomError(409, 'Play a few moves first, then save the game.');
        const saved = await saveGame?.(account, savePayload(row.state, row.state.seats.findIndex(entry => entry?.guest === guest), Date.now()));
        if (saved?.limited) throw new RoomError(429, 'You are saving too fast. Wait a minute.');
        if (!saved?.ok) throw new RoomError(503, 'Could not save the game. Try again.');
        return respond({ ...roomView(row, guest), saved: true });
      }
      if (action.version !== row.version) {
        return respond({ error: 'The room changed. Try again.', room: roomView(row, guest) }, 409);
      }
      const result = await commit(code, row, guest, action, Date.now());
      if (!result.row) throw new RoomError(404, 'Room not found.');
      if (result.conflict) return respond({ error: 'The room changed. Try again.', room: roomView(result.row, guest) }, 409);
      return respond(roomView(result.row, guest));
    } catch (error) {
      if (error instanceof RoomError) return respond({ error: error.message }, error.status);
      const code = error?.cause?.code ?? error?.code;
      console.error('Partners room storage request failed', typeof code === 'string' && /^[A-Z0-9_]{1,24}$/.test(code) ? code : 'UNKNOWN');
      return respond({ error: 'Could not reach the game room. Try again.' }, 503);
    }
  }
  handle.advance = advance;
  return handle;
}
