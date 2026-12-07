/**
 *   node scripts/bench.js <games> [model.json]    — the new brain against the old one and against the plain handwritten bot
 */
import fs from 'node:fs';
import { heuristicNet } from '../game/ai/learn.js';
import { ValueNet } from '../game/ai/net.js';
import { chooseMove, passIndex } from '../game/ai/policy.js';
import { playMatch } from '../game/ai/sim.js';
import { aiChoose, passIdx } from './legacy-bot.js';
import { extractFeatures as extract60 } from './features-v2.js';

const games = Number(process.argv[2] || 200);
const only = process.argv[5]; // 'quick' = skip the old-brain rows
const net = ValueNet.fromJSON(JSON.parse(fs.readFileSync(process.argv[3] || 'game/bot-model.json', 'utf8')));
const spar = heuristicNet(net.meta.priorScale);
const v2 = (eps) => ({ pass: (g, s) => passIndex(g, s, eps), choose: (g, s) => chooseMove(net, g, s, { eps }) });
const hand = () => ({ pass: (g, s) => passIndex(g, s, 0), choose: (g, s) => chooseMove(spar, g, s, { eps: 0 }) });
const v1 = (lv) => ({ pass: (g, s) => passIdx(g, s, [0.06, 0.015, 0][lv]), choose: (g, s) => { g.lv = lv; return aiChoose(g, s); } });

export function head(a, b, n) {
  let wa = 0, wb = 0;
  for (let g = 0; g < n; g++) {
    const A = a(), B = b(), first = g % 2 === 0;
    const { winner } = playMatch(first ? [A, B, A, B] : [B, A, B, A]);
    if (winner == null) continue;
    if ((winner === 0) === first) wa++; else wb++;
  }
  const t = wa + wb, r = t ? wa / t : 0.5;
  return { rate: r, ci: 1.96 * Math.sqrt((r * (1 - r)) / Math.max(1, t)), n: t };
}
const prevPath = process.argv[4];
const prev = prevPath && ValueNet.fromJSON(JSON.parse(fs.readFileSync(prevPath, 'utf8')));
const pv = (eps) => ({ pass: (g, s) => passIndex(g, s, eps), choose: (g, s) => chooseMove(prev, g, s, { eps, extract: extract60 }) });
const rows = [...(prev ? [['new master', () => v2(0), 'prev master', () => pv(0)], ['new Hard', () => v2(0.015), 'prev Hard', () => pv(0.015)]] : []), ['new master', () => v2(0), 'old Hard', () => v1(1)], ['new master', () => v2(0), 'old Master', () => v1(2)], ['new Hard', () => v2(0.015), 'old Hard', () => v1(1)], ['new master', () => v2(0), 'handwritten', hand]];
for (const [na, a, nb, b] of rows) {
  const t = Date.now(), m = head(a, b, games);
  console.log(`${na.padEnd(11)} vs ${nb.padEnd(12)} ${(m.rate * 100).toFixed(1)}% ±${(m.ci * 100).toFixed(1)} (${m.n} games, ${((Date.now() - t) / 1000).toFixed(0)}s)`);
}
