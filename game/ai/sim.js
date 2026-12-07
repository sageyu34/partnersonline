import { deal } from '../../public/game/rules.js';
import { dropHand, makeMove, newGame, settle } from '../room.js';

/**
 * Plays one complete game between four AIs on the real room rules (the same code the server runs).
 * `ais[seat]` = { pass(game, seat), choose(game, seat) }. `onMove(gameBeforeMove, seat, choice)` lets a trainer record positions.
 * Returns { winner: 0 | 1 | null, moves } where 0 = seats 0&2 and 1 = seats 1&3.
 */
export function playMatch(ais, { onMove, onEnd, maxSteps = 3000 } = {}) {
  const game = newGame();
  const room = { owner: 'sim', seats: [0, 1, 2, 3].map((k) => ({ guest: null, name: `Bot ${k}` })), swaps: [null, null, null, null], game, botAt: null };
  const mixed = {
    pass: (g, seat) => ais[seat].pass(g, seat),
    choose: (g, seat) => ais[seat].choose(g, seat),
  };
  deal(game);
  game.log = 'Game started';
  settle(room, 0, mixed);
  let moves = 0;
  for (let step = 0; step < maxSteps && game.phase !== 'over'; step++) {
    if (game.phase !== 'play') { settle(room, 0, mixed); continue; } // a drop can trigger a new deal
    const seat = game.turn;
    const choice = mixed.choose(game, seat);
    if (!choice) dropHand(game, seat);
    else {
      onMove?.(game, seat, choice);
      makeMove(game, seat, choice.i, choice.o, true);
      moves++;
    }
    settle(room, 0, mixed);
  }
  const result = { winner: game.phase === 'over' ? game.win : null, moves, game };
  onEnd?.(result);
  return result;
}
