import { shippedNet } from '../bot.js';
import { LADDER } from './brain.js';
import { newStyle } from './style.js';
import { heuristicNet, fit, samplesFromGame, unpackFeatures } from './learn.js';
import { ValueNet } from './net.js';
import { extractFeatures, makeCtx } from './features.js';
import { chooseMove, handAfter, passIndex } from './policy.js';
import { playMatch } from './sim.js';

/**
 * The shared brain. It lives in one extra row of the existing `rooms` table (code "BRAIN" — not a valid room code, so
 * players can never open it), so no database migration is needed.
 *
 *   champion   the net every room's bots actually play with
 *   challenger a copy that learns from each finished game (low learning rate, plus fresh self-play games as an anchor)
 *   after LEARN_GAMES games the challenger is frozen and has to beat the champion in simulated games before it replaces it
 */
export const BRAIN_KEY = 'BRAIN';
/** A second small row: how humans play (all rooms together) and how hard Adaptive has become. Small, so it can be written often. */
export const SHARED_KEY = 'BRAIN-STYLE';
const CLIP = 3;
const LEARN_GAMES = 8, GATE_GAMES = 128, GATE_BATCH = 16, ADOPT_RATE = 0.58, ANCHORS = 2, LR = 0.0003;
const baseId = () => `${shippedNet.meta.games}:${shippedNet.W[0][0].toFixed(4)}`;

const fresh = () => ({ base: baseId(), champion: shippedNet.toJSON(), challenger: null, phase: 'learn', count: 0, gw: 0, gn: 0, games: 0, adopted: 0, rejected: 0 });
const asAI = (net, eps = 0) => ({ pass: (g, s) => passIndex(g, s, eps), choose: (g, s) => chooseMove(net, g, s, { eps }) });

/**
 * `learn: false` keeps only the cheap shared parts (how humans play, the Adaptive rung) and never touches the BRAIN row:
 * the bots play with the shipped net and nothing is trained on the server (train offline with scripts/train.js instead).
 * `store: null` switches the shared parts off too: every room then starts from a blank style and the lowest Adaptive rung.
 */
export function createBrainService(store, { ttl = 60_000, sharedTtl = 5_000, log = () => {}, learn: learning = true } = {}) {
  let cache = null, at = 0, sCache = null, sAt = 0;

  async function loadShared(force = false) {
    if (!store) return (sCache ??= { row: null, state: { style: newStyle(), pressure: 0 } });
    if (sCache && !force && Date.now() - sAt < sharedTtl) return sCache;
    let row = null;
    try { row = await store.get(SHARED_KEY); } catch { /* keep going with what we have */ }
    sCache = { row, state: row?.state ?? { style: newStyle(), pressure: 0 } };
    sAt = Date.now();
    return sCache;
  }

  async function load(force = false) {
    if (cache && !force && Date.now() - at < ttl) return cache;
    let row = null;
    try { row = await store.get(BRAIN_KEY); } catch { /* database hiccup: play with what we have */ }
    let state = row?.state;
    if (!state || state.base !== baseId()) { state = fresh(); if (row) row = { ...row, state }; }
    cache = { row, state, net: ValueNet.fromJSON(state.champion) };
    at = Date.now();
    return cache;
  }

  return {
    /**
     * What every room's bots currently know about how humans play, and how hard Adaptive is.
     * Hand `style` to makeAI; the bots teach it as humans move. Afterwards pass the whole object to commitShared.
     */
    async shared() {
      const { state } = await loadShared();
      return { style: structuredClone(state.style), pressure: state.pressure, base: { n: state.style.n, w: [...state.style.w], pressure: state.pressure } };
    },

    /**
     * Publish what this request taught (style changes, a rung climbed). Changes are merged as differences on top of the
     * latest shared copy, so rooms playing at the same moment don't overwrite each other. Best effort.
     */
    async commitShared(shared, { climbed = false } = {}) {
      if (!store) return false;
      try {
        const dn = shared.style.n - shared.base.n;
        if (dn <= 0 && !climbed) return false;
        for (let attempt = 0; attempt < 3; attempt++) {
          const { row, state } = await loadShared(true);
          const next = structuredClone(state);
          next.style.w = next.style.w.map((v, i) => Math.max(-CLIP, Math.min(CLIP, v + (shared.style.w[i] - shared.base.w[i]))));
          next.style.n += Math.max(0, dn);
          if (climbed) next.pressure = Math.min(LADDER.length - 1, next.pressure + 1);
          const saved = row ? await store.update(SHARED_KEY, row.version, next) : await store.create(SHARED_KEY, next);
          if (saved) { sCache = { row: saved, state: next }; sAt = Date.now(); return true; }
        }
      } catch (error) { log('shared learning skipped', error?.message); }
      return false;
    },

    /** The champion net bots should play with. */
    async net() { return learning ? (await load()).net : shippedNet; },
    learns: learning,
    async status() { if (!learning) return { learning: false }; const { state } = await load(); const { champion: _c, challenger: _x, ...rest } = state; return rest; },

    /** Learn from one finished game. trace = [{ t: team, x: packed features }]; winner = 0|1. Best effort: never throws. */
    async learn(trace, winner) {
      if (!learning) return null;
      try {
        if (winner == null || !trace?.length) return null;
        const { row, state } = await load(true);
        const st = structuredClone(state);
        const champion = ValueNet.fromJSON(st.champion);
        st.games++;

        if (st.phase === 'learn') {
          const chal = ValueNet.fromJSON(st.challenger ?? st.champion);
          const samples = samplesFromGame(chal, trace.map((m) => ({ team: m.t, x: unpackFeatures(m.x) })), winner, 0.8);
          // anchor: a couple of fresh self-play games so the net can't drift toward whatever one game looked like
          for (let g = 0; g < ANCHORS; g++) {
            const moves = [], bot = asAI(chal, 0.07);
            const r = playMatch([bot, bot, bot, bot], { onMove: (gm, seat, c) => moves.push({ team: seat % 2, x: extractFeatures(c.o.Q, handAfter(gm, seat, c), seat, makeCtx(gm, seat)) }) });
            samples.push(...samplesFromGame(chal, moves, r.winner, 0.8));
          }
          fit(chal, samples, { lr: LR, epochs: 1 });
          chal.meta.games = (chal.meta.games || 0) + 1;
          st.challenger = chal.toJSON();
          if (++st.count >= LEARN_GAMES) { st.phase = 'gate'; st.count = 0; st.gw = 0; st.gn = 0; }
        } else {
          const chal = ValueNet.fromJSON(st.challenger);
          for (let g = 0; g < GATE_BATCH; g++) {
            const first = (st.gn + g) % 2 === 0;
            const a = asAI(chal), b = asAI(champion);
            const r = playMatch(first ? [a, b, a, b] : [b, a, b, a]);
            if (r.winner == null) continue;
            st.gn++;
            if ((r.winner === 0) === first) st.gw++;
          }
          const rate = st.gn ? st.gw / st.gn : 0.5;
          if (st.gn >= GATE_GAMES || (st.gn >= 48 && rate < 0.42)) {
            if (st.gn >= GATE_GAMES && rate >= ADOPT_RATE) { st.champion = st.challenger; st.adopted++; log('adopted new brain', rate); }
            else st.rejected++;
            st.challenger = null; st.phase = 'learn'; st.count = 0; st.gw = 0; st.gn = 0;
          }
        }

        const saved = row ? await store.update(BRAIN_KEY, row.version, st) : await store.create(BRAIN_KEY, st);
        if (saved) { cache = { row: saved, state: st, net: st.champion === state.champion ? cache?.net ?? ValueNet.fromJSON(st.champion) : ValueNet.fromJSON(st.champion) }; at = Date.now(); }
        return saved ? { phase: st.phase, games: st.games, adopted: st.adopted, rejected: st.rejected } : null;
      } catch (error) {
        log('learning skipped', error?.message);
        return null;
      }
    },
  };
}
export { heuristicNet };
