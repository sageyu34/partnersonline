// The brain that shipped before the upgrade (51 inputs, no card counting) — kept only as a yardstick for benchmarks.
import { N, TYPES, rg, opts } from '../public/game/rules.js';
import NET from './bot-model.v1.json' with { type: 'json' };

const hitW = (d) => (d === 4 || d === 11 ? 0.3 : 1),
  prg = (p) => (p < 0 ? 0 : (p + 1) / 64);
function FEAT(P, hand, me) {
  const seats = [me, (me + 1) % 4, (me + 2) % 4, (me + 3) % 4],
    mine = (k) => k === me || k === (me + 2) % 4,
    f = [];
  for (const k of seats) f.push(...P[k].map(prg).sort((a, b) => b - a));
  for (const k of seats) f.push(P[k].filter((p) => p < 0).length / 4);
  for (const k of seats) f.push(P[k].filter((p) => p >= N).length / 4);
  for (const k of seats) f.push(P[k].reduce((a, p) => a + (p >= N ? p - N + 1 : 0), 0) / 10);
  const ring = [];
  P.forEach((row, k) =>
    row.forEach((p) => {
      if (p >= 0 && p < N) ring.push({ k, p, cell: rg(k, p) });
    }),
  );
  let a1 = 0,
    a2 = 0,
    a3 = 0,
    a4 = 0;
  for (const a of ring)
    for (const b of ring) {
      if (mine(a.k) === mine(b.k)) continue;
      const d = (a.cell - b.cell + N) % N;
      let w = 0;
      if (d >= 1 && d <= 14 && b.p + d <= N - 1) w += hitW(d);
      if ((b.cell - a.cell + N) % N === 4) w += 0.5;
      if (!w) continue;
      const near = d <= 7;
      if (mine(a.k)) {
        if (near) a1 += w;
        else a2 += w;
      } else if (near) a3 += w;
      else a4 += w;
    }
  f.push(a1 / 6, a2 / 6, a3 / 6, a4 / 6);
  const st = new Map();
  ring.forEach((r) => st.set(r.cell, [...(st.get(r.cell) || []), r]));
  let mb = 0,
    tb = 0;
  st.forEach((g) => {
    if (g.length >= 2 && g.every((x) => mine(x.k) === mine(g[0].k))) {
      if (mine(g[0].k)) mb++;
      else tb++;
    }
  });
  f.push(
    mb / 4,
    tb / 4,
    ring.filter((r) => mine(r.k) && r.p >= 45).length / 4,
    ring.filter((r) => !mine(r.k) && r.p >= 45).length / 4,
  );
  for (const c of TYPES) f.push(hand.filter((x) => x === c).length / 2);
  f.push(hand.length / 4);
  return f;
}
const HWT = new Array(51).fill(0);
[1, -1, 1, -1].forEach((sd, s) => {
  for (let j = 0; j < 4; j++) HWT[s * 4 + j] = 6 * sd;
  HWT[16 + s] = -1.5 * sd;
  HWT[20 + s] = 3 * sd;
});
HWT[28] = -3;
HWT[29] = -2;
HWT[30] = 2.5;
HWT[31] = 1.5;
HWT[32] = 1;
HWT[33] = -1;
HWT[34] = 0.8;
HWT[35] = -0.8;
HWT[43] = HWT[44] = HWT[45] = 0.4;
HWT[48] = 0.2;
const heur = (f) => {
  let z = 0;
  for (let i = 0; i < 51; i++) z += HWT[i] * f[i];
  return z + f[16] * 1.2 * (f[43] + f[44] + f[45]);
};
function predict(x) {
  let a = x;
  for (let l = 0; l < 3; l++) {
    const i = NET.sizes[l],
      o = NET.sizes[l + 1],
      w = NET.W[l],
      out = new Array(o);
    for (let j = 0; j < o; j++) {
      let z = NET.b[l][j];
      for (let k = 0; k < i; k++) z += a[k] * w[k * o + j];
      out[j] = l < 2 ? Math.tanh(z) : z;
    }
    a = out;
  }
  return 1 / (1 + Math.exp(-(a[0] + (NET.meta.priorScale || 0) * heur(x))));
}
export const LV = [0.06, 0.015, 0];
const isStart = (c) => c == 'E' || c == 'E8' || c == 'E13';
export function passIdx(s, seat, eps) {
  const hand = s.hands[seat];
  if (eps && Math.random() < eps) return (Math.random() * hand.length) | 0;
  const pt = (seat + 2) % 4,
    homeP = s.pawns[pt].filter((p) => p < 0).length,
    homeMe = s.pawns[seat].filter((p) => p < 0).length,
    ringP = s.pawns[pt].filter((p) => p >= 0 && p < N).length,
    ringM = s.pawns[seat].filter((p) => p >= 0 && p < N).length;
  const need = (c, home, ring) =>
    (isStart(c) ? (home > 0 ? 3 : 0.3) : 1) +
    (c == 'S' ? 0.8 : 0) +
    (c == 'X' ? (ring > 0 ? 0.6 : 0) : 0) +
    (c == 'F' ? 0.3 : 0);
  let best = 0,
    bv = -Infinity;
  hand.forEach((c, i) => {
    const kp = isStart(c) && homeMe > 0 && hand.filter(isStart).length === 1 ? 1.5 : 0;
    const v = need(c, homeP, ringP) - need(c, homeMe, ringM) * 0.7 - kp + Math.random() * 0.05;
    if (v > bv) {
      bv = v;
      best = i;
    }
  });
  return best;
}
export function aiChoose(s, m) {
  const eps = LV[s.lv == null ? 1 : s.lv],
    ch = [],
    seen = new Set();
  (s.split ? [['S', -1]] : s.hands[m].map((c, i) => [c, i])).forEach(([c, i]) =>
    opts(s, m, c).forEach((o) => {
      const key = c + '|' + JSON.stringify(o.Q);
      if (seen.has(key)) return;
      seen.add(key);
      ch.push({ c, i, o });
    }),
  );
  if (!ch.length) return null;
  if (eps && Math.random() < eps) return ch[(Math.random() * ch.length) | 0];
  let best = null,
    bv = -Infinity;
  for (const x of ch) {
    const after = s.split ? s.hands[m] : s.hands[m].filter((_, j) => j !== x.i);
    const done = [m, (m + 2) % 4].every((k) => x.o.Q[k].every((p) => p >= N)),
      v = done ? Infinity : predict(FEAT(x.o.Q, after, m)) + Math.random() * 1e-4;
    if (v > bv) {
      bv = v;
      best = x;
    }
  }
  return best;
}
