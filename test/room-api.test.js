import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomApi } from '../game/room-api.js';

const root = 'https://partners.example/api/rooms';

function fixture() {
  const records = new Map();
  return createRoomApi({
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
}

const write = (url, action, cookie, origin = new URL(root).origin) => new Request(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(action),
});

test('room sessions reconnect, and competing seat writes cannot overwrite each other', async () => {
  const api = fixture();
  const created = await api(write(root, { type: 'create', version: 0 }));
  assert.equal(created.status, 201);
  assert.match(created.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Secure/);
  assert.match(created.headers.get('cache-control'), /no-store/);
  const host = created.headers.get('set-cookie').split(';')[0];
  const initial = await created.json();
  assert.equal(initial.host, true);
  const url = `${root}/${initial.code}`;
  const joined = await api(new Request(url));
  const guest = joined.headers.get('set-cookie').split(';')[0];
  assert.equal((await joined.json()).host, false);

  const [first, second] = await Promise.all([
    api(write(url, { type: 'sit', version: 0, seat: 0, name: 'Host' }, host)),
    api(write(url, { type: 'sit', version: 0, seat: 1, name: 'Guest' }, guest)),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
  assert.equal((await second.json()).room.version, 1);
  assert.equal((await api(write(url, { type: 'sit', version: 1, seat: 1, name: 'Guest' }, guest))).status, 200);

  const rejoined = await api(new Request(url, { headers: { cookie: guest } }));
  const room = await rejoined.json();
  assert.equal(room.seat, 1);
  assert.equal(room.host, false);
  assert.deepEqual(room.seats.slice(0, 2).map(seat => seat.name), ['Host', 'Guest']);
  assert.equal((await api(write(url, { type: 'reset', version: 2 }, guest))).status, 403);
  assert.equal((await api(write(url, { type: 'reset', version: 2 }, host, 'https://other.example'))).status, 403);

  const proxied = write(url, { type: 'reset', version: 2 }, host, 'https://public.example');
  proxied.headers.set('sec-fetch-site', 'same-origin');
  assert.equal((await api(proxied)).status, 200);
});

test('a signed-in player is seated under their account name, whatever the client sends', async () => {
  const records = new Map();
  const api = createRoomApi({
    get: async code => records.get(code),
    create: async (code, state) => { const row = { code, state, version: 0 }; records.set(code, row); return row; },
    update: async (code, version, state) => { const row = { code, version: version + 1, state }; records.set(code, row); return row; },
  }, { accounts: async () => ({ id: 'g:1', name: 'Sage Yuria Long Name' }) });
  const created = await api(write(root, { type: 'create', version: 0 }));
  const cookie = created.headers.get('set-cookie').split(';')[0];
  const { code, version } = await created.json();
  const seated = await api(write(`${root}/${code}`, { type: 'sit', seat: 0, name: '', version }, cookie));
  assert.equal(seated.status, 200);
  assert.equal((await seated.json()).seats[0].name, 'Sage Yuria Lon');
});
