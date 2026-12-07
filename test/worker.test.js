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
