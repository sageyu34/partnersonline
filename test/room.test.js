import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, createRoom, roomView } from '../game/room.js';
import { opts, rg } from '../public/game/rules.js';

const players = ['host', 'guest', 'partner', 'opponent'];
const takeSeat = (room, player, seat) => applyAction(room, player, { type: 'sit', seat, name: player });

test('a marble swap moves both identities, so a later capture hits only the new occupant', () => {
  let room = players.reduce((state, player, seat) => takeSeat(state, player, seat), createRoom('host'));
  room.game.phase = 'play';
  room.game.pawns[0][0] = 9;
  room.game.pawns[2][1] = 11;
  room.game.pawns[3][2] = 22;
  room.game.hands = [['X', '3'], [], [], ['2', 'E']];

  const swap = opts(room.game, 0, 'X').findIndex(move => move.h.join() === '0,9');
  room = applyAction(room, 'host', { type: 'play', card: 0, move: swap });
  assert.equal(rg(0, room.game.pawns[0][0]), 41);
  assert.equal(rg(2, room.game.pawns[2][1]), 9);
  assert.deepEqual(room.game.motion, { type: 'swap' });

  room = applyAction(room, 'opponent', { type: 'play', card: 0, move: 0 });
  assert.equal(rg(3, room.game.pawns[3][2]), 9);
  assert.equal(room.game.pawns[2][1], -1);
  assert.equal(rg(0, room.game.pawns[0][0]), 41);

  room = applyAction(room, 'host', { type: 'play', card: 0, move: 0 });
  assert.equal(rg(0, room.game.pawns[0][0]), 44);
  assert.equal(room.game.pawns[2][1], -1);
  assert.deepEqual(room.game.motion, { type: 'move', path: [42, 43, 44] });
});

test('lobby gives each guest one seat and reserves game controls for the host', () => {
  let room = takeSeat(createRoom('host'), 'host', 0);
  assert.throws(() => takeSeat(room, 'guest', 0), { status: 409 });
  assert.throws(() => applyAction(room, 'guest', { type: 'fill' }), { status: 403 });
  assert.throws(() => applyAction(room, 'host', { type: 'start', level: 1 }), { status: 409 });
  room = applyAction(room, 'host', { type: 'fill' });
  room = takeSeat(room, 'host', 2);
  assert.equal(room.seats[0], null);
  assert.equal(room.seats[2].guest, 'host');
  assert.equal(room.seats[3].guest, null);
});

test('four players exchange cards with their partners without revealing other hands', () => {
  let room = players.reduce((room, player, seat) => takeSeat(room, player, seat), createRoom('host'));
  room = applyAction(room, 'host', { type: 'start', level: 1 });
  // every seat holds a start card, so nobody is automatically skipped when play begins
  room.game.hands = [['E', '2', '3', '5'], ['E', '6', '9', '10'], ['E', '12', '2', '3'], ['E', '5', '6', '9']];
  const initialHands = structuredClone(room.game.hands);
  const offered = [0, 1, 2, 3];
  room = applyAction(room, 'host', { type: 'swap', card: 0 });
  assert.throws(() => applyAction(room, 'host', { type: 'swap', card: 1 }), { status: 409 });
  const row = { code: '23456789AB', version: 3, state: room };
  const view = roomView(row, 'guest');
  assert.deepEqual(view.ready, [true, false, false, false]);
  assert.equal(view.selectedSwap, null);
  assert.deepEqual(view.game.hand, initialHands[1]);
  assert.deepEqual(view.game.handCounts, [4, 4, 4, 4]);
  for (const field of ['hands', 'dk', 'ds']) assert.equal(field in view.game, false);
  assert.deepEqual(view.seats[0], { name: 'host', bot: false });
  assert.deepEqual(roomView(row, 'spectator').game.hand, []);

  for (const [seat, card] of offered.entries()) {
    if (seat !== 0) room = applyAction(room, players[seat], { type: 'swap', card });
  }
  assert.equal(room.game.phase, 'play');
  assert.equal(room.game.turn, 1);
  assert.deepEqual(room.game.hands, initialHands.map((hand, seat) => hand.map((card, index) => {
    const partner = (seat + 2) % 4;
    return index === offered[seat] ? initialHands[partner][offered[partner]] : card;
  })));
});

test('the server rejects invalid turns and moves and applies the canonical move', () => {
  const room = players.reduce((room, player, seat) => takeSeat(room, player, seat), createRoom('host'));
  room.game.phase = 'play';
  room.game.hands = [['E'], ['E'], ['2'], ['3']];
  assert.throws(() => applyAction(room, 'guest', { type: 'play', card: 0, move: 0 }), { status: 403 });
  assert.throws(() => applyAction(room, 'host', { type: 'play', card: 0, move: 99 }), { status: 400 });
  assert.throws(() => applyAction(room, 'host', { type: 'pass' }), { status: 400 });
  const moved = applyAction(room, 'host', { type: 'play', card: 0, move: 0, pawns: [[60]] });
  assert.deepEqual(moved.game.pawns[0], [0, -1, -1, -1]);
  assert.deepEqual(room.game.pawns[0], [-1, -1, -1, -1]);
  assert.equal(moved.game.turn, 1);
  assert.deepEqual(moved.game.hands[0], []);
});

test('a split keeps the same turn and spends the card once', () => {
  let room = players.reduce((room, player, seat) => takeSeat(room, player, seat), createRoom('host'));
  room.game.phase = 'play';
  room.game.hands = [['S', 'E'], ['E'], ['2'], ['3']];
  room.game.pawns[0] = [1, 10, -1, -1];
  room = applyAction(room, 'host', { type: 'play', card: 0, move: 0 });
  assert.equal(room.game.split.r, 6);
  assert.equal(room.game.turn, 0);
  room = applyAction(room, 'host', { type: 'play', card: null, move: 0 });
  assert.deepEqual(room.game.pawns[0], [2, 16, -1, -1]);
  assert.equal(room.game.split, null);
  assert.equal(room.game.turn, 1);
  assert.deepEqual(room.game.hands[0], ['E']);
  assert.deepEqual(room.game.ds, ['S']);
});

test('bots swap and play from server state without the host online', () => {
  let room = takeSeat(createRoom('host'), 'host', 0);
  room = applyAction(room, 'host', { type: 'fill' });
  room = applyAction(room, 'host', { type: 'start', level: 2 });
  assert.equal(room.game.phase, 'swap');
  // two start cards each, so whatever the bots hand over, nobody is skipped when play begins
  room.game.hands = [['E', 'E', '2', '3'], ['E', 'E', '5', '6'], ['E', 'E', '9', '10'], ['E', 'E', '12', '2']];
  assert.equal(room.swaps.filter(index => index !== null).length, 3);
  room = applyAction(room, 'host', { type: 'swap', card: 0 }, 1000);
  room.game.hands[1] = ['E'];
  room.game.hands[2] = ['E']; // keeps the next seat playable, so it is not skipped by the automatic drop
  assert.equal(room.game.turn, 1);
  assert.equal(applyAction(room, 'spectator', { type: 'advance' }, room.botAt - 1), room);
  room = applyAction(room, 'spectator', { type: 'advance' }, room.botAt);
  assert.equal(room.game.pawns[1].filter(position => position === 0).length, 1);
  assert.equal(room.game.turn, 2);
  assert.throws(() => applyAction(room, 'spectator', { type: 'reset' }), { status: 403 });
  room = applyAction(room, 'host', { type: 'reset' });
  assert.equal(room.game.phase, 'lobby');
  assert.equal(room.seats[0].guest, 'host');
  assert.equal(room.botAt, null);
});

test('a player with no legal move is skipped and their whole hand is dropped without being asked', () => {
  let room = players.reduce((state, player, seat) => takeSeat(state, player, seat), createRoom('host'));
  room.game.phase = 'play';
  room.game.turn = 0;
  room.game.pawns[0][0] = 20;
  room.game.pawns[1] = [3, 6, 9, 12];
  room.game.pawns[2][0] = 10;
  room.game.hands = [['2'], ['E'], ['5'], ['3']];

  room = applyAction(room, 'host', { type: 'play', card: 0, move: 0 });
  assert.equal(room.game.turn, 2, 'play passes straight over the seat that cannot move');
  assert.deepEqual(room.game.hands[1], []);
  assert.deepEqual(room.game.ds.slice(-2), ['2', 'E']);
  assert.match(room.game.log, /dropped their hand/);
  assert.deepEqual(room.game.motion, { type: 'pass' });
});

test('the last plays are kept (with pawns before and after) so a client can replay them, including dropped hands', () => {
  let room = players.reduce((state, player, seat) => takeSeat(state, player, seat), createRoom('host'));
  room.game.phase = 'play';
  room.game.turn = 0;
  room.game.pawns[0][0] = 20;
  room.game.pawns[1] = [3, 6, 9, 12];
  room.game.pawns[2][0] = 10;
  room.game.hands = [['2'], ['E'], ['5'], ['3']];

  room = applyAction(room, 'host', { type: 'play', card: 0, move: 0 });
  const [played, dropped] = room.game.h;
  assert.equal(played.c, '2');
  assert.equal(played.s, 0);
  assert.equal(played.b[0][0], 20);
  assert.equal(played.a[0][0], 22);
  assert.deepEqual(played.motion, { type: 'move', path: [21, 22] });
  assert.equal(dropped.c, 'drop');
  assert.equal(dropped.s, 1);
  assert.deepEqual(dropped.cs, ['E']);
  assert.deepEqual(dropped.b, dropped.a);

  for (let index = 0; index < 8; index++) room.game.h.push({ ...played });
  room.game.hands = [['2'], ['2'], ['2'], ['2']];
  assert.ok(applyAction(room, players[room.game.turn], { type: 'play', card: 0, move: 0 }).game.h.length <= 6, 'only the last few plays are kept');
});

test('a 7 spread over marbles is committed in one action, checked step by step, and may be confirmed part-way', () => {
  const setup = () => {
    const room = players.reduce((state, player, seat) => takeSeat(state, player, seat), createRoom('host'));
    room.game.phase = 'play';
    room.game.turn = 0;
    room.game.pawns[0][0] = 10;
    room.game.pawns[0][1] = 20;
    room.game.pawns[1] = [3, 6, 9, 12];
    room.game.pawns[2][0] = 40;
    room.game.hands = [['S', '2'], ['E', 'E'], ['5'], ['3']];
    return room;
  };

  const done = applyAction(setup(), 'host', { type: 'split', card: 0, steps: [{ marble: 0, n: 3 }, { marble: 1, n: 4 }] });
  assert.equal(done.game.split, null);
  assert.deepEqual(done.game.pawns[0].slice(0, 2), [13, 24]);
  assert.ok(!done.game.hands[0].includes('S'));
  assert.equal(done.game.h.filter(entry => entry.c === 'S').length, 2, 'each step is kept for the replay');

  const part = applyAction(setup(), 'host', { type: 'split', card: 0, steps: [{ marble: 0, n: 3 }] });
  assert.deepEqual(part.game.split, { r: 4, u: [0] });
  assert.equal(part.game.turn, 0, 'still this player\'s turn, with 4 left to spend');
  const rest = applyAction(part, 'host', { type: 'split', steps: [{ marble: 1, n: 4 }] });
  assert.equal(rest.game.split, null);

  assert.throws(() => applyAction(setup(), 'host', { type: 'split', card: 0, steps: [{ marble: 0, n: 3 }, { marble: 0, n: 4 }] }), /not legal/, 'a marble moves once per 7');
  assert.throws(() => applyAction(setup(), 'host', { type: 'split', card: 1, steps: [{ marble: 0, n: 2 }] }), /Choose the 7/);
  assert.throws(() => applyAction(setup(), players[1], { type: 'split', card: 0, steps: [{ marble: 0, n: 3 }] }), /not your turn/);
});
