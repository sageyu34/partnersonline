import { FEATURE_DIM } from './features.js';
import { ValueNet } from './net.js';

/** λ-returns: blend of what the net expects next and what actually happened, over one team's sequence of positions. */
export function lambdaReturns(values, z, lambda) {
  const G = new Array(values.length);
  for (let t = values.length - 1; t >= 0; t--) G[t] = t === values.length - 1 ? z : (1 - lambda) * values[t + 1] + lambda * G[t + 1];
  return G;
}

/** moves = [{ team: 0|1, x: number[] }] in play order. Returns training samples for both teams. */
export function samplesFromGame(net, moves, winner, lambda = 0.8) {
  if (winner == null) return [];
  const out = [];
  for (const team of [0, 1]) {
    const xs = moves.filter((m) => m.team === team).map((m) => m.x);
    if (!xs.length) continue;
    const G = lambdaReturns(xs.map((x) => net.predict(x)), winner === team ? 1 : 0, lambda);
    xs.forEach((x, i) => out.push({ x, y: G[i] }));
  }
  return out;
}

export function fit(net, samples, { lr = 0.001, epochs = 1, batch = 64 } = {}) {
  let loss = 0, n = 0;
  for (let e = 0; e < epochs; e++) {
    const idx = samples.map((_, i) => i).sort(() => Math.random() - 0.5);
    for (let i = 0; i < idx.length; i += batch) {
      const part = idx.slice(i, i + batch).map((j) => samples[j]);
      loss += net.train(part.map((p) => p.x), part.map((p) => p.y), lr);
      n++;
    }
  }
  net.meta.samples = (net.meta.samples || 0) + samples.length;
  return n ? loss / n : 0;
}

// ---- compact storage of a game's positions (bytes, 1/127 resolution) so a whole game fits in the room row ----
export const packFeatures = (x) => Buffer.from(x.map((v) => Math.max(0, Math.min(255, Math.round(v * 127))))).toString('base64');
export const unpackFeatures = (s) => Array.from(Buffer.from(s, 'base64'), (b) => b / 127);

/** The calibrated handwritten bot as a net with no learned part: a sparring partner and the starting point. */
export function heuristicNet(priorScale = 0.087, sizes = [FEATURE_DIM, 64, 32, 1]) {
  const n = new ValueNet(sizes);
  n.W[n.W.length - 1].fill(0);
  n.meta.priorScale = priorScale;
  return n;
}
