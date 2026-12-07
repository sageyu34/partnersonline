import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrainService, BRAIN_KEY, SHARED_KEY } from '../game/ai/brain-store.js';
import { ADAPTIVE, epsFor, LADDER, makeAI } from '../game/ai/brain.js';
import { extractFeatures, FEATURE_DIM, makeCtx } from '../game/ai/features.js';
import { packFeatures, unpackFeatures } from '../game/ai/learn.js';
import { chooseMove, enumerate, handAfter, passIndex } from '../game/ai/policy.js';
import { playMatch } from '../game/ai/sim.js';
import { logit, newStyle, observeChoice, styleBonus } from '../game/ai/style.js';
import { shippedNet } from '../game/bot.js';
import { kills } from '../game/ai/personality.js';
import { opts } from '../public/game/rules.js';
import { applyAction, createRoom, newLearn, ratchet } from '../game/room.js';

const memoryStore = () => {
  const rows = new Map();
  return {
    rows,
    get: async (code) => rows.get(code),
    create: async (code, state) => { if (rows.has(code)) return; const r = { code, state, version: 0 }; rows.set(code, r); return r; },
    update: async (code, version, state) => { if (rows.get(code)?.version !== version) return; const r = { code, version: version + 1, state }; rows.set(code, r); return r; },
  };
};
const net = shippedNet;
const bot = (eps = 0) => ({ pass: (g, s) => passIndex(g, s, eps), choose: (g, s) => chooseMove(net, g, s, { eps }) });

test('features: right size, finite, and almost always small enough to store as bytes', () => {
  const seen = { n: 0, values: 0, clamped: 0 };
  const cap = 255 / 127;
  const probe = { pass: (g, s) => passIndex(g, s, 1), choose: (g, s) => {
    const c = chooseMove(net, g, s, { eps: 1 });
    if (c) {
      const f = extractFeatures(c.o.Q, handAfter(g, s, c), s, makeCtx(g, s));
      assert.equal(f.length, FEATURE_DIM);
      const back = unpackFeatures(packFeatures(f));
      f.forEach((v, i) => {
        assert.ok(Number.isFinite(v) && v >= 0, `feature ${i} is ${v}`);
        seen.values++;
        if (v > cap) seen.clamped++;                       // saturates at 2.0 when stored (extremely crowded positions only)
        assert.ok(Math.abs(Math.min(v, cap) - back[i]) <= 1 / 127 + 1e-9, `feature ${i} (${v}) does not survive storage`);
      });
      seen.n++;
    }
    return c;
  } };
  for (let i = 0; i < 3; i++) playMatch([probe, probe, probe, probe]);
  assert.ok(seen.n > 100);
  assert.ok(seen.clamped / seen.values < 0.002, `${seen.clamped} of ${seen.values} values saturate when stored`);
});

test('card counting only uses what a player at the table could know', () => {
  const g = { ds: ['5', '5', 'E'], hands: [['5', '6', 'X', 'F'], ['2'], ['3', '3'], []] };
  const ctx = makeCtx(g, 0);
  assert.equal(ctx.counts['5'], 4 - 2 - 1);   // two played, one in my hand
  assert.equal(ctx.counts.E, 3);              // one played
  assert.equal(ctx.U, 56 - 3 - 4);            // 56 minus played minus my hand
  assert.deepEqual(ctx.sizes, [4, 1, 2, 0]);  // sizes only, never contents
});

test('bots play whole games; the strong bot beats the old random-slip level of itself', () => {
  const r = playMatch([bot(), bot(), bot(), bot()]);
  assert.notEqual(r.winner, null);
  let strong = 0;
  for (let g = 0; g < 40; g++) {
    const first = g % 2 === 0;
    const { winner } = playMatch(first ? [bot(0), bot(0.4), bot(0), bot(0.4)] : [bot(0.4), bot(0), bot(0.4), bot(0)]);
    if ((winner === 0) === first) strong++;
  }
  assert.ok(strong > 26, `0% slips beat 40% slips only ${strong}/40`);
});

test('difficulty ratchet: only ever goes up, whatever happens', () => {
  const human = (n) => [0, 1, 2, 3].map((k) => (k < n ? { guest: 'h' } : { guest: null }));
  // seats 0&2 hold the humans (seats 0 and 2), 1&3 are bots
  const seats = [{ guest: 'a' }, { guest: null }, { guest: 'b' }, { guest: null }];
  let p = 0;
  p = ratchet(p, seats, 0); assert.equal(p, 1);              // humans beat the bots → harder
  p = ratchet(p, seats, 1); assert.equal(p, 1);              // bots beat the humans → NOT easier
  p = ratchet(p, seats, 1); assert.equal(p, 1);
  for (let i = 0; i < 10; i++) p = ratchet(p, seats, 0);
  assert.equal(p, LADDER.length - 1);                          // capped at the top rung
  assert.equal(ratchet(2, human(4), 0), 2);                    // 2v2 humans: nothing changes
  assert.equal(epsFor(ADAPTIVE, 99), 0);
  assert.ok(epsFor(ADAPTIVE, 0) <= epsFor(1));                 // Adaptive never starts below Hard
});

test('a finished game with a human seat is recorded and flagged for learning; a rung is earned only when humans win', () => {
  let room = createRoom('me');
  room.seats = [{ guest: 'me', name: 'Me' }, ...[1, 2, 3].map((k) => ({ guest: null, name: `Bot ${k}` }))];
  room = applyAction(room, 'me', { type: 'start', level: ADAPTIVE }, 0);
  const style = newStyle();
  const ai = makeAI({ net, lv: ADAPTIVE, pressure: 0, style });
  let now = 0, plays = 0;
  for (let step = 0; step < 3000 && room.game.phase !== 'over'; step++) {
    now += 2000;
    if (room.game.phase === 'swap' && room.swaps[0] === null) {
      room = applyAction(room, 'me', { type: 'swap', card: 0 }, now, ai);
    } else if (room.game.phase === 'play' && room.game.turn === 0) {
      const g = room.game;
      const card = g.split ? 'S' : 0;
      let done = false;
      for (let c = 0; c < (g.split ? 1 : g.hands[0].length) && !done; c++) {
        const list = enumerate(g, 0).filter((x) => (g.split ? true : x.i === c));
        if (list.length) {
          const idx = list[0];
          const moveIndex = opts(g, 0, g.split ? 'S' : g.hands[0][c]).findIndex((o) => JSON.stringify(o.Q) === JSON.stringify(idx.o.Q));
          room = applyAction(room, 'me', { type: 'play', card: c, move: moveIndex }, now, ai);
          plays++;
          done = true;
        }
      }
      void card;
      if (!done) room = applyAction(room, 'me', { type: 'pass' }, now, ai);
    } else {
      room = applyAction(room, 'x', { type: 'advance' }, now, ai);
    }
  }
  assert.equal(room.game.phase, 'over');
  assert.ok(room.learn.pending, 'finished game should be queued for learning');
  assert.ok(room.learn.trace.length > 30);
  assert.ok(plays > 0 && style.n > 0 && style.n <= plays, `the bots should have watched the human play (${style.n} of ${plays} moves)`);
  assert.equal(room.learn.climb, room.game.win === 0, 'a rung is earned exactly when the humans beat the bots');
});

test('style learning: it learns to predict the moves a player makes that the engine alone would not', () => {
  // A synthetic friend who plays like the engine but loves holding their own partner back (feature 63) and swapping (65).
  const taste = new Array(FEATURE_DIM).fill(0);
  taste[63] = 6; taste[65] = 6; taste[61] = -3;
  const learned = newStyle();
  let moves = 0, deviations = 0, predicted = 0;
  const player = {
    pass: (g, s) => passIndex(g, s, 0),
    choose: (g, s) => {
      const ch = enumerate(g, s);
      if (ch.length < 2) return chooseMove(net, g, s, { eps: 0 });
      const ctx = makeCtx(g, s);
      const feats = ch.map((x) => extractFeatures(x.o.Q, handAfter(g, s, x), s, ctx));
      const lg = feats.map((f) => logit(net.predict(f)));
      const human = lg.map((v, i) => v + feats[i].reduce((a, b, j) => a + b * taste[j], 0));
      const pick = human.indexOf(Math.max(...human));
      const engine = lg.indexOf(Math.max(...lg));
      const styled = lg.map((v, i) => v + styleBonus({ ...learned, n: 1000 }, feats[i]));
      if (pick !== engine && moves >= 800) { deviations++; if (styled.indexOf(Math.max(...styled)) === pick) predicted++; }
      observeChoice(learned, lg, feats, pick);
      moves++;
      return ch[pick];
    },
  };
  for (let g = 0; g < 18 && moves < 1300; g++) playMatch([player, player, player, player]);
  assert.ok(deviations >= 40, `only ${deviations} informative moves`);
  // the engine alone predicts none of these by definition
  assert.ok(predicted / deviations > 0.5, `after ${moves} moves it predicted ${predicted}/${deviations} of this player's deviations`);
});

test('shared brain: learns from finished games, in two phases, never throws, and never loses the champion', async () => {
  const store = memoryStore();
  const brain = createBrainService(store, { ttl: 0 });
  const record = () => {
    const trace = []; const b = bot(0.05);
    const r = playMatch([b, b, b, b], { onMove: (g, s, c) => trace.push({ t: s % 2, x: packFeatures(extractFeatures(c.o.Q, handAfter(g, s, c), s, makeCtx(g, s))) }) });
    return { trace, winner: r.winner };
  };
  assert.equal(await brain.learn([], 0), null);                      // nothing to learn from
  let last;
  for (let g = 0; g < 9; g++) { const { trace, winner } = record(); last = await brain.learn(trace, winner); }
  assert.ok(last, 'learning should report back');
  const row = store.rows.get(BRAIN_KEY);
  assert.ok(row, 'the brain row is created lazily');
  assert.equal(row.state.phase, 'gate');                               // 8 learning games, then the challenger is tested
  assert.ok(row.state.challenger && row.state.champion);
  assert.deepEqual(row.state.champion, shippedNet.toJSON());          // the champion is untouched until it is beaten
  const { trace, winner } = record();
  await brain.learn(trace, winner);
  assert.ok(store.rows.get(BRAIN_KEY).state.gn >= 16);                // gate games accumulate
  assert.ok((await brain.net()).predict(new Array(FEATURE_DIM).fill(0.1)) > 0);
});

test('a stale or broken database never stops the bots', async () => {
  const broken = { get: async () => { throw new Error('db down'); }, create: async () => { throw new Error('db down'); }, update: async () => { throw new Error('db down'); } };
  const brain = createBrainService(broken, { ttl: 0 });
  assert.ok(await brain.net());
  const { trace, winner } = (() => { const t = []; const b = bot(0.05); const r = playMatch([b, b, b, b], { onMove: (g, s, c) => t.push({ t: s % 2, x: packFeatures(extractFeatures(c.o.Q, handAfter(g, s, c), s, makeCtx(g, s))) }) }); return { trace: t, winner: r.winner }; })();
  assert.equal(await brain.learn(trace, winner), null);
  assert.ok(newLearn().trace.length === 0);
});

test('what the bots learn is shared by every room, at once, and survives all rooms closing', async () => {
  const store = memoryStore();
  const roomA = createBrainService(store, { ttl: 0, sharedTtl: 0 });
  const roomB = createBrainService(store, { ttl: 0, sharedTtl: 0 });   // another room, another server instance

  // both rooms start from the same blank slate
  const a = await roomA.shared();
  const b = await roomB.shared();
  assert.equal(a.style.n, 0);

  // two rooms teach the bots at the same moment (each saw the same starting point)
  a.style.w[63] += 0.5; a.style.n += 10;
  b.style.w[63] += 0.25; b.style.w[65] += 1; b.style.n += 4;
  assert.equal(await roomA.commitShared(a), true);
  assert.equal(await roomB.commitShared(b, { climbed: true }), true);   // room B's humans also beat the bots

  // a brand-new room, created after everything else is closed, starts with all of it
  const fresh = await createBrainService(store, { ttl: 0, sharedTtl: 0 }).shared();
  assert.equal(fresh.style.n, 14);                                       // nobody's lesson was overwritten
  assert.ok(Math.abs(fresh.style.w[63] - 0.75) < 1e-9);
  assert.ok(Math.abs(fresh.style.w[65] - 1) < 1e-9);
  assert.equal(fresh.pressure, 1);                                       // and the harder Adaptive rung carries too
  assert.ok(store.rows.get(SHARED_KEY));
});

test('shared difficulty only climbs, and nothing is written when nothing was learned', async () => {
  const store = memoryStore();
  const svc = createBrainService(store, { ttl: 0, sharedTtl: 0 });
  assert.equal(await svc.commitShared(await svc.shared()), false);       // no lesson, no write
  assert.equal(store.rows.size, 0);
  for (let i = 0; i < 10; i++) await svc.commitShared(await svc.shared(), { climbed: true });
  assert.equal((await svc.shared()).pressure, LADDER.length - 1);        // capped at the top rung
  const s = await svc.shared();
  s.style.n += 5;
  await svc.commitShared(s);                                             // learning more never lowers it
  assert.equal((await svc.shared()).pressure, LADDER.length - 1);
});

test('personalities: Crazy hunts far more than Master, both play at Master strength, and rooms accept them', () => {
  assert.equal(epsFor(4), 0);
  assert.equal(epsFor(5), 0);
  const killsPerGame = (lv) => {
    let k = 0;
    for (let g = 0; g < 24; g++) {
      const ai = makeAI({ net, lv });
      const other = makeAI({ net, lv: 2 });
      const a = { pass: (gm, s) => ai.pass(gm, s), choose: (gm, s) => { const c = ai.choose(gm, s); if (c) k += kills(gm, s, c).length; return c; } };
      const b = { pass: (gm, s) => other.pass(gm, s), choose: (gm, s) => other.choose(gm, s) };
      playMatch(g % 2 ? [a, b, a, b] : [b, a, b, a]);
    }
    return k;
  };
  // The bots play with Math.random, so a fixed seed keeps this statistical comparison from flaking on an unlucky run.
  const realRandom = Math.random;
  let state = 0x9e3779b9;
  Math.random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let crazy, master;
  try { crazy = killsPerGame(4); master = killsPerGame(2); } finally { Math.random = realRandom; }
  assert.ok(crazy > master * 1.15, `Crazy made ${crazy} kills vs Master's ${master}`);
  for (const level of [4, 5]) {
    const seated = { ...createRoom('me'), seats: [{ guest: 'me', name: 'Me' }, ...[1, 2, 3].map((k) => ({ guest: null, name: `Bot ${k}` }))] };
    const room = applyAction(seated, 'me', { type: 'start', level }, 0);
    assert.equal(room.game.lv, level);
  }
});
