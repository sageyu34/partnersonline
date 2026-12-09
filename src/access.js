// Who may use the site at all: players must be signed in with Google, and the Android app must be a current build.
import { hashToken, sessionToken } from '../game/accounts.js';
import { statsCall } from './stats-client.js';

const noStore = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };

/**
 * Sign-in is required as soon as sign-in is actually set up (a Google client id and the Stats object). Without them nobody
 * could sign in, so the game stays open (this is also what keeps local development and the plain-Node tests simple).
 * REQUIRE_SIGNIN = "off" switches the requirement off.
 */
export const signInRequired = env => Boolean(env?.STATS && env?.GOOGLE_CLIENT_ID) && env.REQUIRE_SIGNIN !== 'off';

export const signInNeeded = () => Response.json(
  { error: 'Sign in with Google to play.', signinRequired: true },
  { status: 401, headers: noStore },
);

const seen = new Map();
/** The signed-in account behind the request's login cookie, or null. A positive answer is remembered for 30 seconds so every move does not ask the Stats object. */
export async function signedInAccount(env, request) {
  const token = sessionToken(request);
  if (!token || !env?.STATS) return null;
  const hash = await hashToken(token);
  const hit = seen.get(hash);
  if (hit && Date.now() - hit.at < 30000) return hit.account;
  seen.delete(hash);
  const account = await statsCall(env, '/whoami', { hash });
  if (account) {
    if (seen.size > 500) seen.clear();
    seen.set(hash, { at: Date.now(), account });
  }
  return account;
}
export const forgetSignedIn = async request => {
  const token = sessionToken(request);
  if (token) seen.delete(await hashToken(token));
};

/** The build number the Android app reports in its user agent ("PartnersBuild/7"); 0 for the app versions from before this existed; null in a browser. */
export function appBuild(request) {
  const agent = request.headers.get('user-agent') ?? '';
  if (!/PartnersApp\//.test(agent)) return null;
  const build = agent.match(/PartnersBuild\/(\d+)/);
  return build ? Number(build[1]) : 0;
}

let releaseCache = { at: 0, need: 0 };
/**
 * The lowest app build that may still use the site. Publishing a build with `--mandatory` (see scripts/release-android.mjs)
 * makes it the minimum, so every older app is locked out until it updates. MIN_APP_BUILD can raise it by hand.
 */
export async function requiredBuild(env, url) {
  if (Date.now() - releaseCache.at < 60000) return releaseCache.need;
  let need = Number(env?.MIN_APP_BUILD) || 0;
  try {
    const response = await env.ASSETS.fetch(new Request(new URL('/app/latest.json', url)));
    if (response.ok) {
      const release = await response.json();
      if (release.mandatory === true && Number.isInteger(release.versionCode)) need = Math.max(need, release.versionCode);
    }
  } catch {
    /* no manifest: nothing is required */
  }
  releaseCache = { at: Date.now(), need };
  return need;
}
export const forgetRelease = () => { releaseCache = { at: 0, need: 0 }; };

export const updateRequired = () => Response.json(
  { error: 'Update the Partners app to keep playing.', updateRequired: true },
  { status: 426, headers: noStore },
);

/** What an out-of-date app shows instead of the game. The app's own updater (which still runs) offers the new version. */
export const updatePage = () => new Response(
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Update Partners</title>'
  + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#06245c;color:#fff;font:18px system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box">'
  + '<div style="max-width:420px"><h1 style="font-size:28px">Update Partners</h1>'
  + '<p style="opacity:.9">This version of the app can no longer be used. An update prompt will appear in a moment: tap <b>Install update</b>.</p>'
  + '<p style="opacity:.75;font-size:15px">Nothing there? Close the app, open it again and wait a few seconds.</p>'
  + '<p><a href="/" style="display:inline-block;background:#fff;color:#06245c;font-weight:700;text-decoration:none;padding:14px 26px;border-radius:12px">Check again</a></p></div>',
  { status: 426, headers: { 'content-type': 'text/html; charset=utf-8', ...noStore } },
);
