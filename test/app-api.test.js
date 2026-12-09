import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAppApi } from '../game/app-api.js';

const origin = 'https://partners.example';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126';
const apkBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from('z'.repeat(4000))]);
const release = { versionCode: 7, versionName: '1.2.0', releaseNotes: ['Voice chat'], mandatory: false, sha256: 'abc', size: apkBytes.length };

/** A stand-in for the site's static files. */
const files = (entries = {}) => async path => {
  const entry = entries[path];
  return entry ? new Response(entry, { headers: { 'content-length': String(entry.length) } }) : new Response('missing', { status: 404 });
};
const published = () => createAppApi(files({ '/app/latest.json': JSON.stringify(release), '/app/Partners.apk': apkBytes }));
const get = (path, headers = {}, method = 'GET') => new Request(`${origin}${path}`, { method, headers });

test('nothing is offered until a build has been released', async () => {
  const api = createAppApi(files());
  assert.equal((await api(get('/install', { 'user-agent': ANDROID }))).status, 404);
  assert.equal((await api(get('/api/app/latest'))).status, 404);
});

test('tapping /install on Android downloads the app straight away', async () => {
  const response = await published()(get('/install', { 'user-agent': ANDROID }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.match(response.headers.get('content-disposition'), /^attachment; filename="Partners\.apk"$/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), apkBytes);
});

test('other browsers get a note instead of a download; the installed app can force it with ?app', async () => {
  const api = published();
  const desktop = await api(get('/install', { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/126' }));
  assert.equal(desktop.status, 200);
  assert.match(desktop.headers.get('content-type'), /text\/html/);
  assert.match(await desktop.text(), /Android phone/);
  const forced = await api(get('/install?app=1', { 'user-agent': 'PartnersApp' }));
  assert.equal(forced.headers.get('content-type'), 'application/vnd.android.package-archive');
});

test('HEAD returns the headers without the file', async () => {
  const response = await published()(get('/install', { 'user-agent': ANDROID }, 'HEAD'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-length'), String(apkBytes.length));
  assert.equal((await response.arrayBuffer()).byteLength, 0);
});

test('the update manifest tells the app what is newest and where to get it', async () => {
  const response = await published()(get('/api/app/latest'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    app: 'Partners', versionCode: 7, versionName: '1.2.0', releaseNotes: ['Voice chat'], mandatory: false, sha256: createHash('sha256').update(apkBytes).digest('hex'), size: apkBytes.length, apkUrl: `${origin}/install?app=1`,
  });
});

test('only reading is allowed', async () => {
  const response = await published()(new Request(`${origin}/api/app/latest`, { method: 'POST' }));
  assert.equal(response.status, 405);
});

test('the manifest reports the hash and size of the APK actually served, not a stale one in latest.json', async () => {
  const stale = { ...release, file: 'app-release.apk', sha256: 'f'.repeat(64), size: 1 };
  const api = createAppApi(files({ '/app/latest.json': JSON.stringify(stale), '/dl/app-release.apk': apkBytes, '/app/Partners.apk': Buffer.alloc(0) }));
  const body = await (await api(get('/api/app/latest'))).json();
  assert.equal(body.sha256, createHash('sha256').update(apkBytes).digest('hex'));
  assert.equal(body.size, apkBytes.length);
});
