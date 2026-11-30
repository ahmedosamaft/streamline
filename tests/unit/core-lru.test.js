'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const LRU = require('../../js/core/lru.js');

test('evicts the least recently used entry beyond max', () => {
  const c = new LRU(3);
  c.set('a', 1).set('b', 2).set('c', 3);
  c.set('d', 4);
  assert.deepEqual([...c.keys()], ['b', 'c', 'd']);
  assert.equal(c.has('a'), false);
  assert.equal(c.size, 3);
});

test('get refreshes recency, peek does not', () => {
  const c = new LRU(3);
  c.set('a', 1).set('b', 2).set('c', 3);
  assert.equal(c.get('a'), 1);
  c.set('d', 4); // evicts b (a was refreshed)
  assert.deepEqual([...c.keys()], ['c', 'a', 'd']);
  assert.equal(c.peek('c'), 3);
  c.set('e', 5); // peek did not refresh c, so c goes
  assert.deepEqual([...c.keys()], ['a', 'd', 'e']);
});

test('set on an existing key replaces the value and refreshes it', () => {
  const c = new LRU(2);
  c.set('a', 1).set('b', 2);
  c.set('a', 10);
  c.set('c', 3);
  assert.deepEqual([...c.keys()], ['a', 'c']);
  assert.equal(c.get('a'), 10);
  assert.equal(c.size, 2);
});

test('missing keys and undefined values', () => {
  const c = new LRU(2);
  assert.equal(c.get('x'), undefined);
  assert.equal(c.peek('x'), undefined);
  assert.equal(c.delete('x'), false);
  c.set('u', undefined);
  assert.equal(c.has('u'), true);
});

test('onEvict receives capacity evictions only', () => {
  const evicted = [];
  const c = new LRU({ max: 2, onEvict: (k, v) => evicted.push([k, v]) });
  c.set('a', 1).set('b', 2).set('c', 3).set('d', 4);
  assert.deepEqual(evicted, [['a', 1], ['b', 2]]);
  c.delete('c');
  c.clear();
  assert.equal(evicted.length, 2);
  assert.equal(c.size, 0);
});

test('a throwing onEvict hook cannot break the cache', () => {
  const c = new LRU({ max: 1, onEvict: () => { throw new Error('boom'); } });
  c.set('a', 1);
  assert.doesNotThrow(() => c.set('b', 2));
  assert.deepEqual([...c.keys()], ['b']);
});

test('maxCost bounds the total weight and keeps the newest entry', () => {
  const c = new LRU({ maxCost: 10, cost: v => v.length });
  c.set('a', 'xxxx').set('b', 'yyyy');
  assert.equal(c.totalCost, 8);
  c.set('c', 'zzzz'); // 12 > 10 -> evict a
  assert.deepEqual([...c.keys()], ['b', 'c']);
  c.set('huge', '0123456789abcdef'); // alone exceeds the limit: everything else goes, it stays
  assert.deepEqual([...c.keys()], ['huge']);
  assert.equal(c.totalCost, 16);
  c.delete('huge');
  assert.equal(c.totalCost, 0);
});

test('canEvict pins entries; they leave once unpinned and touched', () => {
  const pinned = new Set(['a']);
  const c = new LRU({ max: 2, canEvict: k => !pinned.has(k) });
  c.set('a', 1).set('b', 2).set('c', 3);
  assert.deepEqual([...c.keys()], ['a', 'c']); // b went, a stayed although it is the oldest
  pinned.clear();
  c.set('d', 4);
  assert.deepEqual([...c.keys()], ['c', 'd']);
});

test('everything pinned: the cache may exceed its bound until something can go', () => {
  const c = new LRU({ max: 1, canEvict: () => false });
  c.set('a', 1).set('b', 2).set('c', 3);
  assert.equal(c.size, 3);
});

test('touch refreshes and re-trims', () => {
  const c = new LRU(2);
  c.set('a', 1).set('b', 2);
  assert.equal(c.touch('a'), true);
  c.set('c', 3);
  assert.deepEqual([...c.keys()], ['a', 'c']);
  assert.equal(c.touch('nope'), false);
});

test('trimTo evicts the oldest entries first, reports the count and keeps the cost in step', () => {
  const evicted = [];
  const c = new LRU({ cost: v => v, onEvict: k => evicted.push(k) });
  for (const [k, v] of [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]]) c.set(k, v);
  c.get('a'); // a is now the newest
  assert.equal(c.trimTo(3), 2);
  assert.deepEqual([...c.keys()], ['d', 'e', 'a']);
  assert.deepEqual(evicted, ['b', 'c'], 'onEvict hears about each one, oldest first');
  assert.equal(c.totalCost, 10, 'the cost of the evicted entries is gone');
  assert.equal(c.trimTo(10), 0, 'nothing to do when already small enough');
  assert.equal(c.trimTo(0), 3);
  assert.equal(c.size, 0);
  assert.equal(c.totalCost, 0);
  assert.equal(c.trimTo(-4), 0);
  assert.equal(c.trimTo(NaN), 0);
});

test('trimTo skips pinned entries and survives a throwing hook', () => {
  const pinned = new Set(['b', 'd']);
  const evicted = [];
  const c = new LRU({ canEvict: k => !pinned.has(k), onEvict: k => { evicted.push(k); throw new Error('hook'); } });
  for (const k of ['a', 'b', 'c', 'd', 'e']) c.set(k, 1);
  assert.equal(c.trimTo(1), 3, 'a, c and e go; the pinned entries stay although that leaves more than asked for');
  assert.deepEqual([...c.keys()], ['b', 'd']);
  assert.deepEqual(evicted, ['a', 'c', 'e']);
  pinned.clear();
  assert.equal(c.trimTo(0), 2, 'once unpinned they can go');
});

test('values() and entries() iterate from oldest to newest', () => {
  const c = new LRU(5);
  c.set('a', 1).set('b', 2).set('c', 3);
  c.get('a');
  assert.deepEqual([...c.values()], [2, 3, 1]);
  assert.deepEqual([...c.entries()], [['b', 2], ['c', 3], ['a', 1]]);
});

test('bad bounds fall back to a sane minimum', () => {
  assert.equal(new LRU(0).max, 1);
  assert.equal(new LRU(-5).max, 1);
  assert.equal(new LRU({ max: NaN }).max, 1);
  assert.equal(new LRU().max, Infinity);
  const unbounded = new LRU();
  for (let i = 0; i < 1000; i++) unbounded.set(i, i);
  assert.equal(unbounded.size, 1000);
});

test('behaves under a long random workload (bounded size, newest always present)', () => {
  const rng = require('./core-fixtures.js').rng(5);
  const c = new LRU(40);
  for (let i = 0; i < 20000; i++) {
    const k = Math.floor(rng() * 200);
    if (rng() < 0.7) c.set(k, i); else c.get(k);
    assert.ok(c.size <= 40);
  }
  c.set('last', 1);
  assert.equal(c.has('last'), true);
});
