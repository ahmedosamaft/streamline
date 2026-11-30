'use strict';
/* Seeded random numbers for reproducible fuzzing: the same seed gives the same sequence, so a failing monkey run can be replayed. */

const { mulberry32 } = require('../mock/catalog');

function createRng(seed = 1) {
  const next = mulberry32(Number(seed) >>> 0 || 1);
  const rng = {
    seed,
    next,
    /** Integer in [0, n). */
    int: (n) => Math.floor(next() * n),
    range: (min, max) => min + Math.floor(next() * (max - min + 1)),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    /** pickWeighted([['Down', 5], ['Enter', 1]]) */
    weighted(entries) {
      const total = entries.reduce((n, [, w]) => n + w, 0);
      let x = next() * total;
      for (const [value, w] of entries) {
        x -= w;
        if (x < 0) return value;
      }
      return entries[entries.length - 1][0];
    }
  };
  return rng;
}

module.exports = { createRng };
