import { COL, N, NM, rg } from './rules.js';
import { IMG } from './assets.js';

const $ = (id) => document.getElementById(id);

export function createBoard() {
  let me = -1,
    previous = [],
    rotKey = -1,
    AU = 0;
  const RC = [502.5, 498.5],
    RR = 345,
    GL0 = [
      [324.5, 320.5],
      [350.5, 345.5],
      [371.5, 367.5],
      [390.5, 386.5],
    ],
    HS0 = [
      [158.5, 156],
      [194, 156],
      [158.5, 189],
      [194, 189],
    ],
    HC = [176.5, 172];
  const tr = (k, p) =>
    [
      [p[0], p[1]],
      [1005 - p[0], p[1]],
      [1005 - p[0], 997 - p[1]],
      [p[0], 997 - p[1]],
    ][k];
  const VIEW = () => (me >= 0 ? me : 3),
    ROT = () => ((VIEW() + 1) % 4) * 90;
  function R2(x, y) {
    const a = (ROT() * Math.PI) / 180,
      dx = x - 500,
      dy = y - 500;
    return [500 + dx * Math.cos(a) + dy * Math.sin(a), 500 - dx * Math.sin(a) + dy * Math.cos(a)];
  }
  function xy(k, i, p) {
    let b;
    if (p < 0) b = tr(k, HS0[i]);
    else if (p >= N) b = tr(k, GL0[p - N]);
    else {
      const r = ((-45 + 6 * rg(k, p)) * Math.PI) / 180;
      b = [RC[0] + RR * Math.sin(r), RC[1] - RR * Math.cos(r)];
    }
    return R2(b[0], b[1]);
  }
  const CORN = () => {
    const L = ['TL', 'BL', 'BR', 'TR'],
      bi = [0, 3, 2, 1],
      st = (VIEW() + 1) % 4;
    return [0, 1, 2, 3].map((s) => L[(bi[s] + st) % 4]);
  };
  /* ---------- board ---------- */
  const mixc = (c, w, a) => {
    const n = parseInt(c.slice(1), 16),
      m = w ? 255 : 0,
      f = (v) => Math.round(v + (m - v) * a);
    return 'rgb(' + f(n >> 16) + ',' + f((n >> 8) & 255) + ',' + f(n & 255) + ')';
  };
  function buildBoard() {
    let h =
      `<svg viewBox="0 0 1000 1000"><defs>` +
      COL.map(
        (c, k) =>
          `<radialGradient id="g${k}" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="${mixc(c, 1, 0.6)}"/><stop offset=".5" stop-color="${c}"/><stop offset="1" stop-color="${mixc(c, 0, 0.5)}"/></radialGradient>`,
      ).join('') +
      `</defs><image href="${IMG.board}" width="1000" height="1000" transform="rotate(${-ROT()} 500 500)"/>`;
    for (let k = 0; k < 4; k++) {
      const [x, y] = R2(...tr(k, HC));
      h += `<circle id="hb${k}" class="hb" cx="${x}" cy="${y}" r="60" fill="none"/>`;
    }
    for (let id = 0; id < 16; id++) {
      const k = id >> 2,
        c = COL[k],
        dk = mixc(c, 0, 0.55);
      h += `<g class="mb" id="mb${id}" data-pawn="${id}" role="button" aria-label="${NM[k]} marble ${(id & 3) + 1}" tabindex="-1" style="transform:translate(0px,0px)"><circle r="26" fill="transparent"/><circle class="hl" r="22" fill="none" stroke="#fff" stroke-width="5"/><circle class="tr" r="22" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="7 5"/><ellipse cx="3" cy="5" rx="15" ry="13" fill="#0008"/><circle r="15" fill="url(#g${k})" stroke="${dk}" stroke-width="1.3"/><ellipse cx="-5" cy="-6" rx="5.5" ry="3" fill="#fff" opacity=".85" transform="rotate(-35 -5 -6)"/><text class="kbn" y="7" text-anchor="middle" font-size="21" font-weight="800" fill="#fff" stroke="#000" stroke-width="4" paint-order="stroke" pointer-events="none">${(id & 3) + 1}</text></g>`;
    }
    $('bw').innerHTML = h + '</svg><div id="pile"></div>';
    previous = [];
    rotKey = ROT();
    $('pile').dataset.i = '';
  }
  const transform = ([left, top], scale = 1) => `translate(${left}px,${top}px) scale(${scale})`;

  function walkFrames(points) {
    const hops = points.length - 1;
    return points.flatMap((point, index) => {
      if (!index) return [{ transform: transform(point), offset: 0 }];
      const origin = points[index - 1];
      const middle = [(origin[0] + point[0]) / 2, (origin[1] + point[1]) / 2 - 10];
      return [
        { transform: transform(middle, 1.16), offset: (index - 0.5) / hops },
        { transform: transform(point), offset: index / hops },
      ];
    });
  }

  function swapFrames(origin, target) {
    const dx = target[0] - origin[0];
    const dy = target[1] - origin[1];
    const bend = 66 / Math.max(Math.hypot(dx, dy), 80);
    const middle = [(origin[0] + target[0]) / 2 - dy * bend, (origin[1] + target[1]) / 2 + dx * bend];
    return [
      { transform: transform(origin) },
      { transform: transform(middle, 1.18) },
      { transform: transform(target) },
    ];
  }

  function place(state, sequential) {
    const counts = new Map();
    const locations = state.pawns.flatMap((row, seat) => row.map((position, marble) => {
      let [left, top] = xy(seat, marble, position);
      if (position >= 0 && position < N) {
        const square = rg(seat, position);
        const offset = counts.get(square) ?? 0;
        counts.set(square, offset + 1);
        left += offset * 11;
        top -= offset * 4;
      }
      return { position, point: [left, top], seat, marble };
    }));
    const motion = sequential && previous.length && !matchMedia('(prefers-reduced-motion: reduce)').matches
      ? state.motion : null;
    const path = motion?.path ?? [];
    const swept = motion?.type === 'swap';
    const bounced = path.length > 0 && locations[state.lm[0]].position < 0;
    const step = path.length ? Math.min(140, 1700 / (path.length + Number(bounced))) : 0;
    const arrival = swept ? 420 : path.length * step;
    if (!sequential) AU = 0;
    for (let id = 0; id < 16; id++) {
      const { position, point, seat, marble } = locations[id];
      const prior = previous[id];
      const element = $('mb' + id);
      const active = motion && state.lm.includes(id);
      if (sequential && prior && !active && prior.point.every((value, index) => value === point[index])) continue;
      element.getAnimations?.().forEach(animation => animation.cancel());
      element.style.transform = transform(point);
      if (!motion || !prior || !element.animate) continue;

      let frames;
      let duration = arrival;
      let delay = 0;
      if (active && swept) frames = swapFrames(prior.point, point);
      else if (active && path.length) {
        const points = path.map(passed => xy(seat, marble, passed));
        if (bounced) points.push(point);
        else points[points.length - 1] = point;
        frames = walkFrames([prior.point, ...points]);
        duration = points.length * step;
      } else if (prior.position >= 0 && position < 0) {
        frames = [{ transform: transform(prior.point) }, { transform: transform(point) }];
        duration = 240;
        delay = arrival;
      }
      if (frames) {
        element.animate(frames, { duration, delay, fill: 'backwards', easing: frames.length > 3 ? 'linear' : 'ease-in-out' });
        AU = Math.max(AU, Date.now() + duration + delay);
      }
    }
    previous = locations;
    for (let seat = 0; seat < 4; seat++) $('hb' + seat).classList.toggle('tn', state.phase === 'play' && state.turn === seat);
    return { arrival, step };
  }
  function pile(s) {
    const box = $('pile'),
      L = (s.pl || []).slice(-4),
      ids = L.map((x) => x.id),
      first = !box.dataset.i;
    box.dataset.i = 1;
    const CR = CORN();
    [...box.children].forEach((e) => {
      if (!ids.includes(+e.dataset.i)) e.remove();
    });
    L.forEach((x, j) => {
      let e = box.querySelector(`[data-i="${x.id}"]`);
      if (!e) {
        e = document.createElement('div');
        e.className = 'pc';
        e.dataset.i = x.id;
        const c = CR[x.k];
        e.style.setProperty('--r', ((x.id * 37) % 36) - 18 + 'deg');
        e.style.setProperty('--fx', (c[1] == 'L' ? -170 : 170) + 'px');
        e.style.setProperty('--fy', (c[0] == 'T' ? -190 : 190) + 'px');
        e.style.setProperty('--b', COL[x.k]);
        if (first) e.style.animation = 'none';
        e.innerHTML = `<img src="${IMG.cards[x.c]}">`;
        box.appendChild(e);
      }
      e.style.zIndex = j;
    });
  }
  return {
    render(state, seat, sequential) {
      me = seat;
      if (rotKey !== ROT() || !$('mb0')) buildBoard();
      const timing = place(state, sequential);
      pile(state);
      return timing;
    },
    corners: CORN,
    animationUntil: () => AU,
  };
}
