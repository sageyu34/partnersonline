import { FEATURE_DIM } from './features.js';
import { heuristicScore } from './heuristic.js';

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/**
 * Small neural net (in → 64 → 32 → 1, tanh) with Adam, no dependencies.
 * It predicts the chance that the team of the player who just moved wins from the resulting position.
 * Residual design: logit = priorScale · handwritten(x) + net(x), so it starts as the handwritten bot and only learns corrections.
 */
export class ValueNet {
  constructor(sizes = [FEATURE_DIM, 64, 32, 1], rng = Math.random) {
    this.sizes = sizes;
    this.meta = { games: 0, samples: 0 };
    this.W = []; this.b = [];
    for (let l = 0; l < sizes.length - 1; l++) {
      const [i, o] = [sizes[l], sizes[l + 1]];
      const lim = Math.sqrt(6 / (i + o)) * (l === sizes.length - 2 ? 0.1 : 1);
      this.W.push(Float64Array.from({ length: i * o }, () => (rng() * 2 - 1) * lim));
      this.b.push(new Float64Array(o));
    }
    this.resetAdam();
  }

  resetAdam() {
    this.t = 0;
    this.mW = this.W.map((w) => new Float64Array(w.length)); this.vW = this.W.map((w) => new Float64Array(w.length));
    this.mb = this.b.map((w) => new Float64Array(w.length)); this.vb = this.b.map((w) => new Float64Array(w.length));
  }

  get priorScale() { return this.meta.priorScale || 0; }
  prior(x) { return this.priorScale ? this.priorScale * heuristicScore(x) : 0; }

  run(x) {
    const acts = [Float64Array.from(x)];
    for (let l = 0; l < this.W.length; l++) {
      const [i, o] = [this.sizes[l], this.sizes[l + 1]];
      const a = acts[l], w = this.W[l], out = new Float64Array(o);
      for (let j = 0; j < o; j++) {
        let z = this.b[l][j];
        for (let k = 0; k < i; k++) z += a[k] * w[k * o + j];
        out[j] = l < this.W.length - 1 ? Math.tanh(z) : z;
      }
      acts.push(out);
    }
    return acts;
  }

  /** Probability (0..1) that the mover's team wins. */
  predict(x) {
    const acts = this.run(x);
    return sigmoid(acts[acts.length - 1][0] + this.prior(x));
  }

  /** One Adam step on a mini-batch (binary cross-entropy). Returns the mean loss. */
  train(xs, ys, lr = 0.003) {
    const L = this.W.length;
    const gW = this.W.map((w) => new Float64Array(w.length));
    const gb = this.b.map((w) => new Float64Array(w.length));
    let loss = 0;
    for (let n = 0; n < xs.length; n++) {
      const acts = this.run(xs[n]);
      const p = sigmoid(acts[L][0] + this.prior(xs[n]));
      loss -= ys[n] * Math.log(p + 1e-9) + (1 - ys[n]) * Math.log(1 - p + 1e-9);
      let delta = Float64Array.of(p - ys[n]);
      for (let l = L - 1; l >= 0; l--) {
        const [i, o] = [this.sizes[l], this.sizes[l + 1]];
        const a = acts[l], prev = new Float64Array(i);
        for (let j = 0; j < o; j++) {
          gb[l][j] += delta[j];
          for (let k = 0; k < i; k++) {
            gW[l][k * o + j] += a[k] * delta[j];
            prev[k] += this.W[l][k * o + j] * delta[j];
          }
        }
        if (l > 0) for (let k = 0; k < i; k++) prev[k] *= 1 - a[k] * a[k];
        delta = prev;
      }
    }
    const s = 1 / xs.length, [b1, b2, eps] = [0.9, 0.999, 1e-8];
    this.t++;
    const c1 = 1 - Math.pow(b1, this.t), c2 = 1 - Math.pow(b2, this.t);
    const step = (p, g, m, v) => {
      for (let q = 0; q < p.length; q++) {
        const gr = g[q] * s;
        m[q] = b1 * m[q] + (1 - b1) * gr;
        v[q] = b2 * v[q] + (1 - b2) * gr * gr;
        p[q] -= (lr * (m[q] / c1)) / (Math.sqrt(v[q] / c2) + eps);
      }
    };
    for (let l = 0; l < L; l++) { step(this.W[l], gW[l], this.mW[l], this.vW[l]); step(this.b[l], gb[l], this.mb[l], this.vb[l]); }
    return loss / xs.length;
  }

  toJSON() {
    const r = (a) => Array.from(a, (x) => Number(x.toFixed(5)));
    return { sizes: this.sizes, W: this.W.map(r), b: this.b.map(r), meta: this.meta };
  }

  static fromJSON(j) {
    const n = new ValueNet(j.sizes);
    n.W = j.W.map((w) => Float64Array.from(w));
    n.b = j.b.map((w) => Float64Array.from(w));
    n.meta = { games: 0, samples: 0, ...(j.meta || {}) };
    n.resetAdam();
    return n;
  }

  clone() { return ValueNet.fromJSON(JSON.parse(JSON.stringify(this.toJSON()))); }

  /**
   * Widen an older net to new inputs: the new inputs start with zero weights, so the widened net plays
   * exactly like the old one until it learns to use them.
   */
  static widen(j, newInputs) {
    const [i0, h1] = j.sizes;
    const sizes = [i0 + newInputs, ...j.sizes.slice(1)];
    const W = j.W.map((w) => [...w]);
    W[0] = [...W[0], ...new Array(newInputs * h1).fill(0)];
    return { ...j, sizes, W, b: j.b.map((x) => [...x]) };
  }
}
