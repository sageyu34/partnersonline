import { N, Q, TYPES, rg } from '../../public/game/rules.js';

/**
 * What the bot "sees" in a position, from the point of view of seat `me`, as 67 numbers.
 *   0-50   board + own hand (progress, home/goal counts, who can hit whom, blockades, cards held)
 *   51-59  reading the game: card counting. What the opponents can still be holding, given the cards
 *          already played and the cards in my own hand, turned into real hit probabilities.
 *   60-66  strategy: who is being held back by a blockade or by a marble sitting on its start square
 *          (and whose blockade it is), and what a swap card is worth to me / could be worth to them.
 * Only information a human at the table has is used: public discards, hand SIZES, and my own hand.
 */
export const FEATURE_DIM = 67;
export const BASE_DIM = 51;

const prg = (p) => (p < 0 ? 0 : (p + 1) / 64);
const hitW = (d) => (d === 4 || d === 11 ? 0.3 : 1);

// Which card types can move a marble exactly d squares forward (a split 7 can move 1..7 with one marble).
const REACH = { 2: [2], 3: [3], 5: [5], 6: [6], 9: [9], 10: [10], 12: [12], E8: [8], E13: [13], F: [1, 14], S: [1, 2, 3, 4, 5, 6, 7] };
const TYPES_FOR = Array.from({ length: 15 }, (_, d) => Object.keys(REACH).filter((t) => REACH[t].includes(d)));
const START = ['E', 'E8', 'E13'];

/** Everything the bot may know before it moves: unseen card counts, and everyone's hand size. */
export function makeCtx(s, me) {
  const counts = Object.fromEntries(TYPES.map((t) => [t, 4]));
  for (const c of s.ds || []) counts[c]--;
  for (const c of s.hands[me]) counts[c]--;
  let U = 0;
  for (const t of TYPES) { counts[t] = Math.max(0, counts[t]); U += counts[t]; }
  return { counts, U, sizes: s.hands.map((h) => h.length) };
}

/** Chance that a player holding `h` unknown cards can move exactly d squares (or hit with a back-4 when back4). */
const pHold = (ctx, types, h) => {
  if (!ctx.U || !h) return 0;
  let q = 0;
  for (const t of types) q += ctx.counts[t];
  return 1 - Math.pow(1 - Math.min(1, q / ctx.U), h);
};
const canReach = (hand, d) => TYPES_FOR[d].some((t) => hand.includes(t));

export function extractFeatures(P, hand, me, ctx) {
  const seats = [me, (me + 1) % 4, (me + 2) % 4, (me + 3) % 4];
  const mine = (k) => k === me || k === (me + 2) % 4;
  const f = [];
  for (const k of seats) f.push(...P[k].map(prg).sort((a, b) => b - a));
  for (const k of seats) f.push(P[k].filter((p) => p < 0).length / 4);
  for (const k of seats) f.push(P[k].filter((p) => p >= N).length / 4);
  for (const k of seats) f.push(P[k].reduce((a, p) => a + (p >= N ? p - N + 1 : 0), 0) / 10);

  const ring = [];
  P.forEach((row, k) => row.forEach((p) => { if (p >= 0 && p < N) ring.push({ k, p, cell: rg(k, p) }); }));

  let a1 = 0, a2 = 0, a3 = 0, a4 = 0;
  for (const a of ring) for (const b of ring) {
    if (mine(a.k) === mine(b.k)) continue;
    const d = (a.cell - b.cell + N) % N;
    let w = 0;
    if (d >= 1 && d <= 14 && b.p + d <= N - 1) w += hitW(d);
    if ((b.cell - a.cell + N) % N === 4) w += 0.5;
    if (!w) continue;
    const near = d <= 7;
    if (mine(a.k)) { if (near) a1 += w; else a2 += w; } else if (near) a3 += w; else a4 += w;
  }
  f.push(a1 / 6, a2 / 6, a3 / 6, a4 / 6);

  const st = new Map();
  ring.forEach((r) => st.set(r.cell, [...(st.get(r.cell) || []), r]));
  let mb = 0, tb = 0;
  st.forEach((g) => {
    if (g.length >= 2 && g.every((x) => mine(x.k) === mine(g[0].k))) { if (mine(g[0].k)) mb++; else tb++; }
  });
  f.push(mb / 4, tb / 4, ring.filter((r) => mine(r.k) && r.p >= 45).length / 4, ring.filter((r) => !mine(r.k) && r.p >= 45).length / 4);
  for (const c of TYPES) f.push(hand.filter((x) => x === c).length / 2);
  f.push(hand.length / 4);

  // ---- 51-59: reading the game ----
  const partner = (me + 2) % 4;
  let pMeNear = 0, pMeFar = 0, pThemNear = 0, pThemFar = 0, handHits = 0, exposed = 0, chance = 0, entry = 0;
  const risk = new Map(); // my pawn -> chance it gets hit
  const reward = new Map();
  // enemy marble b hits my marble a
  for (const a of ring) {
    if (!mine(a.k)) continue;
    for (const b of ring) {
      if (mine(b.k)) continue;
      const d = (a.cell - b.cell + N) % N;
      let p = 0;
      if (d >= 1 && d <= 14 && b.p + d <= N - 1) p = pHold(ctx, TYPES_FOR[d], ctx.sizes[b.k]);
      if ((b.cell - a.cell + N) % N === 4) p = 1 - (1 - p) * (1 - pHold(ctx, ['B'], ctx.sizes[b.k]));
      if (!p) continue;
      if (d <= 7) pMeNear += p; else pMeFar += p;
      risk.set(a, 1 - (1 - (risk.get(a) || 0)) * (1 - p));
    }
  }
  // my team's marble a hits enemy marble b: my own hand is known exactly, my partner's is estimated
  for (const a of ring) {
    if (!mine(a.k)) continue;
    for (const b of ring) {
      if (mine(b.k)) continue;
      const d = (b.cell - a.cell + N) % N;
      if (d < 1 || d > 14 || a.p + d > N - 1) continue;
      const known = a.k === me;
      const p = known ? (canReach(hand, d) ? 1 : 0) : pHold(ctx, TYPES_FOR[d], ctx.sizes[partner]);
      if (!p) continue;
      if (d <= 7) pThemNear += p; else pThemFar += p;
      if (known) handHits++;
      reward.set(b, 1 - (1 - (reward.get(b) || 0)) * (1 - p));
    }
  }
  for (const [a, p] of risk) exposed += p * prg(a.p);
  for (const [b, p] of reward) chance += p * prg(b.p);
  // sitting on an enemy start square while that enemy still has marbles at home and might hold a start card
  for (const a of ring) {
    if (!mine(a.k)) continue;
    for (let o = 0; o < 4; o++) {
      if (mine(o) || a.cell !== Q * o || !P[o].some((p) => p < 0)) continue;
      entry += pHold(ctx, START, ctx.sizes[o]);
    }
  }
  f.push(pMeNear / 4, pMeFar / 4, pThemNear / 4, pThemFar / 4, handHits / 4, ctx.U / 56, exposed / 2, chance / 2, entry);
  // ---- 60-66: strategy ----
  // A square blocks passing if two marbles share it, or if it is a seat's start square with that seat's marble on it.
  const blockers = new Map(); // cell -> { owner, all }
  st.forEach((g, cell) => { if (g.length >= 2) blockers.set(cell, { owner: g[0].k, all: true }); });
  ring.forEach((r) => { if (r.p === 0 && !blockers.has(r.cell)) blockers.set(r.cell, { owner: r.k, all: false }); });
  let enemyHeld = 0, mineHeld = 0, enemyHeldByMine = 0, mineHeldByMine = 0, mineHeldByEnemy = 0;
  for (const x of ring) {
    for (let t = 1; t <= Math.min(13, N - 1 - x.p); t++) {
      const b = blockers.get(rg(x.k, x.p + t));
      if (!b || (!b.all && b.owner === x.k)) continue;
      if (mine(x.k)) { mineHeld++; if (mine(b.owner)) mineHeldByMine++; else mineHeldByEnemy++; }
      else { enemyHeld++; if (mine(b.owner)) enemyHeldByMine++; }
      break;
    }
  }
  f.push(enemyHeld / 4, mineHeld / 4, enemyHeldByMine / 4, mineHeldByMine / 4, mineHeldByEnemy / 4);

  // best team gain from swapping any two lone marbles of different seats (me+partner vs opponents)
  const singles = ring.filter((r) => r.p > 0 && st.get(r.cell).length === 1);
  const swapGain = (forMine) => {
    let best = 0;
    for (const x of singles) for (const y of singles) {
      if (x.k >= y.k) continue;
      const nx = prg((y.cell - Q * x.k + N) % N), ny = prg((x.cell - Q * y.k + N) % N);
      let d = 0;
      [[x, nx], [y, ny]].forEach(([r, np]) => { d += (mine(r.k) === forMine ? 1 : -1) * (np - prg(r.p)); });
      best = Math.max(best, d);
    }
    return best;
  };
  const oppSizes = [(me + 1) % 4, (me + 3) % 4].map((o) => pHold(ctx, ['X'], ctx.sizes[o]));
  f.push(hand.includes('X') ? swapGain(true) : 0, ((oppSizes[0] + oppSizes[1]) / 2) * swapGain(false));
  return f;
}
