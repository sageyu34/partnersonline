import { FEATURE_DIM } from './features.js';

/**
 * "How my friends play": a small per-room model that learns from every move a human makes, while they make it.
 * It is a conditional-logit correction on top of the engine's own judgement: given the legal moves, the chance a human
 * picks move c is  softmax( engine_logit(c) + w·features(c) ).  Whenever a human picks something the engine didn't
 * expect (blocking their own partner, sitting on a start square, a surprising swap…), w moves toward the features
 * that made that move attractive. The bots then add the same correction (scaled by how much they've seen) to their own scores.
 */
export const newStyle = () => ({ w: new Array(FEATURE_DIM).fill(0), n: 0 });

const dot = (w, f) => { let z = 0; for (let i = 0; i < f.length; i++) z += w[i] * f[i]; return z; };
export const logit = (p) => Math.log(p / (1 - p));

/** How far the bots lean on the learned style: nothing at first, full after ~150 observed human moves. */
export const styleWeight = (style) => (style ? Math.min(1, style.n / 150) : 0);

export function styleBonus(style, f) {
  const beta = styleWeight(style);
  return beta ? beta * dot(style.w, f) : 0;
}

/** One online update from a human decision. netLogits[i] / feats[i] describe legal move i; `chosen` is what they played. */
export function observeChoice(style, netLogits, feats, chosen, { lr = 0.05, decay = 0.002, clip = 3 } = {}) {
  if (feats.length < 2) return;
  const z = feats.map((f, i) => netLogits[i] + dot(style.w, f));
  const top = Math.max(...z);
  const e = z.map((v) => Math.exp(v - top));
  const sum = e.reduce((a, b) => a + b, 0);
  const p = e.map((v) => v / sum);
  for (let j = 0; j < style.w.length; j++) {
    let g = 0;
    feats.forEach((f, c) => { g += ((c === chosen ? 1 : 0) - p[c]) * f[j]; });
    style.w[j] = Math.max(-clip, Math.min(clip, style.w[j] + lr * g - lr * decay * style.w[j]));
  }
  style.n++;
}
