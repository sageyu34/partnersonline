import { TYPES } from './rules.js';

export const IMG = {
  board: '/assets/board.jpg',
  back: '/assets/back.webp',
  icon: '/assets/icon.webp',
  cards: Object.fromEntries(TYPES.map(card => [card, `/assets/cards/${card}.webp`])),
};
