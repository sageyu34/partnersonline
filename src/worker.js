import { createAppApi } from '../game/app-api.js';
import { ROOM_ALPHABET_CHARS, ROOM_CODE } from '../game/room-api.js';

import { handleAuth } from './auth-routes.js';
import { handleAdmin } from './admin-routes.js';
import { limited, publicSettings } from './stats-client.js';
import { appBuild, requiredBuild, signedInAccount, signInNeeded, signInRequired, updatePage, updateRequired } from './access.js';

export { Room } from './room-do.js';
export { Stats } from './stats-do.js';

const ROOM_PATH = /^\/api\/rooms(?:\/([^/]+))?(?:\/(voice|ws))?\/?$/;
const notFound = () => Response.json({ error: 'Not found.' }, { status: 404, headers: { 'cache-control': 'no-store' } });

function newRoomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), byte => ROOM_ALPHABET_CHARS[byte % ROOM_ALPHABET_CHARS.length]).join('');
}

// Android browsers get the app instead of the web game: the page starts the download straight away. The installed app
// (its user agent has "PartnersApp") and every other device (iPhone, Windows, Mac...) play the site normally.
// If no app has been published yet the site just works for everyone. Set the ANDROID_GATE variable to "off" to switch this off.
const gatePage = () => new Response(
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Partners for Android</title>'
  + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#06245c;color:#fff;font:18px system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box">'
  + '<div style="max-width:420px"><h1 style="font-size:28px">Partners for Android</h1>'
  + '<p id="msg" style="opacity:.9">Your download is starting. When it finishes, tap it and choose <b>Install</b>. If Android asks, allow your browser to install apps.</p>'
  + '<p><a id="open" href="#" style="display:inline-block;background:#fff;color:#06245c;font-weight:700;text-decoration:none;padding:14px 26px;border-radius:12px;margin:4px">Open Partners</a>'
  + '<a id="get" href="/install" style="display:inline-block;background:transparent;color:#fff;border:2px solid #fff;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:12px;margin:4px">Download app</a></p>'
  + '<p style="opacity:.7;font-size:15px">Already installed? Tap <b>Open Partners</b>. Otherwise install it, then open <b>Partners</b> from your apps.</p></div>'
  + '<script>(function(){'
  // Opening the installed app: an Android "intent" link aimed at the app itself. If the app is not installed, Chrome goes to /install instead.
  + 'var open="intent://"+location.host+"/#Intent;scheme=https;package=online.partners.app;S.browser_fallback_url="+encodeURIComponent(location.origin+"/install")+";end";'
  + 'document.getElementById("open").href=open;'
  + 'var key="partnersAppRequested",seen=false;try{seen=localStorage.getItem(key)==="1"}catch(e){}'
  + 'function mark(){try{localStorage.setItem(key,"1")}catch(e){}}'
  + 'document.getElementById("get").addEventListener("click",mark);document.getElementById("open").addEventListener("click",mark);'
  + 'if(seen){'
  // This phone already got the app: try to open it, and do not download again unless asked.
  + 'document.getElementById("msg").innerHTML="Opening Partners… If nothing happens, tap <b>Open Partners</b>.";'
  + 'setTimeout(function(){location.href=open},300);'
  + '}else{'
  // First visit on this phone: start the download straight away.
  + 'setTimeout(function(){mark();location.href="/install"},400);'
  + '}})();</script>',
  { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } },
);

// Developer bypass: open the site once with ?web=1 on an Android browser and it remembers (a cookie) that this browser may
// play the web game. ?web=0 turns it back off.
const WEB_COOKIE = 'partners_web=1';
const hasWebPass = request => (request.headers.get('cookie') ?? '').split(/;\s*/).includes(WEB_COOKIE);

async function wantsAndroidApp(request, env, url) {
  if (env.ANDROID_GATE === 'off' || !['GET', 'HEAD'].includes(request.method)) return false;
  if (hasWebPass(request)) return false;
  if (url.pathname === '/install' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/dl/')) return false;
  const agent = request.headers.get('user-agent') ?? '';
  if (!/Android/i.test(agent) || /PartnersApp\//.test(agent)) return false;
  const page = request.headers.get('sec-fetch-dest') === 'document' || (request.headers.get('accept') ?? '').includes('text/html');
  if (!page) return false;
  try {
    const release = await env.ASSETS.fetch(new Request(new URL('/app/latest.json', url)));
    return release.ok;
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const web = url.searchParams.get('web');
    if ((web === '1' || web === '0') && request.method === 'GET') {
      // remember (or forget) the bypass, then reload the same address without ?web
      url.searchParams.delete('web');
      return new Response(null, { status: 302, headers: {
        location: url.pathname + url.search,
        'set-cookie': `${WEB_COOKIE}; Path=/; Max-Age=${web === '1' ? 31536000 : 0}; Secure; SameSite=Lax`,
        'cache-control': 'no-store',
      } });
    }
    if (await wantsAndroidApp(request, env, url)) return gatePage();
    // An out-of-date Android app is locked out (it can still reach the update manifest, the download and the installer).
    const build = appBuild(request);
    if (build !== null && url.pathname !== '/install' && url.pathname !== '/api/app/latest' && !url.pathname.startsWith('/dl/') && build < await requiredBuild(env, url)) {
      const page = request.headers.get('sec-fetch-dest') === 'document' || (request.headers.get('accept') ?? '').includes('text/html');
      return page && !url.pathname.startsWith('/api/') ? updatePage() : updateRequired();
    }
    if (url.pathname === '/install' || url.pathname === '/api/app/latest') {
      return createAppApi(path => env.ASSETS.fetch(new Request(new URL(path, url))))(request);
    }
    // The app build and its manifest are only ever served through /install and /api/app/latest, never by file path.
    if (url.pathname === '/app' || url.pathname.startsWith('/app/')) return notFound();
    const admin = await handleAdmin(request, env, url);
    if (admin) return admin;
    const auth = await handleAuth(request, env, url);
    if (auth) return auth;
    const match = url.pathname.match(ROOM_PATH);
    if (!match) return url.pathname.startsWith('/api/') ? notFound() : env.ASSETS.fetch(request);

    const [, code, sub] = match;
    // No games before sign-in: creating, joining, watching, the live connection and voice all need a signed-in account.
    if (signInRequired(env) && !(await signedInAccount(env, request))) return signInNeeded();
    let target = code;
    let forwarded = request;
    if (!code) {
      if (sub || request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } });
      const settings = await publicSettings(env);
      if (settings.maintenance) return Response.json({ error: settings.maintenanceMessage || 'Partners is paused for maintenance. Try again soon.' }, { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '300' } });
      if (await limited(env, request, 'room', 20, 600)) return Response.json({ error: 'You are creating rooms too fast. Wait a few minutes.' }, { status: 429, headers: { 'cache-control': 'no-store', 'retry-after': '60' } });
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
