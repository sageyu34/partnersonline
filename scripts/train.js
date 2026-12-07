/**
 * Self-play training on the real room rules.
 *   node scripts/train.js --minutes 4 [--lr 0.0006] [--model game/ai/model-v2.json] [--from game/bot-model.json]
 * Resumes from --model if it exists, otherwise widens --from (the old 51-input brain) to the new 60 inputs.
 */
import fs from 'node:fs';
import { extractFeatures, FEATURE_DIM, makeCtx } from '../game/ai/features.js';
import { fit, heuristicNet, samplesFromGame } from '../game/ai/learn.js';
import { ValueNet } from '../game/ai/net.js';
import { chooseMove, handAfter, passIndex } from '../game/ai/policy.js';
import { playMatch } from '../game/ai/sim.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const minutes = Number(arg('minutes', '4')), lr = Number(arg('lr', '0.001')), modelPath = arg('model', 'game/ai/model-v2.json'), fromPath = arg('from', 'game/bot-model.json');

let net;
if (fs.existsSync(modelPath)) net = ValueNet.fromJSON(JSON.parse(fs.readFileSync(modelPath, 'utf8')));
else {
  const old = JSON.parse(fs.readFileSync(fromPath, 'utf8'));
  net = ValueNet.fromJSON(old.sizes[0] === FEATURE_DIM ? old : ValueNet.widen(old, FEATURE_DIM - old.sizes[0]));
  console.log('starting from', fromPath, 'widened to', net.sizes.join('→'));
}
const sparring = heuristicNet(net.meta.priorScale);
const mk = (n, eps) => ({ pass: (g, s) => passIndex(g, s, eps), choose: (g, s) => chooseMove(n, g, s, { eps }) });
const end = Date.now() + minutes * 60_000;
let games = 0, loss = 0, lossN = 0;
const save = () => fs.writeFileSync(modelPath, JSON.stringify(net.toJSON()));

while (Date.now() < end) {
  const vsSpar = Math.random() < 0.2;
  const ais = [mk(net, 0.07), vsSpar ? mk(sparring, 0.05) : mk(net, 0.07), mk(net, 0.07), vsSpar ? mk(sparring, 0.05) : mk(net, 0.07)];
  const moves = [];
  const { winner } = playMatch(ais, {
    onMove: (g, seat, c) => moves.push({ team: seat % 2, x: extractFeatures(c.o.Q, handAfter(g, seat, c), seat, makeCtx(g, seat)) }),
  });
  const samples = samplesFromGame(net, moves, winner, 0.8);
  if (samples.length) { loss += fit(net, samples, { lr }); lossN++; }
  net.meta.games++; games++;
  if (games % 250 === 0) { save(); console.log(`games ${net.meta.games} loss ${(loss / lossN).toFixed(4)}`); loss = 0; lossN = 0; }
}
net.meta.note = 'v2 self-play';
save();
console.log('saved', modelPath, 'total games', net.meta.games);
