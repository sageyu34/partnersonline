import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

function fakeEnv() {
  const calls = [];
  return {
    calls,
    ROOMS: {
      idFromName: name => ({ name }),
      get: id => ({ fetch: async request => { calls.push({ name: id.name, request }); return new Response('from room'); } }),
    },
    ASSETS: { fetch: async request => new Response(`asset ${new URL(request.url).pathname}`) },
  };
}
const base = 'https://partners.example';

test('creating a room picks a valid code and sends it to that code\'s own room object', async () => {
  const env = fakeEnv();
  const response = await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}', headers: { 'x-new-room-code': 'FORGED', 'content-type': 'application/json' } }), env);
  assert.equal(await response.text(), 'from room');
  const { name, request } = env.calls[0];
  assert.match(name, /^[2-9A-HJ-NP-Z]{10}$/);
  assert.equal(request.headers.get('x-new-room-code'), name, 'the Worker, not the caller, chooses the code');
  const again = await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}' }), env);
  assert.notEqual(env.calls[1].name, name);
  await again.text();
});

test('room requests go to the right room; bad codes never reach a room object', async () => {
  const env = fakeEnv();
  await worker.fetch(new Request(`${base}/api/rooms/23456789AB`, { headers: { 'x-new-room-code': 'FORGED' } }), env);
  assert.equal(env.calls[0].name, '23456789AB');
  assert.equal(env.calls[0].request.headers.has('x-new-room-code'), false);
  await worker.fetch(new Request(`${base}/api/rooms/23456789AB/ws`, { headers: { upgrade: 'websocket' } }), env);
  await worker.fetch(new Request(`${base}/api/rooms/23456789AB/voice`), env);
  assert.equal(env.calls.length, 3);
  for (const path of ['/api/rooms/SHARED', '/api/rooms/short', '/api/rooms/23456789AI', '/api/rooms/23456789AB/other']) {
    const response = await worker.fetch(new Request(`${base}${path}`), env);
    assert.equal(response.status, 404, path);
  }
  assert.equal(env.calls.length, 3, 'nothing else reached a room object');
  assert.equal((await worker.fetch(new Request(`${base}/api/rooms`), env)).status, 405);
});

test('the install link and update manifest are served from the site\'s files; everything else is a static file', async () => {
  const env = fakeEnv();
  assert.equal((await worker.fetch(new Request(`${base}/api/app/latest`), env)).status, 404, 'no release published in the fake assets');
  assert.equal(await (await worker.fetch(new Request(`${base}/`), env)).text(), 'asset /');
  assert.equal((await worker.fetch(new Request(`${base}/api/nothing`), env)).status, 404);
});

test('an Android browser gets the app page, unless it opted into the web game with ?web=1', async () => {
  const env = fakeEnv();
  env.ASSETS.fetch = async request => new Response(`asset ${new URL(request.url).pathname}`);
  const phone = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120', accept: 'text/html' };
  const gated = await worker.fetch(new Request(`${base}/`, { headers: phone }), env);
  assert.match(await gated.text(), /Partners for Android/);
  const optIn = await worker.fetch(new Request(`${base}/?web=1&room=ABC`, { headers: phone, redirect: 'manual' }), env);
  assert.equal(optIn.status, 302);
  assert.equal(optIn.headers.get('location'), '/?room=ABC');
  assert.match(optIn.headers.get('set-cookie'), /partners_web=1/);
  const passed = await worker.fetch(new Request(`${base}/`, { headers: { ...phone, cookie: 'partners_web=1' } }), env);
  assert.equal(await passed.text(), 'asset /');
  const off = await worker.fetch(new Request(`${base}/?web=0`, { headers: phone }), env);
  assert.match(off.headers.get('set-cookie'), /Max-Age=0/);
});

// ---- sign-in is required, and out-of-date apps are locked out ----
function gatedEnv({ account = null, release = null } = {}) {
  const env = fakeEnv();
  env.GOOGLE_CLIENT_ID = 'client.apps.googleusercontent.com';
  env.STATS = {
    idFromName: name => ({ name }),
    get: () => ({ fetch: async request => Response.json(new URL(request.url).pathname === '/whoami' ? account : null) }),
  };
  env.ASSETS.fetch = async request => (new URL(request.url).pathname === '/app/latest.json' && release
    ? Response.json(release)
    : new Response(`asset ${new URL(request.url).pathname}`, { status: new URL(request.url).pathname === '/app/latest.json' ? 404 : 200 }));
  return env;
}
const signedInCookie = (n = 1) => ({ cookie: `partners_session=${String(n).repeat(64)}` });

test('with sign-in set up, nobody can create, join, watch or talk in a room without being signed in', async () => {
  const env = gatedEnv();
  for (const [method, path] of [['POST', '/api/rooms'], ['GET', '/api/rooms/23456789AB'], ['POST', '/api/rooms/23456789AB'], ['GET', '/api/rooms/23456789AB/ws'], ['POST', '/api/rooms/23456789AB/voice']]) {
    const response = await worker.fetch(new Request(`${base}${path}`, { method, body: method === 'POST' ? '{}' : undefined, headers: signedInCookie() }), env);
    assert.equal(response.status, 401, path);
    assert.equal((await response.json()).signinRequired, true);
  }
  assert.equal(env.calls.length, 0, 'no room object was reached');
  assert.equal((await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}' }), env)).status, 401, 'no cookie at all');
});

test('a signed-in player reaches the rooms; a signed-in login that Stats no longer knows (suspended, signed out) does not', async () => {
  const env = gatedEnv({ account: { id: 'g:1', name: 'Sage', admin: false } });
  const ok = await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}', headers: signedInCookie(2) }), env);
  assert.equal(await ok.text(), 'from room');
  const gone = gatedEnv({ account: null });
  assert.equal((await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}', headers: signedInCookie(3) }), gone)).status, 401);
});

test('the leaderboard needs a sign-in too', async () => {
  const response = await worker.fetch(new Request(`${base}/api/leaderboard`), gatedEnv());
  assert.equal(response.status, 401);
});

test('without a Google client id nothing is locked (nobody could sign in), and REQUIRE_SIGNIN=off opens it', async () => {
  const open = fakeEnv();
  assert.equal(await (await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}' }), open)).text(), 'from room');
  const off = gatedEnv();
  off.REQUIRE_SIGNIN = 'off';
  assert.equal(await (await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}' }), off)).text(), 'from room');
});

test('a mandatory release locks out every older app build, but not the update and download paths', async () => {
  const { forgetRelease } = await import('../src/access.js');
  forgetRelease();
  const env = gatedEnv({ account: { id: 'g:1', name: 'Sage' }, release: { versionCode: 5, versionName: '2.0', mandatory: true, sha256: 'a'.repeat(64), size: 1 } });
  const agent = build => ({ 'user-agent': `Mozilla/5.0 (Linux; Android 14) PartnersApp/1.0${build === null ? '' : ` PartnersBuild/${build}`}`, ...signedInCookie() });
  for (const build of [null, 4]) {
    const page = await worker.fetch(new Request(`${base}/`, { headers: { ...agent(build), accept: 'text/html' } }), env);
    assert.equal(page.status, 426, `page, build ${build}`);
    assert.match(await page.text(), /Update Partners/);
    const api = await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}', headers: agent(build) }), env);
    assert.equal(api.status, 426, `api, build ${build}`);
    assert.equal((await api.json()).updateRequired, true);
  }
  assert.equal((await worker.fetch(new Request(`${base}/api/app/latest`, { headers: agent(null) }), env)).status, 200, 'the updater can still read the manifest');
  const current = await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}', headers: agent(5) }), env);
  assert.equal(await current.text(), 'from room');
  forgetRelease();
});

test('an optional (not mandatory) release does not lock anyone out', async () => {
  const { forgetRelease } = await import('../src/access.js');
  forgetRelease();
  const env = gatedEnv({ account: { id: 'g:1', name: 'Sage' }, release: { versionCode: 5, versionName: '2.0', mandatory: false, sha256: 'a'.repeat(64), size: 1 } });
  const response = await worker.fetch(new Request(`${base}/api/rooms`, { method: 'POST', body: '{}', headers: { 'user-agent': 'PartnersApp/1.0 Android', ...signedInCookie(4) } }), env);
  assert.equal(await response.text(), 'from room');
  forgetRelease();
});
