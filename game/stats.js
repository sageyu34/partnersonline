// Wins and games for signed-in players, the leaderboards, saved games, the rate limiter, and what the admin panel shows
// (accounts, an activity log, and a few game-wide switches). `db.exec(sql, ...params)` runs one statement and returns its
// rows (a Durable Object's SQLite in production).
export const RANKED_MIN_HUMANS = 2; // a finished game counts when at least this many humans were still seated at the end
export const SAVE_MS = 24 * 60 * 60 * 1000;
const KEEP_GAMES_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 10;
const MAX_SAVE_CHARS = 900000;
const MAX_EVENTS = 5000;
const DAY = 24 * 60 * 60 * 1000;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS singles (id TEXT PRIMARY KEY, games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS pairs (a TEXT NOT NULL, b TEXT NOT NULL, games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b))',
  'CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS bots (id TEXT NOT NULL, lv INTEGER NOT NULL, games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, lv))',
  'CREATE TABLE IF NOT EXISTS saves (account TEXT PRIMARY KEY, meta TEXT NOT NULL, data TEXT NOT NULL, saved INTEGER NOT NULL, expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, account TEXT, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT \'\')',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, created INTEGER NOT NULL, updated INTEGER NOT NULL, phase TEXT NOT NULL, deals INTEGER NOT NULL DEFAULT 0, lv INTEGER NOT NULL DEFAULT 0, players TEXT NOT NULL DEFAULT \'[]\', watching INTEGER NOT NULL DEFAULT 0)',
];
export const ACTIVE_MS = 15 * 60 * 1000; // a game in play counts as active while something happened in the last 15 minutes
const ROOM_KEEP_MS = 15 * 24 * 60 * 60 * 1000;
// Columns added after the first release: added once, quietly skipped when they already exist.
const NEW_COLUMNS = ['last_seen INTEGER', 'banned INTEGER NOT NULL DEFAULT 0', 'admin INTEGER NOT NULL DEFAULT 0'];
const ORDER = 'wins DESC, CAST(wins AS REAL) / games DESC, games ASC';

export function createStats(db) {
  for (const statement of SCHEMA) db.exec(statement);
  for (const column of NEW_COLUMNS) {
    try { db.exec(`ALTER TABLE accounts ADD COLUMN ${column}`); } catch { /* already there */ }
  }
  const bump = (sql, won, ...key) => db.exec(sql, ...key, won ? 1 : 0);
  const log = (kind, account, detail, now) => db.exec('INSERT INTO events (at, account, kind, detail) VALUES (?, ?, ?, ?)', now, account ?? null, kind, String(detail ?? '').slice(0, 200));

  const whoami = (hash, now) => {
    const [row] = db.exec('SELECT a.id AS id, a.name AS name, a.admin AS admin FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.hash = ? AND s.expires > ? AND a.banned = 0', hash, now);
    return row ? { id: row.id, name: row.name, admin: Boolean(row.admin) } : null;
  };
  const saveInfo = (account, now) => {
    const [row] = db.exec('SELECT meta FROM saves WHERE account = ? AND expires > ?', account, now);
    return row ? JSON.parse(row.meta) : null;
  };
  const settings = () => {
    const stored = Object.fromEntries(db.exec('SELECT key, value FROM settings').map(row => [row.key, row.value]));
    return { announcement: stored.announcement ?? '', maintenance: stored.maintenance === '1', maintenanceMessage: stored.maintenanceMessage ?? '' };
  };
  const describeRoom = (row, now) => {
    const inPlay = ['swap', 'play'].includes(row.phase);
    const recent = row.updated > now - ACTIVE_MS;
    const reason = inPlay ? (recent ? 'game in play' : 'game paused, nobody active') : row.phase === 'lobby' ? 'waiting in the lobby' : row.phase === 'over' ? 'game finished' : row.phase;
    return { code: row.code, active: inPlay && recent, reason, phase: row.phase, deals: row.deals, lv: row.lv, created: row.created, updated: row.updated, watching: row.watching, players: JSON.parse(row.players) };
  };
  const forget = id => {
    for (const sql of ['DELETE FROM sessions WHERE account = ?', 'DELETE FROM singles WHERE id = ?', 'DELETE FROM bots WHERE id = ?', 'DELETE FROM saves WHERE account = ?']) db.exec(sql, id);
    db.exec('DELETE FROM pairs WHERE a = ? OR b = ?', id, id);
  };

  return {
    /** Signs an account in (creating it the first time). Returns { id, name, admin }, or { banned: true }. */
    login(hash, account, now) {
      const [existing] = db.exec('SELECT banned FROM accounts WHERE id = ?', account.id);
      if (existing?.banned) {
        log('blocked', account.id, 'a suspended account tried to sign in', now);
        return { banned: true };
      }
      if (!existing) log('register', account.id, 'new account', now);
      // the name is only set the first time: later sign-ins must not undo a rename
      db.exec('INSERT INTO accounts (id, name, created, last_seen, admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, admin = excluded.admin', account.id, account.name, now, now, account.admin ? 1 : 0);
      db.exec('DELETE FROM sessions WHERE expires < ?', now);
      db.exec('INSERT OR REPLACE INTO sessions (hash, account, expires) VALUES (?, ?, ?)', hash, account.id, now + 30 * DAY);
      db.exec('DELETE FROM sessions WHERE account = ? AND hash NOT IN (SELECT hash FROM sessions WHERE account = ? ORDER BY expires DESC LIMIT ?)', account.id, account.id, MAX_SESSIONS);
      log('login', account.id, account.admin ? 'admin' : '', now);
      db.exec('DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - ?', MAX_EVENTS);
      const [row] = db.exec('SELECT id, name, admin FROM accounts WHERE id = ?', account.id);
      return { id: row.id, name: row.name, admin: Boolean(row.admin) };
    },

    whoami,

    /** One call for the home screen: who you are, your saved game, and the announcement. Also notes when you were last seen. */
    me(hash, now) {
      const account = hash ? whoami(hash, now) : null;
      if (account) db.exec('UPDATE accounts SET last_seen = ? WHERE id = ? AND (last_seen IS NULL OR last_seen < ?)', now, account.id, now - 10 * 60 * 1000);
      return { account, save: account ? saveInfo(account.id, now) : null, notice: settings().announcement };
    },

    logout(hash, now = Date.now()) {
      const [row] = db.exec('SELECT account FROM sessions WHERE hash = ?', hash);
      db.exec('DELETE FROM sessions WHERE hash = ?', hash);
      if (row) log('logout', row.account, '', now);
    },

    /**
     * game: { id, winner (0 or 1: seats 0 and 2 are team 0), humans, lv, seats: [{ account } | null x4] }. Counted once per id.
     * Two or more humans: the player and pair leaderboards. Exactly one human with three bots: the bot league (per bot level).
     */
    record(game, now) {
      if (![0, 1].includes(game.winner)) return false;
      const league = game.humans === 1;
      if (game.humans < RANKED_MIN_HUMANS && !league) return false;
      if (db.exec('SELECT 1 AS found FROM games WHERE id = ?', game.id).length) return false;
      db.exec('INSERT INTO games (id, at) VALUES (?, ?)', game.id, now);
      db.exec('DELETE FROM games WHERE at < ?', now - KEEP_GAMES_MS);
      if (league) {
        const seat = game.seats.findIndex(entry => entry?.account);
        if (seat >= 0) {
          const won = seat % 2 === game.winner;
          bump('INSERT INTO bots (id, lv, games, wins) VALUES (?, ?, 1, ?) ON CONFLICT(id, lv) DO UPDATE SET games = games + 1, wins = wins + excluded.wins', won, game.seats[seat].account, Number(game.lv) || 0);
          log('game', game.seats[seat].account, `${won ? 'won' : 'lost'} against bots (level ${Number(game.lv) || 0})`, now);
        }
        return true;
      }
      const counted = new Set();
      game.seats.forEach((entry, seat) => {
        if (!entry?.account || counted.has(entry.account)) return;
        counted.add(entry.account);
        const won = seat % 2 === game.winner;
        bump('INSERT INTO singles (id, games, wins) VALUES (?, 1, ?) ON CONFLICT(id) DO UPDATE SET games = games + 1, wins = wins + excluded.wins', won, entry.account);
        log('game', entry.account, `${won ? 'won' : 'lost'} a ranked game`, now);
      });
      for (const team of [0, 1]) {
        const a = game.seats[team]?.account;
        const b = game.seats[team + 2]?.account;
        if (!a || !b || a === b) continue;
        const [first, second] = [a, b].sort();
        bump('INSERT INTO pairs (a, b, games, wins) VALUES (?, ?, 1, ?) ON CONFLICT(a, b) DO UPDATE SET games = games + 1, wins = wins + excluded.wins', team === game.winner, first, second);
      }
      return true;
    },

    leaderboard(limit = 50, meId = null) {
      const singles = db.exec(`SELECT s.id AS id, a.name AS name, s.games AS games, s.wins AS wins FROM singles s JOIN accounts a ON a.id = s.id WHERE s.games > 0 AND a.banned = 0 ORDER BY ${ORDER.replaceAll('wins', 's.wins').replaceAll('games', 's.games')}, a.name LIMIT ?`, limit);
      const pairs = db.exec(`SELECT p.a AS a, p.b AS b, x.name AS first, y.name AS second, p.games AS games, p.wins AS wins FROM pairs p JOIN accounts x ON x.id = p.a JOIN accounts y ON y.id = p.b WHERE p.games > 0 AND x.banned = 0 AND y.banned = 0 ORDER BY ${ORDER.replaceAll('wins', 'p.wins').replaceAll('games', 'p.games')}, x.name LIMIT ?`, limit);
      const bots = {};
      const league = db.exec(`SELECT id, lv, name, games, wins FROM (SELECT b.id AS id, b.lv AS lv, a.name AS name, b.games AS games, b.wins AS wins, ROW_NUMBER() OVER (PARTITION BY b.lv ORDER BY b.wins DESC, CAST(b.wins AS REAL) / b.games DESC, b.games ASC, a.name) AS place FROM bots b JOIN accounts a ON a.id = b.id WHERE b.games > 0 AND a.banned = 0) WHERE place <= ? ORDER BY lv, place`, limit);
      for (const row of league) (bots[row.lv] ??= []).push({ name: row.name, games: row.games, wins: row.wins, mine: row.id === meId });
      return {
        bots,
        singles: singles.map(row => ({ name: row.name, games: row.games, wins: row.wins, mine: row.id === meId })),
        pairs: pairs.map(row => ({ names: [row.first, row.second], games: row.games, wins: row.wins, mine: row.a === meId || row.b === meId })),
      };
    },

    /** Changes the name shown on the leaderboards. */
    rename(id, name, now = Date.now()) {
      db.exec('UPDATE accounts SET name = ? WHERE id = ?', name, id);
      log('rename', id, `new name: ${name}`, now);
      return { id, name };
    },

    /** One saved game per account, kept 24 hours; saving again replaces it. Returns false if it is too big. */
    save(account, payload, now) {
      const data = JSON.stringify(payload);
      if (data.length > MAX_SAVE_CHARS) return false;
      const meta = JSON.stringify({ savedAt: now, expires: now + SAVE_MS, win: payload.win, over: payload.over, lv: payload.lv, names: payload.names, bots: payload.bots, moves: payload.rec.length });
      db.exec('DELETE FROM saves WHERE expires < ?', now);
      db.exec('INSERT OR REPLACE INTO saves (account, meta, data, saved, expires) VALUES (?, ?, ?, ?, ?)', account, meta, data, now, now + SAVE_MS);
      log('save', account, `${payload.rec.length} moves`, now);
      return true;
    },

    saveInfo,

    loadSave(account, now) {
      const [row] = db.exec('SELECT data, expires FROM saves WHERE account = ? AND expires > ?', account, now);
      return row ? { ...JSON.parse(row.data), expires: row.expires } : null;
    },

    /** Rate limiter: true while `key` has made at most `max` calls in the current window of `windowMs`. */
    hit(key, max, windowMs, now) {
      const [row] = db.exec('SELECT n, until FROM limits WHERE key = ?', key);
      if (!row || row.until <= now) {
        db.exec('DELETE FROM limits WHERE until <= ?', now);
        db.exec('INSERT OR REPLACE INTO limits (key, n, until) VALUES (?, 1, ?)', key, now + windowMs);
        return true;
      }
      if (row.n >= max) return false;
      db.exec('UPDATE limits SET n = n + 1 WHERE key = ?', key);
      return true;
    },

    // ---- rooms (reported by the room objects; used by the admin panel) ----
    roomReport(room, now) {
      db.exec(`INSERT INTO rooms (code, created, updated, phase, deals, lv, players, watching) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(code) DO UPDATE SET updated = excluded.updated, phase = excluded.phase, deals = excluded.deals, lv = excluded.lv, players = excluded.players, watching = excluded.watching`,
      room.code, now, now, String(room.phase).slice(0, 12), Number(room.deals) || 0, Number(room.lv) || 0, JSON.stringify((room.players ?? []).slice(0, 4).map(player => player && { n: String(player.n).slice(0, 14), b: Boolean(player.b) })), Number(room.watching) || 0);
      db.exec('DELETE FROM rooms WHERE updated < ?', now - ROOM_KEEP_MS);
    },

    roomRemove(code, actor, now) {
      db.exec('DELETE FROM rooms WHERE code = ?', code);
      if (actor) log('admin close room', null, `closed room ${code} (by ${actor})`, now);
    },

    rooms({ filter = 'all' } = {}, now) {
      const all = db.exec('SELECT * FROM rooms ORDER BY updated DESC LIMIT 300').map(row => describeRoom(row, now));
      const counts = { active: all.filter(room => room.active).length, inactive: all.filter(room => !room.active).length };
      return { counts, rooms: filter === 'active' ? all.filter(room => room.active) : filter === 'inactive' ? all.filter(room => !room.active) : all };
    },

    // ---- admin ----
    settings,

    setSettings(patch, actor, now) {
      const put = (key, value) => db.exec('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, value);
      if (typeof patch.announcement === 'string') put('announcement', patch.announcement.slice(0, 300));
      if (typeof patch.maintenance === 'boolean') put('maintenance', patch.maintenance ? '1' : '0');
      if (typeof patch.maintenanceMessage === 'string') put('maintenanceMessage', patch.maintenanceMessage.slice(0, 200));
      log('settings', actor, 'game settings changed', now);
      return settings();
    },

    overview(now) {
      const count = (sql, ...params) => db.exec(sql, ...params)[0].n;
      return {
        accounts: count('SELECT COUNT(*) AS n FROM accounts'),
        newToday: count('SELECT COUNT(*) AS n FROM accounts WHERE created > ?', now - DAY),
        newWeek: count('SELECT COUNT(*) AS n FROM accounts WHERE created > ?', now - 7 * DAY),
        activeToday: count('SELECT COUNT(*) AS n FROM accounts WHERE COALESCE(last_seen, created) > ?', now - DAY),
        activeWeek: count('SELECT COUNT(*) AS n FROM accounts WHERE COALESCE(last_seen, created) > ?', now - 7 * DAY),
        banned: count('SELECT COUNT(*) AS n FROM accounts WHERE banned = 1'),
        admins: count('SELECT COUNT(*) AS n FROM accounts WHERE admin = 1'),
        signedIn: count('SELECT COUNT(*) AS n FROM sessions WHERE expires > ?', now),
        savedGames: count('SELECT COUNT(*) AS n FROM saves WHERE expires > ?', now),
        gamesMonth: count('SELECT COUNT(*) AS n FROM games WHERE at > ?', now - KEEP_GAMES_MS),
        events: count('SELECT COUNT(*) AS n FROM events'),
        roomsActive: count('SELECT COUNT(*) AS n FROM rooms WHERE phase IN (\'swap\', \'play\') AND updated > ?', now - ACTIVE_MS),
        roomsTotal: count('SELECT COUNT(*) AS n FROM rooms'),
        settings: settings(),
      };
    },

    users({ q = '', limit = 50, offset = 0 } = {}, now) {
      const term = String(q).slice(0, 40);
      const where = 'WHERE (? = \'\' OR instr(lower(a.name), lower(?)) > 0 OR instr(a.id, ?) > 0)';
      const rows = db.exec(`SELECT a.id AS id, a.name AS name, a.created AS created, a.last_seen AS lastSeen, a.banned AS banned, a.admin AS admin,
          COALESCE(s.games, 0) AS games, COALESCE(s.wins, 0) AS wins,
          COALESCE((SELECT SUM(games) FROM bots WHERE id = a.id), 0) AS botGames, COALESCE((SELECT SUM(wins) FROM bots WHERE id = a.id), 0) AS botWins,
          EXISTS (SELECT 1 FROM saves v WHERE v.account = a.id AND v.expires > ?) AS hasSave
        FROM accounts a LEFT JOIN singles s ON s.id = a.id ${where}
        ORDER BY COALESCE(a.last_seen, a.created) DESC LIMIT ? OFFSET ?`, now, term, term, term, limit, offset);
      const [{ n }] = db.exec(`SELECT COUNT(*) AS n FROM accounts a ${where}`, term, term, term);
      return { total: n, users: rows.map(row => ({ ...row, banned: Boolean(row.banned), admin: Boolean(row.admin), hasSave: Boolean(row.hasSave) })) };
    },

    events({ limit = 100, account = null } = {}) {
      const rows = db.exec(`SELECT e.id AS id, e.at AS at, e.kind AS kind, e.account AS account, a.name AS name, e.detail AS detail
        FROM events e LEFT JOIN accounts a ON a.id = e.account ${account ? 'WHERE e.account = ?' : ''} ORDER BY e.id DESC LIMIT ?`, ...(account ? [account] : []), limit);
      return { events: rows };
    },

    /** An admin acts on an account: ban, unban, rename, reset-stats, delete-save, sign-out, delete. */
    manage(actor, id, action, arg, now) {
      const [target] = db.exec('SELECT id, name FROM accounts WHERE id = ?', id);
      if (!target) return { error: 'No such account.' };
      if (target.id === actor && ['ban', 'delete'].includes(action)) return { error: 'You cannot do that to your own account.' };
      const note = text => log(`admin ${action}`, id, `${text} (by ${actor})`.trim(), now);
      switch (action) {
        case 'ban':
          db.exec('UPDATE accounts SET banned = 1 WHERE id = ?', id);
          db.exec('DELETE FROM sessions WHERE account = ?', id);
          note('suspended');
          break;
        case 'unban':
          db.exec('UPDATE accounts SET banned = 0 WHERE id = ?', id);
          note('reinstated');
          break;
        case 'rename':
          db.exec('UPDATE accounts SET name = ? WHERE id = ?', arg, id);
          note(`renamed from ${target.name} to ${arg}`);
          break;
        case 'reset-stats':
          for (const sql of ['DELETE FROM singles WHERE id = ?', 'DELETE FROM bots WHERE id = ?']) db.exec(sql, id);
          db.exec('DELETE FROM pairs WHERE a = ? OR b = ?', id, id);
          note('leaderboard stats reset');
          break;
        case 'delete-save':
          db.exec('DELETE FROM saves WHERE account = ?', id);
          note('saved game deleted');
          break;
        case 'sign-out':
          db.exec('DELETE FROM sessions WHERE account = ?', id);
          note('signed out everywhere');
          break;
        case 'delete':
          forget(id);
          db.exec('DELETE FROM accounts WHERE id = ?', id);
          log('admin delete', null, `deleted account ${target.name} (by ${actor})`, now);
          break;
        default:
          return { error: 'Unknown action.' };
      }
      return { ok: true };
    },
  };
}
