import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotSounds } from '../public/game/sound.js';

const snapshot = (version, pawns, move, options = {}) => ({
  version,
  seat: 0,
  seats: [],
  ready: [false, false, false, false],
  game: {
    phase: 'play', deals: 2, turn: 1,
    pawns: [pawns, [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
    lm: [0], motion: move, ...options,
  },
});

test('sound follows a live move path, but does not replay old actions after reconnecting', () => {
  const before = snapshot(6, [59, -1, -1, -1], null);
  const next = snapshot(7, [61, -1, -1, -1], { type: 'move', path: [60, 61] });
  assert.deepEqual(snapshotSounds(before, next, { arrival: 320, step: 160 }), [
    { cue: 'roll', delay: 160 },
    { cue: 'home', delay: 320 },
  ]);
  assert.deepEqual(snapshotSounds(null, next), []);
  assert.deepEqual(snapshotSounds({ ...before, version: 5 }, next), []);
  assert.deepEqual(snapshotSounds(next, next), []);
});

test('a swap has its own cue, and a capture is distinct from an ordinary landing', () => {
  const before = snapshot(2, [9, 61, -1, -1], null);
  const swapped = snapshot(3, [41, 61, -1, -1], { type: 'swap' });
  assert.deepEqual(snapshotSounds(before, swapped, { arrival: 540 }), [
    { cue: 'swap', delay: 0 }, { cue: 'land', delay: 540 },
  ]);
  const capture = snapshot(4, [-1, 57, -1, -1], { type: 'move', path: [60, 59, 58, 57] }, { lm: [1] });
  assert.deepEqual(snapshotSounds(swapped, capture), [{ cue: 'capture', delay: 0 }]);
  const exit = snapshot(4, [41, 57, -1, -1], { type: 'move', path: [60, 59, 58, 57] }, { lm: [1] });
  assert.deepEqual(snapshotSounds(swapped, exit), [{ cue: 'exit', delay: 0 }]);
});

test('marbles sent home between snapshots are reported, so haptics can follow the capture sound', async () => {
  const { sentHome } = await import('../public/game/sound.js');
  const before = snapshot(8, [30, 12, -1, -1], null);
  const after = snapshot(9, [30, -1, -1, -1], { type: 'move', path: [31] });
  assert.deepEqual(sentHome(before, after), [1]);
  assert.deepEqual(sentHome(after, after), []);
  assert.deepEqual(sentHome(null, after), []);
});
