import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomApi } from '../game/room-api.js';

const root = 'https://partners.example/api/rooms';
const origin = new URL(root).origin;

function fixture() {
  const records = new Map();
  const api = createRoomApi({
    get: async code => records.get(code),
    create: async (code, state) => {
      if (records.has(code)) return;
      const row = { code, state, version: 0 };
      records.set(code, row);
      return row;
    },
    update: async (code, version, state) => {
      if (records.get(code)?.version !== version) return;
      const row = { code, version: version + 1, state };
      records.set(code, row);
      return row;
    },
  });
  return { api, records };
}

const json = (url, body, cookie, method = 'POST') => new Request(url, {
  method,
  headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
  ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
});

/** A room with a host at seat 0 and a second person at seat 2. */
async function table() {
  const { api, records } = fixture();
  const created = await api(json(root, { type: 'create', version: 0 }));
  const host = created.headers.get('set-cookie').split(';')[0];
  const { code } = await created.json();
  const url = `${root}/${code}`;
  let version = 0;
  const act = async (cookie, action) => {
    const response = await api(json(url, { ...action, version }, cookie));
    const view = response.status === 200 ? await response.json() : null;
    if (view) version = view.version;
    return { response, view };
  };
  await act(host, { type: 'sit', seat: 0, name: 'Host' });
  const guestFirst = await api(new Request(url));
  const guest = guestFirst.headers.get('set-cookie').split(';')[0];
  await act(guest, { type: 'sit', seat: 2, name: 'Guest' });
  return { api, records, code, url, host, guest, act };
}

test('the host switches voice off/on and mutes everyone; nobody else can', async () => {
  const { act, host, guest } = await table();
  assert.deepEqual((await act(host, { type: 'fill' })).view.voice, { on: true, muted: false });
  const muted = await act(host, { type: 'voice', muted: true });
  assert.deepEqual(muted.view.voice, { on: true, muted: true });
  const off = await act(host, { type: 'voice', on: false });
  assert.deepEqual(off.view.voice, { on: false, muted: true });
  assert.deepEqual((await act(host, { type: 'voice', on: true, muted: false })).view.voice, { on: true, muted: false });
  const denied = await act(guest, { type: 'voice', muted: true });
  assert.equal(denied.response.status, 403);
  assert.equal((await act(host, { type: 'voice' })).response.status, 400);
});

test('voice signalling is for seated players only, and each message reaches only who it is for', async () => {
  const { api, url, host, guest, code } = await table();
  const voice = `${url}/voice`;
  const stranger = (await api(new Request(`${root}/${code}`, { headers: { cookie: '' } }))).headers.get('set-cookie').split(';')[0];
  assert.equal((await api(json(voice, { kind: 'hello', to: -1 }, stranger))).status, 403, 'spectators cannot use voice');
  assert.equal((await api(new Request(voice, { headers: { cookie: stranger } }))).status, 403);

  assert.equal((await api(json(voice, { kind: 'hello', to: -1 }, host))).status, 200);
  assert.equal((await api(json(voice, { kind: 'offer', to: 2, data: { type: 'offer', sdp: 'x' } }, host))).status, 200);
  assert.equal((await api(json(voice, { kind: 'ice', to: 1, data: { candidate: 'c' } }, host))).status, 200, 'for a seat that is a bot: stored, never read by a human');

  const read = async (cookie, after = 0) => (await api(new Request(`${voice}?after=${after}`, { headers: { cookie } }))).json();
  const forGuest = await read(guest);
  assert.deepEqual(forGuest.msgs.map(msg => [msg.kind, msg.from]), [['hello', 0], ['offer', 0]]);
  assert.equal(forGuest.last, 3);
  assert.ok(forGuest.ice.length > 0, 'the page learns which STUN servers to use');
  assert.deepEqual((await read(guest, forGuest.last)).msgs, [], 'only new messages after the cursor');
  assert.deepEqual((await read(host)).msgs, [], 'you never receive your own messages');

  assert.equal((await api(json(voice, { kind: 'answer', to: 0, data: { type: 'answer', sdp: 'y' } }, guest))).status, 200);
  assert.deepEqual((await read(host)).msgs.map(msg => msg.kind), ['answer']);
});

test('voice messages are validated, size-limited, and the signalling row cannot be reached as a room', async () => {
  const { api, url, host, guest, records, code } = await table();
  const voice = `${url}/voice`;
  assert.equal((await api(json(voice, { kind: 'shout', to: -1 }, host))).status, 400);
  assert.equal((await api(json(voice, { kind: 'hello', to: 9 }, host))).status, 400);
  assert.equal((await api(json(voice, { kind: 'hello', to: 0 }, host))).status, 400, 'not to yourself');
  assert.equal((await api(json(voice, { kind: 'offer', to: 2, data: 'x'.repeat(9000) }, host))).status, 413);
  assert.equal((await api(json(voice, { kind: 'hello', to: -1 }, host))).status, 200);
  assert.equal((await api(new Request(voice, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: host }, body: '{}' }))).status, 403);
  assert.ok(records.has(`V${code}`), 'signals live in one extra row');
  assert.equal((await api(new Request(`${root}/V${code}`))).status, 404, 'and that row is not a valid room code');
  assert.equal((await api(new Request(`${root}/${code}/voice`, { method: 'DELETE' }))).status, 405);
  void guest;
});
