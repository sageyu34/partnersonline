import { extractFeatures, makeCtx } from './features.js';
import { chooseMove, enumerate, handAfter, passIndex } from './policy.js';
import { PERSONALITIES, personalityTilt } from './personality.js';
import { logit, observeChoice, styleBonus } from './style.js';

/**
 * Levels: 0 Normal, 1 Hard, 2 Master, 3 Adaptive, 4 Crazy, 5 Tactical.
 * Crazy and Tactical are personalities: Master strength (no slips) with a different style.
 * The number is how often the bot deliberately plays a random legal move.
 * Adaptive starts at Hard strength and only ever gets stricter: every time the humans beat the bots it climbs a rung
 * (see `ratchet` in room.js). It never gets easier, however much it wins.
 */
export const EPS = [0.06, 0.015, 0, null, 0, 0]; // Normal, Hard, Master, Adaptive, Crazy, Tactical
export const ADAPTIVE = 3;
export const LADDER = [0.015, 0.01, 0.005, 0.002, 0];
export const LEVEL_COUNT = 6;

export const epsFor = (lv, pressure = 0) => (lv === ADAPTIVE ? LADDER[Math.min(Math.max(0, pressure | 0), LADDER.length - 1)] : EPS[lv] ?? EPS[1]);

/** The bots: the shared brain, the level, and what humans (in every room) have taught them. */
export function makeAI({ net, lv = 1, pressure = 0, style = null, rng = Math.random }) {
  const eps = epsFor(lv, pressure);
  const persona = PERSONALITIES[lv];
  const learned = style && style.n ? (f) => styleBonus(style, f) : null;
  const tilt = persona || learned ? (f, x, s, m) => (persona ? personalityTilt(persona, s, m, x, f) : 0) + (learned ? learned(f) : 0) : undefined;
  return {
    net,
    eps,
    pass: (game, seat) => passIndex(game, seat, eps, rng),
    choose: (game, seat) => chooseMove(net, game, seat, { eps, tilt, rng }),
    /** Called with every human move (before it is applied) so the room's style model learns while they play. */
    observe(game, seat, card, move) {
      if (!style) return;
      const choices = enumerate(game, seat);
      if (choices.length < 2) return;
      const ctx = makeCtx(game, seat);
      const feats = choices.map((x) => extractFeatures(x.o.Q, handAfter(game, seat, x), seat, ctx));
      const chosen = choices.findIndex((x) => x.c === card && JSON.stringify(x.o.Q) === JSON.stringify(move.Q));
      if (chosen >= 0) observeChoice(style, feats.map((f) => logit(net.predict(f))), feats, chosen);
    },
  };
}
