import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/room-do.js';

// A tiny stand-in for the Cloudflare runtime: storage, sockets and the room's timer.
class FakeSocket {
  sent = [];
  attachment = null;
  closed = false;
  send(message) { this.sent.push(message); }
  serializeAttachment(value) { this.attachment = value; }
  deserializeAttachment() { return this.attachment; }
  close() { this.closed = true; }
  views() { return this.sent.filter(m => m !== 'pong').map(m => JSON.parse(m)); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = { client: true }; this[1] = new FakeSocket(); } };

function makeRoom(env = {}) {
  const data = new Map();
  const sockets = [];
  let alarm = null;
  const ctx = {
    storage: {
      get: async key => structuredClone(data.get(key)),
      put: async (key, value) => { data.set(key, structuredClone(value)); },
      deleteAll: async () => { data.clear(); },
      setAlarm: async time => { alarm = time; },
    },
    acceptWebSocket: socket => sockets.push(socket),
    getWebSockets: () => sockets,
    blockConcurrencyWhile: fn => fn(),
  };
  const room = new Room(ctx, env);
  room.upgrade = client => Object.assign(new Response('upgraded'), { client });
  return { room, ctx, data, sockets, alarm: () => alarm };
}

const origin = 'https://partners.example';
const CODE = '23456789AB';
const post = (path, body, cookie, extra = {}) => new Request(`${origin}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}), ...extra }, body: JSON.stringify(body),
});
const connect = (cookie, headers = {}) => new Request(`${origin}/api/rooms/${CODE}/ws`, { headers: { upgrade: 'websocket', origin, ...(cookie ? { cookie } : {}), ...headers } });

/** A room with a host at seat 0, three bots, and the host's cookie. */
async function startedRoom(env) {
  const fixture = makeRoom(env);
  const created = await fixture.room.fetch(post('/api/rooms', { type: 'create', version: 0 }, null, { 'x-new-room-code': CODE }));
  assert.equal(created.status, 201);
  const cookie = created.headers.get('set-cookie').split(';')[0];
  let version = (await created.json()).version;
  const act = async (body, who = cookie) => {
    const response = await fixture.room.fetch(post(`/api/rooms/${CODE}`, { ...body, version }, who));
    const view = await response.json();
    if (response.status === 200) version = view.version;
    return { response, view };
  };
  return { ...fixture, cookie, act, version: () => version };
}

test('a new room takes the code the Worker chose, and a made-up code header is ignored', async () => {
  const { room } = makeRoom();
  const created = await room.fetch(post('/api/rooms', { type: 'create', version: 0 }, null, { 'x-new-room-code': CODE }));
  assert.equal((await created.json()).code, CODE);
  const other = makeRoom();
  const bad = await other.room.fetch(post('/api/rooms', { type: 'create', version: 0 }, null, { 'x-new-room-code': 'nope' }));
  assert.match((await bad.json()).code, /^[2-9A-HJ-NP-Z]{10}$/);
});

test('a socket gets the room on connect, then every change with its own private view', async () => {
  const table = await startedRoom();
  await table.act({ type: 'sit', seat: 0, name: 'Host' });
  const hostSocket = await table.room.fetch(connect(table.cookie));
  assert.equal(hostSocket.status, 200);
  const socket = table.sockets[0];
  assert.equal(socket.views()[0].room.seat, 0);

  // a spectator with a different session sees no hand and no seat
  const spectator = await table.room.fetch(new Request(`${origin}/api/rooms/${CODE}`));
  const guestCookie = spectator.headers.get('set-cookie').split(';')[0];
  await table.room.fetch(connect(guestCookie));
  const watcher = table.sockets[1];

  await table.act({ type: 'fill' });
  const latest = socket.views().at(-1).room;
  assert.equal(latest.version, table.version());
  assert.deepEqual(latest.seats.map(seat => seat.bot), [false, true, true, true]);
  assert.equal(watcher.views().at(-1).room.seat, -1);

  await table.act({ type: 'start', level: 1 });
  assert.ok(socket.views().at(-1).room.game.hand.length > 0, 'the seated player sees their own hand');
  assert.equal(watcher.views().at(-1).room.game.hand.length, 0, 'spectators never see a hand');
});

test('connecting needs a session and a same-site page', async () => {
  const table = await startedRoom();
  assert.equal((await table.room.fetch(connect(null))).status, 401);
  assert.equal((await table.room.fetch(connect(table.cookie, { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await table.room.fetch(new Request(`${origin}/api/rooms/${CODE}/ws`, { headers: { cookie: table.cookie } }))).status, 426);
  const missing = await table.room.fetch(new Request(`${origin}/api/rooms/ZZZZZZZZZZ/ws`, { headers: { upgrade: 'websocket', origin, cookie: table.cookie } }));
  assert.equal(missing.status, 404);
  assert.equal(table.sockets.length, 0);
});

test('the room\'s timer plays the bots, pushes each move, and pauses when nobody is watching', async () => {
  const table = await startedRoom();
  await table.act({ type: 'sit', seat: 1, name: 'Host' }); // seat 1: bots hold the others
  await table.act({ type: 'fill' });
  const started = await table.act({ type: 'start', level: 1 });
  assert.ok(started.view.botPending || started.view.game.phase === 'swap');
  // get to a bot's turn: swap, then see whose turn it is
  while (table.room.rows.get(CODE).state.game.phase === 'swap') await table.act({ type: 'swap', card: 0 });
  let state = table.room.rows.get(CODE).state;
  while (state.botAt === null && state.game.phase === 'play') {
    // it is the host's turn: play the first legal move
    const { opts } = await import('../public/game/rules.js');
    const hand = state.game.hands[state.game.turn];
    const index = hand.findIndex(card => opts(state.game, state.game.turn, card).length);
    if (index < 0) break;
    await table.act({ type: 'play', card: index, move: 0 });
    state = table.room.rows.get(CODE).state;
  }
  assert.notEqual(state.botAt, null, 'a bot is waiting to move');
  assert.ok(table.alarm() >= state.botAt - 5, 'the timer is set for the bot\'s turn');

  // nobody connected: the timer does nothing
  const before = table.room.rows.get(CODE).version;
  state.botAt = Date.now() - 10;
  await table.room.alarm();
  assert.equal(table.room.rows.get(CODE).version, before);

  // somebody connects: the bot moves and the player is sent the new room
  await table.room.fetch(connect(table.cookie));
  const socket = table.sockets[0];
  table.room.rows.get(CODE).state.botAt = Date.now() - 10;
  await table.room.alarm();
  assert.equal(table.room.rows.get(CODE).version, before + 1);
  assert.equal(socket.views().at(-1).room.version, before + 1);
  assert.match(socket.views().at(-1).room.game.log, /\(bot\)|dropped their hand/); // a bot with no legal move drops its hand instead
});

test('voice setup messages are relayed to the other seated players only', async () => {
  const table = await startedRoom();
  await table.act({ type: 'sit', seat: 0, name: 'Host' });
  const second = await table.room.fetch(new Request(`${origin}/api/rooms/${CODE}`));
  const guest = second.headers.get('set-cookie').split(';')[0];
  const third = await table.room.fetch(new Request(`${origin}/api/rooms/${CODE}`));
  const watcher = third.headers.get('set-cookie').split(';')[0];
  await table.act({ type: 'sit', seat: 2, name: 'Guest' }, guest);
  for (const cookie of [table.cookie, guest, watcher]) await table.room.fetch(connect(cookie));
  const [hostSocket, guestSocket, watchSocket] = table.sockets;
  const count = socket => socket.views().filter(m => m.t === 'voice').length;

  await table.room.webSocketMessage(hostSocket, JSON.stringify({ t: 'voice', kind: 'hello', to: -1, data: null }));
  assert.equal(count(guestSocket), 1);
  assert.deepEqual(guestSocket.views().find(m => m.t === 'voice').msg, { from: 0, to: -1, kind: 'hello', data: null });
  assert.equal(count(hostSocket), 0, 'not echoed back');
  assert.equal(count(watchSocket), 0, 'spectators never hear it');

  await table.room.webSocketMessage(watchSocket, JSON.stringify({ t: 'voice', kind: 'hello', to: -1 }));
  assert.equal(count(hostSocket), 0, 'a spectator cannot send');
  await table.room.webSocketMessage(hostSocket, JSON.stringify({ t: 'voice', kind: 'bogus', to: 2 }));
  await table.room.webSocketMessage(hostSocket, 'x'.repeat(9000));
  assert.equal(count(guestSocket), 1, 'invalid or oversized messages are dropped');
  await table.room.webSocketMessage(hostSocket, 'ping');
  assert.ok(hostSocket.sent.includes('pong'));
});

test('a room nobody touches for the whole idle period is deleted', async () => {
  const table = await startedRoom();
  await table.act({ type: 'sit', seat: 0, name: 'Host' });
  assert.ok(table.alarm() > Date.now() + 13 * 24 * 3600 * 1000, 'the clean-up timer is set about two weeks out');
  await table.room.alarm();
  assert.equal(table.data.size, 0);
  const gone = await table.room.fetch(new Request(`${origin}/api/rooms/${CODE}`));
  assert.equal(gone.status, 404);
});

test('the shared rows live in their own object and are reached through the internal store', async () => {
  const shared = makeRoom();
  const url = path => new Request(`https://store.internal/__store/${path}`);
  const post2 = (path, body) => new Request(`https://store.internal/__store/${path}`, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await shared.room.fetch(url('get?key=BRAIN-STYLE'))).status, 404);
  assert.equal((await shared.room.fetch(post2('create?key=BRAIN-STYLE', { state: { n: 1 } }))).status, 200);
  assert.equal((await shared.room.fetch(post2('create?key=BRAIN-STYLE', { state: { n: 2 } }))).status, 409);
  assert.equal((await shared.room.fetch(post2('update?key=BRAIN-STYLE', { version: 5, state: { n: 3 } }))).status, 409);
  const updated = await (await shared.room.fetch(post2('update?key=BRAIN-STYLE', { version: 0, state: { n: 3 } }))).json();
  assert.deepEqual([updated.version, updated.state.n], [1, 3]);
  assert.equal((await shared.room.fetch(url('get?key=../x'))).status, 400);
});

test('an admin closing a room tells everyone connected, closes the sockets and deletes the room', async () => {
  const table = await startedRoom();
  await table.act({ type: 'sit', seat: 0, name: 'Host' });
  await table.room.fetch(connect(table.cookie));
  const socket = table.sockets[0];
  const closed = await table.room.fetch(new Request(`${origin}/__admin/close`, { method: 'POST' }));
  assert.deepEqual(await closed.json(), { closed: true, code: CODE });
  assert.ok(socket.views().some(message => message.t === 'closed'), 'players are told');
  assert.equal(socket.closed, true);
  assert.equal(table.data.size, 0, 'everything stored for the room is gone');
  const after = await table.room.fetch(new Request(`${origin}/api/rooms/${CODE}`, { headers: { cookie: table.cookie } }));
  assert.equal(after.status, 404);
});
