import NET from './bot-model.json' with { type: 'json' };
import { ADAPTIVE, epsFor, LEVEL_COUNT, makeAI } from './ai/brain.js';
import { ValueNet } from './ai/net.js';
import { passIndex } from './ai/policy.js';

/** The brain that ships with the app. Rooms use the shared, continually-trained copy from the database when there is one. */
export const shippedNet = ValueNet.fromJSON(NET);

/** Random-slip rate per level: Normal, Hard, Master, Adaptive (null: it follows the shared rung), Crazy, Tactical (both Master strength). */
export const LV = [0.06, 0.015, 0, null, 0, 0];
export { ADAPTIVE, LEVEL_COUNT, epsFor };

export const aiChoose = (s, m, { net = shippedNet, pressure = 0, style = null } = {}) => makeAI({ net, lv: s.lv ?? 1, pressure, style }).choose(s, m);
export const passIdx = (s, seat, eps) => passIndex(s, seat, eps || 0);
