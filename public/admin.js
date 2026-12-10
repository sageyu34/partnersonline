// The admin panel. Everything it shows comes from /api/admin/*, which only an admin account may call.
const $ = id => document.getElementById(id);
const when = ms => (ms ? new Date(ms).toLocaleString() : 'never');
const PAGE = 50;
const LEVELS = ['Normal', 'Hard', 'Master', 'Adaptive', 'Crazy', 'Tactical'];
let roomFilter = 'all';
let roomTimer;
let offset = 0;
let query = '';
let searchTimer;

async function api(path, body) {
  const response = await fetch(path, body === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong.'), { status: response.status });
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const say = (text, bad = false) => { $('msg').textContent = text; $('msg').className = bad ? 'msg err' : 'msg'; };

// ---- sign-in ----
async function showSignIn(clientId) {
  $('gate').textContent = 'Sign in with the Google account listed in ADMIN_EMAILS.';
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.append(script);
  });
  globalThis.google.accounts.id.initialize({
    client_id: clientId,
    callback: async ({ credential }) => {
      try {
        await api('/api/auth/google', { credential });
        location.reload();
      } catch (error) {
        $('gate').textContent = error.message;
      }
    },
  });
  globalThis.google.accounts.id.renderButton($('g-btn'), { theme: 'filled_blue', size: 'large', shape: 'pill' });
}

// ---- tabs ----
function openTab(name) {
  for (const button of document.querySelectorAll('[data-tab]')) button.classList.toggle('on', button.dataset.tab === name);
  for (const id of ['overview', 'rooms', 'users', 'events', 'settings']) $(id).hidden = id !== name;
  say('');
  clearInterval(roomTimer);
  if (name === 'rooms') { loadRooms(); roomTimer = setInterval(loadRooms, 15000); }
  if (name === 'overview') loadOverview();
  if (name === 'users') loadUsers(true);
  if (name === 'events') loadEvents(null);
  if (name === 'settings') loadSettings();
}

async function loadOverview() {
  const data = await api('/api/admin/overview');
  const cards = [
    ['Accounts', data.accounts], ['New today', data.newToday], ['New this week', data.newWeek],
    ['Active today', data.activeToday], ['Active this week', data.activeWeek], ['Signed in now', data.signedIn],
    ['Rooms in play', data.roomsActive], ['Rooms known', data.roomsTotal], ['Ranked games (30 days)', data.gamesMonth], ['Saved games', data.savedGames], ['Suspended', data.banned], ['Admins', data.admins],
  ];
  const grid = el('div', 'grid');
  for (const [label, value] of cards) {
    const card = el('div', 'stat');
    card.append(el('b', '', String(value)), el('span', '', label));
    grid.append(card);
  }
  const state = el('p', 'dim', `Maintenance mode: ${data.settings.maintenance ? 'ON' : 'off'} · Announcement: ${data.settings.announcement || 'none'} · Activity log: ${data.events} entries`);
  $('overview').replaceChildren(grid, state);
}

// ---- rooms ----
const ago = ms => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};

function roomCard(room) {
  const card = el('div', 'user');
  const top = el('div', 'top');
  const title = el('strong');
  title.append(el('code', '', room.code), el('span', room.active ? 'badge live' : 'badge', room.active ? 'Active' : 'Inactive'));
  top.append(title, el('span', 'dim', `${room.reason} · updated ${ago(room.updated)}`));
  const players = room.players.map(player => (player ? `${player.n}${player.b && !/^bot\b/i.test(player.n) ? ' (bot)' : ''}` : 'empty seat')).join(' · ');
  card.append(top, el('div', 'dim', `${players}`), el('div', 'dim', `Bots: ${LEVELS[room.lv] ?? room.lv} · deal ${room.deals} · ${room.watching} connected when last reported · first seen ${ago(room.created)}`));
  const actions = el('div', 'actions');
  const open = el('a');
  open.href = `/?room=${room.code}`;
  open.target = '_blank';
  open.rel = 'noopener';
  open.append(el('button', '', 'Look in'));
  const close = el('button', 'danger', 'Close room');
  close.type = 'button';
  close.addEventListener('click', async () => {
    if (!confirm(`Close room ${room.code}? Everyone in it is sent home and the game is deleted.`)) return;
    try {
      await api('/api/admin/rooms/close', { code: room.code });
      say(`Closed room ${room.code}.`);
      loadRooms();
    } catch (error) {
      say(error.message, true);
    }
  });
  actions.append(open, close);
  card.append(actions);
  return card;
}

async function loadRooms() {
  try {
    const data = await api(`/api/admin/rooms?filter=${roomFilter}`);
    $('rooms-note').textContent = `${data.counts.active} active, ${data.counts.inactive} inactive. Active means a game is in play and something happened in the last 15 minutes. A room appears after its first move and is listed for up to 15 days.`;
    $('room-list').replaceChildren(...data.rooms.map(roomCard));
    if (!data.rooms.length) $('room-list').append(el('p', 'dim', 'No rooms to show.'));
  } catch (error) {
    say(error.message, true);
  }
}
for (const button of document.querySelectorAll('[data-room-filter]')) {
  button.addEventListener('click', () => {
    roomFilter = button.dataset.roomFilter;
    for (const other of document.querySelectorAll('[data-room-filter]')) other.classList.toggle('on', other === button);
    loadRooms();
  });
}
$('rooms-refresh').addEventListener('click', loadRooms);

// ---- accounts ----
async function act(user, action, extra = {}) {
  try {
    await api('/api/admin/manage', { id: user.id, action, ...extra });
    say(`Done: ${action} ${user.name}.`);
    loadUsers(true);
  } catch (error) {
    say(error.message, true);
  }
}

/** A bottom sheet of actions (opened by a card's ⋮ button). Each item is [label, handler, danger?]. */
function openSheet(title, items) {
  const back = el('div', 'sheet-back');
  const sheet = el('div', 'sheet');
  sheet.setAttribute('role', 'menu');
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = event => { if (event.key === 'Escape') close(); };
  sheet.append(el('h3', '', title));
  for (const [label, handler, danger] of items) {
    const button = el('button', danger ? 'danger' : '', label);
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.addEventListener('click', () => { close(); handler(); });
    sheet.append(button);
  }
  back.addEventListener('click', event => { if (event.target === back) close(); });
  document.addEventListener('keydown', onKey);
  back.append(sheet);
  document.body.append(back);
}

function userCard(user) {
  const card = el('div', 'user');
  const top = el('div', 'top');
  const who = el('div', 'who');
  const name = el('strong', '', user.name);
  if (user.admin) name.append(el('span', 'badge ok', 'admin'));
  if (user.banned) name.append(el('span', 'badge bad', 'suspended'));
  if (user.hasSave) name.append(el('span', 'badge', 'saved game'));
  who.append(name, el('div', 'dim', user.id));
  const items = [
    ['Activity', () => { openTab('events'); loadEvents(user); }],
    ['Rename', () => { const next = prompt(`New name for ${user.name} (2-14 characters)`, user.name); if (next) act(user, 'rename', { name: next }); }],
    [user.banned ? 'Reinstate' : 'Suspend', () => { if (user.banned || confirm(`Suspend ${user.name}? They are signed out and cannot sign in.`)) act(user, user.banned ? 'unban' : 'ban'); }, !user.banned],
    ['Sign out everywhere', () => act(user, 'sign-out')],
  ];
  if (user.hasSave) items.push(['Delete saved game', () => act(user, 'delete-save')]);
  items.push(
    ['Reset stats', () => { if (confirm(`Remove ${user.name} from the leaderboards (reset their wins and games)?`)) act(user, 'reset-stats'); }, true],
    ['Delete account', () => { if (confirm(`Permanently delete ${user.name}'s account, stats and saved game?`)) act(user, 'delete'); }, true],
  );
  const more = el('button', 'more', '⋮');
  more.type = 'button';
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-label', `More actions for ${user.name}`);
  more.addEventListener('click', () => openSheet(user.name, items));
  top.append(who, more);
  card.append(top, el('div', 'dim', `Joined ${when(user.created)} · Last seen ${when(user.lastSeen)}`),
    el('div', 'dim', `Ranked: ${user.wins}/${user.games} wins · Vs bots: ${user.botWins}/${user.botGames} wins`));
  return card;
}

async function loadUsers(fresh) {
  if (fresh) { offset = 0; $('user-list').replaceChildren(); }
  try {
    const data = await api(`/api/admin/users?q=${encodeURIComponent(query)}&limit=${PAGE}&offset=${offset}`);
    $('user-list').append(...data.users.map(userCard));
    offset += data.users.length;
    $('count').textContent = `${data.total} account${data.total === 1 ? '' : 's'}${query ? ` matching “${query}”` : ''}`;
    $('more').hidden = offset >= data.total;
  } catch (error) {
    say(error.message, true);
  }
}

// ---- activity ----
async function loadEvents(user) {
  try {
    const data = await api(`/api/admin/events?limit=200${user ? `&account=${encodeURIComponent(user.id)}` : ''}`);
    $('events-note').textContent = user ? `Activity for ${user.name}` : 'Latest activity (newest first). The last 5,000 entries are kept.';
    $('event-list').replaceChildren(...data.events.map(event => {
      const row = el('div', 'row');
      row.append(el('span', 'dim', when(event.at)), el('strong', '', event.kind), el('span', '', `${event.name ?? ''}${event.name && event.detail ? ' · ' : ''}${event.detail}`));
      return row;
    }));
    if (!data.events.length) $('event-list').append(el('p', 'dim', 'Nothing yet.'));
  } catch (error) {
    say(error.message, true);
  }
}

// ---- settings ----
async function loadSettings() {
  const data = await api('/api/admin/settings');
  $('announcement').value = data.announcement ?? '';
  $('maintenance').checked = Boolean(data.maintenance);
  $('maintenance-message').value = data.maintenanceMessage ?? '';
}

$('save-settings').addEventListener('click', async () => {
  try {
    await api('/api/admin/settings', { announcement: $('announcement').value, maintenance: $('maintenance').checked, maintenanceMessage: $('maintenance-message').value });
    $('settings-msg').textContent = 'Saved.';
  } catch (error) {
    $('settings-msg').textContent = error.message;
  }
});
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { query = $('search').value.trim(); loadUsers(true); }, 250);
});
$('more').addEventListener('click', () => loadUsers(false));
for (const button of document.querySelectorAll('[data-tab]')) button.addEventListener('click', () => openTab(button.dataset.tab));

// ---- start ----
try {
  const me = await api('/api/me');
  if (!me.googleClientId) {
    $('gate').textContent = 'Sign-in is not set up yet (see README: GOOGLE_CLIENT_ID).';
  } else if (!me.user) {
    await showSignIn(me.googleClientId);
  } else if (!me.user.admin) {
    $('gate').textContent = `Signed in as ${me.user.name}, but this account is not an admin. Add its Google email to ADMIN_EMAILS and sign in again.`;
  } else {
    $('gate').hidden = true;
    $('who').textContent = `Signed in as ${me.user.name} (admin)`;
    $('panel').hidden = false;
    loadOverview();
  }
} catch (error) {
  $('gate').textContent = error.message;
}
