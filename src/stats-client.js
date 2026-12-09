import { hashToken, sessionToken } from '../game/accounts.js';

/** Calls the shared Stats object. Returns null when it is not set up or fails: the game never depends on it. */
export async function statsCall(env, path, body = {}) {
  if (!env?.STATS) return null;
  try {
    const stub = env.STATS.get(env.STATS.idFromName('global'));
    const response = await stub.fetch(new Request(`https://stats.internal${path}`, { method: 'POST', body: JSON.stringify(body) }));
    return response.ok ? await response.json() : null;
  } catch (error) {
    console.error('Partners stats request failed', path, error?.message ?? error);
    return null;
  }
}

/** The signed-in account ({ id, name }) behind a request's login cookie, or null for a guest. */
export async function accountOf(env, request) {
  const token = sessionToken(request);
  if (!token || !env?.STATS) return null;
  return statsCall(env, '/whoami', { hash: await hashToken(token) });
}

let settingsCache = { at: 0, value: {} };
/** The game-wide switches (announcement, maintenance), cached for 15 seconds so they cost almost nothing. */
export async function publicSettings(env) {
  if (!env?.STATS) return {};
  if (Date.now() - settingsCache.at < 15000) return settingsCache.value;
  const value = (await statsCall(env, '/settings')) ?? {};
  settingsCache = { at: Date.now(), value };
  return value;
}
export const forgetSettings = () => { settingsCache = { at: 0, value: {} }; };

/** Records a finished game for the signed-in players in it. */
export function recordGame(env, { id, winner, seats, lv }) {
  const humans = seats.filter(entry => entry?.guest).length;
  return statsCall(env, '/record', {
    game: { id, winner, humans, lv, seats: seats.map(entry => (entry?.guest && entry.account ? { account: entry.account.id } : null)) },
  });
}

/** Keeps the player's one saved game (replacing any older one). */
export const saveGameFor = (env, account, payload) => statsCall(env, '/save', { account: account.id, payload });

/** True when this caller has used up `max` calls to `scope` in the last `windowSec` seconds. Never blocks if the counter is unavailable. */
export async function limited(env, request, scope, max, windowSec) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const key = `${scope}:${(await hashToken(ip)).slice(0, 24)}`;
  const result = await statsCall(env, '/hit', { key, max, windowMs: windowSec * 1000 });
  return result ? !result.ok : false;
}
