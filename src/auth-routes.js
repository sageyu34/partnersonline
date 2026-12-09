import { adminEmails, cleanName, hashToken, newSessionToken, sessionCookie, sessionToken, verifyGoogleToken } from '../game/accounts.js';
import { accountOf, limited, statsCall } from './stats-client.js';
import { forgetSignedIn, signInNeeded, signInRequired } from './access.js';

const headers = { 'cache-control': 'private, no-store' };
const reply = (data, status = 200, extra = {}) => Response.json(data, { status, headers: { ...headers, ...extra } });
const tooMany = () => reply({ error: 'Too many tries. Wait a minute and try again.' }, 429, { 'retry-after': '60' });
const PATHS = ['/api/me', '/api/auth/google', '/api/auth/logout', '/api/auth/rename', '/api/leaderboard', '/api/save'];

/** /api/me, sign-in/out, rename, the leaderboards and the saved game. Returns null for any other path. */
export async function handleAuth(request, env, url, { verify = verifyGoogleToken } = {}) {
  const { pathname } = url;
  if (!PATHS.includes(pathname)) return null;
  const clientId = env.GOOGLE_CLIENT_ID || '';
  const secure = url.protocol === 'https:';

  if (['/api/me', '/api/leaderboard', '/api/save'].includes(pathname)) {
    if (request.method !== 'GET') return reply({ error: 'Method not allowed.' }, 405, { allow: 'GET' });
    if (pathname !== '/api/me' && await limited(env, request, 'read', 60, 60)) return tooMany();
    if (pathname === '/api/me') {
      const token = sessionToken(request);
      const me = await statsCall(env, '/me', { hash: token ? await hashToken(token) : '' });
      return reply({ googleClientId: env.STATS ? clientId : '', signInRequired: signInRequired(env), user: me?.account && { name: me.account.name, admin: me.account.admin }, save: me?.save ?? null, notice: me?.notice ?? '' });
    }
    const account = await accountOf(env, request);
    if (pathname === '/api/save') {
      if (!account) return reply({ error: 'Sign in with Google to see your saved game.' }, 401);
      return reply({ save: await statsCall(env, '/loadsave', { account: account.id }) });
    }
    if (!account && signInRequired(env)) return signInNeeded();
    return reply((await statsCall(env, '/leaderboard', { me: account?.id })) ?? { singles: [], pairs: [], bots: {} });
  }

  if (request.method !== 'POST') return reply({ error: 'Method not allowed.' }, 405, { allow: 'POST' });
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (site ? site !== 'same-origin' : origin && origin !== url.origin) return reply({ error: 'Cross-site requests are not allowed.' }, 403);

  if (pathname === '/api/auth/logout') {
    const token = sessionToken(request);
    if (token) await statsCall(env, '/logout', { hash: await hashToken(token) });
    await forgetSignedIn(request);
    return reply({ ok: true }, 200, { 'set-cookie': sessionCookie('0'.repeat(64), { secure, maxAge: 0 }) });
  }

  const text = await request.text();
  let body;
  try {
    body = text.length < 8192 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (pathname === '/api/auth/rename') {
    if (await limited(env, request, 'rename', 6, 60)) return tooMany();
    const account = await accountOf(env, request);
    if (!account) return reply({ error: 'Sign in first.' }, 401);
    const name = cleanName(body?.name);
    if (Array.from(name).length < 2) return reply({ error: 'Choose a name with 2 to 14 characters.' }, 400);
    const saved = await statsCall(env, '/rename', { id: account.id, name });
    return saved ? reply({ user: { name: saved.name } }) : reply({ error: 'Could not rename you. Try again.' }, 503);
  }

  // sign in with Google: 10 tries per 5 minutes from one address
  if (await limited(env, request, 'signin', 10, 300)) return tooMany();
  if (!clientId || !env.STATS) return reply({ error: 'Sign-in is not set up yet.' }, 503);
  const account = await verify(body?.credential, { clientId });
  if (!account) return reply({ error: 'Google sign-in failed. Try again.' }, 401);
  const token = newSessionToken();
  const admin = Boolean(account.email) && adminEmails(env.ADMIN_EMAILS).has(account.email);
  const saved = await statsCall(env, '/login', { hash: await hashToken(token), account: { id: account.id, name: account.name, admin } });
  if (saved?.banned) return reply({ error: 'This account has been suspended.' }, 403);
  if (!saved) return reply({ error: 'Could not sign you in. Try again.' }, 503);
  return reply({ user: { name: saved.name } }, 200, { 'set-cookie': sessionCookie(token, { secure }) });
}
