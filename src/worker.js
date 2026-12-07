import { createAppApi } from '../game/app-api.js';
import { ROOM_ALPHABET_CHARS, ROOM_CODE } from '../game/room-api.js';

export { Room } from './room-do.js';

const ROOM_PATH = /^\/api\/rooms(?:\/([^/]+))?(?:\/(voice|ws))?\/?$/;
const notFound = () => Response.json({ error: 'Not found.' }, { status: 404, headers: { 'cache-control': 'no-store' } });

function newRoomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), byte => ROOM_ALPHABET_CHARS[byte % ROOM_ALPHABET_CHARS.length]).join('');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/install' || url.pathname === '/api/app/latest') {
      return createAppApi(path => env.ASSETS.fetch(new Request(new URL(path, url))))(request);
    }
    const match = url.pathname.match(ROOM_PATH);
    if (!match) return url.pathname.startsWith('/api/') ? notFound() : env.ASSETS.fetch(request);

    const [, code, sub] = match;
    let target = code;
    let forwarded = request;
    if (!code) {
      if (sub || request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } });
      target = newRoomCode(); // the new room's Durable Object is named after its code
      const headers = new Headers(request.headers);
      headers.set('x-new-room-code', target);
      forwarded = new Request(request, { headers });
    } else {
      if (!ROOM_CODE.test(code)) return Response.json({ error: 'Room not found.' }, { status: 404, headers: { 'cache-control': 'no-store' } });
      if (request.headers.has('x-new-room-code')) {
        const headers = new Headers(request.headers);
        headers.delete('x-new-room-code'); // only this Worker may choose a new room's code
        forwarded = new Request(request, { headers });
      }
    }
    return env.ROOMS.get(env.ROOMS.idFromName(target)).fetch(forwarded);
  },
};
