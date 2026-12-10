import { createBoard } from './board.js';
import { IMG } from './assets.js';
import { autoMove, COL, lb, NM, opts, starter } from './rules.js';
import { createVoice } from './voice.js';
import { createLive } from './live.js';
import { blobToBase64, downloadBlob, winImage } from './share.js';
import { createSound, sentHome, snapshotSounds } from './sound.js';
import { HAPTICS, inApp, notify, saveImage, setActive, setVoice, vibrate } from './native.js';

const $ = id => document.getElementById(id);
const escape = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const SEATS = [0, 1, 2, 3];
const LEVELS = ['Normal', 'Hard', 'Master', 'Adaptive', 'Crazy', 'Tactical'];
const CODE_PATTERN = /^[2-9A-HJ-NP-Z]{10}$/;
const board = createBoard();
const sound = createSound();
// The live connection: the server pushes every change, so the page only asks now and then as a safety net.
const live = createLive({
  onRoom: next => { if (next.code === code) accept(next); },
  onVoice: message => voice.signal(message),
  onChange: () => { if (code && !pending && !polling) schedulePoll(); },
  onClosed: () => closedRoom(),
});
const voice = createVoice({
  endpoint: () => `/api/rooms/${code}`,
  live: { isOpen: () => live.isOpen(), send: message => live.send(message) },
  onChange: renderVoice,
  onSpeaking: (seat, on) => document.querySelector(`.pl[data-seat="${seat}"]`)?.classList.toggle('talking', on),
});

let room = null;
let code = normalizeCode(new URLSearchParams(location.search).get('room') ?? '');
let pending = false;
let polling = false;
let pollTimer;
let noticeTimer;
let resetTimer;
let level = 1;
let name = '';
let notice = '';
let lobbyKey = '';
let handKey = '';
let lastDeal = -1;
let selected = null;
let pawn = null;
let kbSeat = -1; // which colour the number keys 1-4 pick marbles from (Tab switches it)
let kbAdvance = false;
let options = [];
let choices = [];
let replaying = false;
let draft = null; // a 7 being spread over marbles on this screen only: { card, steps, pawns, r, used }
let autoTimer;
let session = 0; // bumps every time you leave a room, so answers still on their way from the old room are ignored
let leaveTimer;

import { ask, playable, refreshAccount, signedIn } from './account.js';

const RESUME_KEY = 'partners.resume';
function savedRoom() {
  try { return normalizeCode(localStorage.getItem(RESUME_KEY) ?? ''); } catch { return ''; }
}
function saveRoom(roomCode) {
  try { roomCode ? localStorage.setItem(RESUME_KEY, roomCode) : localStorage.removeItem(RESUME_KEY); } catch { /* storage unavailable */ }
}
/** Shows "Resume game" on the home screen while the last room you sat in is still going. */
function showResume() {
  const saved = savedRoom();
  const button = $('resume');
  button.hidden = !playable() || !CODE_PATTERN.test(saved) || Boolean(code);
  $('resume-code').textContent = saved;
}

function normalizeCode(input) {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

function roomURL(roomCode) {
  const url = new URL('/', location.origin);
  url.searchParams.set('room', roomCode);
  return url;
}

async function request(roomCode, action) {
  const path = `/api/rooms${roomCode ? `/${roomCode}` : ''}`;
  const response = await fetch(path, action ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action),
  } : {});
  const data = await response.json().catch(() => null);
  if (response.status === 401 && data?.signinRequired) {
    await refreshAccount(); // the home screen then asks for sign-in again (see the partners:account listener)
    throw Object.assign(new Error(data.error), { status: 401 });
  }
  if (!response.ok || !data) {
    if (data?.room && data.room.code === code) accept(data.room);
    throw Object.assign(new Error(data?.error ?? 'Could not connect to the room.'), { status: response.status });
  }
  return data;
}

function accept(next) {
  if (room && next.version <= room.version) return;
  const previous = room;
  if (!room) level = next.game.lv;
  if (next.game.phase !== 'swap' || next.selectedSwap !== null || room?.game.phase !== 'swap') clearSelection();
  room = next;
  code = room.code;
  saveRoom(room.seat >= 0 && room.game.phase !== 'over' ? code : savedRoom() === code ? '' : savedRoom());
  live.connect(code);
  voice.sync(room);
  $('welcome').hidden = true;
  $('table').hidden = false;
  $('room-code').textContent = code;
  document.title = `${code} · Partners`;
  if (replaying) return; // the replay repaints the table itself, then catches up with the live room
  const timing = render(Boolean(previous && previous.version + 1 === next.version));
  if (!previous) sound.play('join');
  else for (const { cue, delay } of snapshotSounds(previous, next, timing)) sound.play(cue, delay);
  if (previous) feedback(previous, next, timing);
  if (previous && previous.version + 1 === next.version && next.game.motion?.type === 'swap') flash(`🔀 Swap! ${next.game.log.replace(/^[^:]+: SWAP – /, '')}`);
  setActive(next.seat >= 0 && ['swap', 'play'].includes(next.game.phase));
}

/** Haptics for marbles sent home, and (inside the Android app, while it is in the background) turn alerts. */
function feedback(previous, next, { arrival = 0 } = {}) {
  const { game, seat } = next;
  const before = previous.game;
  const mine = id => seat >= 0 && Math.floor(id / 4) % 2 === seat % 2;
  const sent = previous.version + 1 === next.version ? sentHome(previous, next) : [];
  if (sent.length && !document.hidden) {
    // Only when you or your partner lose a marble, and once it has actually landed back home.
    if (sent.some(mine)) setTimeout(() => vibrate(HAPTICS.lost), arrival + 260);
  }
  if (!inApp || !document.hidden || seat < 0) return;
  if (game.phase === 'over' && before.phase !== 'over') {
    notify(seat % 2 === game.win ? 'You won! 🎉' : 'Game over', `${NM[game.win]} + ${NM[game.win + 2]} win.`, 'over');
  } else if (game.phase === 'play' && game.turn === seat && (before.phase !== 'play' || before.turn !== seat)) {
    notify('Your turn', game.log || 'It is your turn to play.', 'turn');
  } else if (game.phase === 'swap' && before.phase !== 'swap') {
    notify('New deal', 'Choose a card to give your partner.', 'swap');
  } else if (sentHome(previous, next).some(mine)) {
    notify('Marble sent home', game.log || 'One of your team’s marbles was sent home.', 'home');
  }
}

// While the live connection is up, polling is only a safety net. Without it we ask every couple of seconds (a little faster
// while a bot is about to move, because a bot only plays when somebody asks).
function pollDelay() {
  if (live.isOpen()) return document.hidden ? (inApp ? 15000 : 60000) : 30000;
  if (document.hidden) return inApp ? 3500 : 6000;
  return room?.botPending ? 900 : 2500;
}

function schedulePoll(delay) {
  clearTimeout(pollTimer);
  if (code) pollTimer = setTimeout(poll, delay ?? pollDelay());
}

async function poll() {
  if (!code || pending || polling) return schedulePoll();
  polling = true;
  const mine = session;
  let retry;
  try {
    const advance = room?.botPending && !live.isOpen(); // with the live connection the server moves the bots itself
    const next = await request(code, advance ? { type: 'advance', version: room.version } : null);
    if (mine !== session) return;
    accept(next);
    $('connection').textContent = '';
  } catch (error) {
    if (!room) {
      $('welcome-status').textContent = error.message;
      if (error.status === 404) {
        sound.play('error');
        if (savedRoom() === code) saveRoom('');
        code = '';
        showResume();
      }
    } else if (error.status === 404) {
      closedRoom();
    } else if (error.status !== 409) {
      $('connection').textContent = 'Connection interrupted. Reconnecting…';
      retry = 3500;
    }
  } finally {
    polling = false;
    if (mine === session) schedulePoll(retry);
  }
}

async function send(type, details = {}) {
  if (!room || pending) return;
  pending = true;
  const version = room.version;
  const deal = room.game.deals;
  const mine = session;
  try {
    try {
      const next = await request(code, { type, version, ...details });
      if (mine === session) accept(next);
    } catch (error) {
      const retrySwap = type === 'swap' && error.status === 409 && version < room.version &&
        room.game.phase === 'swap' && room.game.deals === deal && room.selectedSwap === null;
      if (!retrySwap) throw error;
      const again = await request(code, { type, version: room.version, ...details });
      if (mine === session) accept(again);
    }
    $('connection').textContent = '';
  } catch (error) {
    sound.play('error');
    flash(error.message);
  } finally {
    if (mine === session) { pending = false; schedulePoll(); }
  }
}

async function create() {
  if (pending || polling) return;
  sound.play('tap');
  clearTimeout(pollTimer);
  pending = true;
  const mine = session;
  $('create').disabled = true;
  $('welcome-status').textContent = 'Creating your room…';
  try {
    const next = await request('', { type: 'create', version: 0 });
    if (mine !== session) return;
    history.pushState({ room: true }, '', roomURL(next.code)); // so the phone's back key leads home
    accept(next);
  } catch (error) {
    sound.play('error');
    $('welcome-status').textContent = error.message;
  } finally {
    $('create').disabled = false;
    if (mine === session) { pending = false; if (room) schedulePoll(); }
  }
}

const leaveLabel = () => $('leave-label');
function resetLeaveButton() {
  clearTimeout(leaveTimer);
  leaveTimer = null;
  $('leave').classList.remove('confirm');
  leaveLabel().textContent = 'Partners';
}

/** Back to the home screen. In a running game it asks first (tap twice); a bot takes your seat so nobody is left waiting. */
async function leave() {
  if (watching) { stopWatching(); return; }
  if (!room && !code) return;
  const midGame = room && room.seat >= 0 && ['swap', 'play'].includes(room.game.phase);
  if (midGame && !leaveTimer) {
    $('leave').classList.add('confirm');
    leaveLabel().textContent = 'Leave game?';
    leaveTimer = setTimeout(resetLeaveButton, 3500);
    return;
  }
  resetLeaveButton();
  voice.leave();
  live.disconnect();
  const gone = room, goneCode = code;
  session++;
  clearTimeout(pollTimer);
  room = null; code = ''; pending = false; polling = false; replaying = false;
  lobbyKey = ''; handKey = ''; lastDeal = -1;
  clearSelection();
  setActive(false);
  saveRoom('');
  showResume();
  history.replaceState(null, '', '/');
  document.title = 'Partners';
  $('table').hidden = true;
  $('welcome').hidden = false;
  $('invite').value = '';
  $('welcome-status').textContent = 'You left the room. Create a new one or enter another code.';
  if (gone && gone.seat >= 0) {
    // tell the room, so a bot takes the seat (retry once if someone moved at the same moment)
    try { await request(goneCode, { type: 'leave', version: gone.version }); } catch (error) {
      if (error.status === 409) await request(goneCode, { type: 'leave', version: error.room?.version ?? (await request(goneCode)).version }).catch(() => {});
    }
  }
}

function clearSelection() {
  kbSeat = -1;
  draft = null;
  selected = null;
  pawn = null;
  options = [];
  choices = [];
}

/** The room was closed by an administrator (or deleted): go back to the home screen with a note. */
function closedRoom() {
  if (!room) return;
  room = { ...room, seat: -1 }; // nothing to confirm or tell the server: the room is gone
  leave().then(() => {
    $('welcome-status').textContent = 'That room was closed by an administrator.';
  });
}

function flash(message) {
  notice = message;
  clearTimeout(noticeTimer);
  if (room) renderActions();
  noticeTimer = setTimeout(() => {
    notice = '';
    if (room) renderActions();
  }, 4200);
}

function play(move) {
  if (pending || replaying || !options[move]) return;
  send('play', { card: selected, move });
}

/** One tap on a marble/choice: a 7 is only drafted here until it is complete or confirmed; everything else is sent. */
function choose(index) {
  if (draft) stepDraft(index);
  else play(index);
}

function stepDraft(index) {
  const move = options[index];
  if (!move || pending) return;
  const { game, seat } = room;
  draft.steps.push({ marble: move.h[0], n: move.n });
  draft.pawns = move.Q;
  draft.r -= move.n;
  draft.used.push(move.h[0]);
  choices = [];
  board.render({ ...game, pawns: draft.pawns, lm: move.h, motion: { type: 'move', path: move.path } }, seat, true);
  sound.play('split');
  if (draft.r <= 0) {
    send('split', { card: draft.card, steps: draft.steps }); // the last of the 7 is played: confirm automatically
    return;
  }
  pawn = null;
  options = opts({ pawns: draft.pawns, split: { r: draft.r, u: draft.used } }, seat, 'S');
  renderActions();
}

function confirmDraft() {
  if (!draft?.steps.length || pending) return;
  sound.play('tap');
  send('split', { card: draft.card, steps: draft.steps });
}

function cancelDraft() {
  if (!draft?.steps.length) return;
  const { game, seat } = room;
  sound.play('tap');
  draft = { card: draft.card, steps: [], pawns: game.pawns, r: 7, used: [] };
  choices = [];
  pawn = null;
  board.render(game, seat, false);
  options = opts(game, seat, 'S');
  renderActions();
}

function pick(index) {
  const { game, seat, selectedSwap } = room;
  if (pending || replaying || seat < 0 || !game.hand[index]) return;
  if (game.phase === 'swap') {
    if (selectedSwap !== null) return;
    sound.play('card');
    if (selected === index) send('swap', { card: index });
    else selected = index;
    renderActions();
    return;
  }
  if (game.phase !== 'play' || game.turn !== seat || game.split || Date.now() < board.animationUntil()) return;
  sound.play('card');
  if (selected === index) clearSelection();
  else {
    clearSelection();
    selected = index;
    const card = game.hand[index];
    options = opts(game, seat, card);
    const auto = autoMove(card, options);
    if (auto >= 0) play(auto);
    else if (!options.length) sound.play('error', 75);
    else if (card === 'S') draft = { card: index, steps: [], pawns: game.pawns, r: 7, used: [] };
  }
  renderActions();
}

function pickPawn(id) {
  const { game, seat } = room;
  if (pending || replaying || game.phase !== 'play' || game.turn !== seat || Date.now() < board.animationUntil()) return;
  if (!options.some(move => move.h.includes(id))) return;
  sound.play('tap');
  if (!game.split && game.hand[selected] === 'X') {
    if (pawn === id) { pawn = null; kbSeat = -1; }
    else if (pawn === null && options.some(move => move.h.includes(id))) { pawn = id; kbAdvance = true; }
    else {
      const index = options.findIndex(move => move.h.includes(pawn) && move.h.includes(id));
      if (index >= 0) play(index);
    }
  } else {
    const available = options.map((move, index) => ({ move, index })).filter(({ move }) => move.h[0] === id);
    if (available.length === 1) choose(available[0].index);
    else if (available.length > 1) choices = available;
  }
  renderActions();
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Saves a picture of the win screen (downloads it, or puts it in the gallery inside the Android app). */
async function shareWin() {
  if (!room || room.game.phase !== 'over') return;
  const button = document.querySelector('[data-action="share"]');
  if (button) button.disabled = true;
  try {
    const { game, seats } = room;
    const label = seat => seats[seat]?.name ?? NM[seat];
    const blob = await winImage({
      svgElement: document.querySelector('#bw svg'),
      win: game.win,
      names: [NM[game.win], NM[game.win + 2]],
      colors: COL,
      seatNames: [0, 1, 2, 3].map(label),
      bots: [0, 1, 2, 3].map(seat => Boolean(seats[seat]?.bot)),
      colorNames: NM,
      deals: game.deals,
    });
    const filename = `Partners-${NM[game.win]}-${NM[game.win + 2]}-win.png`;
    if (inApp && saveImage(filename, await blobToBase64(blob))) flash('Saved to your gallery (Pictures/Partners).');
    else {
      downloadBlob(blob, filename);
      flash(`Saved ${filename}`);
    }
    sound.play('tap');
  } catch {
    sound.play('error');
    flash('Could not make the picture. Try again.');
  } finally {
    if (button) button.disabled = false;
  }
}

/** When only one card in hand can be played, pick it for the player (and play it if it has nothing to choose). */
function scheduleAuto() {
  clearTimeout(autoTimer);
  const { game, seat } = room;
  if (seat < 0 || game.phase !== 'play' || game.turn !== seat || game.split || selected !== null || draft || pending || replaying) return;
  const playable = game.hand.map((card, index) => ({ index, moves: opts(game, seat, card) })).filter(entry => entry.moves.length);
  if (playable.length !== 1) return;
  const version = room.version;
  autoTimer = setTimeout(() => {
    if (!room || room.version !== version || selected !== null || draft || pending || replaying) return;
    pick(playable[0].index);
  }, Math.max(board.animationUntil() - Date.now(), 0) + 450);
}

/** Replays the last four plays on the board and centre pile. */
async function replay() {
  if (!room || replaying || pending) return;
  const moves = (room.game.h ?? []).slice(-4);
  if (!moves.length) {
    sound.play('error');
    flash('There are no moves to replay yet.');
    return;
  }
  replaying = true;
  clearSelection();
  const button = $('last-move');
  button.disabled = true;
  sound.play('tap');
  const { game, seat } = room;
  const shown = [];
  let id = 9000000;
  try {
    board.render({ ...game, pawns: moves[0].b, lm: [], motion: null, pl: [], phase: 'play', turn: moves[0].s }, seat, false);
    flash(`Replaying the last ${moves.length} move${moves.length > 1 ? 's' : ''}…`);
    await sleep(1000);
    for (const move of moves) {
      for (const card of move.c === 'drop' ? move.cs : [move.c]) shown.push({ c: card, k: move.s, id: id++ });
      board.render({ ...game, pawns: move.a, lm: move.lm ?? [], motion: move.motion, pl: [...shown], phase: 'play', turn: move.s }, seat, true);
      flash(move.log || `${NM[move.s]} played`);
      await sleep(Math.max(board.animationUntil() - Date.now(), 0) + 1200);
    }
  } finally {
    replaying = false;
    button.disabled = false;
    notice = '';
    clearTimeout(noticeTimer);
    render(false);
  }
}

function renderPanels() {
  const { game, seats, ready, seat } = room;
  const corners = board.corners();
  // Whoever plays first in this deal (the dealer rotates every third deal) wears the marker beside their name.
  const opener = game.deals > 0 && ['swap', 'play', 'over'].includes(game.phase) ? starter(game.deals) : -1;
  for (const index of SEATS) {
    const corner = corners[index];
    const panel = $(`p_${corner}`);
    const player = seats[index];
    const right = corner.endsWith('R');
    const swapping = game.phase === 'swap';
    const count = game.handCounts[index] - Number(swapping && ready[index]);
    const isTurn = game.phase === 'play' && game.turn === index;
    const cards = SEATS.map(card => `<i class="${card < count ? 'mc' : 'ms'}"></i>`);
    if (swapping && ready[(index + 2) % 4]) cards.push('<i class="mc inc" title="Card from partner"></i>');
    if (right) cards.reverse();
    const marker = index === opener ? '<b class="ball" title="Starts this deal" aria-label="starts this deal" style="background:radial-gradient(circle at 35% 30%,#fff9,var(--seat) 60%)"></b>' : '';
    const label = `<span class="nt">${escape(player?.name ?? NM[index])}${index === seat ? ' (you)' : ''}</span>`;
    panel.dataset.seat = index;
    panel.className = `pl ${right ? 'r' : 'l'}${isTurn ? ' tn' : ''}${voice.state().talking.includes(index) ? ' talking' : ''}`;
    panel.style.setProperty('--seat', COL[index]);
    panel.innerHTML = `<div class="seat-marker" aria-hidden="true">${NM[index][0]}</div><div class="pi"><div class="nm${index === seat ? ' you' : ''}">${right ? marker + label : label + marker}</div><div class="cr" aria-label="${count} cards">${cards.join('')}</div></div>`;
  }
}

function renderHand() {
  const { game, seat, selectedSwap, ready } = room;
  const hand = $('hd');
  const swapping = game.phase === 'swap';
  hand.style.setProperty('--seat', seat >= 0 ? COL[seat] : '#06245c');
  hand.className = `cards${seat >= 0 ? ' mine' : ''}${swapping && seat >= 0 && selectedSwap === null ? ' yel' : ''}`;
  const key = JSON.stringify([game.phase, game.deals, seat, game.hand, selectedSwap, ready[(seat + 2) % 4]]);
  if (key === handKey) return;
  handKey = key;
  hand.hidden = seat < 0 || !['play', 'swap'].includes(game.phase);
  if (hand.hidden) {
    if (game.phase === 'lobby') lastDeal = -1;
    hand.replaceChildren();
    return;
  }
  const newDeal = lastDeal !== game.deals;
  lastDeal = game.deals;
  const cards = game.hand.flatMap((card, index) => swapping && selectedSwap === index ? [] : [
    `<button class="cd${newDeal ? ' deal' : ''}" type="button" data-card="${index}" data-key="${index + 1}" style="--i:${index}" aria-label="${escape(lb(card))}"><img src="${IMG.cards[card]}" alt=""></button>`,
  ]);
  if (swapping && ready[(seat + 2) % 4]) cards.push(`<span class="cd inc"><img src="${IMG.back}" alt="Card from your partner"></span>`);
  while (cards.length < 4) cards.push('<span class="cd es" aria-hidden="true"></span>');
  hand.style.setProperty('--n', String(cards.length)); // the fan is centred on however many cards there are
  hand.innerHTML = cards.join('');
}

/** Marbles that can be picked right now (for a swap, narrowed to the first marble once it is chosen). */
function currentTargets() {
  const { game, seat } = room;
  const targets = new Set();
  if (game.phase !== 'play' || game.turn !== seat) return targets;
  const swapMarbles = !game.split && game.hand[selected] === 'X';
  for (const move of options) {
    if (!swapMarbles || pawn === null || move.h.includes(pawn)) for (const id of move.h) targets.add(id);
  }
  return targets;
}

/** Colours that have a pickable marble, starting with your own, so Tab cycles you -> next player -> ... */
function keyColours(targets) {
  const seat = Math.max(room.seat, 0);
  return [...new Set([...targets].map(id => id >> 2))].sort((a, b) => ((a - seat + 4) % 4) - ((b - seat + 4) % 4));
}

function renderActions() {
  const { game, seat, selectedSwap, seats } = room;
  const mine = game.phase === 'play' && game.turn === seat;
  const swapping = game.phase === 'swap';
  const swapMarbles = !game.split && game.hand[selected] === 'X';
  const targets = currentTargets();
  const colours = keyColours(targets);
  if (kbAdvance && pawn !== null) {
    // after the first marble of a swap, the number keys move on to the next colour (Tab still switches)
    const next = colours.find(colour => colour !== pawn >> 2);
    if (next !== undefined) kbSeat = next;
  }
  kbAdvance = false;
  if (!colours.includes(kbSeat)) kbSeat = colours[0] ?? -1;
  for (let id = 0; id < 16; id++) {
    const marble = $(`mb${id}`);
    marble.classList.toggle('on', targets.has(id));
    marble.classList.toggle('kbk', targets.has(id) && id >> 2 === kbSeat);
    marble.classList.toggle('lm', !targets.size && game.lm.includes(id));
    marble.setAttribute('tabindex', targets.has(id) ? '0' : '-1');
    marble.setAttribute('aria-disabled', String(!targets.has(id)));
  }
  for (const button of $('hd').querySelectorAll('button')) {
    const active = selected === Number(button.dataset.card);
    button.classList.toggle('on', active);
    button.setAttribute('aria-pressed', String(active));
    button.disabled = swapping ? selectedSwap !== null : !mine || Boolean(game.split) || Boolean(draft?.steps.length);
  }

  const noMove = mine && !game.split && game.hand.every(card => !opts(game, seat, card).length);
  let message = 'Waiting for players';
  if (game.phase === 'over') message = 'Game over';
  if (swapping) message = seat < 0 ? 'Players are swapping cards' : selectedSwap !== null ? 'Waiting for the others…' : selected === null ? 'Choose a card for your partner' : 'Tap again to give this card';
  if (game.phase === 'play') {
    if (!mine) message = `${seats[game.turn]?.name ?? NM[game.turn]} is playing`;
    else if (draft) message = draft.steps.length ? `Split 7 · ${draft.r} left – next marble, or Confirm / Cancel` : 'Split 7 – select a marble';
    else if (game.split) message = `Split 7 · ${game.split.r} steps left`;
    else if (noMove) message = 'No legal move – your hand is dropped automatically';
    else if (selected === null) message = 'Select a card';
    else if (!options.length) message = 'No legal move with that card';
    else if (swapMarbles) message = pawn === null ? 'Select two marbles' : 'Select the second marble';
    else message = 'Select a marble';
  }
  if (mine && colours.length > 1 && document.documentElement.classList.contains('kb')) message += ` · Tab: colour (${NM[kbSeat]})`;
  const text = notice || message;
  if ($('st').textContent !== text) $('st').textContent = text;
  $('dkn').textContent = game.deckCount;

  let buttons = '';
  if (mine && choices.length) buttons = choices.map(({ move, index }, position) => `<button type="button" data-move="${index}"><span class="kk">${position + 1}</span>${escape(move.lab.replace(/^\S+ /, ''))}</button>`).join('');
  if (mine && draft?.steps.length) buttons += '<button type="button" data-action="split-confirm">Confirm</button><button type="button" data-action="split-cancel">Cancel</button>';
  if (swapping && selected !== null && selectedSwap === null && seat >= 0) buttons = '<button type="button" data-action="swap">Give card to partner</button>';
  if ($('ch').innerHTML !== buttons) $('ch').innerHTML = buttons;
}

function renderVoice(state) {
  setVoice(state.joined);
  if (!room) return;
  const seated = room.seat >= 0;
  const mic = $('mic');
  mic.hidden = !seated;
  $('voice-more').hidden = !seated;
  if (!seated) {
    $('voice-panel').hidden = true;
    return;
  }
  const mode = !state.enabled ? 'off' : !state.joined ? 'idle' : state.locked ? 'locked' : state.muted ? 'muted' : 'live';
  const label = {
    off: 'Voice chat is turned off by the host',
    idle: 'Join voice chat',
    locked: 'The host has muted everyone',
    muted: 'Unmute your microphone',
    live: 'Mute your microphone',
  }[mode];
  mic.dataset.state = mode;
  mic.setAttribute('aria-label', label);
  mic.title = label;
  const names = state.connected.map(seat => room.seats[seat]?.name ?? NM[seat]);
  let status = state.error || (!state.enabled ? 'The host has turned voice chat off.'
    : !state.joined ? 'Voice chat is off for you. Tap the microphone to join.'
    : `${state.locked ? 'Muted by the host. ' : state.muted ? 'You are muted. ' : 'Your microphone is on. '}${names.length ? `Talking with ${names.join(', ')}.` : 'Waiting for others to join voice…'}`);
  if (state.connecting.length) status += ' Connecting…';
  $('voice-status').textContent = status;
  $('voice-leave').hidden = !state.joined;
  $('voice-host').hidden = !room.host;
  $('voice-toggle').textContent = room.voice.on ? 'Turn voice off for the room' : 'Turn voice on for the room';
  $('voice-mute-all').disabled = room.voice.muted;
  $('voice-unmute-all').disabled = !room.voice.muted;
  for (const seat of [0, 1, 2, 3]) document.querySelector(`.pl[data-seat="${seat}"]`)?.classList.toggle('talking', state.talking.includes(seat));
}

function renderLobby() {
  const { game, seats, seat, host } = room;
  const key = JSON.stringify([game.phase, game.win, seats, seat, host, level, signedIn()]);
  if (key === lobbyKey) return;
  lobbyKey = key;
  const overlay = $('ov');
  overlay.hidden = !['lobby', 'over'].includes(game.phase);
  if (overlay.hidden) {
    overlay.replaceChildren();
    return;
  }
  if (game.phase === 'over') {
    overlay.innerHTML = `<div class="box"><p class="eyebrow">Game over</p><h2>${NM[game.win]} + ${NM[game.win + 2]} win!</h2><div class="win-actions"><button type="button" data-action="share">Share</button>${signedIn() && seat >= 0 ? '<button type="button" data-action="save-game">Save game</button>' : ''}${host ? '<button type="button" data-action="reset">Play again</button>' : ''}</div>${host ? '' : '<p>The host can start another round.</p>'}</div>`;
    return;
  }
  const nameInput = $('player-name');
  const caret = document.activeElement === nameInput ? nameInput?.selectionStart : null;
  const availability = SEATS.map(index => {
    const player = seats[index];
    const ownSeat = seat === index;
    return `<button type="button" class="seat" data-seat="${index}" ${player && !player.bot && !ownSeat ? 'disabled' : ''} style="--seat:${COL[index]}"><strong>${player && !player.bot ? escape(player.name) : NM[index]}</strong><small>${ownSeat ? 'Your seat' : player?.bot ? 'Bot · take seat' : player ? 'Player' : 'Open seat'}</small></button>`;
  }).join('');
  const botLevel = `<label class="lv" for="bot-level">Bot level</label><select id="bot-level" data-bot-level>${LEVELS.map((label, index) => `<option value="${index}"${level === index ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
  overlay.innerHTML = `<div class="box lobby"><div class="lobby-body"><p class="eyebrow">Room lobby</p><h2>Pick your seat</h2><p class="teams">Yellow + Blue <span>vs.</span> Green + Red</p>
    ${signedIn() ? '' : `<label class="sr-only" for="player-name">Your name</label><input id="player-name" placeholder="Your name" autocomplete="nickname" maxlength="14" value="${escape(name || seats[seat]?.name || '')}">`}
    <div class="seat-grid">${availability}</div>
    ${host ? `<div class="lobby-level">${botLevel}</div>` : '<p class="teams">Waiting for the host to start.</p>'}</div>
    ${host ? `<div class="lobby-actions"><button type="button" data-action="fill" ${seats.every(Boolean) ? 'disabled' : ''}>Fill with bots</button><button class="primary" type="button" data-action="start" ${seats.every(Boolean) && seat >= 0 ? '' : 'disabled'}>Start game</button></div>` : ''}</div>`;
  if (caret !== null) {
    $('player-name').focus();
    $('player-name').setSelectionRange(caret, caret);
  }
}

function render(sequential) {
  const { game, seat, host } = room;
  if (game.phase === 'play' && game.turn === seat && game.split) options = opts(game, seat, 'S');
  const timing = board.render(game, seat, sequential);
  renderPanels();
  renderLobby();
  renderHand();
  renderActions();
  updateSaveButton();
  scheduleAuto();
  $('reset').hidden = !host || game.phase === 'lobby' || game.phase === 'over';
  return timing;
}

$('table').addEventListener('click', event => {
  if (!room || !(event.target instanceof Element)) return;
  const item = event.target.closest('[data-seat],[data-level],[data-card],[data-pawn],[data-move],[data-action]');
  if (!item) return;
  const data = item.dataset;
  if (data.seat !== undefined) send('sit', { seat: Number(data.seat), name: $('player-name')?.value ?? '' }); // signed in: the server uses the account name
  if (data.level !== undefined) {
    sound.play('tap');
    level = Number(data.level);
    renderLobby();
    $('ov').querySelector(`[data-level="${level}"]`)?.focus();
  }
  if (data.card !== undefined) pick(Number(data.card));
  if (data.pawn !== undefined) pickPawn(Number(data.pawn));
  if (data.move !== undefined) {
    sound.play('tap');
    choose(Number(data.move));
  }
  if (data.action === 'share') shareWin();
  if (data.action === 'save-game') saveGame();
  if (data.action === 'split-confirm') confirmDraft();
  if (data.action === 'split-cancel') cancelDraft();
  if (data.action === 'start') send('start', { level });
  if (data.action === 'swap') send('swap', { card: selected });
  if (['fill', 'pass', 'reset'].includes(data.action)) send(data.action);
});
$('table').addEventListener('change', event => {
  if (!(event.target instanceof HTMLSelectElement) || event.target.id !== 'bot-level') return;
  sound.play('tap');
  level = Number(event.target.value);
  renderLobby();
  $('bot-level')?.focus();
});
$('table').addEventListener('keydown', event => {
  if (!(event.target instanceof Element) || !['Enter', ' '].includes(event.key)) return;
  const marble = event.target.closest('[data-pawn][tabindex="0"]');
  if (!marble) return;
  event.preventDefault();
  pickPawn(Number(marble.dataset.pawn));
});
$('table').addEventListener('input', event => {
  if (event.target.id === 'player-name') name = event.target.value;
});
$('last-move').addEventListener('click', replay);
$('mic').addEventListener('click', async () => {
  const state = voice.state();
  if (!state.enabled) return flash('The host has turned voice chat off.');
  sound.play('tap');
  if (!state.joined) await voice.join();
  else if (state.locked) flash('The host has muted everyone.');
  else voice.toggleMute();
});
$('voice-more').addEventListener('click', () => {
  const panel = $('voice-panel');
  panel.hidden = !panel.hidden;
  $('voice-more').setAttribute('aria-expanded', String(!panel.hidden));
  sound.play('tap');
});
$('voice-leave').addEventListener('click', () => { sound.play('tap'); voice.leave(); });
$('voice-mute-all').addEventListener('click', () => { sound.play('tap'); send('voice', { muted: true }); });
$('voice-unmute-all').addEventListener('click', () => { sound.play('tap'); send('voice', { muted: false }); });
// The header's ⋯ menu (sound, voice, save, reset) and the dismissible toasts (voice, invite).
const menu = $('menu');
const setMenu = open => {
  menu.hidden = !open;
  $('menu-btn').setAttribute('aria-expanded', String(open));
};
$('menu-btn').addEventListener('click', event => {
  event.stopPropagation();
  setMenu(menu.hidden);
});
menu.addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest('button') : null;
  if (button && !(button.id === 'reset' && resetTimer)) setMenu(false); // Reset stays open for its "Confirm reset" tap
});
document.addEventListener('click', event => {
  if (!menu.hidden && event.target instanceof Element && !menu.contains(event.target)) setMenu(false);
});
const closeToast = id => {
  $(id).hidden = true;
  for (const toggle of [$('share'), $('voice-more')]) if (toggle.getAttribute('aria-controls') === id || (id === 'voice-panel' && toggle.id === 'voice-more')) toggle.setAttribute('aria-expanded', 'false');
};
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => closeToast(button.dataset.close));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  setMenu(false);
  closeToast('voice-panel');
  closeToast('invite-panel');
});
$('voice-toggle').addEventListener('click', () => { sound.play('tap'); send('voice', { on: !room.voice.on }); });
addEventListener('pagehide', () => voice.leave(false));
$('reset').addEventListener('click', () => {
  sound.play('tap');
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
    $('reset').textContent = 'Reset game';
    send('reset');
    return;
  }
  $('reset').textContent = 'Confirm reset';
  resetTimer = setTimeout(() => {
    resetTimer = null;
    $('reset').textContent = 'Reset game';
  }, 4000);
});
const PARTNERS_LINK = 'https://tinyurl.com/partnersbysage';

/** Copies text to the clipboard. Falls back to a hidden text box for browsers/WebViews without navigator.clipboard. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.append(box);
    box.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    box.remove();
    return ok;
  }
}

let inviteTimer;
function inviteMessage(text) {
  $('invite-status').textContent = text;
  clearTimeout(inviteTimer);
  inviteTimer = setTimeout(() => { $('invite-status').textContent = ''; }, 3500);
}

$('share').addEventListener('click', () => {
  const panel = $('invite-panel');
  panel.hidden = !panel.hidden;
  $('share').setAttribute('aria-expanded', String(!panel.hidden));
  $('invite-status').textContent = '';
  sound.play('tap');
});
$('invite-room').addEventListener('click', async () => {
  sound.play('tap');
  inviteMessage(await copyText(code) ? `Room code copied: ${code}` : `Room code: ${code}`);
});
$('invite-app').addEventListener('click', async () => {
  sound.play('tap');
  inviteMessage(await copyText(PARTNERS_LINK) ? 'Partners link copied.' : PARTNERS_LINK);
});
$('welcome-invite').addEventListener('click', async () => {
  sound.play('tap');
  $('welcome-status').textContent = await copyText(PARTNERS_LINK) ? 'Partners link copied. Send it to your friends.' : PARTNERS_LINK;
});
$('create').addEventListener('click', create);
$('resume').addEventListener('click', () => {
  const saved = savedRoom();
  if (pending || polling || !CODE_PATTERN.test(saved)) return;
  sound.play('tap');
  clearTimeout(pollTimer);
  code = saved;
  history.pushState({ room: true }, '', roomURL(code));
  $('resume').hidden = true;
  $('welcome-status').textContent = 'Resuming your game…';
  poll();
});
$('join').addEventListener('submit', event => {
  event.preventDefault();
  if (pending || polling) return;
  const nextCode = normalizeCode($('invite').value);
  if (!CODE_PATTERN.test(nextCode)) {
    sound.play('error');
    $('welcome-status').textContent = 'Enter the 10-character room code.';
    return;
  }
  sound.play('tap');
  clearTimeout(pollTimer);
  code = nextCode;
  history.pushState({ room: true }, '', roomURL(code));
  $('welcome-status').textContent = 'Opening your room…';
  poll();
});
// Keyboard (Windows/PC): 1-4 pick cards, then marbles; Tab switches colour for a swap; Esc steps back.
const fineInput = matchMedia('(hover: hover) and (pointer: fine)');
const markKeyboard = () => document.documentElement.classList.add('kb');
if (fineInput.matches) markKeyboard();
document.addEventListener('keydown', event => {
  if (watching) {
    if (event.ctrlKey || event.metaKey || event.altKey || (event.target instanceof Element && event.target.closest('input, textarea, select'))) return;
    const action = { ArrowRight: 'next', ArrowLeft: 'prev', ' ': 'play', Escape: 'close', Home: 'start' }[event.key];
    if (!action || (event.key === ' ' && event.target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    watchControl(action);
    return;
  }
  if (!room || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
  const { game, seat } = room;
  if (seat < 0 || !['swap', 'play'].includes(game.phase)) return;
  const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
  if (!digit && !['Tab', 'Escape', 'Enter'].includes(event.key)) return;
  if (pending || replaying) return;
  if (digit || event.key === 'Tab') markKeyboard();
  const mine = game.phase === 'play' && game.turn === seat;

  if (event.key === 'Escape') {
    if (!mine || game.split || selected === null) return;
    event.preventDefault();
    if (draft?.steps.length) cancelDraft();
    else { sound.play('tap'); clearSelection(); renderActions(); }
    return;
  }
  if (event.key === 'Enter') {
    if (event.target !== document.body) return; // on a focused button/marble Enter already does its own thing
    if (mine && draft?.steps.length) { event.preventDefault(); confirmDraft(); }
    else if (game.phase === 'swap' && selected !== null && room.selectedSwap === null) { event.preventDefault(); send('swap', { card: selected }); }
    return;
  }

  const targets = mine ? currentTargets() : new Set();
  if (event.key === 'Tab') {
    const colours = keyColours(targets);
    if (colours.length < 2) return; // nothing to switch: Tab keeps its normal job
    event.preventDefault();
    const at = Math.max(colours.indexOf(kbSeat), 0);
    kbSeat = colours[(at + (event.shiftKey ? colours.length - 1 : 1)) % colours.length];
    sound.play('tap');
    renderActions();
    return;
  }

  event.preventDefault();
  if (mine && choices.length) { // one marble with several ways to move: the numbers pick the way
    if (choices[digit - 1]) { sound.play('tap'); choose(choices[digit - 1].index); }
    return;
  }
  if (mine && targets.size && (selected !== null || game.split || draft)) { // pick a marble of the shown colour
    const id = kbSeat * 4 + digit - 1;
    if (digit <= 4 && targets.has(id)) pickPawn(id);
    return;
  }
  if (digit <= 4 && game.hand[digit - 1]) pick(digit - 1); // otherwise the numbers pick cards
});
// ---- saving a game, and watching a saved one from the first move ----
function updateSaveButton() {
  $('save-game').hidden = Boolean(watching) || !(room && room.seat >= 0 && signedIn() && (room.game.phase === 'over' || room.game.h?.length));
}

async function saveGame() {
  if (!room || pending || room.seat < 0) return;
  if (!await ask('Save this game so you can replay it from the very first move? It replaces your previous saved game and is kept for 24 hours.', 'Save game')) return;
  if (!room) return;
  try {
    await request(code, { type: 'save', version: room.version });
    sound.play('tap');
    flash('Saved for 24 hours. Replay it from the home screen.');
    refreshAccount();
  } catch (error) {
    sound.play('error');
    flash(error.message);
  }
}

let watching = null; // a saved game being replayed on this screen: { save, i (moves shown), playing, speed, timer }

function watchPanels() {
  const { save, i } = watching;
  const mover = i > 0 ? save.rec[i - 1].s : -1;
  const corners = board.corners();
  for (const index of SEATS) {
    const corner = corners[index];
    const panel = $(`p_${corner}`);
    const right = corner.endsWith('R');
    const shown = save.names[index] ?? NM[index];
    const tag = save.bots[index] && !/^bot\b/i.test(shown) ? ' (bot)' : '';
    panel.dataset.seat = index;
    panel.className = `pl ${right ? 'r' : 'l'}${index === mover ? ' tn' : ''}`;
    panel.style.setProperty('--seat', COL[index]);
    panel.innerHTML = `<div class="seat-marker" aria-hidden="true">${NM[index][0]}</div><div class="pi"><div class="nm${index === save.seat ? ' you' : ''}"><span class="nt">${escape(shown)}${tag}${index === save.seat ? ' (you)' : ''}</span></div></div>`;
  }
}

function watchControls() {
  const { save, i, playing, speed } = watching;
  const atEnd = i >= save.rec.length;
  $('ch').innerHTML = `<button type="button" data-watch="start" aria-label="Back to the start" ${i === 0 ? 'disabled' : ''}>⏮</button>`
    + `<button type="button" data-watch="prev" aria-label="Previous move" ${i === 0 ? 'disabled' : ''}>‹</button>`
    + `<button type="button" data-watch="play">${playing ? '⏸ Pause' : atEnd ? '↺ Again' : '▶ Play'}</button>`
    + `<button type="button" data-watch="next" aria-label="Next move" ${atEnd ? 'disabled' : ''}>›</button>`
    + `<button type="button" data-watch="speed" aria-label="Speed">${speed}×</button>`
    + '<button type="button" data-watch="close">Close</button>';
}

/** Shows the board after `index` moves of the saved game. */
function watchShow(index, animate) {
  const { save } = watching;
  const { rec } = save;
  watching.i = Math.max(0, Math.min(rec.length, index));
  const { i } = watching;
  const entry = rec[i - 1];
  // the centre pile: the four cards handed over in a card exchange, then every card played after that
  const pile = [];
  let id = 9000000;
  for (const move of rec.slice(0, i)) {
    if (move.x) {
      pile.length = 0;
      for (const [giver, , card] of move.g) pile.push({ c: card, k: giver, id: id++ });
    } else {
      for (const card of move.c === 'drop' ? move.cs ?? [] : [move.c]) pile.push({ c: card, k: move.s, id: id++ });
    }
  }
  const pl = pile.slice(-4);
  board.render({ phase: 'play', turn: entry?.s ?? -1, pawns: entry ? entry.a : SEATS.map(() => Array(4).fill(-1)), lm: entry?.lm ?? [], motion: entry?.m ?? null, pl, kd: 0, win: null }, save.seat, animate);
  watchPanels();
  $('dkn').textContent = '';
  const finished = i === rec.length && save.over && save.win !== null;
  const exchange = entry?.x ? `Deal ${entry.d}, cards exchanged: ${entry.g.map(([giver, taker, card]) => `${save.names[giver]} gave ${lb(card)} to ${save.names[taker]}`).join(' · ')}` : '';
  $('st').textContent = i === 0 ? 'Start of the game' : `${i}/${rec.length} · ${exchange || entry.l || ''}${finished ? ` · ${NM[save.win]} + ${NM[save.win + 2]} win!` : ''}`;
  watchControls();
}

function watchStep() {
  if (!watching?.playing) return;
  if (watching.i >= watching.save.rec.length) {
    watching.playing = false;
    watchControls();
    return;
  }
  watchShow(watching.i + 1, true);
  watching.timer = setTimeout(watchStep, Math.max(board.animationUntil() - Date.now(), 0) + 1000 / watching.speed);
}

function watchControl(action) {
  if (!watching) return;
  const pause = () => { watching.playing = false; clearTimeout(watching.timer); };
  if (action === 'close') return stopWatching();
  if (action === 'start') { pause(); watchShow(0, false); }
  else if (action === 'prev') { pause(); watchShow(watching.i - 1, false); }
  else if (action === 'next') { pause(); watchShow(watching.i + 1, true); }
  else if (action === 'speed') { watching.speed = watching.speed === 1 ? 2 : watching.speed === 2 ? 4 : 1; watchControls(); }
  else if (action === 'play') {
    if (watching.playing) { pause(); watchControls(); return; }
    if (watching.i >= watching.save.rec.length) watchShow(0, false);
    watching.playing = true;
    watchStep();
  }
  sound.play('tap');
}

function watch(save) {
  if (room || watching || !save?.rec?.length) return;
  watching = { save, i: 0, playing: false, speed: 1, timer: null };
  $('welcome').hidden = true;
  $('table').hidden = false;
  for (const id of ['share', 'hd', 'ov', 'last-move', 'save-game']) $(id).hidden = true;
  $('room-code').textContent = 'Replay';
  document.title = 'Replay · Partners';
  watchShow(0, false);
}

function stopWatching() {
  if (!watching) return;
  clearTimeout(watching.timer);
  watching = null;
  $('ch').replaceChildren();
  $('st').textContent = '';
  $('share').hidden = false;
  $('last-move').hidden = false;
  lobbyKey = '';
  handKey = '';
  $('table').hidden = true;
  $('welcome').hidden = false;
  document.title = 'Partners';
  refreshAccount();
}

$('ch').addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest('[data-watch]') : null;
  if (button && watching) watchControl(button.dataset.watch);
});
$('save-game').addEventListener('click', () => { sound.play('tap'); saveGame(); });
document.addEventListener('partners:replay', event => watch(event.detail));
document.addEventListener('partners:account', () => {
  if (!playable()) { if (begun && (room || code)) signedOut(); return; } // before start-up an invite link in the address is kept for after sign-in
  begin();
  showResume();
  if (room) { lobbyKey = ''; renderLobby(); updateSaveButton(); }
});

/** Signed out (the login ended or was revoked) while on a room: back to the home screen, where sign-in is asked for. */
function signedOut() {
  if (room) room = { ...room, seat: -1 }; // nothing to tell the room: it would not answer us now
  live.disconnect();
  voice.leave();
  session++;
  clearTimeout(pollTimer);
  room = null; code = ''; pending = false; polling = false; replaying = false;
  lobbyKey = ''; handKey = ''; lastDeal = -1;
  clearSelection();
  setActive(false);
  history.replaceState(null, '', '/');
  document.title = 'Partners';
  $('table').hidden = true;
  $('welcome').hidden = false;
  $('invite').value = '';
}

document.addEventListener('click', () => sound.unlock(), true);
document.addEventListener('keydown', event => {
  if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) sound.unlock();
}, true);
const soundButtons = [$('welcome-sound'), $('sound')];
for (const button of soundButtons) button.addEventListener('click', () => {
  const enabled = !sound.enabled();
  sound.setEnabled(enabled);
  for (const control of soundButtons) {
    control.setAttribute('aria-pressed', String(enabled));
    control.title = enabled ? 'Mute game sound' : 'Unmute game sound';
  }
  $('sound-label').textContent = enabled ? 'Sound on' : 'Sound off';
  if (enabled) sound.play('tap');
});
$('leave').addEventListener('click', () => { sound.play('tap'); leave(); });
// the phone's back key / browser back: ask first when a game is running, otherwise go home
window.addEventListener('popstate', () => {
  if (!code) return;
  if (room && room.seat >= 0 && ['swap', 'play'].includes(room.game.phase) && !leaveTimer) history.pushState({ room: true }, '', roomURL(code));
  leave();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && code) live.ensure();
  if (!document.hidden && code && !pending) schedulePoll(0);
});
// Opening an invite link or going back to a game waits until the player is signed in (begin() runs from the account listener).
let begun = false;
function begin() {
  if (begun) return;
  begun = true;
  startUp();
}
function startUp() {
if (CODE_PATTERN.test(code)) {
  $('invite').value = code;
  $('welcome-status').textContent = 'Opening your room…';
  poll();
} else if (code) {
  $('welcome-status').textContent = 'That room code is not valid.';
  code = '';
} else if (CODE_PATTERN.test(savedRoom())) {
  // the app was closed mid-game: go straight back to the table (leaving on purpose clears the saved code)
  code = savedRoom();
  history.replaceState({ room: true }, '', roomURL(code));
  $('welcome-status').textContent = 'Resuming your game…';
  poll();
}
showResume();
}
