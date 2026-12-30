'use strict';
/* Core.Refresh: what a catalog refresh may do. A saved catalog is only ever refreshed from its own source (never by falling back to
 * /get.php), a section that failed is left alone for ten minutes across starts, and only the viewer's own Load may replace anything. */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../../js/core/refresh.js');
const fx = require('./core-fixtures.js');

const MIN = 60 * 1000, HOUR = 60 * MIN;
const NOW = 1700000000000;
const ALL = ['live', 'vod', 'series'];
const xtream = extra => ({ source: 'xtream', savedAt: NOW - HOUR, partial: [], incomplete: false, ...extra });
const plan = o => R.plan({ trigger: 'start', hasLogin: true, now: NOW, failedAt: {}, ...o });
const STOP = { run: false, sections: [], m3uFallback: false };

test('the constants are the ones the app promises: 4 hours until stale, 10 minutes of back-off', () => {
  assert.equal(R.STALE_MS, 4 * HOUR);
  assert.equal(R.BACKOFF_MS, 10 * MIN);
  assert.deepEqual(R.SECTIONS, ALL);
});

// ---- where a saved catalog came from --------------------------------------------------------------------------------------------
test('sourceOf: the recorded source, else the session decides, null for nothing', () => {
  const session = { base: 'http://p:80', user: 'u', pass: 'x' };
  assert.equal(R.sourceOf({ source: 'xtream' }), 'xtream');
  assert.equal(R.sourceOf({ source: 'm3u', xtSession: session }), 'm3u', 'the record wins');
  assert.equal(R.sourceOf({ xtSession: session }), 'xtream', 'caches written before the field existed: only player_api lists have a session');
  assert.equal(R.sourceOf({ xtSession: null }), 'm3u');
  assert.equal(R.sourceOf({}), 'm3u');
  assert.equal(R.sourceOf({ source: 'weird', xtSession: session }), 'xtream');
  assert.equal(R.sourceOf({ xtSession: {} }), 'm3u', 'a session without a server is none');
  for (const nothing of [null, undefined, 0, 'x', true]) assert.equal(R.sourceOf(nothing), null);
  assert.equal(R.sourceOfLoad({ base: 'x' }), 'xtream');
  assert.equal(R.sourceOfLoad(null), 'm3u', 'the /get.php playlist and M3U links deliver no session');
});

// ---- plan: the viewer ----------------------------------------------------------------------------------------------------------------
test('the viewer pressing Load runs everything, may use /get.php, and ignores the source, the login check and the back-off', () => {
  const failedAt = { live: NOW, vod: NOW, series: NOW };
  for (const cache of [null, xtream(), xtream({ savedAt: NOW - 9 * HOUR, partial: ['live'] }), { source: 'm3u', savedAt: NOW, partial: [] }]) {
    for (const hasLogin of [true, false]) {
      assert.deepEqual(plan({ trigger: 'user', cache, failedAt, hasLogin }), { run: true, why: 'user', sections: ALL, m3uFallback: true });
    }
  }
});

// ---- plan: nothing saved -----------------------------------------------------------------------------------------------------------
test('first load, nothing saved: everything, and the /get.php fallback is allowed', () => {
  assert.deepEqual(plan({ cache: null }), { run: true, why: 'first-load', sections: ALL, m3uFallback: true });
  assert.deepEqual(plan({ cache: null, failedAt: { live: NOW, vod: NOW, series: NOW } }), { run: true, why: 'first-load', sections: ALL, m3uFallback: true }, 'with nothing to show, the failure record does not hold anything back');
});

test('without a login nothing is asked, saved or not', () => {
  for (const cache of [null, xtream({ savedAt: NOW - 9 * HOUR }), { source: 'm3u' }]) assert.deepEqual(plan({ cache, hasLogin: false }), { ...STOP, why: 'no-login' });
});

// ---- plan: a saved Xtream catalog ----------------------------------------------------------------------------------------------------
test('a fresh, complete Xtream catalog is left alone', () => {
  assert.deepEqual(plan({ cache: xtream() }), { ...STOP, why: 'fresh' });
});

test('a stale one is asked for again, all of it, and never through /get.php', () => {
  assert.deepEqual(plan({ cache: xtream({ savedAt: NOW - 5 * HOUR }) }), { run: true, why: 'stale', sections: ALL, m3uFallback: false });
});

test('stale means older than four hours: the boundary, an unknown age and a time in the future', () => {
  assert.equal(plan({ cache: xtream({ savedAt: NOW - 4 * HOUR }) }).run, false, 'exactly 4 h is not stale yet');
  assert.equal(plan({ cache: xtream({ savedAt: NOW - 4 * HOUR - 1 }) }).why, 'stale');
  assert.equal(plan({ cache: xtream({ savedAt: 0 }) }).why, 'fresh', 'a snapshot without a time is not called stale');
  assert.equal(plan({ cache: xtream({ savedAt: NOW + 9 * HOUR }) }).why, 'fresh', 'a clock that went backwards does not make it stale');
});

test('a catalog that lacks sections asks for those, and only those', () => {
  assert.deepEqual(plan({ cache: xtream({ partial: ['live'] }) }), { run: true, why: 'partial', sections: ['live'], m3uFallback: false });
  assert.deepEqual(plan({ cache: xtream({ partial: ['series', 'live', 'bogus'] }) }).sections, ['live', 'series'], 'known sections, in the usual order');
  assert.deepEqual(plan({ cache: xtream({ partial: 'live' }) }), { ...STOP, why: 'fresh' }, 'a damaged marker means nothing');
});

test('a saved snapshot (the fast-start copy only) is completed: everything is asked for, however young', () => {
  assert.deepEqual(plan({ cache: xtream({ savedAt: 0, incomplete: true }) }), { run: true, why: 'incomplete', sections: ALL, m3uFallback: false });
  assert.deepEqual(plan({ cache: xtream({ incomplete: true, partial: ['live'] }) }).sections, ALL);
});

// ---- plan: a saved M3U playlist ------------------------------------------------------------------------------------------------------
test('a saved M3U playlist is never refreshed in the background: the Xtream login would swap one source for the other', () => {
  for (const cache of [{ source: 'm3u', savedAt: NOW - 9 * HOUR, partial: [] }, { source: 'm3u', savedAt: NOW, partial: ['live'] }, { source: 'm3u', savedAt: 0, incomplete: true }, { source: 'weird', savedAt: NOW - 9 * HOUR }, { savedAt: NOW - 9 * HOUR }]) {
    for (const trigger of ['start', 'online']) assert.deepEqual(plan({ trigger, cache }), { ...STOP, why: 'source' });
  }
});

test('a saved playlist that is not due is simply fresh: nothing to say about it', () => {
  for (const cache of [{ source: 'm3u', savedAt: NOW - HOUR }, { source: 'm3u', savedAt: 0 }, { source: 'weird' }, {}]) assert.deepEqual(plan({ cache }), { ...STOP, why: 'fresh' });
});

// ---- plan: the back-off ---------------------------------------------------------------------------------------------------------------
test('a section that failed is not asked for again for ten minutes, then it is', () => {
  const cache = xtream({ partial: ['live'] });
  const early = plan({ cache, failedAt: { live: NOW - 2 * MIN } });
  assert.deepEqual([early.run, early.why, early.sections, early.m3uFallback, early.cooling], [false, 'backoff', [], false, ['live']]);
  assert.equal(early.waitMs, 8 * MIN);
  assert.equal(plan({ cache, failedAt: { live: NOW - 10 * MIN + 1 } }).why, 'backoff', 'one millisecond short');
  assert.deepEqual(plan({ cache, failedAt: { live: NOW - 10 * MIN } }), { run: true, why: 'partial', sections: ['live'], m3uFallback: false }, 'ten minutes: asked again');
  assert.equal(plan({ cache, failedAt: { live: NOW - 3 * HOUR } }).run, true);
});

test('a stale catalog asks for the sections that are not cooling, and leaves the one that failed lately', () => {
  const cache = xtream({ savedAt: NOW - 5 * HOUR, partial: ['live'] });
  assert.deepEqual(plan({ cache, failedAt: { live: NOW - MIN } }), { run: true, why: 'stale', sections: ['vod', 'series'], m3uFallback: false });
  const all = plan({ cache, failedAt: { live: NOW - MIN, vod: NOW - 3 * MIN, series: NOW - 9 * MIN } });
  assert.deepEqual([all.run, all.why, all.cooling], [false, 'backoff', ALL]);
  assert.equal(all.waitMs, MIN, 'the wait is until the first of them is due (series failed 9 minutes ago)');
});

test('a failure record of a section that is not due changes nothing', () => {
  assert.deepEqual(plan({ cache: xtream({ partial: ['vod'] }), failedAt: { live: NOW - MIN } }).sections, ['vod']);
  assert.equal(plan({ cache: xtream(), failedAt: { live: NOW - MIN, vod: NOW - MIN, series: NOW - MIN } }).why, 'fresh');
});

test('a failure time in the future (the clock went back), garbage and missing records count for nothing', () => {
  const cache = xtream({ partial: ['live'] });
  for (const failedAt of [{ live: NOW + 5 * MIN }, { live: 'x' }, { live: null }, { live: -5 }, { live: NaN }, null, undefined, 'live', 7, [], { vod: NOW - MIN }]) {
    assert.equal(plan({ cache, failedAt }).run, true, JSON.stringify(failedAt));
  }
});

test('the connection coming back (online) is decided like a start', () => {
  const cache = xtream({ savedAt: NOW - 5 * HOUR });
  assert.deepEqual(plan({ trigger: 'online', cache }), plan({ trigger: 'start', cache }));
  assert.deepEqual(plan({ trigger: 'online', cache, failedAt: { live: NOW - MIN, vod: NOW - MIN, series: NOW - MIN } }).why, 'backoff');
});

test('an unspecified trigger is a start; a plan without options does not throw', () => {
  assert.equal(R.plan({ cache: null, now: NOW }).why, 'first-load');
  assert.doesNotThrow(() => R.plan());
  assert.doesNotThrow(() => R.plan({}));
  assert.equal(R.plan({ cache: { source: 'xtream', savedAt: 1 }, now: NOW }).why, 'stale', 'now comes from the clock when it is not given');
});

test('property: a background refresh with something saved never uses /get.php, never touches a saved playlist, and asks only for due sections', () => {
  const r = fx.rng(2024);
  for (let n = 0; n < 4000; n++) {
    const cache = r() < 0.15 ? null : {
      source: fx.pick(r, ['xtream', 'xtream', 'm3u', 'weird', undefined]),
      savedAt: fx.pick(r, [0, NOW - MIN, NOW - 3 * HOUR, NOW - 5 * HOUR, NOW + HOUR, NaN, 'x']),
      partial: fx.pick(r, [[], ['live'], ['vod', 'series'], ALL, ['x'], 'live', null]),
      incomplete: r() < 0.2
    };
    const failedAt = Object.fromEntries(ALL.filter(() => r() < 0.5).map(s => [s, NOW - Math.floor(r() * 20 * MIN) + (r() < 0.1 ? 30 * MIN : 0)]));
    const trigger = fx.pick(r, ['start', 'online', 'user', undefined]);
    const hasLogin = r() < 0.9;
    const out = R.plan({ trigger, cache, failedAt, now: NOW, hasLogin });
    assert.ok(ALL.every(s => !out.sections.includes(s) || out.run), 'sections only with run');
    assert.ok(out.sections.every(s => ALL.includes(s)) && new Set(out.sections).size === out.sections.length);
    if (out.run) assert.ok(out.sections.length > 0);
    if (trigger === 'user') { assert.deepEqual(out, { run: true, why: 'user', sections: ALL, m3uFallback: true }); continue; }
    if (cache) assert.equal(out.m3uFallback, false, 'with something saved, the fallback is never allowed');
    if (!cache && hasLogin) assert.equal(out.m3uFallback, true, 'the first load keeps it');
    if (cache && cache.source !== 'xtream') assert.equal(out.run, false, 'a saved playlist is never refreshed in the background');
    for (const s of out.sections) if (cache) assert.ok(!R.cooling(failedAt, s, NOW), `${s} failed lately but is asked for`);
    if (!hasLogin) assert.equal(out.run, false);
  }
});

// ---- may the refresh replace what is saved? ----------------------------------------------------------------------------------------------
test('mayReplace: the viewer may always; a background refresh only the same source and login, and a subset only when it can be merged', () => {
  const saved = { source: 'xtream', user: 'bob' };
  assert.deepEqual(R.mayReplace('start', saved, { source: 'xtream', user: 'bob' }), { ok: true });
  assert.deepEqual(R.mayReplace('start', saved, { source: 'm3u' }), { ok: false, why: 'source' });
  assert.deepEqual(R.mayReplace('online', { source: 'm3u' }, { source: 'xtream', user: 'bob' }), { ok: false, why: 'source' });
  assert.deepEqual(R.mayReplace('start', { source: 'm3u' }, { source: 'm3u' }), { ok: true });
  assert.deepEqual(R.mayReplace('start', saved, { source: 'xtream', user: 'alice' }), { ok: false, why: 'account' });
  assert.deepEqual(R.mayReplace('start', saved, { source: 'xtream' }), { ok: true }, 'no user to compare');
  assert.deepEqual(R.mayReplace('start', saved, { source: 'xtream', user: 'bob' }, { partialOnly: true, mergeable: false }), { ok: false, why: 'server' }, 'a few sections from another server cannot be merged');
  assert.deepEqual(R.mayReplace('start', saved, { source: 'xtream', user: 'bob' }, { partialOnly: false, mergeable: false }), { ok: true }, 'a whole catalog of the same user from a moved server may replace it');
  assert.deepEqual(R.mayReplace('start', saved, { source: 'xtream', user: 'bob' }, { partialOnly: true, mergeable: true }), { ok: true });
  for (const [s, r] of [[{ source: 'xtream', user: 'bob' }, { source: 'm3u' }], [saved, { source: 'xtream', user: 'alice' }]]) assert.deepEqual(R.mayReplace('user', s, r), { ok: true });
  for (const nothing of [null, undefined, {}, { source: 'weird' }]) assert.deepEqual(R.mayReplace('start', nothing, { source: 'm3u' }), { ok: true }, 'nothing saved: nothing to protect');
  assert.doesNotThrow(() => R.mayReplace('start', saved, undefined));
});

// ---- the failure record --------------------------------------------------------------------------------------------------------------------
test('settleFailures: failed sections get the time, delivered ones are forgotten, the ones not asked for stay until they expire', () => {
  assert.deepEqual(R.settleFailures({}, { requested: ALL, failed: ['live'], now: NOW }), { live: NOW });
  assert.deepEqual(R.settleFailures({ live: NOW - MIN }, { requested: ALL, failed: [], now: NOW }), {}, 'it arrived: forgotten');
  assert.deepEqual(R.settleFailures({ live: NOW - 2 * MIN, vod: NOW - 3 * MIN }, { requested: ['vod'], failed: ['vod'], now: NOW }), { live: NOW - 2 * MIN, vod: NOW }, 'live was not asked for: its time stays');
  assert.deepEqual(R.settleFailures({ live: NOW - 11 * MIN, series: NOW - MIN }, { requested: ['vod'], failed: [], now: NOW }), { series: NOW - MIN }, 'an expired entry is dropped');
  assert.deepEqual(R.settleFailures({}, { requested: ALL, failed: ALL, now: NOW }), { live: NOW, vod: NOW, series: NOW });
  assert.deepEqual(R.settleFailures({ live: NOW - MIN }, { requested: ['live'], failed: { live: 'HTTP 503' }, now: NOW }), { live: NOW }, 'a { section: reason } map works as the failed list');
  assert.deepEqual(R.settleFailures({}, { requested: ['live'], failed: ['vod'], now: NOW }), {}, 'a failure of a section that was not asked for is not a failure of this refresh');
  assert.deepEqual(R.settleFailures({ live: NOW - MIN }, { now: NOW }), {}, 'everything asked for and nothing failed');
});

test('settleFailures never mutates its input and shrugs off garbage', () => {
  const record = Object.freeze({ live: NOW - MIN });
  assert.doesNotThrow(() => R.settleFailures(record, { requested: ALL, failed: ['vod'], now: NOW }));
  for (const bad of [null, undefined, 5, 'x', [], { live: 'x', vod: NaN, series: {} }, { live: NOW + HOUR }]) {
    const out = R.settleFailures(bad, { requested: ['vod'], failed: [], now: NOW });
    assert.deepEqual(out, {}, JSON.stringify(bad));
  }
  assert.deepEqual(R.settleFailures({ live: NOW - MIN }, { requested: 'live', failed: 7, now: NOW }), {}, 'garbage options mean: everything asked for, nothing failed');
});

test('round trip: a refresh that fails, one that fails again, then one that works', () => {
  let record = R.settleFailures({}, { requested: ALL, failed: ['live'], now: NOW });
  assert.deepEqual(record, { live: NOW });
  assert.equal(R.plan({ cache: xtream({ partial: ['live'] }), failedAt: record, now: NOW + MIN, hasLogin: true }).why, 'backoff');
  const later = NOW + 11 * MIN;
  assert.equal(R.plan({ cache: xtream({ partial: ['live'] }), failedAt: record, now: later, hasLogin: true }).run, true);
  record = R.settleFailures(record, { requested: ['live'], failed: ['live'], now: later });
  assert.deepEqual(record, { live: later }, 'the new failure restarts the wait');
  record = R.settleFailures(record, { requested: ['live'], failed: [], now: later + 11 * MIN });
  assert.deepEqual(record, {}, 'delivered: nothing to remember');
});

test('describeWait rounds up to whole minutes', () => {
  assert.equal(R.describeWait(0), 'a minute');
  assert.equal(R.describeWait(1), 'a minute');
  assert.equal(R.describeWait(60 * 1000), 'a minute');
  assert.equal(R.describeWait(60 * 1000 + 1), '2 minutes');
  assert.equal(R.describeWait(8 * MIN), '8 minutes');
  assert.equal(R.describeWait(10 * MIN), '10 minutes');
  for (const bad of [NaN, undefined, null, -5, 'x']) assert.equal(R.describeWait(bad), 'a minute');
});
