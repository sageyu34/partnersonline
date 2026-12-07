import { extractFeatures, makeCtx } from './features.js';
import { packFeatures } from './learn.js';

/** Remember the position every move created (humans' and bots'), so the finished game can be learned from. */
export function recordMove(learn, game, seat, cardIndex, move) {
  const hand = game.split ? game.hands[seat] : game.hands[seat].filter((_, j) => j !== cardIndex);
  const x = extractFeatures(move.Q, hand, seat, makeCtx(game, seat));
  learn.trace.push({ t: seat % 2, x: packFeatures(x) });
  if (learn.trace.length > 800) learn.trace.shift();
}
