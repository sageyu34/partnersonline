import { N } from './rules.js';

const cues = {
  tap: [['triangle', 470, 340, 65, .24]],
  card: [['noise', 2100, 1150, 80, .29], ['triangle', 420, 235, 58, .17]],
  join: [['sine', 392, 392, 170, .32], ['triangle', 587, 587, 220, .26, 76]],
  seat: [['triangle', 330, 520, 105, .32], ['sine', 660, 660, 140, .21, 60]],
  deal: [0, 55, 112, 171].map(offset => ['noise', 2900, 900, 110, .3, offset]),
  offer: [['noise', 2500, 1350, 90, .2], ['triangle', 392, 523, 155, .3, 34]],
  exchange: [['triangle', 440, 330, 125, .27], ['triangle', 587, 784, 165, .24, 65]],
  roll: [['triangle', 660, 340, 42, .17], ['noise', 1300, 700, 36, .1]],
  land: [['sine', 285, 104, 105, .35], ['triangle', 840, 480, 55, .16]],
  enter: [['triangle', 330, 523, 135, .32], ['sine', 784, 784, 160, .23, 75]],
  home: [['sine', 523, 523, 230, .3], ['triangle', 659, 659, 165, .24, 45], ['sine', 784, 784, 230, .29, 92]],
  exit: [['triangle', 523, 262, 190, .3], ['sine', 294, 147, 200, .27, 63]],
  // Whoop: one marble swoops up, its partner swoops down, with a rush of air between them.
  swap: [['sine', 240, 940, 230, .3], ['triangle', 940, 300, 260, .24, 150], ['noise', 3400, 700, 340, .2, 20], ['sine', 480, 1250, 180, .15, 240]],
  // Sent home: a falling zip as the marble is flung back, a heavy thud and crack, then a sinking "wah".
  capture: [
    ['sawtooth', 780, 140, 300, .21], ['square', 520, 90, 280, .1, 40], ['noise', 2600, 500, 170, .3, 20],
    ['sine', 170, 42, 240, .55, 270], ['noise', 1800, 380, 120, .28, 268], ['triangle', 330, 165, 270, .24, 430],
  ],
  split: [['triangle', 516, 516, 105, .2], ['triangle', 687, 687, 138, .22, 87]],
  pass: [['noise', 1400, 700, 170, .23], ['triangle', 330, 190, 185, .24]],
  turn: [['sine', 587, 587, 150, .25], ['triangle', 880, 880, 210, .25, 90]],
  reset: [['triangle', 454, 240, 202, .29], ['sine', 330, 160, 190, .22, 86]],
  error: [['triangle', 210, 160, 150, .29], ['sine', 162, 120, 170, .22, 76]],
  win: [[523, 0], [659, 115], [784, 230], [1047, 370], [784, 370]].map(([pitch, offset]) => ['triangle', pitch, pitch, 320, .26, offset]),
  loss: [[392, 0], [330, 140], [262, 275]].map(([pitch, offset]) => ['sine', pitch, pitch, 260, .28, offset]),
};

export function createSound() {
  let context;
  let output;
  let noise;
  let resuming;
  let enabled = true;
  const active = new Set();

  function unlock() {
    if (!enabled) return;
    const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Audio) return;
    try {
      if (!context) {
        context = new Audio();
        output = context.createGain();
        output.gain.value = .30;
        output.connect(context.destination);
      }
      if (context.state !== 'running' && !resuming) {
        resuming = context.resume().catch(() => {}).finally(() => { resuming = null; });
      }
    } catch {
      context = null;
    }
  }

  function voice([wave, from, to, length, volume, offset = 0], start) {
    const time = start + offset / 1000;
    const end = time + length / 1000;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(.0001, time);
    envelope.gain.linearRampToValueAtTime(volume, time + .008);
    envelope.gain.exponentialRampToValueAtTime(.0001, end);
    envelope.connect(output);

    let source;
    let filter;
    let frequency;
    if (wave === 'noise') {
      if (!noise) {
        noise = context.createBuffer(1, Math.ceil(context.sampleRate * .45), context.sampleRate);
        const samples = noise.getChannelData(0);
        for (let index = 0; index < samples.length; index++) samples[index] = 2 * Math.random() - 1;
      }
      source = context.createBufferSource();
      source.buffer = noise;
      filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      frequency = filter.frequency;
      source.connect(filter).connect(envelope);
    } else {
      source = context.createOscillator();
      source.type = wave;
      frequency = source.frequency;
      source.connect(envelope);
    }
    frequency.setValueAtTime(from, time);
    frequency.exponentialRampToValueAtTime(to, end);
    active.add(source);
    source.onended = () => {
      active.delete(source);
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
    };
    source.start(time);
    source.stop(end + .012);
  }

  return {
    unlock,
    enabled: () => enabled,
    setEnabled(value) {
      enabled = value;
      if (enabled) unlock();
      else for (const source of active) source.stop();
    },
    play(cue, delay = 0) {
      if (!enabled || !context || !cues[cue] || globalThis.document?.hidden) return;
      const playNow = () => {
        if (!enabled || context?.state !== 'running' || globalThis.document?.hidden) return;
        const start = context.currentTime + (delay + 12) / 1000;
        cues[cue].forEach(tone => voice(tone, start));
      };
      if (context.state === 'running') playNow();
      else if (resuming) {
        const pressedAt = Date.now();
        resuming.then(() => { if (Date.now() - pressedAt < 300) playNow(); });
      }
    },
  };
}

export function snapshotSounds(previous, next, { arrival = 0, step = 0 } = {}) {
  if (!previous || previous.version + 1 !== next.version) return [];
  const { game, seat } = next;
  const before = previous.game;
  const timeline = [];
  const add = (cue, delay = 0) => timeline.push({ cue, delay });

  if (game.phase === 'lobby') {
    if (before.phase !== 'lobby') add('reset');
    else if (next.seats.some((entry, index) => entry?.name !== previous.seats[index]?.name || entry?.bot !== previous.seats[index]?.bot)) add('seat');
    return timeline;
  }
  if (game.motion?.type === 'swap') {
    add('swap');
    add('land', arrival);
  } else if (game.motion?.type === 'move') {
    const id = game.lm[0];
    const activeSeat = Math.floor(id / 4);
    const marble = id % 4;
    const origin = before.pawns[activeSeat][marble];
    const target = game.pawns[activeSeat][marble];
    const captured = game.pawns.some((row, index) => row.some((position, piece) => position < 0 && before.pawns[index][piece] >= 0));
    if (game.split && !before.split) add('split');
    for (let hop = 1; step && hop < game.motion.path.length; hop++) add('roll', hop * step);
    if (captured || target < 0) add('capture', arrival);
    else if (target >= N && origin < N) add('home', arrival);
    else if (origin >= N && target < N) add('exit', arrival);
    else add(origin < 0 ? 'enter' : 'land', arrival);
  } else if (game.motion?.type === 'pass') add('pass');

  if (game.phase === 'over' && before.phase !== 'over') {
    add(seat >= 0 && seat % 2 !== game.win ? 'loss' : 'win', arrival + 170);
  } else if (game.deals > before.deals) add('deal', arrival ? arrival + 140 : 0);
  else if (before.phase === 'swap' && game.phase === 'play') add('exchange');
  else if (game.phase === 'swap' && next.ready.some((ready, index) => ready && !previous.ready[index])) add('offer');

  if (game.phase === 'play' && game.turn === seat && (before.phase !== 'play' || before.turn !== seat)) {
    add('turn', arrival + (before.phase === 'swap' ? 230 : 140));
  }
  return timeline;
}

/** Marbles that went from the board back to their base between two snapshots (captured, or bounced off a stack). */
export function sentHome(previous, next) {
  if (!previous) return [];
  const sent = [];
  next.game.pawns.forEach((row, seat) => row.forEach((position, marble) => {
    if (position < 0 && previous.game.pawns[seat][marble] >= 0) sent.push(seat * 4 + marble);
  }));
  return sent;
}
