import { N, opts } from '../../public/game/rules.js';
import { extractFeatures, makeCtx } from './features.js';

const isStart = (c) => c === 'E' || c === 'E8' || c === 'E13';

/** Which card to hand the partner: what helps them most, minus what it would do for me. */
export function passIndex(s, seat, eps = 0, rng = Math.random) {
  const hand = s.hands[seat];
  if (eps && rng() < eps) return (rng() * hand.length) | 0;
  const partner = (seat + 2) % 4;
  const homeP = s.pawns[partner].filter((p) => p < 0).length, homeMe = s.pawns[seat].filter((p) => p < 0).length;
  const ringP = s.pawns[partner].filter((p) => p >= 0 && p < N).length, ringM = s.pawns[seat].filter((p) => p >= 0 && p < N).length;
  const need = (c, home, ring) => (isStart(c) ? (home > 0 ? 3 : 0.3) : 1) + (c === 'S' ? 0.8 : 0) + (c === 'X' ? (ring > 0 ? 0.6 : 0) : 0) + (c === 'F' ? 0.3 : 0);
  let best = 0, bv = -Infinity;
  hand.forEach((c, i) => {
    const keep = isStart(c) && homeMe > 0 && hand.filter(isStart).length === 1 ? 1.5 : 0;
    const v = need(c, homeP, ringP) - need(c, homeMe, ringM) * 0.7 - keep + rng() * 0.05;
    if (v > bv) { bv = v; best = i; }
  });
  return best;
}

/** Every (card, move) the seat could play now, without duplicates. */
export function enumerate(s, m) {
  const out = [], seen = new Set();
  (s.split ? [['S', -1]] : s.hands[m].map((c, i) => [c, i])).forEach(([c, i]) =>
    opts(s, m, c).forEach((o) => {
      const key = c + '|' + JSON.stringify(o.Q);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ c, i, o });
    }),
  );
  return out;
}

export const handAfter = (s, m, x) => (s.split ? s.hands[m] : s.hands[m].filter((_, j) => j !== x.i));
export const teamDone = (Q, m) => [m, (m + 2) % 4].every((k) => Q[k].every((p) => p >= N));

/** Pick the move whose resulting position the net likes best (with probability eps, a random legal move instead). */
export function chooseMove(net, s, m, { eps = 0, rng = Math.random, tilt, extract = extractFeatures } = {}) {
  const ch = enumerate(s, m);
  if (!ch.length) return null;
  if (eps && rng() < eps) return ch[(rng() * ch.length) | 0];
  const ctx = makeCtx(s, m);
  let best = null, bv = -Infinity;
  for (const x of ch) {
    const f = extract(x.o.Q, handAfter(s, m, x), m, ctx);
    const p = net.predict(f);
    const v = teamDone(x.o.Q, m) ? Infinity : (tilt ? Math.log(p / (1 - p)) + tilt(f, x, s, m) : p) + rng() * 1e-4;
    if (v > bv) { bv = v; best = x; }
  }
  return best;
}
