import { cleanName } from '../game/accounts.js';
import { ROOM_CODE } from '../game/room-api.js';
import { accountOf, forgetSettings, limited, statsCall } from './stats-client.js';

const headers = { 'cache-control': 'private, no-store' };
const reply = (data, status = 200, extra = {}) => Response.json(data, { status, headers: { ...headers, ...extra } });
const number = (value, fallback, max) => Math.min(Math.max(Number.parseInt(value, 10) || fallback, 0), max);
const spreadsheetSafe = value => (/^[=+\-@\t\r]/.test(String(value)) ? `'${value}` : String(value));
const csvCell = value => `"${spreadsheetSafe(value ?? '').replaceAll('"', '""')}"`;

/**
 * The admin panel's API (/api/admin/*). Only an account marked admin may use it. Accounts are marked admin when they
 * sign in with a verified Google email listed in the ADMIN_EMAILS variable; nothing else can make an account an admin.
 */
export async function handleAdmin(request, env, url) {
  if (!url.pathname.startsWith('/api/admin/')) return null;
  if (await limited(env, request, 'admin', 120, 60)) return reply({ error: 'Too many requests. Wait a minute.' }, 429, { 'retry-after': '60' });
  const me = await accountOf(env, request);
  if (!me) return reply({ error: 'Sign in first.' }, 401);
  if (!me.admin) return reply({ error: 'This account is not an admin.' }, 403);

  const route = url.pathname.slice('/api/admin/'.length);
  const query = url.searchParams;
  if (request.method === 'GET') {
    if (route === 'overview') return reply(await statsCall(env, '/admin/overview') ?? { error: 'Stats are not available.' });
    if (route === 'users') {
      return reply(await statsCall(env, '/admin/users', { q: query.get('q') ?? '', limit: number(query.get('limit'), 50, 200), offset: number(query.get('offset'), 0, 1e6) }) ?? { total: 0, users: [] });
    }
    if (route === 'users.csv') {
      const { users = [] } = await statsCall(env, '/admin/users', { q: '', limit: 5000, offset: 0 }) ?? {};
      const when = ms => (ms ? new Date(ms).toISOString() : '');
      const rows = [['id', 'name', 'created', 'last_seen', 'suspended', 'admin', 'games', 'wins', 'bot_games', 'bot_wins'].join(',')];
      for (const user of users) rows.push([user.id, user.name, when(user.created), when(user.lastSeen), user.banned, user.admin, user.games, user.wins, user.botGames, user.botWins].map(csvCell).join(','));
      return new Response(rows.join('\n'), { headers: { ...headers, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="partners-accounts.csv"' } });
    }
    if (route === 'events') {
      return reply(await statsCall(env, '/admin/events', { limit: number(query.get('limit'), 100, 500), account: query.get('account') || null }) ?? { events: [] });
    }
    if (route === 'settings') return reply(await statsCall(env, '/settings') ?? {});
    if (route === 'rooms') return reply(await statsCall(env, '/admin/rooms', { filter: query.get('filter') ?? 'all' }) ?? { rooms: [], counts: { active: 0, inactive: 0 } });
    return reply({ error: 'Not found.' }, 404);
  }

  if (request.method !== 'POST') return reply({ error: 'Method not allowed.' }, 405);
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (site ? site !== 'same-origin' : origin && origin !== url.origin) return reply({ error: 'Cross-site requests are not allowed.' }, 403);
  let body;
  try {
    const text = await request.text();
    body = text.length < 4096 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object') return reply({ error: 'Invalid request.' }, 400);

  if (route === 'settings') {
    const patch = {};
    if (typeof body.announcement === 'string') patch.announcement = body.announcement.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (typeof body.maintenance === 'boolean') patch.maintenance = body.maintenance;
    if (typeof body.maintenanceMessage === 'string') patch.maintenanceMessage = body.maintenanceMessage.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    const saved = await statsCall(env, '/settings/set', { patch, actor: me.id });
    forgetSettings();
    return saved ? reply(saved) : reply({ error: 'Could not save the settings.' }, 503);
  }
  if (route === 'rooms/close') {
    if (typeof body.code !== 'string' || !ROOM_CODE.test(body.code)) return reply({ error: 'That is not a room code.' }, 400);
    try {
      await env.ROOMS.get(env.ROOMS.idFromName(body.code)).fetch(new Request('https://room.internal/__admin/close', { method: 'POST' }));
    } catch (error) {
      console.error('Partners could not close a room', error?.message ?? error);
      return reply({ error: 'Could not close that room. Try again.' }, 503);
    }
    await statsCall(env, '/room/remove', { code: body.code, actor: me.id });
    return reply({ ok: true });
  }
  if (route === 'manage') {
    if (typeof body.id !== 'string' || typeof body.action !== 'string') return reply({ error: 'Invalid request.' }, 400);
    let arg;
    if (body.action === 'rename') {
      arg = cleanName(body.name);
      if (Array.from(arg).length < 2) return reply({ error: 'Choose a name with 2 to 14 characters.' }, 400);
    }
    const result = await statsCall(env, '/admin/manage', { actor: me.id, id: body.id, action: body.action, arg });
    if (!result) return reply({ error: 'Could not do that. Try again.' }, 503);
    return reply(result, result.error ? 400 : 200);
  }
  return reply({ error: 'Not found.' }, 404);
}
