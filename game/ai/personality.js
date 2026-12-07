import { N } from '../../public/game/rules.js';

/**
 * Personalities are variations of Master (no random slips). Each one nudges the brain's own judgement of a move
 * toward a style, the same way the learned human style does. Feature numbers refer to features.js.
 */
export const CRAZY = 4;
export const TACTICAL = 5;
export const PERSONALITIES = { [CRAZY]: 'crazy', [TACTICAL]: 'tactical' };

const prg = (p) => (p + 1) / 64;

/** How hard each personality leans away from plain Master (the raw weights below are multiplied by this; tuned by simulation against Master). */
export const LEAN = { crazy: 0.35, tactical: 0.2 };

/** Progress values of the enemy marbles this move sends home (the further along, the juicier the kill). */
export function kills(s, m, x) {
  const out = [];
  s.pawns.forEach((row, k) => {
    if (k === m || k === (m + 2) % 4) return;
    row.forEach((p, i) => { if (p >= 0 && p < N && x.o.Q[k][i] === -1) out.push(prg(p)); });
  });
  return out;
}

/**
 * Crazy: hunts. Loves knocking marbles home (more for ones that are far along), and loves holding enemies behind its
 * blockades or start-square holds, and lining up the next hit.
 * Tactical: reads the board. Weighs what the position says right now: how exposed its marbles are, what it can hit,
 * what its hand can do, what a swap is worth, and who is held where.
 */
export function personalityTilt(kind, s, m, x, f) {
  if (kind === 'crazy') {
    let k = 0;
    for (const v of kills(s, m, x)) k += 0.5 + 1.5 * v;
    return LEAN.crazy * (1.1 * k + 2.4 * f[62] + 1.2 * f[32] + 0.8 * (f[53] + f[54]));
  }
  if (kind === 'tactical') {
    return LEAN.tactical * (-1.0 * f[57] - 0.6 * (f[51] + f[52]) - 0.4 * f[59] + 0.8 * f[58] + 0.5 * f[55] + 0.5 * f[65] - 0.6 * f[64] + 0.3 * f[60]);
  }
  return 0;
}
