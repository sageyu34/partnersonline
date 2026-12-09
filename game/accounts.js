// Google sign-in, server side: checks the ID token the browser (or the Android app) gets from Google, and handles the
// login cookie. Nothing here stores an email address or a photo: only Google's account id and a short display name.
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
export const SESSION_COOKIE = 'partners_session';
export const SESSION_SECONDS = 30 * 24 * 60 * 60;

const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')), char => char.charCodeAt(0));
const decodeText = value => new TextDecoder().decode(decode(value));
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

let keyCache = { keys: null, at: 0 };
/** Google's public signing keys, cached for an hour. */
export async function googleKeys(fetcher = fetch, now = Date.now()) {
  if (keyCache.keys && now - keyCache.at < 60 * 60 * 1000) return keyCache.keys;
  const response = await fetcher(GOOGLE_CERTS);
  if (!response.ok) throw new Error('Could not load Google keys');
  const { keys } = await response.json();
  keyCache = { keys, at: now };
  return keys;
}

/** A short name that is safe to show other players: control characters removed, at most 14 characters ('' if nothing is left). */
export function cleanName(value) {
  const cleaned = String(value ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  return Array.from(cleaned).slice(0, 14).join('').trim();
}
export const displayName = value => cleanName(value) || 'Player';

/** Returns { id, name } for a valid Google ID token made for this app's client id, otherwise null. */
export async function verifyGoogleToken(token, { clientId, keys = googleKeys, now = Date.now() } = {}) {
  if (!clientId || typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decodeText(parts[0]));
    if (header.alg !== 'RS256') return null;
    const jwk = (await keys()).find(key => key.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) return null;
    const claims = JSON.parse(decodeText(parts[1]));
    if (!ISSUERS.includes(claims.iss) || claims.aud !== clientId) return null;
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 64) return null;
    if (!(claims.exp * 1000 > now) || claims.iat * 1000 > now + 5 * 60 * 1000) return null;
    const account = { id: `g:${claims.sub}`, name: displayName(claims.given_name ?? claims.name) };
    // The email is only used to recognise the developer (ADMIN_EMAILS); it is never stored.
    if ((claims.email_verified === true || claims.email_verified === 'true') && typeof claims.email === 'string') account.email = claims.email.toLowerCase().slice(0, 254);
    return account;
  } catch {
    return null;
  }
}

/** The addresses in ADMIN_EMAILS (comma or space separated), lower-cased. */
export const adminEmails = raw => new Set(String(raw ?? '').toLowerCase().split(/[\s,;]+/).filter(Boolean));

export const sessionToken = request => (request.headers.get('cookie') ?? '').match(/(?:^|;\s*)partners_session=([a-f0-9]{64})(?:;|$)/)?.[1] ?? null;
export const newSessionToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
/** Only a hash of the token is stored, so a leaked database cannot be used to log in. */
export async function hashToken(token) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
}
export function sessionCookie(token, { secure = true, maxAge = SESSION_SECONDS } = {}) {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}
