export const N = 60,
  Q = 15,
  COL = ['#f9c20f', '#8cc63f', '#00a8e8', '#ee4b2b'],
  NM = ['Yellow', 'Green', 'Blue', 'Red'];
export const LB = { E: 'START', E8: 'START/8', E13: 'START/13', B: '−4', F: '1/14', S: 'SPLIT 7', X: 'SWAP' },
  lb = (c) => LB[c] || c;
export const rg = (k, p) => (Q * k + p) % N;
const HOME_END = N + 3;
const trackOffset = (seat, square) => (square - Q * seat + N) % N;
const clone = (o) => JSON.parse(JSON.stringify(o));
const shuf = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
// The player to the dealer's left opens each deal, and the opener moves on one seat with every new deal.
export const starter = (deals) => deals % 4;
export const TYPES = '2 3 5 6 9 10 12 E E8 E13 B F S X'.split(' ');
export function deal(s) {
  s.deals++;
  if (!s.dk || s.dk.length < 16) {
    const first = !s.dk || (!s.dk.length && !(s.ds && s.ds.length));
    let d = (s.dk || []).concat(s.ds || []);
    if (d.length < 16) {
      d = [];
      for (let r = 0; r < 4; r++) TYPES.forEach((c) => d.push(c));
    }
    s.dk = shuf(d);
    s.ds = [];
    s.pl = [];
    if (!first) s.log = 'Deck reshuffled';
  }
  s.hands = [0, 1, 2, 3].map(() => s.dk.splice(0, 4));
  s.phase = 'swap';
  s.split = null;
}
export function push(s, k, c) {
  s.pl = s.pl || [];
  s.pl.push({ c, k, id: (s.pid = (s.pid || 0) + 1) });
  s.pl = s.pl.slice(-8);
  s.ds = s.ds || [];
  s.ds.push(c);
}
function occ(P, x) {
  const o = [];
  P.forEach((a, k) =>
    a.forEach((p, i) => {
      if (p >= 0 && p < N && rg(k, p) == x) o.push([k, i]);
    }),
  );
  return o;
}
function land(P, k, i, t) {
  P = clone(P);
  if (t < N) {
    const x = rg(k, t);
    for (let j = 0; j < 4; j++) if (j != k && P[j].includes(0) && x == Q * j) return null;
    const o = occ(P, x).filter(([a, b]) => !(a == k && b == i));
    if (o.length && o[0][0] != k) {
      // Two or more marbles together are a barricade, just like a marble on its start square: nothing can land on it,
      // pass it, swap it or capture it. Only a lone marble is sent home.
      if (o.length > 1) return null;
      o.forEach(([a, b]) => (P[a][b] = -1));
    }
  }
  P[k][i] = t;
  return P;
}
function travel(pawns, seat, marble, distance) {
  const start = pawns[seat][marble];
  const end = start + distance;
  // A marble that has gone round to its base can never cross it again going forward: a move that would
  // overshoot the home lane is simply illegal (only a −4 or a swap can put a marble back behind its base).
  if (start < 0 || !Number.isInteger(distance) || !distance || end > HOME_END) return null;

  const path = [];
  const steps = Math.abs(distance);
  for (let step = 1; step <= steps; step++) {
    const raw = start + step * Math.sign(distance);
    const position = raw < 0 ? (raw + N) % N : raw;
    if (position >= N) {
      if (pawns[seat].includes(position)) return null;
    } else if (step < steps) {
      const square = rg(seat, position);
      // A −4 may go back past its own base, but not while one of the player's own marbles is sitting on that base square.
      if (distance < 0 && position === 0 && occ(pawns, square).some(([owner]) => owner === seat)) return null;
      if (occ(pawns, square).length >= 2) return null;
      if (pawns.some((row, otherSeat) => otherSeat !== seat && square === Q * otherSeat && row.includes(0))) return null;
    }
    path.push(position);
  }

  const result = land(pawns, seat, marble, path.at(-1));
  return result && { pawns: result, path };
}
function feas(P, m, r, used) {
  if (r == 0) return true;
  const mv = P[m].every((p) => p >= N) ? [m, (m + 2) % 4] : [m];
  for (const k of mv)
    for (let i = 0; i < 4; i++) {
      if (used.includes(k * 4 + i)) continue;
      const p = P[k][i];
      if (p < 0) continue;
      for (let n = 1; n <= r; n++) {
        const move = travel(P, k, i, n);
        if (move && feas(move.pawns, m, r - n, used.concat(k * 4 + i))) return true;
      }
    }
  return false;
}
export function opts(s, m, c) {
  const P = s.pawns,
    O = [],
    mv = P[m].every((p) => p >= N) ? [m, (m + 2) % 4] : [m],
    sp = s.split;
  if (c == 'X') {
    const swappable = [];
    P.forEach((row, seat) =>
      row.forEach((position, marble) => {
        const square = rg(seat, position);
        if (position > 0 && position < N && occ(P, square).length === 1) swappable.push({ seat, marble, square });
      }),
    );
    swappable.forEach((first, index) =>
      swappable.slice(index + 1).forEach(second => {
        if (first.seat === second.seat) return;
        const swapped = clone(P);
        swapped[first.seat][first.marble] = trackOffset(first.seat, second.square);
        swapped[second.seat][second.marble] = trackOffset(second.seat, first.square);
        O.push({
          Q: swapped,
          h: [first.seat * 4 + first.marble, second.seat * 4 + second.marble],
          lab: `${NM[first.seat][0]}${first.marble + 1} ⇄ ${NM[second.seat][0]}${second.marble + 1}`,
        });
      }),
    );
    return O;
  }
  mv.forEach((k) =>
    P[k].forEach((p, i) => {
      const add = (label, result, distance) => {
        if (!result?.pawns) return;
        O.push({ k, i, Q: result.pawns, path: result.path, n: distance, h: [k * 4 + i], lab: `${NM[k][0]}${i + 1} ${label}` });
      };
      const forward = distance => add(`+${distance}`, travel(P, k, i, distance), distance);
      const enter = () => p === -1 && add('enters', { pawns: land(P, k, i, 0), path: [0] });
      if (c == 'S') {
        const rem = sp ? sp.r : 7,
          used = sp ? sp.u : [];
        if (!used.includes(k * 4 + i))
          for (let n = 1; n <= rem; n++) {
            const move = travel(P, k, i, n);
            if (move && feas(move.pawns, m, rem - n, used.concat(k * 4 + i))) add(`+${n}`, move, n);
          }
      } else if (c == 'E') enter();
      else if (c == 'B') {
        add('−4', travel(P, k, i, -4), -4);
      } else {
        if (c[0] == 'E') enter();
        const n = c == 'E8' ? 8 : c == 'E13' ? 13 : c == 'F' ? 1 : +c;
        forward(n);
        if (c == 'F') forward(14);
      }
    }),
  );
  return O;
}
export function nxt(s) {
  const w = [0, 1].find((k) => [k, k + 2].every((x) => s.pawns[x].every((p) => p >= N)));
  if (w != null) {
    s.win = w;
    s.phase = 'over';
    return;
  }
  for (let j = 1; j <= 4; j++) {
    const k = (s.turn + j) % 4;
    if (s.hands[k].length) {
      s.turn = k;
      return;
    }
  }
  deal(s);
}
/**
 * The move a tapped card should play by itself, or -1 when the player has to choose.
 * A card with one legal move plays it. Cards that can only bring a marble out of home (♥, or 8/13 with nothing on
 * the track able to move that far) bring one out, because every marble at home is the same.
 */
export function autoMove(card, moves) {
  if (!moves.length) return -1;
  if (moves.every(move => move.lab.endsWith(' enters'))) return 0;
  return moves.length === 1 ? 0 : -1;
}
export const eligible = (card, moves) => autoMove(card, moves) >= 0;
