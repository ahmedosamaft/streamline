'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ListChunks = require('../../js/list-chunks.js');

const part = i => `<i data-n="${i}"></i>`;
const parts = n => Array.from({ length: n }, (_, i) => part(i));
const countIn = html => html.split('<i ').length - 1;

/** A list container that records every insertion; `onInsert` models the cost of the parse. */
function fakeHost(onInsert) {
  const h = { chunks: [], isConnected: true, offsetHeight: 0, insertAdjacentHTML(where, html) { assert.equal(where, 'beforeend'); h.chunks.push(html); if (onInsert) onInsert(html); } };
  return h;
}
function fakeIdle() {
  let id = 0;
  const q = [];
  return {
    q,
    request(cb) { q.push({ id: ++id, cb }); return id; },
    cancel(h) { const i = q.findIndex(x => x.id === h); if (i >= 0) q.splice(i, 1); },
    run() { const t = q.shift(); if (t) t.cb(); return Boolean(t); },
    drain(max = 5000) { let n = 0; while (q.length && n < max) { this.run(); n++; } return n; }
  };
}
const sizes = host => host.chunks.map(countIn);
const all = host => host.chunks.join('');

test('writes every part once, in order, from idle callbacks, and calls done once', () => {
  const idle = fakeIdle(), host = fakeHost();
  let done = 0;
  const t = ListChunks.create({ idle, now: () => 0, chunk: 10 });
  t.start(host, parts(35), { done: () => done++ });
  assert.equal(t.pending, 35);
  assert.equal(host.chunks.length, 0, 'nothing is written before the page is idle');
  idle.drain();
  assert.equal(all(host), parts(35).join(''));
  assert.equal(t.pending, 0);
  assert.equal(t.written, 35);
  assert.equal(done, 1);
  assert.equal(idle.q.length, 0, 'nothing stays scheduled');
});

test('the chunk size follows the measured cost, within its bounds', () => {
  let clock = 0;
  const fast = fakeHost(h => { clock += 0.5 * countIn(h); }), idleA = fakeIdle();
  const a = ListChunks.create({ idle: idleA, now: () => clock, chunk: 24, budgetMs: 8 });
  a.start(fast, parts(120));
  idleA.drain();
  assert.deepEqual(sizes(fast).slice(0, 3), [24, 16, 16], '0.5 ms per part against an 8 ms budget settles at 16');

  clock = 0;
  const slow = fakeHost(h => { clock += 2 * countIn(h); }), idleB = fakeIdle();
  const b = ListChunks.create({ idle: idleB, now: () => clock, chunk: 24, budgetMs: 8, minChunk: 6 });
  b.start(slow, parts(200));
  idleB.drain();
  assert.deepEqual(sizes(slow).slice(0, 4), [24, 12, 6, 6], '2 ms per part: halves each time (never faster than x2 or /2) down to the minimum');
  assert.equal(all(slow), parts(200).join(''));

  clock = 0;
  const free = fakeHost(), idleC = fakeIdle();
  const c = ListChunks.create({ idle: idleC, now: () => 0, chunk: 24, maxChunk: 60 });
  c.start(free, parts(300));
  idleC.drain();
  assert.deepEqual(sizes(free).slice(0, 3), [24, 48, 60], 'a free parse doubles up to the maximum');
});

test('until: the idle slots write only as far as the range allows, the rest waits for through(), flush() or a newer list', () => {
  const idle = fakeIdle(), host = fakeHost();
  let done = 0;
  const t = ListChunks.create({ idle, now: () => 0, chunk: 10 });
  const last = Array.from({ length: 40 }, (_, i) => 100 + i); // one card per part, card indexes 100..139
  t.start(host, parts(40), { last, from: 100, until: 114, done: () => done++ }); // the parts of cards 100..114 are the idle range
  idle.drain();
  assert.deepEqual(sizes(host), [10, 5], 'chunks stop at the end of the range');
  assert.equal(t.pending, 25);
  assert.equal(idle.q.length, 0, 'nothing is scheduled: the rest waits for demand');
  assert.equal(t.through(120), 6, 'a card beyond the range writes up to that card, no further');
  assert.equal(idle.q.length, 0, 'a write on demand does not start the idle slots again');
  assert.equal(t.flush(3), 3);
  assert.equal(done, 0);
  assert.equal(t.flush(Infinity), 16);
  assert.equal(done, 1, 'done runs when the last part is in, however it got there');
  assert.equal(all(host), parts(40).join(''));
});

test('until counts parts when there is no card map, and a part is in the range when it starts inside it', () => {
  const idle = fakeIdle(), a = fakeHost(), b = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0, chunk: 4 });
  t.start(a, parts(30), { until: 9 });
  idle.drain();
  assert.equal(t.written, 10, 'parts 0..9');
  // rows of 20 cards: part i holds cards 60+20i .. 79+20i; the range reaches card 100, which part 2 (cards 100..119) starts at
  t.start(b, parts(8), { last: Array.from({ length: 8 }, (_, i) => 79 + 20 * i), from: 60, until: 100, chunk: 1, minChunk: 1 });
  idle.drain();
  assert.equal(t.written, 3, 'parts 0, 1 and 2');
  t.cancel();
  assert.equal(t.pending, 0);
});

test('after: the first idle slot is asked for only after a quiet time, and a newer list never costs the earlier tail anything', () => {
  const idle = fakeIdle(), a = fakeHost(), b = fakeHost();
  const timers = [];
  const timer = { set: (cb, ms) => { timers.push({ cb, ms }); return timers.length; }, clear: (h) => { timers[h - 1] = null; } };
  const t = ListChunks.create({ idle, timer, now: () => 0, chunk: 10 });
  t.start(a, parts(30), { after: 600 });
  assert.equal(idle.q.length, 0, 'no idle slot yet');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 600);
  t.start(b, parts(12), { after: 600 }); // the list is replaced before the quiet time is over
  assert.equal(timers[0], null, 'the earlier quiet timer is gone');
  assert.equal(idle.q.length, 0);
  timers[1].cb();
  assert.equal(idle.q.length, 1, 'the quiet time is over: now an idle slot');
  idle.drain();
  assert.equal(a.chunks.length, 0, 'nothing went to the replaced list');
  assert.equal(all(b), parts(12).join(''));
  t.start(a, parts(5));
  assert.equal(timers.length, 2, 'without after there is no timer');
  assert.equal(idle.q.length, 1);
});

test('start() can size the chunks of a list whose parts are big (a row of cards) and the next list gets the defaults back', () => {
  let clock = 0;
  const idle = fakeIdle();
  const t = ListChunks.create({ idle, now: () => clock, chunk: 24, budgetMs: 8 });
  const rows = fakeHost(h => { clock += 2 * countIn(h); });
  t.start(rows, parts(40), { chunk: 1, minChunk: 1 });
  idle.drain();
  assert.deepEqual(sizes(rows).slice(0, 4), [1, 2, 4, 4], '2 ms per part: the first chunk is one part, then it grows to what the 8 ms budget holds');
  const cards = fakeHost(h => { clock += 0.1 * countIn(h); });
  t.start(cards, parts(60));
  idle.drain();
  assert.ok(sizes(cards)[0] >= 6, 'without options the default minimum chunk applies again');
  assert.equal(all(cards), parts(60).join(''));
});

test('a new start() drops what the earlier tail had left, cancelled callback included', () => {
  const idle = fakeIdle(), a = fakeHost(), b = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0, chunk: 10 });
  t.start(a, parts(30));
  idle.run();
  assert.equal(sizes(a).length, 1);
  t.start(b, parts(12));
  assert.equal(idle.q.length, 1, 'only the new tail is scheduled');
  idle.drain();
  assert.equal(sizes(a).length, 1, 'the old list gets nothing more');
  assert.equal(all(b), parts(12).join(''));
});

test('cancel() stops the tail; flush() and through() then do nothing', () => {
  const idle = fakeIdle(), host = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0, chunk: 10 });
  t.start(host, parts(30));
  t.cancel();
  assert.equal(idle.q.length, 0);
  assert.equal(t.flush(5), 0);
  assert.equal(t.through(10), 0);
  assert.equal(t.active, false);
  assert.equal(t.pending, 0);
  assert.equal(host.chunks.length, 0);
});

test('flush(n) writes n parts at once (at least one, never more than are left) and Infinity writes the rest', () => {
  const idle = fakeIdle(), host = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0 });
  t.start(host, parts(20));
  assert.equal(t.flush(7), 7);
  assert.equal(t.flush(0), 1);
  assert.equal(t.written, 8);
  assert.equal(t.flush(Infinity), 12);
  assert.equal(t.flush(3), 0);
  assert.equal(all(host), parts(20).join(''));
  assert.equal(idle.q.length, 0, 'the scheduled callback went away with the last part');
});

test('through(idx) writes up to the part that holds card idx, no further', () => {
  const idle = fakeIdle(), host = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0 });
  // card indexes 10..: three cards per part, so part i holds 10+3i .. 12+3i
  const last = Array.from({ length: 10 }, (_, i) => 12 + 3 * i);
  t.start(host, parts(10), { last, from: 10 });
  assert.equal(t.through(9), 0, 'a card of the head is already there');
  assert.equal(t.through(10), 1, 'the first card of the tail is in part 0');
  assert.equal(t.written, 1);
  assert.equal(t.through(20), 3, '20 lives in part 3 (19..21): parts 1..3 follow');
  assert.equal(t.written, 4);
  assert.equal(t.through(21), 0, 'already there');
  assert.equal(t.through(999), 6, 'beyond the list: whatever is left');
  assert.equal(t.pending, 0);
});

test('same() compares with the parts of the last start(), written or not', () => {
  const t = ListChunks.create({ idle: fakeIdle(), now: () => 0 });
  assert.equal(t.same(parts(3)), false, 'nothing started');
  t.start(fakeHost(), parts(3));
  assert.equal(t.same(parts(3)), true);
  assert.equal(t.same(parts(4)), false);
  assert.equal(t.same(['<i data-n="0"></i>', '<b></b>', part(2)]), false);
  t.flush(Infinity);
  assert.equal(t.same(parts(3)), true, 'still the same list once fully written');
  t.cancel();
  assert.equal(t.same(parts(3)), false);
});

test('a list that was replaced meanwhile (host detached) is dropped quietly', () => {
  const idle = fakeIdle(), host = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0, chunk: 5 });
  t.start(host, parts(20));
  idle.run();
  host.isConnected = false;
  assert.doesNotThrow(() => idle.drain());
  assert.equal(sizes(host).length, 1);
  assert.equal(t.active, false);
  assert.equal(idle.q.length, 0);
});

test('an empty tail is finished at once and still counts as the list that is on screen', () => {
  const idle = fakeIdle();
  let done = 0;
  const t = ListChunks.create({ idle, now: () => 0 });
  t.start(fakeHost(), [], { done: () => done++ });
  assert.equal(done, 1);
  assert.equal(idle.q.length, 0);
  assert.equal(t.active, true);
  assert.equal(t.same([]), true);
});

test('starting a new tail from done() works and the finished one does not write again', () => {
  const idle = fakeIdle(), a = fakeHost(), b = fakeHost();
  const t = ListChunks.create({ idle, now: () => 0, chunk: 50 });
  t.start(a, parts(5), { done: () => t.start(b, parts(3)) });
  idle.drain();
  assert.equal(all(a), parts(5).join(''));
  assert.equal(all(b), parts(3).join(''));
  assert.equal(t.pending, 0);
});

test('without requestIdleCallback it falls back to timers, and it loads as a plain browser script', () => {
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const g = { setTimeout, clearTimeout, performance };
  g.self = g;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'list-chunks.js'), 'utf8'), g, { filename: 'list-chunks.js' });
  assert.equal(typeof g.ListChunks.create, 'function');
  const host = fakeHost();
  const t = g.ListChunks.create({ chunk: 10 });
  return new Promise(resolve => {
    t.start(host, parts(25), { done: () => { assert.equal(all(host), parts(25).join('')); resolve(); } });
  });
});

test('a gate holds idle requests until it opens, then asks for them in order with their own timeouts', () => {
  const idle = { asked: [], request(cb, timeout) { idle.asked.push({ cb, timeout }); return idle.asked.length; }, cancel() {} };
  const g = ListChunks.gate({ idle });
  const ran = [];
  g.request(() => ran.push('a'), 250);
  g.request(() => ran.push('b'), 2000);
  assert.equal(g.opened, false);
  assert.equal(idle.asked.length, 0, 'nothing is asked of the browser while the gate is closed');
  g.open();
  assert.equal(g.opened, true);
  assert.deepEqual(idle.asked.map(a => a.timeout), [250, 2000]);
  idle.asked.forEach(a => a.cb());
  assert.deepEqual(ran, ['a', 'b']);
  const handle = g.request(() => ran.push('c'), 100);
  assert.equal(idle.asked.length, 3, 'an open gate passes requests straight on');
  assert.equal(handle, 3, 'and returns the handle of the underlying request');
  g.open();
  assert.equal(idle.asked.length, 3, 'opening twice asks for nothing again');
});

test('a request cancelled before the gate opens is never asked for; one cancelled after goes to the underlying cancel', () => {
  const cancelled = [];
  const idle = { asked: [], request(cb, timeout) { idle.asked.push(timeout); return idle.asked.length; }, cancel(h) { cancelled.push(h); } };
  const g = ListChunks.gate({ idle });
  const early = g.request(() => {}, 1);
  const kept = g.request(() => {}, 2);
  g.cancel(early);
  g.open();
  assert.deepEqual(idle.asked, [2], 'only the request that was kept reaches the browser');
  assert.deepEqual(cancelled, [], 'nothing was scheduled for the cancelled one, so nothing is cancelled');
  g.cancel(kept);
  assert.deepEqual(cancelled, [1], 'a request that already holds a slot is cancelled in the browser');
  const direct = g.request(() => {}, 3);
  g.cancel(direct);
  assert.deepEqual(cancelled, [1, 2], 'after opening the handle is the browser handle itself');
});

test('a gate opens by itself after maxWaitMs, and open() clears that timer', () => {
  const timer = { set(cb, ms) { timer.cbs.push({ cb, ms }); return timer.cbs.length; }, clear(h) { timer.cleared.push(h); }, cbs: [], cleared: [] };
  const idle = { asked: 0, request() { idle.asked++; return idle.asked; }, cancel() {} };
  const late = ListChunks.gate({ idle, timer, maxWaitMs: 2500 });
  late.request(() => {}, 1);
  assert.deepEqual(timer.cbs.map(c => c.ms), [2500]);
  assert.equal(idle.asked, 0);
  timer.cbs[0].cb(); // a provider that never answers must not keep the preparation away for good
  assert.equal(late.opened, true);
  assert.equal(idle.asked, 1);

  const early = ListChunks.gate({ idle, timer, maxWaitMs: 2500 });
  early.open();
  assert.ok(timer.cleared.includes(2), 'the time limit is not left running');
  assert.equal(ListChunks.gate({ idle, timer }).opened, false);
  assert.equal(timer.cbs.length, 2, 'without maxWaitMs no timer is set');
});

test('a gate works as the idle scheduler of a tail: nothing is written before it opens', () => {
  const idle = fakeIdle(), host = fakeHost();
  const g = ListChunks.gate({ idle: { request: (cb) => idle.request(cb), cancel: (h) => idle.cancel(h) } });
  const t = ListChunks.create({ idle: { request: cb => g.request(cb, 250), cancel: g.cancel }, now: () => 0, chunk: 10 });
  t.start(host, parts(25));
  assert.equal(idle.q.length, 0, 'the tail waits for the gate');
  t.cancel(); // a newer list replaces it before the gate opens
  g.open();
  assert.equal(idle.q.length, 0, 'a cancelled tail asks for no slot');
  t.start(host, parts(25));
  idle.drain();
  assert.equal(all(host), parts(25).join(''), 'an open gate behaves like the plain idle scheduler');
});

test('index.html loads it as a classic script after the core modules and before app.js, which uses it', () => {
  const fs = require('node:fs'), path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const at = s => html.indexOf(`<script src="${s}"></script>`);
  assert.ok(at('js/list-chunks.js') > at('js/core/memory.js'), 'after the data layer');
  assert.ok(at('js/list-chunks.js') > 0 && at('js/list-chunks.js') < at('js/app.js'), 'before app.js');
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'app.js'), 'utf8'), /ListChunks\.create\(/);
});
