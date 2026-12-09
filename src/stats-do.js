import { createStats } from '../game/stats.js';

/** One shared Durable Object (named "global") that keeps accounts, login sessions and the leaderboards in its own SQLite database. */
export class Stats {
  constructor(ctx) {
    this.stats = createStats({ exec: (sql, ...params) => ctx.storage.sql.exec(sql, ...params).toArray() });
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    const now = Date.now();
    switch (pathname) {
      case '/login': return Response.json(this.stats.login(body.hash, body.account, now));
      case '/whoami': return Response.json(this.stats.whoami(body.hash, now));
      case '/me': return Response.json(this.stats.me(body.hash, now));
      case '/logout': this.stats.logout(body.hash, now); return Response.json({ ok: true });
      case '/room/report': this.stats.roomReport(body, now); return Response.json({ ok: true });
      case '/room/remove': this.stats.roomRemove(body.code, body.actor, now); return Response.json({ ok: true });
      case '/admin/rooms': return Response.json(this.stats.rooms(body, now));
      case '/settings': return Response.json(this.stats.settings());
      case '/settings/set': return Response.json(this.stats.setSettings(body.patch ?? {}, body.actor, now));
      case '/admin/overview': return Response.json(this.stats.overview(now));
      case '/admin/users': return Response.json(this.stats.users(body, now));
      case '/admin/events': return Response.json(this.stats.events(body));
      case '/admin/manage': return Response.json(this.stats.manage(body.actor, body.id, body.action, body.arg, now));
      case '/rename': return Response.json(this.stats.rename(body.id, body.name, now));
      case '/hit': return Response.json({ ok: this.stats.hit(String(body.key).slice(0, 80), Number(body.max), Number(body.windowMs), now) });
      case '/save': {
        if (!this.stats.hit(`save:${body.account}`, 10, 60 * 1000, now)) return Response.json({ limited: true });
        return Response.json({ ok: this.stats.save(body.account, body.payload, now) });
      }
      case '/saveinfo': return Response.json(this.stats.saveInfo(body.account, now));
      case '/loadsave': return Response.json(this.stats.loadSave(body.account, now));
      case '/record': return Response.json({ counted: this.stats.record(body.game, now) });
      case '/leaderboard': return Response.json(this.stats.leaderboard(50, body.me ?? null));
      default: return Response.json({ error: 'Not found.' }, { status: 404 });
    }
  }
}
