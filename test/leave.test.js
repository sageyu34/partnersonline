import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, createRoom, roomView } from '../game/room.js';

const room2 = () => {
  let room = createRoom('a');
  room = applyAction(room, 'a', { type: 'sit', seat: 0, name: 'Ann' }, 0);
  return applyAction(room, 'b', { type: 'sit', seat: 1, name: 'Bo' }, 0);
};
const started = () => {
  const room = applyAction(applyAction(room2(), 'a', { type: 'fill' }, 0), 'a', { type: 'start', level: 1 }, 0);
  // every seat holds a start card, so a random deal can never leave nobody able to move (the table would redeal)
  room.game.hands = [['E', '2', '3', '5'], ['E', '6', '9', '10'], ['E', '12', '2', '3'], ['E', '5', '6', '9']];
  return room;
};

test('leaving in the lobby frees the seat and hands the host controls to the next human', () => {
  const left = applyAction(room2(), 'a', { type: 'leave' }, 0);
  assert.equal(left.seats[0], null);
  assert.equal(left.owner, 'b');
  assert.equal(left.seats[1].guest, 'b');
});

test('leaving a running game gives your seat to a bot, and the game goes on', () => {
  const live = started();
  assert.equal(live.game.phase, 'swap');
  const left = applyAction(live, 'b', { type: 'leave' }, 1000);
  assert.deepEqual(left.seats[1], { guest: null, name: 'Bot Green' });
  assert.equal(left.owner, 'a');                       // the host stayed the host
  assert.match(left.game.log, /Bo left\. Green is now a bot/);
  assert.equal(roomView({ code: 'X', version: 2, state: left }, 'b').seat, -1); // and the leaver is now just a spectator
});

test('if the host leaves mid-game, another human can still reset and run the room', () => {
  const left = applyAction(started(), 'a', { type: 'leave' }, 1000);
  assert.equal(left.owner, 'b');
  assert.doesNotThrow(() => applyAction(left, 'b', { type: 'reset' }, 2000));
});

test('a bot takes over a seat that was waiting on its human, so the table is never stuck', () => {
  let live = started();
  // everyone else has chosen their swap card; the room is waiting on Ann (seat 0)
  const pick = (r, who) => applyAction(r, who, { type: 'swap', card: 0 }, 0);
  live = pick(live, 'b');
  assert.equal(live.game.phase, 'swap');
  const left = applyAction(live, 'a', { type: 'leave' }, 5000);
  assert.equal(left.game.phase, 'play');
});

test('people who are not seated can leave without touching the room', () => {
  const live = started();
  assert.equal(applyAction(live, 'watcher', { type: 'leave' }, 0), live);
});
