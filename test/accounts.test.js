import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { displayName, verifyGoogleToken } from '../game/accounts.js';
import { createStats } from '../game/stats.js';
import { handleAuth } from '../src/auth-routes.js';
import { Stats } from '../src/stats-do.js';

const CLIENT = 'client-123.apps.googleusercontent.com';
const b64 = value => Buffer.from(value).toString('base64url');

async function signer() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const sign = async (claims, header = { alg: 'RS256', kid: 'k1' }) => {
    const body = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
    return `${body}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body))).toString('base64url')}`;
  };
  return { keys: async () => [jwk], sign };
}
const claims = (extra = {}) => ({ iss: 'https://accounts.google.com', aud: CLIENT, sub: '42', given_name: 'Sage', exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000) - 5, ...extra });

test('a genuine Google token gives an account; forged, expired and foreign tokens do not', async () => {
  const { keys, sign } = await signer();
  const check = token => verifyGoogleToken(token, { clientId: CLIENT, keys });
  assert.deepEqual(await check(await sign(claims())), { id: 'g:42', name: 'Sage' });
  assert.equal(await check(await sign(claims({ aud: 'someone-else' }))), null);
  assert.equal(await check(await sign(claims({ iss: 'https://evil.example' }))), null);
  assert.equal(await check(await sign(claims({ exp: Math.floor(Date.now() / 1000) - 10 }))), null);
  assert.equal(await check(await sign(claims(), { alg: 'none', kid: 'k1' })), null);
  const good = await sign(claims());
  const [head, body, signature] = good.split('.');
  assert.equal(await check(`${head}.${b64(JSON.stringify(claims({ sub: '43' })))}.${signature}`), null, 'edited claims break the signature');
  assert.equal(await check('not.a.token'), null);
  assert.equal(await verifyGoogleToken(good, { clientId: '', keys }), null);
});

test('display names are short and safe', () => {
  assert.equal(displayName('  Sage <b>Smith</b> the Third  '), 'Sage bSmith/b');
  assert.equal(displayName(''), 'Player');
  assert.equal(displayName(undefined), 'Player');
});

const memory = () => {
  const db = new DatabaseSync(':memory:');
  return { exec: (sql, ...params) => db.prepare(sql).all(...params) };
};

test('stats: sessions, ranked games counted once, singles and pairs leaderboards', () => {
  const stats = createStats(memory());
  const [a, b, c, d] = ['g:a', 'g:b', 'g:c', 'g:d'].map((id, index) => stats.login(`hash${index}`, { id, name: `P${index}` }, 1000));
  assert.deepEqual(stats.whoami('hash0', 2000), { id: 'g:a', name: 'P0', admin: false });
  assert.equal(stats.whoami('nope', 2000), null);
  stats.logout('hash0');
  assert.equal(stats.whoami('hash0', 2000), null);

  const seats = [{ account: a.id }, { account: c.id }, { account: b.id }, { account: d.id }]; // a+b partners, c+d partners
  assert.equal(stats.record({ id: 'room:1', winner: 0, humans: 4, seats }, 5000), true);
  assert.equal(stats.record({ id: 'room:1', winner: 0, humans: 4, seats }, 5000), false, 'the same game is never counted twice');
  assert.equal(stats.record({ id: 'room:2', winner: 0, humans: 1, lv: 2, seats: [{ account: a.id }, null, null, null] }, 5000), true, 'one human with three bots goes to the bot league');
  assert.equal(stats.record({ id: 'room:2b', winner: 0, humans: 0, seats: [null, null, null, null] }, 5000), false, 'a game of only bots counts for nobody');
  stats.record({ id: 'room:3', winner: 1, humans: 4, seats }, 6000);

  const board = stats.leaderboard(10, a.id);
  assert.equal(board.singles.length, 4, 'the bot-league game did not touch the player board');
  assert.ok(board.singles.every(row => row.games === 2 && row.wins === 1));
  assert.equal(board.singles.find(row => row.mine).name, 'P0');
  assert.equal(board.pairs.length, 2);
  assert.ok(board.pairs.every(row => row.games === 2 && row.wins === 1 && row.names.length === 2));
  assert.ok(board.pairs.find(row => row.names.includes('P0')).mine);
  assert.ok(!('id' in board.singles[0]) && !('a' in board.pairs[0]), 'account ids are never sent to players');
});

function fakeEnv() {
  const db = new DatabaseSync(':memory:');
  const stats = new Stats({ storage: { sql: { exec: (sql, ...params) => ({ toArray: () => db.prepare(sql).all(...params) }) } } });
  return { GOOGLE_CLIENT_ID: CLIENT, STATS: { idFromName: name => name, get: () => ({ fetch: request => stats.fetch(request) }) } };
}
const base = 'https://partners.example';
const post = (path, body, headers = {}) => new Request(`${base}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers } });

test('sign in, see who you are, sign out', async () => {
  const env = fakeEnv();
  const verify = async token => (token === 'good' ? { id: 'g:7', name: 'Sage' } : null);
  const handle = (request) => handleAuth(request, env, new URL(request.url), { verify });

  const anon = await (await handle(new Request(`${base}/api/me`))).json();
  assert.deepEqual(anon, { googleClientId: CLIENT, signInRequired: true, user: null, save: null, notice: '' });

  assert.equal((await handle(post('/api/auth/google', { credential: 'bad' }))).status, 401);
  assert.equal((await handle(post('/api/auth/google', { credential: 'good' }, { 'sec-fetch-site': 'cross-site' }))).status, 403);

  const ok = await handle(post('/api/auth/google', { credential: 'good' }));
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /partners_session=[a-f0-9]{64}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure/);
  const session = cookie.split(';')[0];

  const me = await (await handle(new Request(`${base}/api/me`, { headers: { cookie: session } }))).json();
  assert.deepEqual(me.user, { name: 'Sage', admin: false });

  const out = await handle(post('/api/auth/logout', {}, { cookie: session }));
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  const after = await (await handle(new Request(`${base}/api/me`, { headers: { cookie: session } }))).json();
  assert.equal(after.user, null);
});

test('sign-in is off until a Google client id is set', async () => {
  const env = { ...fakeEnv(), GOOGLE_CLIENT_ID: '' };
  const handle = request => handleAuth(request, env, new URL(request.url));
  assert.equal((await (await handle(new Request(`${base}/api/me`))).json()).googleClientId, '');
  assert.equal((await handle(post('/api/auth/google', { credential: 'x' }))).status, 503);
  assert.equal(await handle(new Request(`${base}/api/rooms`)), null, 'other paths are left alone');
});

test('sitting down records the signed-in account on the seat, and a forged account from the client is ignored', async () => {
  const { createRoomApi } = await import('../game/room-api.js');
  const records = new Map();
  const store = {
    get: async code => records.get(code),
    create: async (code, state) => { const row = { code, state, version: 0 }; records.set(code, row); return row; },
    update: async (code, version, state) => { const row = { code, version: version + 1, state }; records.set(code, row); return row; },
  };
  const api = createRoomApi(store, { accounts: async request => (request.headers.get('cookie')?.includes('partners_session=') ? { id: 'g:9', name: 'Sage' } : null) });
  const root = 'https://partners.example/api/rooms';
  const send = (url, action, cookie) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://partners.example', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(action) });

  const created = await api(send(root, { type: 'create', version: 0 }));
  const guest = created.headers.get('set-cookie').split(';')[0];
  const { code } = await created.json();
  const url = `${root}/${code}`;

  await api(send(url, { type: 'sit', seat: 0, name: 'Sage', version: 0, account: { id: 'g:FORGED', name: 'Mallory' } }, guest));
  assert.equal(records.get(code).state.seats[0].account, undefined, 'guests get no account, whatever they send');

  await api(send(url, { type: 'sit', seat: 1, name: 'Sage', version: 1 }, `${guest}; partners_session=${'a'.repeat(64)}`));
  assert.deepEqual(records.get(code).state.seats[1].account, { id: 'g:9', name: 'Sage' });
  const view = await (await api(new Request(url, { headers: { cookie: guest } }))).json();
  assert.equal(JSON.stringify(view).includes('g:9'), false, 'account ids never reach other players');
});

test('rate limiter: a window allows a fixed number of calls, then opens again', () => {
  const stats = createStats(memory());
  const results = Array.from({ length: 5 }, () => stats.hit('k', 3, 60000, 1000));
  assert.deepEqual(results, [true, true, true, false, false]);
  assert.equal(stats.hit('other', 3, 60000, 1000), true, 'other callers are not affected');
  assert.equal(stats.hit('k', 3, 60000, 62000), true, 'a new window starts after the old one ends');
});

test('too many sign-in attempts from one address are refused', async () => {
  const env = fakeEnv();
  const handle = request => handleAuth(request, env, new URL(request.url), { verify: async () => null });
  const from = { 'cf-connecting-ip': '203.0.113.9' };
  const codes = [];
  for (let attempt = 0; attempt < 12; attempt++) codes.push((await handle(post('/api/auth/google', { credential: 'x' }, from))).status);
  assert.deepEqual(codes, [...Array(10).fill(401), 429, 429]);
  assert.equal((await handle(post('/api/auth/google', { credential: 'x' }, { 'cf-connecting-ip': '203.0.113.10' }))).status, 401, 'a different address is not blocked');
  assert.equal((await handle(post('/api/auth/google', { credential: 'x' }, from))).headers.get('retry-after'), '60');
});

test('rename: needs a sign-in, a sensible name, and is limited', async () => {
  const env = fakeEnv();
  const handle = request => handleAuth(request, env, new URL(request.url), { verify: async () => ({ id: 'g:7', name: 'Sage' }) });
  assert.equal((await handle(post('/api/auth/rename', { name: 'Ace' }))).status, 401);
  const session = (await handle(post('/api/auth/google', { credential: 'ok' }))).headers.get('set-cookie').split(';')[0];
  assert.equal((await handle(post('/api/auth/rename', { name: ' x ' }, { cookie: session }))).status, 400);
  assert.equal((await handle(post('/api/auth/rename', { name: '<<>>' }, { cookie: session }))).status, 400);
  const renamed = await handle(post('/api/auth/rename', { name: '  Ace   of   Spades and more ' }, { cookie: session }));
  assert.deepEqual((await renamed.json()).user, { name: 'Ace of Spades' });
  const me = await (await handle(new Request(`${base}/api/me`, { headers: { cookie: session } }))).json();
  assert.equal(me.user.name, 'Ace of Spades');
  let last;
  for (let attempt = 0; attempt < 7; attempt++) last = (await handle(post('/api/auth/rename', { name: `Name${attempt}` }, { cookie: session }))).status;
  assert.equal(last, 429);
});

test('bot league: one human with three bots is ranked per bot level', () => {
  const stats = createStats(memory());
  const me = stats.login('h1', { id: 'g:1', name: 'Sage' }, 1000);
  const other = stats.login('h2', { id: 'g:2', name: 'Ace' }, 1000);
  const solo = (id, winner, lv, seat = 0) => ({ id, winner, lv, humans: 1, seats: [0, 1, 2, 3].map(index => (index === seat ? { account: me.id } : null)) });
  stats.record(solo('r:1', 0, 2), 2000);
  stats.record(solo('r:2', 1, 2), 2000);
  stats.record(solo('r:3', 0, 0), 2000);
  stats.record({ ...solo('r:4', 1, 2, 1), seats: [null, { account: other.id }, null, null] }, 2000);
  const { bots, singles } = stats.leaderboard(10, me.id);
  assert.deepEqual(Object.keys(bots).sort(), ['0', '2']);
  assert.deepEqual(bots[2].map(row => [row.name, row.wins, row.games]), [['Ace', 1, 1], ['Sage', 1, 2]]);
  assert.ok(bots[2].find(row => row.name === 'Sage').mine);
  assert.deepEqual(singles, [], 'bot games never reach the player board');
});

test('saved game: one per account, replaced by the next save, gone after 24 hours', () => {
  const stats = createStats(memory());
  const payload = (win, moves) => ({ v: 1, win, over: true, lv: 1, seat: 0, names: ['A', 'B', 'C', 'D'], bots: [false, true, true, true], rec: Array.from({ length: moves }, (_, index) => ({ s: index % 4, c: '5', a: [[0], [0], [0], [0]] })) });
  assert.equal(stats.save('g:1', payload(0, 3), 1000), true);
  assert.equal(stats.save('g:1', payload(1, 5), 2000), true);
  assert.equal(stats.save('g:2', payload(0, 2), 2000), true);
  assert.equal(stats.loadSave('g:1', 3000).rec.length, 5, 'the newer save replaced the older one');
  assert.equal(stats.loadSave('g:2', 3000).rec.length, 2, 'other players keep theirs');
  const info = stats.saveInfo('g:1', 3000);
  assert.deepEqual([info.moves, info.win, info.names[0], info.expires], [5, 1, 'A', 2000 + 24 * 60 * 60 * 1000]);
  assert.equal(stats.loadSave('g:1', 2000 + 24 * 60 * 60 * 1000 + 1), null);
  assert.equal(stats.saveInfo('g:1', 2000 + 24 * 60 * 60 * 1000 + 1), null);
  assert.equal(stats.save('g:3', { ...payload(0, 1), rec: ['x'.repeat(950000)] }, 1000), false, 'a save that is too big is refused');
});

test('every move is recorded for replay, kept out of what other players download, and saving needs a seat and a sign-in', async () => {
  const { createRoom, dropHand, roomView, savePayload } = await import('../game/room.js');
  const room = createRoom('owner');
  room.seats[0] = { guest: 'me', name: 'Sage' };
  room.seats[1] = { guest: null, name: 'Bot Green' };
  room.game.phase = 'play';
  room.game.hands = [['5', '6'], ['2'], ['3'], ['9']];
  dropHand(room.game, 0);
  dropHand(room.game, 1);
  assert.equal(room.game.rec.length, 2);
  assert.deepEqual(room.game.rec[0].cs, ['5', '6']);
  assert.equal('rec' in roomView({ code: 'X', version: 1, state: room }, 'me').game, false);
  const saved = savePayload(room, 0, 99);
  assert.deepEqual([saved.names[0], saved.bots[0], saved.bots[1], saved.rec.length, saved.seat], ['Sage', false, true, 2, 0]);

  const { createRoomApi } = await import('../game/room-api.js');
  const records = new Map();
  const store = {
    get: async code => records.get(code),
    create: async (code, state) => { const row = { code, state, version: 0 }; records.set(code, row); return row; },
    update: async (code, version, state) => { const row = { code, version: version + 1, state }; records.set(code, row); return row; },
  };
  const stored = [];
  const api = createRoomApi(store, {
    accounts: async request => (request.headers.get('cookie')?.includes('partners_session=') ? { id: 'g:9', name: 'Sage' } : null),
    saveGame: async (account, payload) => { stored.push([account.id, payload]); return { ok: true }; },
  });
  const root = 'https://partners.example/api/rooms';
  const send = (url, action, cookie) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://partners.example', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(action) });
  const created = await api(send(root, { type: 'create', version: 0 }));
  const guest = created.headers.get('set-cookie').split(';')[0];
  const { code } = await created.json();
  const url = `${root}/${code}`;
  const login = `${guest}; partners_session=${'b'.repeat(64)}`;
  const attempt = cookie => api(send(url, { type: 'save', version: 0 }, cookie));

  assert.equal((await attempt(guest)).status, 401, 'guests cannot save');
  assert.equal((await attempt(login)).status, 403, 'you must have a seat');
  await api(send(url, { type: 'sit', seat: 0, name: 'Sage', version: 0 }, login));
  assert.equal((await attempt(login)).status, 409, 'nothing to save before the first move');
  records.get(code).state.game.rec = [{ s: 0, c: '5', a: [[0, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]], l: 'Yellow played' }];
  const ok = await attempt(login);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).saved, true);
  assert.equal(stored[0][0], 'g:9');
  assert.equal(stored[0][1].rec.length, 1);
});

// ---- admin ----
const adminEnv = () => ({ ...fakeEnv(), ADMIN_EMAILS: 'Dev@Example.com, other@example.com' });
async function everything(env) {
  const identities = { dev: { id: 'g:1', name: 'Dev', email: 'dev@example.com' }, fan: { id: 'g:2', name: 'Fan' }, fake: { id: 'g:3', name: 'Fake', email: 'someone@example.com' } };
  const { default: worker } = await import('../src/worker.js');
  const call = (request) => worker.fetch(request, env);
  const login = async who => {
    const response = await handleAuth(post('/api/auth/google', { credential: who }), env, new URL(`${base}/api/auth/google`), { verify: async token => identities[token] ?? null });
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], body: await response.json() };
  };
  return { call, login };
}
const get = (path, cookie) => new Request(`${base}${path}`, { headers: cookie ? { cookie } : {} });

test('admins are recognised only by a verified email in ADMIN_EMAILS, and the admin API is closed to everyone else', async () => {
  const env = adminEnv();
  const { call, login } = await everything(env);
  const dev = await login('dev');
  const fan = await login('fan');
  const fake = await login('fake');
  assert.equal((await call(get('/api/me', dev.cookie)).then(r => r.json())).user.admin, true);
  assert.equal((await call(get('/api/me', fan.cookie)).then(r => r.json())).user.admin, false);
  assert.equal((await call(get('/api/me', fake.cookie)).then(r => r.json())).user.admin, false, 'a different email is not an admin');
  assert.equal((await call(get('/api/admin/overview'))).status, 401);
  assert.equal((await call(get('/api/admin/overview', fan.cookie))).status, 403);
  const overview = await (await call(get('/api/admin/overview', dev.cookie))).json();
  assert.equal(overview.accounts, 3);
  assert.equal(overview.admins, 1);
  assert.equal((await call(post('/api/admin/manage', { id: 'g:2', action: 'ban' }, { cookie: fan.cookie }))).status, 403, 'players cannot use admin actions');
  assert.equal((await call(post('/api/admin/manage', { id: 'g:2', action: 'ban' }, { cookie: dev.cookie, 'sec-fetch-site': 'cross-site' }))).status, 403, 'and not from another website');
});

test('admin can search, suspend, rename, reset, sign out and delete accounts, and every step is logged', async () => {
  const env = adminEnv();
  const { call, login } = await everything(env);
  const dev = await login('dev');
  const fan = await login('fan');
  const act = (id, action, extra = {}) => call(post('/api/admin/manage', { id, action, ...extra }, { cookie: dev.cookie })).then(async r => ({ status: r.status, body: await r.json() }));

  const found = await (await call(get('/api/admin/users?q=fa', dev.cookie))).json();
  assert.deepEqual(found.users.map(user => user.name), ['Fan']);
  assert.equal(found.total, 1);

  assert.equal((await act('g:1', 'ban')).status, 400, 'an admin cannot lock themselves out');
  assert.equal((await act('g:nope', 'ban')).status, 400);
  assert.equal((await act('g:2', 'rename', { name: 'Ace' })).status, 200);
  assert.equal((await call(get('/api/me', fan.cookie)).then(r => r.json())).user.name, 'Ace');
  assert.equal((await login('fan')).body.user.name, 'Ace', 'signing in again does not undo the new name');

  assert.equal((await act('g:2', 'ban')).status, 200);
  assert.equal((await call(get('/api/me', fan.cookie)).then(r => r.json())).user, null, 'a suspended account is signed out at once');
  const again = await login('fan');
  assert.equal(again.status, 403);
  assert.match(again.body.error, /suspended/);
  assert.equal((await act('g:2', 'unban')).status, 200);
  assert.equal((await login('fan')).status, 200);

  const events = (await (await call(get('/api/admin/events?limit=50', dev.cookie))).json()).events;
  const kinds = events.map(event => event.kind);
  for (const kind of ['register', 'login', 'admin rename', 'admin ban', 'blocked', 'admin unban']) assert.ok(kinds.includes(kind), kind);
  assert.equal((await (await call(get(`/api/admin/events?account=${encodeURIComponent('g:2')}`, dev.cookie))).json()).events.every(event => event.account === 'g:2'), true);

  assert.equal((await act('g:2', 'delete')).status, 200);
  assert.equal((await (await call(get('/api/admin/users', dev.cookie))).json()).total, 1);
});

test('csv export is safe to open in a spreadsheet, and the announcement and maintenance switch work', async () => {
  const env = adminEnv();
  const { call, login } = await everything(env);
  const dev = await login('dev');
  const csv = await (await call(get('/api/admin/users.csv', dev.cookie))).text();
  assert.match(csv.split('\n')[0], /^id,name,created,last_seen,suspended,admin,games,wins,bot_games,bot_wins$/);
  assert.ok(csv.includes('"g:1","Dev"'));

  const set = body => call(post('/api/admin/settings', body, { cookie: dev.cookie }));
  assert.equal((await set({ announcement: 'Tournament on Friday!' })).status, 200);
  assert.equal((await call(get('/api/me')).then(r => r.json())).notice, 'Tournament on Friday!');

  env.ROOMS = { idFromName: name => name, get: () => ({ fetch: async () => new Response('from room') }) };
  const { forgetSettings } = await import('../src/stats-client.js');
  await set({ maintenance: true, maintenanceMessage: 'Back at 6pm' });
  forgetSettings();
  const blocked = await call(post('/api/rooms', {}, { cookie: dev.cookie }));
  assert.equal(blocked.status, 503);
  assert.equal((await blocked.json()).error, 'Back at 6pm');
  await set({ maintenance: false });
  forgetSettings();
  assert.equal((await call(post('/api/rooms', {}, { cookie: dev.cookie }))).status, 200);
  assert.equal((await call(post('/api/rooms', {}))).status, 401, 'signed-out visitors cannot start a game');
});

// ---- rooms and the card exchange ----
test('rooms: reported rooms are listed as active only while a game is in play, and closing one removes it', async () => {
  const stats = createStats(memory());
  const T = 10_000_000;
  const players = [{ n: 'Sage', b: false }, { n: 'Bot Green', b: true }, null, null];
  stats.roomReport({ code: 'AAAAAAAAAA', phase: 'play', deals: 3, lv: 2, players, watching: 1 }, T);
  stats.roomReport({ code: 'BBBBBBBBBB', phase: 'lobby', deals: 0, lv: 1, players: [], watching: 0 }, T);
  stats.roomReport({ code: 'CCCCCCCCCC', phase: 'over', deals: 9, lv: 1, players, watching: 0 }, T);
  stats.roomReport({ code: 'DDDDDDDDDD', phase: 'play', deals: 1, lv: 1, players, watching: 0 }, T - 20 * 60 * 1000);
  const all = stats.rooms({}, T + 1000);
  assert.deepEqual(all.counts, { active: 1, inactive: 3 });
  assert.deepEqual(all.rooms.find(room => room.code === 'AAAAAAAAAA').players[0], { n: 'Sage', b: false });
  assert.equal(all.rooms.find(room => room.code === 'DDDDDDDDDD').reason, 'game paused, nobody active', 'a game with no activity for 15 minutes is inactive');
  assert.deepEqual(stats.rooms({ filter: 'active' }, T + 1000).rooms.map(room => room.code), ['AAAAAAAAAA']);
  assert.equal(stats.rooms({ filter: 'inactive' }, T + 1000).rooms.length, 3);
  assert.equal(stats.overview(T + 1000).roomsActive, 1);
  stats.roomReport({ code: 'AAAAAAAAAA', phase: 'over', deals: 4, lv: 2, players, watching: 0 }, T + 5000);
  assert.equal(stats.rooms({}, T + 6000).counts.active, 0, 'a finished game is no longer active');
  stats.roomRemove('AAAAAAAAAA', 'g:1', T + 7000);
  assert.equal(stats.rooms({}, T + 8000).rooms.some(room => room.code === 'AAAAAAAAAA'), false);
});

test('admin API: list rooms and close one (the room object is told, players are sent home)', async () => {
  const env = adminEnv();
  const closed = [];
  env.ROOMS = { idFromName: name => name, get: name => ({ fetch: async request => { closed.push([name, new URL(request.url).pathname]); return Response.json({ closed: true }); } }) };
  const { call, login } = await everything(env);
  const dev = await login('dev');
  const fan = await login('fan');
  await env.STATS.get().fetch(new Request('https://stats.internal/room/report', { method: 'POST', body: JSON.stringify({ code: '23456789AB', phase: 'play', deals: 2, lv: 1, players: [{ n: 'Fan', b: false }], watching: 2 }) }));
  const listed = await (await call(get('/api/admin/rooms', dev.cookie))).json();
  assert.equal(listed.rooms[0].code, '23456789AB');
  assert.equal(listed.rooms[0].active, true);
  assert.equal((await call(get('/api/admin/rooms', fan.cookie))).status, 403);
  assert.equal((await call(post('/api/admin/rooms/close', { code: '23456789AB' }, { cookie: fan.cookie }))).status, 403, 'players cannot close rooms');
  assert.equal((await call(post('/api/admin/rooms/close', { code: 'nope' }, { cookie: dev.cookie }))).status, 400);
  assert.equal((await call(post('/api/admin/rooms/close', { code: '23456789AB' }, { cookie: dev.cookie }))).status, 200);
  assert.deepEqual(closed, [['23456789AB', '/__admin/close']]);
  assert.equal((await (await call(get('/api/admin/rooms', dev.cookie))).json()).rooms.length, 0);
  const events = (await (await call(get('/api/admin/events', dev.cookie))).json()).events;
  assert.ok(events.some(event => event.kind === 'admin close room' && event.detail.includes('23456789AB')));
});

test('the card exchange is recorded for replays, and the current deal stays secret in a game that is still going', async () => {
  const { createRoom, savePayload, settle } = await import('../game/room.js');
  const room = createRoom('owner');
  room.seats = [0, 1, 2, 3].map(index => ({ guest: index ? null : 'me', name: `P${index}` }));
  room.game.phase = 'swap';
  room.game.deals = 1;
  room.game.hands = [['5', '6', '7', '8'], ['9', 'K', 'Q', 'J'], ['A', '2', '3', '4'], ['10', '5', '6', '7']];
  room.swaps = [0, 1, 2, 3];
  settle(room, 1000); // everyone has handed a card to their partner (nobody can move yet, so the hands are dropped too)
  const [exchange] = room.game.rec;
  assert.equal(exchange.x, 1);
  assert.equal(exchange.d, 1);
  assert.deepEqual(exchange.g, [[0, 2, '5'], [1, 3, 'K'], [2, 0, '3'], [3, 1, '7']]);
  const total = room.game.rec.length;
  assert.ok(total > 1);
  room.game.deals = 1;
  room.game.phase = 'play';
  assert.equal(savePayload(room, 0, 1).rec.length, total - 1, 'a save made mid-game hides the current deal\'s exchange');
  room.game.deals = 2;
  assert.equal(savePayload(room, 0, 1).rec.length, total, 'an earlier deal\'s exchange is shown');
  room.game.deals = 1;
  room.game.phase = 'over';
  assert.equal(savePayload(room, 0, 1).rec.length, total, 'a finished game shows everything');
});
