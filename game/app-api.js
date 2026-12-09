/**
 * The Android app's home on the site. The build is a normal static file that ships with the site (public/app/), so
 * publishing a new version is: copy it in with scripts/release-android.mjs, then `npm run deploy`.
 *
 *   GET  /install          starts the download of the latest app the moment it is tapped on an Android phone
 *   GET  /api/app/latest   the update manifest the installed app checks every time it opens
 *
 * `assets(path)` fetches a file from public/ (the Worker passes its static-assets binding).
 */
const noStore = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' };

const page = (title, text, status = 200) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
  + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#06245c;color:#fff;font:18px system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box">'
  + `<div><h1 style="font-size:26px">${title}</h1><p style="opacity:.85">${text}</p></div>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', ...noStore } },
);
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...noStore, ...extra } });

const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

export function createAppApi(assets) {
  /**
   * The SHA-256 and size of the APK that is really served, worked out here instead of trusted from latest.json, so a release
   * uploaded through GitHub without running the release script can never carry a stale hash (the app would silently reject it).
   */
  let measured = { file: '', at: 0, sha256: '', size: 0 };
  async function actualApk(release) {
    const file = typeof release.file === 'string' && /^[\w.-]{1,80}\.apk$/i.test(release.file) ? release.file : 'Partners.apk';
    if (measured.file === file && Date.now() - measured.at < 5 * 60 * 1000) return measured;
    for (const path of [`/dl/${file}`, '/app/Partners.apk']) {
      try {
        const response = await assets(path);
        if (!response.ok) continue;
        const bytes = await response.arrayBuffer();
        if (!bytes.byteLength) continue;
        measured = { file, at: Date.now(), sha256: hex(await crypto.subtle.digest('SHA-256', bytes)), size: bytes.byteLength };
        return measured;
      } catch {
        /* try the next place */
      }
    }
    return null;
  }

  async function manifest() {
    try {
      const response = await assets('/app/latest.json');
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  return async function handle(request) {
    const url = new URL(request.url);
    try {
      if (!['GET', 'HEAD'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405, { allow: 'GET, HEAD' });

      if (url.pathname === '/install') {
        const release = await manifest();
        if (!release) return page('Partners', 'The app is not available to install yet.', 404);
        const android = /Android/i.test(request.headers.get('user-agent') ?? '') || url.searchParams.has('app');
        if (!android) return page('Partners for Android', 'Open this link on your Android phone to install the app.');
        // Preferred: send the phone to the plain static file in public/dl/ (the site's own file server handles the transfer).
        const file = typeof release.file === 'string' && /^[\w.-]{1,80}\.apk$/i.test(release.file) ? release.file : 'Partners.apk';
        const direct = await assets(`/dl/${file}`);
        if (direct.ok) return new Response(null, { status: 302, headers: { location: `/dl/${encodeURIComponent(file)}`, ...noStore } });
        const apk = await assets('/app/Partners.apk');
        if (!apk.ok) return page('Partners', 'The app is not available to install yet.', 404);
        const headers = { 'content-type': 'application/vnd.android.package-archive', 'content-disposition': 'attachment; filename="Partners.apk"', ...noStore };
        // Read the file fully so Content-Length is exactly the bytes sent (a mismatch makes the phone's download fail).
        const bytes = await apk.arrayBuffer();
        headers['content-length'] = String(bytes.byteLength);
        return new Response(request.method === 'HEAD' ? null : bytes, { headers });
      }

      if (url.pathname === '/api/app/latest') {
        const release = await manifest();
        if (!release) return json({ error: 'No release yet.' }, 404);
        const { versionCode, versionName, releaseNotes = [], mandatory = false } = release;
        const apk = await actualApk(release);
        const sha256 = apk?.sha256 ?? release.sha256;
        const size = apk?.size ?? release.size;
        return json({ app: 'Partners', versionCode, versionName, releaseNotes, mandatory, sha256, size, apkUrl: `${url.origin}/install?app=1` });
      }
      return json({ error: 'Not found.' }, 404);
    } catch {
      console.error('Partners app request failed');
      return json({ error: 'Something went wrong.' }, 500);
    }
  };
}
