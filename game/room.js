import { deal, lb, NM, nxt, opts, push, starter } from '../public/game/rules.js';
import { LADDER, makeAI } from './ai/brain.js';
import { recordMove } from './ai/trace.js';
import { LV, shippedNet } from './bot.js';

// The bot behind a room. Rooms inject their own (the shared brain plus what this room's humans taught it, see room-api.js);
// tests and simulations inject others. The default is the brain that ships with the app.
export const defaultAI = {
  pass: (game, seat) => makeAI({ net: shippedNet, lv: game.lv }).pass(game, seat),
  choose: (game, seat) => makeAI({ net: shippedNet, lv: game.lv }).choose(game, seat),
};


const SEATS = [0, 1, 2, 3];
const BOT_DELAY = 1400;
const MAX_RECORDED = 900;

export class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireAction(condition, status, message) {
  if (!condition) throw new RoomError(status, message);
}

export function newGame() {
  return {
    phase: 'lobby', hands: SEATS.map(() => []), pawns: SEATS.map(() => Array(4).fill(-1)),
    turn: 0, deals: 0, split: null, log: '', win: null, pl: [], pid: 0, lm: [], kd: 0,
    dk: [], ds: [], lv: 1, motion: null, h: [], rec: [],
  };
}

/**
 * What a room keeps for the bots: only this game's positions (so the finished game can be learned from).
 * Everything the bots *learn* — the shared brain, how the humans play, how hard Adaptive has become — is shared by
 * all rooms and lives in the database (see ai/brain-store.js), so a new room starts with all of it.
 */
export function newLearn() {
  return { trace: [], pending: false, climb: false };
}

/** True when the team with more humans beat the team with fewer (even teams, e.g. 2 humans vs 2 humans, don't count). */
export function humansBeatBots(seats, winner) {
  const humans = team => [team, team + 2].filter(seat => seats[seat]?.guest).length;
  return humans(winner) > humans(1 - winner);
}

/** Adaptive difficulty only ever goes up: a rung each time humans beat the bots, never down. */
export function ratchet(pressure, seats, winner) {
  const top = LADDER.length - 1;
  return humansBeatBots(seats, winner) ? Math.min(top, pressure + 1) : Math.min(top, pressure);
}

export function createRoom(owner) {
  return { owner, seats: SEATS.map(() => null), swaps: SEATS.map(() => null), game: newGame(), botAt: null, learn: newLearn() };
}

// Voice chat is peer to peer; the room only holds the host's switches: voice on/off, and "everyone muted".
export const voiceOf = state => ({ on: state.voice?.on !== false, muted: state.voice?.muted === true });

export function roomView({ code, version, state }, guest) {
  const { game, seats, swaps, owner, botAt } = state;
  const seat = seats.findIndex(entry => entry?.guest === guest);
  const { hands, dk, ds, rec, ...publicGame } = game;
  return {
    code, version, seat, host: owner === guest, botPending: botAt !== null, voice: voiceOf(state),
    seats: seats.map(entry => entry && { name: entry.name, bot: entry.guest === null }),
    ready: swaps.map(index => index !== null),
    selectedSwap: seat >= 0 ? swaps[seat] : null,
    game: {
      ...publicGame,
      deckCount: dk.length,
      handCounts: hands.map(hand => hand.length),
      hand: seat >= 0 ? hands[seat] : [],
    },
  };
}

// Keep the last few plays (pawns before/after, the animation path, and any dropped cards) so any client can replay them.
function record(game, seat, card, before, extra = {}) {
  game.h = [...(game.h ?? []), {
    s: seat, c: card, b: before, a: structuredClone(game.pawns), lm: game.lm, motion: game.motion, log: game.log, ...extra,
  }].slice(-6);
  // The whole game so far, kept small, so a player can save it and watch it again from the first move.
  game.rec = [...(game.rec ?? []), {
    s: seat, c: card, a: structuredClone(game.pawns), lm: game.lm, m: game.motion, l: game.log, ...(extra.cs && { cs: extra.cs }),
  }].slice(-MAX_RECORDED);
}

/** The card exchange at the start of a deal: who gave which card to whom (seen in replays of finished deals). */
function recordExchange(game, offered) {
  game.rec = [...(game.rec ?? []), {
    x: 1, d: game.deals, g: offered.map((card, seat) => [seat, (seat + 2) % 4, card]), a: structuredClone(game.pawns), l: 'Cards swapped',
  }].slice(-MAX_RECORDED);
}

/** What a saved game holds: who played, who was a bot, and every move (see record above). */
export function savePayload({ game, seats }, seat, now) {
  return {
    v: 1, savedAt: now, seat, lv: game.lv, win: game.win, over: game.phase === 'over',
    names: SEATS.map(index => seats[index]?.name ?? NM[index]),
    bots: SEATS.map(index => !seats[index]?.guest),
    // while a game is still going, the current deal's exchange stays secret (opponents' passes are hidden information)
    rec: (game.rec ?? []).filter(entry => !(entry.x && entry.d === game.deals && game.phase !== 'over')),
  };
}

export function makeMove(game, seat, cardIndex, move, bot = false) {
  const before = structuredClone(game.pawns);
  const card = game.split ? 'S' : game.hands[seat][cardIndex];
  game.pawns = move.Q;
  if (!game.split) {
    game.hands[seat].splice(cardIndex, 1);
    push(game, seat, card);
  }
  if (card === 'S') {
    const split = game.split ?? { r: 7, u: [] };
    split.r -= move.n;
    split.u.push(move.k * 4 + move.i);
    game.split = split.r > 0 ? split : null;
  }
  game.lm = move.h;
  game.kd = Number(move.h.length > 1);
  game.motion = card === 'X' ? { type: 'swap' } : { type: 'move', path: move.path };
  game.log = `${NM[seat]}${bot ? ' (bot)' : ''}: ${lb(card)} – ${move.lab}`;
  record(game, seat, card, before);
  if (!game.split) nxt(game);
}

export function dropHand(game, seat) {
  const before = structuredClone(game.pawns);
  const cards = [...game.hands[seat]];
  game.hands[seat].forEach(card => push(game, seat, card));
  game.hands[seat] = [];
  game.lm = [];
  game.motion = { type: 'pass' };
  game.log = `${NM[seat]} had no move and dropped their hand`;
  record(game, seat, 'drop', before, { cs: cards });
  nxt(game);
}

export function settle(room, now, ai = defaultAI) {
  const { game, seats, swaps } = room;
  if (game.phase === 'swap') {
    for (const seat of SEATS) {
      if (seats[seat].guest === null && swaps[seat] === null) {
        swaps[seat] = ai.pass(game, seat);
      }
    }
    if (swaps.every(index => index !== null)) {
      const offered = swaps.map((index, seat) => game.hands[seat][index]);
      swaps.forEach((index, seat) => { game.hands[seat][index] = offered[(seat + 2) % 4]; });
      recordExchange(game, offered);
      swaps.fill(null);
      game.phase = 'play';
      game.turn = starter(game.deals);
      game.log = 'Cards swapped';
    }
  }
  // Nobody is ever asked to drop: whoever is next with no legal move loses their hand automatically.
  for (let guard = 0; guard < SEATS.length && game.phase === 'play' && !game.split; guard++) {
    const hand = game.hands[game.turn];
    if (!hand.length || hand.some(card => opts(game, game.turn, card).length)) break;
    dropHand(game, game.turn);
  }
  room.botAt = game.phase === 'play' && seats[game.turn].guest === null ? now + BOT_DELAY : null;
}

export function canAdvance(room, now) {
  return room.botAt !== null && now >= room.botAt;
}

export function applyAction(current, guest, action, now = Date.now(), ai = defaultAI) {
  const room = structuredClone(current);
  room.learn ??= newLearn();
  const { game, seats, swaps } = room;
  const seat = seats.findIndex(entry => entry?.guest === guest);
  const lobby = game.phase === 'lobby';
  const host = room.owner === guest;
  const yourTurn = game.phase === 'play' && seat === game.turn;
  game.motion = null;
  let leftNote = null;

  switch (action.type) {
    case 'sit': {
      const target = action.seat;
      requireAction(SEATS.includes(target), 400, 'Choose a valid seat.');
      requireAction(lobby, 409, 'The game has already started.');
      requireAction(!seats[target]?.guest || seats[target].guest === guest, 409, 'That seat is taken.');
      // A signed-in player is always seated under their account name; nobody types a name for them.
      const accountName = typeof action.account?.name === 'string' ? action.account.name.trim().slice(0, 14) : '';
      requireAction(accountName || typeof action.name === 'string', 400, 'Enter a valid name.');
      if (seat >= 0) seats[seat] = null;
      // `account` is only ever set by the server (from the login cookie): who gets credit on the leaderboards
      seats[target] = { guest, name: accountName || action.name.trim().slice(0, 14) || NM[target], ...(typeof action.account?.id === 'string' && { account: { id: action.account.id, name: String(action.account.name ?? '').slice(0, 14) } }) };
      break;
    }
    case 'voice':
      requireAction(host, 403, 'Only the host controls voice chat for everyone.');
      requireAction(typeof action.on === 'boolean' || typeof action.muted === 'boolean', 400, 'Choose a voice setting.');
      room.voice = { ...voiceOf(room), ...(typeof action.on === 'boolean' && { on: action.on }), ...(typeof action.muted === 'boolean' && { muted: action.muted }) };
      break;
    case 'fill':
      requireAction(host, 403, 'Only the host can fill seats.');
      requireAction(lobby, 409, 'The game has already started.');
      for (const index of SEATS) seats[index] ??= { guest: null, name: `Bot ${NM[index]}` };
      break;
    case 'start':
      requireAction(host, 403, 'Only the host can start the game.');
      requireAction(lobby && seat >= 0 && seats.every(Boolean), 409, 'Take a seat and fill all four seats first.');
      requireAction(Number.isInteger(action.level) && action.level >= 0 && action.level < LV.length, 400, 'Choose a valid bot level.');
      game.lv = action.level;
      deal(game);
      game.log = 'Game started';
      break;
    case 'reset':
      requireAction(host, 403, 'Only the host can reset the game.');
      room.game = newGame();
      room.game.lv = game.lv;
      room.learn.trace = [];
      room.learn.pending = false;
      room.learn.climb = false;
      swaps.fill(null);
      break;
    case 'leave': {
      // Walking away never stalls the table: in the lobby the seat is simply freed; once the game has started a bot takes over.
      if (seat < 0) return current;
      const name = seats[seat].name;
      seats[seat] = lobby ? null : { guest: null, name: `Bot ${NM[seat]}` };
      if (host) {
        const heir = seats.find(entry => entry?.guest); // host controls go to the next human at the table
        if (heir) room.owner = heir.guest;
      }
      if (!lobby) leftNote = `${name} left. ${NM[seat]} is now a bot.`;
      break;
    }
    case 'swap':
      requireAction(game.phase === 'swap' && seat >= 0, 403, 'You are not choosing a card right now.');
      requireAction(swaps[seat] === null, 409, 'You already chose a card.');
      requireAction(Number.isInteger(action.card) && game.hands[seat][action.card], 400, 'Choose a card from your hand.');
      swaps[seat] = action.card;
      break;
    case 'play': {
      requireAction(yourTurn, 403, 'It is not your turn.');
      const card = game.split ? 'S' : Number.isInteger(action.card) && game.hands[seat][action.card];
      requireAction(card, 400, 'Choose a card from your hand.');
      const move = Number.isInteger(action.move) && opts(game, seat, card)[action.move];
      requireAction(move, 400, 'That move is not legal.');
      if (ai.trace !== false) recordMove(room.learn, game, seat, action.card, move);
      ai.observe?.(game, seat, card, move);
      makeMove(game, seat, action.card, move);
      break;
    }
    case 'split': {
      // A 7 spread over marbles on the player's screen is sent as one list, checked here one step at a time.
      requireAction(yourTurn, 403, 'It is not your turn.');
      const steps = action.steps;
      requireAction(Array.isArray(steps) && steps.length >= 1 && steps.length <= 7, 400, 'That split is not legal.');
      for (const [index, step] of steps.entries()) {
        requireAction(game.phase === 'play' && game.turn === seat && (index === 0 || game.split), 409, 'That split is not legal.');
        const card = game.split ? 'S' : Number.isInteger(action.card) && game.hands[seat][action.card];
        requireAction(card === 'S', 400, 'Choose the 7 from your hand.');
        const move = opts(game, seat, card).find(candidate => candidate.h[0] === step?.marble && candidate.n === step?.n);
        requireAction(move, 400, 'That move is not legal.');
        makeMove(game, seat, action.card, move);
      }
      break;
    }
    case 'pass':
      requireAction(yourTurn, 403, 'It is not your turn.');
      requireAction(!game.split && game.hands[seat].every(card => !opts(game, seat, card).length), 400, 'A legal move is available.');
      dropHand(game, seat);
      break;
    case 'advance': {
      if (!canAdvance(room, now)) return current;
      const choice = ai.choose(game, game.turn);
      if (choice) {
        if (ai.trace !== false) recordMove(room.learn, game, game.turn, choice.i, choice.o);
        makeMove(game, game.turn, choice.i, choice.o, true);
      }
      else dropHand(game, game.turn);
      break;
    }
    default:
      throw new RoomError(400, 'Unknown game action.');
  }
  settle(room, now, ai);
  if (leftNote) room.game.log = leftNote; // settling may have moved the game on; the table should still see who left
  if (current.game.phase !== 'over' && room.game.phase === 'over') {
    room.learn.climb = humansBeatBots(seats, room.game.win);
    room.learn.pending = true; // room-api feeds the finished game to the shared brain, then clears this
  }
  return room;
}
