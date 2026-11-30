'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createRng } = require('../helpers/rng');

describe('seeded rng (monkey tests replay from their seed)', () => {
  test('the same seed gives the same sequence, another seed another one', () => {
    const take = (seed) => { const r = createRng(seed); return Array.from({ length: 20 }, () => r.int(1000)); };
    assert.deepEqual(take(7), take(7));
    assert.notDeepEqual(take(7), take(8));
  });

  test('int, range, pick and chance stay inside their bounds', () => {
    const r = createRng(1);
    for (let i = 0; i < 2000; i++) {
      const n = r.int(5);
      assert.ok(n >= 0 && n < 5 && Number.isInteger(n));
      const m = r.range(3, 6);
      assert.ok(m >= 3 && m <= 6);
      assert.ok(['a', 'b', 'c'].includes(r.pick(['a', 'b', 'c'])));
    }
    assert.equal(createRng(1).chance(0), false);
    assert.equal(createRng(1).chance(1), true);
  });

  test('weighted picks follow the weights', () => {
    const r = createRng(42);
    const hits = { Down: 0, Enter: 0, Back: 0 };
    for (let i = 0; i < 6000; i++) hits[r.weighted([['Down', 6], ['Enter', 3], ['Back', 1]])]++;
    assert.ok(hits.Down > hits.Enter && hits.Enter > hits.Back, JSON.stringify(hits));
    assert.ok(hits.Down > 3200 && hits.Down < 4000, JSON.stringify(hits));
    assert.equal(createRng(1).weighted([['only', 0.0001]]), 'only');
  });
});
