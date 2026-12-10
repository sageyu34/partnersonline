// Google sign-in, rename, the leaderboards and the saved game. When sign-in is set up (a GOOGLE_CLIENT_ID in wrangler.jsonc)
// nothing can be started or joined until the player has signed in; without a client id the game works as it always did.
import { googleSignIn, inApp } from './native.js';

const $ = id => document.getElementById(id);
const LEVELS = ['Normal', 'Hard', 'Master', 'Adaptive', 'Crazy', 'Tactical'];
const NOTES = {
  singles: 'Wins / games. Only games with at least two human players count.',
  pairs: 'Wins / games for two signed-in partners on the same team.',
  bots: 'You and a bot partner against two bots (the only human at the table). Wins / games at each bot level.',
};
let clientId = '';
let required = false;
let loaded = false;
let failed = false;
let retryTimer;
let user = null;
let save = null;
let notice = '';
let isAdmin = false;
let buttonMounted = false;
let tab = 'singles';
let botLevel = 1;
let board = null;
let opener = null;

export const signedIn = () => Boolean(user);
/** True once the server has answered and this person may play: signed in, or sign-in is not set up on this server. */
export const playable = () => loaded && (!required || Boolean(user));

const DEFAULT_STATUS = 'Invite friends or fill the empty seats with bots.';
const LOCKED_STATUS = ['Loading…', 'Sign in with Google to play.', 'Could not reach Partners. Trying again…'];

async function api(path, body) {
  const response = await fetch(path, body === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'Something went wrong. Try again.');
  return data;
}

const say = text => { $('account-status').textContent = text; };

function render() {
  const banner = $('notice');
  banner.textContent = notice;
  banner.hidden = !notice;
  // Nothing to start or join until we know who this is: the buttons stay hidden until sign-in is done.
  const open = playable();
  $('create').hidden = !open;
  $('join').hidden = !open;
  $('lb-open').hidden = !user;
  const status = $('welcome-status');
  if (!open) status.textContent = failed ? LOCKED_STATUS[2] : loaded ? LOCKED_STATUS[1] : LOCKED_STATUS[0];
  else if (!status.textContent || LOCKED_STATUS.includes(status.textContent)) status.textContent = DEFAULT_STATUS;
  $('account').hidden = !clientId;
  if (!clientId) {
    document.dispatchEvent(new CustomEvent('partners:account'));
    return;
  }
  $('admin-link').hidden = !isAdmin;
  $('account-line').textContent = user
    ? `Signed in as ${user.name}. Your wins count on the leaderboards.`
    : 'Sign in with Google to play Partners.';
  $('signout').hidden = !user;
  $('rename').hidden = !user;
  if (!user) $('rename-form').hidden = true;
  $('g-btn').hidden = Boolean(user) || inApp;
  $('app-signin').hidden = Boolean(user) || !inApp;
  const replay = $('replay-open');
  replay.hidden = !user || !save;
  if (save) {
    const hours = Math.max(1, Math.ceil((save.expires - Date.now()) / 3600000));
    const winners = save.over && save.win !== null ? ` · ${save.names[save.win]} & ${save.names[save.win + 2]} won` : '';
    replay.textContent = `▶ Replay saved game${winners} (${hours} h left)`;
  }
  if (!user && !inApp) mountGoogleButton();
  document.dispatchEvent(new CustomEvent('partners:account'));
}

/** Reloads who is signed in and whether a saved game exists (called after saving). */
export async function refreshAccount() {
  try {
    const me = await api('/api/me');
    clientId = me.googleClientId;
    required = Boolean(me.signInRequired && me.googleClientId);
    user = me.user;
    save = me.save;
    notice = me.notice ?? '';
    isAdmin = Boolean(me.user?.admin);
    loaded = true;
    failed = false;
  } catch {
    // Unknown is not "signed in": stay locked and ask again shortly.
    failed = !loaded;
    clearTimeout(retryTimer);
    if (!loaded) retryTimer = setTimeout(refreshAccount, 4000);
  }
  render();
}

/** A small yes/no box inside the page (browsers' own confirm() boxes are unreliable inside the Android app). */
export function ask(text, yes = 'OK') {
  return new Promise(resolve => {
    const box = $('dialog');
    const before = document.activeElement;
    $('dialog-text').textContent = text;
    $('dialog-yes').textContent = yes;
    box.hidden = false;
    $('dialog-yes').focus();
    const done = answer => {
      box.hidden = true;
      $('dialog-yes').onclick = $('dialog-no').onclick = box.onclick = null;
      document.removeEventListener('keydown', keys, true);
      before?.focus?.();
      resolve(answer);
    };
    const keys = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      done(false);
    };
    document.addEventListener('keydown', keys, true);
    $('dialog-yes').onclick = () => done(true);
    $('dialog-no').onclick = () => done(false);
    box.onclick = event => { if (event.target === box) done(false); };
  });
}

let googleScript;
const loadGoogle = () => googleScript ??= new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.async = true;
  script.onload = resolve;
  script.onerror = () => { googleScript = null; reject(new Error('Could not load Google sign-in.')); };
  document.head.append(script);
});

async function mountGoogleButton() {
  if (buttonMounted) return;
  buttonMounted = true;
  try {
    await loadGoogle();
    globalThis.google.accounts.id.initialize({ client_id: clientId, callback: ({ credential }) => signIn(credential) });
    globalThis.google.accounts.id.renderButton($('g-btn'), { type: 'standard', theme: 'filled_blue', size: 'large', shape: 'pill', text: 'signin_with', width: 250 });
  } catch (error) {
    buttonMounted = false;
    say(error.message);
  }
}

async function signIn(credential) {
  say('Signing in…');
  try {
    await api('/api/auth/google', { credential });
    say('');
    await refreshAccount();
    if (!user) say('Sign-in did not go through. Try again.');
  } catch (error) {
    say(error.message);
  }
}

// The Android app does the Google part natively and hands the ID token back to this function.
globalThis.partnersGoogleToken = (credential, error) => {
  if (credential) signIn(credential);
  else say(error || 'Google sign-in was cancelled.');
};

$('app-signin').addEventListener('click', () => {
  say(googleSignIn(clientId) ? 'Opening Google…' : 'Update the Partners app to sign in with Google.');
});

$('signout').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', {});
    globalThis.google?.accounts?.id?.disableAutoSelect?.();
    user = null;
    save = null;
    isAdmin = false;
    say('');
    render();
  } catch (error) {
    say(error.message);
  }
});

// ---- rename ----
$('rename').addEventListener('click', () => {
  $('rename-form').hidden = false;
  $('rename-input').value = user?.name ?? '';
  $('rename-input').focus();
  $('rename-input').select();
});
$('rename-cancel').addEventListener('click', () => { $('rename-form').hidden = true; });
$('rename-form').addEventListener('submit', async event => {
  event.preventDefault();
  say('Saving…');
  try {
    user = (await api('/api/auth/rename', { name: $('rename-input').value })).user;
    $('rename-form').hidden = true;
    say('Name changed.');
    render();
  } catch (error) {
    say(error.message);
  }
});

// ---- saved game ----
$('replay-open').addEventListener('click', async () => {
  say('Loading your saved game…');
  try {
    const { save: full } = await api('/api/save');
    if (!full) {
      save = null;
      render();
      say('Your saved game has expired.');
      return;
    }
    say('');
    document.dispatchEvent(new CustomEvent('partners:replay', { detail: full }));
  } catch (error) {
    say(error.message);
  }
});

// ---- leaderboards ----
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function drawBoard() {
  for (const button of document.querySelectorAll('[data-lb-tab]')) {
    const active = button.dataset.lbTab === tab;
    button.setAttribute('aria-selected', String(active));
    button.classList.toggle('on', active);
  }
  $('lb-note').textContent = NOTES[tab];
  const levels = $('lb-levels');
  levels.hidden = tab !== 'bots';
  if (tab === 'bots') {
    levels.replaceChildren(...LEVELS.map((label, index) => {
      const chip = el('button', index === botLevel ? 'on' : '', label);
      chip.type = 'button';
      chip.addEventListener('click', () => { botLevel = index; drawBoard(); });
      return chip;
    }));
    levels.querySelector('.on')?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  }
  const list = $('lb-list');
  list.replaceChildren();
  const rows = (tab === 'bots' ? board?.bots?.[botLevel] : board?.[tab]) ?? [];
  if (!rows.length) {
    list.append(el('p', 'lb-empty', tab === 'bots' ? 'Nobody has won at this level yet.' : 'No ranked games yet. Win a game with friends to get on the board.'));
    return;
  }
  const items = el('ol', 'lb-rows');
  rows.forEach((row, index) => {
    const item = el('li', `lb-row${row.mine ? ' mine' : ''}`);
    item.append(
      el('span', 'lb-rank', String(index + 1)),
      el('span', 'lb-name', tab === 'pairs' ? row.names.join(' & ') : row.name),
      el('span', 'lb-score', `${row.wins}/${row.games}`),
      el('span', 'lb-rate', `${Math.round((row.wins / row.games) * 100)}%`),
    );
    items.append(item);
  });
  list.append(items);
}

async function openBoard() {
  opener = document.activeElement;
  $('lb').hidden = false;
  $('lb-close').focus();
  $('lb-list').replaceChildren(el('p', 'lb-empty', 'Loading…'));
  try {
    board = await api('/api/leaderboard');
    drawBoard();
  } catch (error) {
    $('lb-list').replaceChildren(el('p', 'lb-empty', error.message));
  }
}

function closeBoard() {
  $('lb').hidden = true;
  opener?.focus?.();
}

$('lb-open').addEventListener('click', openBoard);
$('lb-close').addEventListener('click', closeBoard);
$('lb').addEventListener('click', event => { if (event.target === $('lb')) closeBoard(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('lb').hidden) closeBoard(); });
for (const button of document.querySelectorAll('[data-lb-tab]')) {
  button.addEventListener('click', () => { tab = button.dataset.lbTab; drawBoard(); });
}

// Not awaited at the top level: the page paints first; the Create and Join buttons appear once this answers.
refreshAccount();
