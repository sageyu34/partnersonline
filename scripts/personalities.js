/** node scripts/personalities.js [games]  — how each personality plays against plain Master, and how often it kills / blocks. */
import { makeAI } from '../game/ai/brain.js';
import { playMatch } from '../game/ai/sim.js';
import { shippedNet } from '../game/bot.js';
import { extractFeatures, makeCtx } from '../game/ai/features.js';
import { handAfter } from '../game/ai/policy.js';
import { kills } from '../game/ai/personality.js';

const games = Number(process.argv[2] || 200);
const make = (lv, tally) => {
  const ai = makeAI({ net: shippedNet, lv });
  return {
    pass: (g, s) => ai.pass(g, s),
    choose: (g, s) => {
      const c = ai.choose(g, s);
      if (c && tally) {
        tally.moves++;
        tally.kills += kills(g, s, c).length;
        tally.held += extractFeatures(c.o.Q, handAfter(g, s, c), s, makeCtx(g, s))[62];
      }
      return c;
    },
  };
};
for (const [name, lv] of [['Master', 2], ['Crazy', 4], ['Tactical', 5]]) {
  let w = 0, n = 0; const mine = { moves: 0, kills: 0, held: 0 }, theirs = { moves: 0, kills: 0, held: 0 };
  for (let g = 0; g < games; g++) {
    const first = g % 2 === 0, a = make(lv, mine), b = make(2, theirs);
    const { winner } = playMatch(first ? [a, b, a, b] : [b, a, b, a]);
    if (winner == null) continue;
    n++; if ((winner === 0) === first) w++;
  }
  const per = (t) => `${(t.kills / (games / 2)).toFixed(1)} kills/game, enemies held ${(t.held / t.moves).toFixed(3)}`;
  console.log(`${name.padEnd(9)} vs Master: ${(100 * w / n).toFixed(1)}% (${n} games) | ${name}: ${per(mine)} | Master: ${per(theirs)}`);
}
