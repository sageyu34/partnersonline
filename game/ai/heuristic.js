import { BASE_DIM } from './features.js';

/** The hand-written evaluation the net learns corrections on top of (only looks at the first 51 features). */
const W = new Array(BASE_DIM).fill(0);
[1, -1, 1, -1].forEach((sd, s) => {
  for (let j = 0; j < 4; j++) W[s * 4 + j] = 6 * sd;
  W[16 + s] = -1.5 * sd;
  W[20 + s] = 3 * sd;
});
W[28] = -3; W[29] = -2; W[30] = 2.5; W[31] = 1.5; W[32] = 1; W[33] = -1; W[34] = 0.8; W[35] = -0.8;
W[43] = W[44] = W[45] = 0.4;
W[48] = 0.2;

export const heuristicScore = (f) => {
  let z = 0;
  for (let i = 0; i < BASE_DIM; i++) z += W[i] * f[i];
  return z + f[16] * 1.2 * (f[43] + f[44] + f[45]);
};
