import test from 'node:test';
import assert from 'node:assert/strict';
import { N, opts } from '../public/game/rules.js';

const gameWith = (...rows) => ({ pawns: Array.from({ length: 4 }, (_, index) => rows[index] ?? [-1, -1, -1, -1]) });
const firstMarble = (game, card) => opts(game, 0, card).filter(move => move.i === 0);

test('home entry can stop at any reachable empty slot rather than the deepest first', () => {
  const game = gameWith([58, -1, -1, -1]);
  for (const [card, slot] of [['2', N], ['3', N + 1], ['5', N + 3]]) {
    const [move] = firstMarble(game, card);
    assert.equal(move.Q[0][0], slot);
    assert.equal(move.path.at(-1), slot);
  }
});

test('home marbles cannot share or pass an occupied home slot', () => {
  const entering = gameWith([58, N + 1, -1, -1]);
  assert.deepEqual(firstMarble(entering, '2')[0].path, [59, N]);
  assert.deepEqual(firstMarble(entering, '3'), []);
  assert.deepEqual(firstMarble(entering, '5'), []);

  const inside = gameWith([N, N + 2, -1, -1]);
  assert.deepEqual(firstMarble(inside, 'F')[0].path, [N + 1]);
  assert.deepEqual(firstMarble(inside, '2'), []);
  assert.deepEqual(firstMarble(inside, '3'), []);
  assert.deepEqual(firstMarble(gameWith([N + 2, -1, -1, -1]), '2'), []);
});

test('the outermost home marble can back out four spaces, even from the deepest slot', () => {
  const [move] = firstMarble(gameWith([N + 3, -1, -1, -1]), 'B');
  assert.deepEqual(move.path, [N + 2, N + 1, N, N - 1]);
  assert.equal(move.Q[0][0], N - 1);

  const occupied = opts(gameWith([N + 3, N + 1, -1, -1]), 0, 'B');
  assert.deepEqual(occupied.map(option => option.i), [1]);
  assert.deepEqual(occupied[0].path, [N, N - 1, N - 2, N - 3]);
});

test('outer track still allows passing a single marble and normal forward and backward wrap', () => {
  assert.deepEqual(firstMarble(gameWith([8, -1, -1, -1], [54, -1, -1, -1]), '2')[0].path, [9, 10]);
  assert.deepEqual(firstMarble(gameWith([2, -1, -1, -1]), 'B')[0].path, [1, 0, 59, 58]);
});

test('a split can make room in the lane before the second marble enters', () => {
  const game = gameWith([N, 58, -1, -1]);
  const deeper = firstMarble(game, 'S').find(move => move.n === 3);
  assert.deepEqual(deeper.path, [N + 1, N + 2, N + 3]);
  const remaining = opts({ pawns: deeper.Q, split: { r: 4, u: [0] } }, 0, 'S');
  assert.deepEqual(remaining.map(move => move.path), [[59, N, N + 1, N + 2]]);
});

test('a marble can never cross its own base going forward: overshooting the home lane is illegal', () => {
  assert.deepEqual(firstMarble(gameWith([58, -1, -1, -1]), '12'), []);
  assert.deepEqual(firstMarble(gameWith([53, -1, -1, -1]), '12'), [], 'ends past the last home slot');
  assert.deepEqual(firstMarble(gameWith([59, N, -1, -1]), '5'), [], 'would cross its own marble, and may not lap');
  assert.equal(firstMarble(gameWith([50, -1, -1, -1]), '10')[0].Q[0][0], N, 'landing exactly on a home slot is fine');
  assert.equal(firstMarble(gameWith([50, -1, -1, -1]), '12')[0].Q[0][0], N + 2, 'a deeper home slot is fine too');
  assert.equal(firstMarble(gameWith([40, -1, -1, -1]), '12')[0].Q[0][0], 52, 'ordinary forward moves are unaffected');
});

test('a split 7 has to be spent in full: a lone marble near home cannot use it, two marbles can', () => {
  assert.deepEqual(firstMarble(gameWith([58, -1, -1, -1]), 'S'), []);
  const lengths = firstMarble(gameWith([58, 10, -1, -1]), 'S').map(move => move.n);
  assert.deepEqual(lengths, [1, 2, 3, 4, 5]);
});

test('a −4 can still carry a marble behind its own base, and a swap can place one anywhere on the track', () => {
  assert.deepEqual(firstMarble(gameWith([0, -1, -1, -1]), 'B')[0].path, [59, 58, 57, 56]);
  assert.equal(firstMarble(gameWith([0, -1, -1, -1]), 'B')[0].Q[0][0], 56);
});

test('the opening player moves on one seat with every deal', async () => {
  const { starter } = await import('../public/game/rules.js');
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(starter), [1, 2, 3, 0, 1, 2]);
});

test('a tapped card plays itself only when there is nothing to choose', async () => {
  const { autoMove } = await import('../public/game/rules.js');
  const auto = (card, game) => autoMove(card, opts(game, 0, card));
  assert.equal(auto('E', gameWith([-1, -1, -1, -1])), 0, '♥ brings a marble out of home');
  assert.equal(auto('E8', gameWith([-1, -1, -1, -1])), 0, '8 with nothing on the track: bring one out');
  assert.equal(auto('E13', gameWith([-1, -1, -1, -1])), 0, '13 with nothing on the track: bring one out');
  assert.equal(auto('E8', gameWith([10, -1, -1, -1])), -1, 'enter or move 8: the player chooses');
  assert.equal(auto('E8', gameWith([10, N, N + 1, N + 2])), 0, 'nothing at home, one marble able to move 8: play it');
  assert.equal(auto('5', gameWith([10, -1, -1, -1])), 0, 'one marble out');
  assert.equal(auto('5', gameWith([10, 20, -1, -1])), -1, 'two marbles out: the player chooses');
  assert.equal(auto('F', gameWith([40, -1, -1, -1])), -1, '1 or 14 both possible: the player chooses');
  assert.equal(auto('F', gameWith([50, -1, -1, -1])), 0, 'only the 1 is possible (14 would pass home): play it');
  assert.equal(auto('S', gameWith([10, -1, -1, -1])), 0, 'a lone marble has to take the whole 7');
  assert.equal(auto('S', gameWith([10, 20, -1, -1])), -1, 'a 7 over two marbles is the player\'s to spread');
  const two = gameWith([10, -1, -1, -1], [20, -1, -1, -1]);
  assert.equal(auto('X', two), 0, 'exactly one pair can swap');
  assert.equal(auto('X', gameWith([10, -1, -1, -1], [20, -1, -1, -1], [30, -1, -1, -1])), -1, 'several pairs: the player chooses');
  assert.equal(auto('2', gameWith([-1, -1, -1, -1])), -1, 'nothing to play');
});

test('two or more marbles together are a barricade: nothing can land on it, pass it, swap it or capture it', () => {
  const stack = gameWith([13, -1, -1, -1], [3, 3, -1, -1]); // two green marbles share one square, 5 steps ahead of yellow
  assert.deepEqual(firstMarble(stack, '5'), [], 'cannot land on a stack (and is not sent home for trying)');
  assert.deepEqual(firstMarble(stack, '6'), [], 'cannot pass it either');
  assert.equal(firstMarble(stack, '2')[0].Q[0][0], 15, 'moves short of it are fine');

  const lone = gameWith([13, -1, -1, -1], [3, -1, -1, -1]);
  assert.equal(firstMarble(lone, '5')[0].Q[1][0], -1, 'a lone marble is still sent home');

  const swapPairs = opts(gameWith([13, -1, -1, -1], [3, 3, -1, -1]), 0, 'X');
  assert.deepEqual(swapPairs, [], 'a stack cannot be swapped');
  assert.equal(opts(gameWith([13, -1, -1, -1], [3, -1, -1, -1]), 0, 'X').length, 1, 'a lone marble can');

  const three = gameWith([13, -1, -1, -1], [3, 3, 3, -1]);
  assert.deepEqual(firstMarble(three, '5'), [], 'three together are just as solid');

  const own = gameWith([13, 18, -1, -1]);
  assert.equal(firstMarble(own, '5')[0].Q[0][0], 18, 'your own marbles can still stack on each other');
});

test('a −4 cannot go back past its base while one of your own marbles sits on that base; it can stop on it from 4 away', () => {
  // Nothing of yours on the base: from 2 it crosses and ends on the other side.
  assert.deepEqual(firstMarble(gameWith([2, -1, -1, -1]), 'B')[0].path, [1, 0, 59, 58]);
  // Your own marble on the base blocks the crossing from 1, 2 and 3 steps out...
  for (const start of [1, 2, 3]) assert.deepEqual(firstMarble(gameWith([start, 0, -1, -1]), 'B'), [], `from ${start}`);
  // ...but from exactly 4 away the −4 simply lands on the base.
  assert.deepEqual(firstMarble(gameWith([4, 0, -1, -1]), 'B')[0].path, [3, 2, 1, 0]);
  // Another player's marble on your base square (seat 1's 45, seat 2's 30) does not block it.
  assert.deepEqual(firstMarble(gameWith([2, -1, -1, -1], [45, -1, -1, -1]), 'B')[0].path, [1, 0, 59, 58]);
  assert.deepEqual(firstMarble(gameWith([2, -1, -1, -1], [-1, -1, -1, -1], [30, -1, -1, -1]), 'B')[0].path, [1, 0, 59, 58]);
  // The marble on the base itself can still back away from it.
  assert.deepEqual(opts(gameWith([0, 3, -1, -1]), 0, 'B').filter(move => move.i === 0)[0].path, [59, 58, 57, 56]);
});

test('a swap can trade two marbles of the same colour', () => {
  const swaps = opts(gameWith([10, 20, -1, -1]), 0, 'X');
  assert.equal(swaps.length, 1, 'the two yellow marbles can swap with each other');
  assert.deepEqual(swaps[0].h, [0, 1]);
  assert.deepEqual([swaps[0].Q[0][0], swaps[0].Q[0][1]], [20, 10]);
});
