'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../js/core/library.js');
const S = require('../../js/core/storage.js');
const { rng, pick } = require('./core-fixtures.js');

const XS = { base: 'http://h:80/', user: 'u s', pass: 'p/w', primaryExt: 'ts', altExt: 'm3u8' };

test('favKey prefers id, then url', () => {
  assert.equal(L.favKey({ id: 'a', url: 'u' }), 'a');
  assert.equal(L.favKey({ url: 'u' }), 'u');
  assert.equal(L.favKey({}), '');
  assert.equal(L.favKey(null), '');
});

test('isFav also honours legacy favourites stored by url', () => {
  const fav = new Set(['vod:1', 'http://old/url.mp4']);
  assert.equal(L.isFav(fav, { id: 'vod:1' }), true);
  assert.equal(L.isFav(fav, { id: 'vod:2', url: 'http://old/url.mp4' }), true);
  assert.equal(L.isFav(fav, { id: 'vod:2', url: 'http://other' }), false);
  assert.equal(L.isFav(fav, null), false);
});

test('toggleFav flips the flag and removes the legacy url entry too', () => {
  const fav = new Set(['http://old/url.mp4']);
  const item = { id: 'vod:2', url: 'http://old/url.mp4' };
  assert.equal(L.toggleFav(fav, item), false);
  assert.equal(fav.size, 0);
  assert.equal(L.toggleFav(fav, item), true);
  assert.deepEqual([...fav], ['vod:2']);
  assert.equal(L.toggleFav(fav, item), false);
  assert.equal(L.toggleFav(fav, null), false);
  assert.equal(L.toggleFav(fav, {}), false);
  assert.equal(fav.size, 0);
});

test('getProg looks up by id, then by url', () => {
  const prog = { 'vod:1': { pos: 10 }, 'http://x/y': { pos: 20 } };
  assert.deepEqual(L.getProg(prog, { id: 'vod:1', url: 'http://x/y' }), { pos: 10 });
  assert.deepEqual(L.getProg(prog, { id: 'zzz', url: 'http://x/y' }), { pos: 20 });
  assert.equal(L.getProg(prog, { id: 'zzz' }), null);
  assert.equal(L.getProg(prog, null), null);
});

test('makeHistoryEntry keeps the identifying fields and drops urls when ids can rebuild them', () => {
  const item = { id: 'ep:5', kind: 'episode', isVod: true, epId: '5', seriesId: 9, seriesName: 'Show', season: 'Season 1', name: 'S01E01', logo: 'l', group: 'g', ext: 'mkv', url: 'http://u', altUrl: 'http://a', extra: 'ignored' };
  const withIds = L.makeHistoryEntry(item, { hasIds: true, now: 1000 });
  assert.equal(withIds.url, '');
  assert.equal(withIds.altUrl, '');
  assert.equal(withIds.seriesKey, 'series:9');
  assert.equal(withIds.watchedAt, 1000);
  assert.ok(!('extra' in withIds));
  const plain = L.makeHistoryEntry(item, { now: 5 });
  assert.equal(plain.url, 'http://u');
  assert.equal(plain.altUrl, 'http://a');
  const bare = L.makeHistoryEntry({ url: 'http://only' });
  assert.deepEqual([bare.id, bare.kind, bare.isVod, bare.name, bare.seriesKey], ['http://only', 'live', false, 'Untitled', '']);
  assert.ok(bare.watchedAt > 1e12);
});

test('pushHistory puts the newest first, removes an older copy and caps the list', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
  assert.deepEqual(L.pushHistory([a, b, c], { id: 'b', n: 2 }).map(x => x.id), ['b', 'a', 'c']);
  assert.equal(L.pushHistory([a, b, c], { id: 'b', n: 2 })[0].n, 2);
  assert.deepEqual(L.pushHistory([a, b, c], { id: 'd' }, 3).map(x => x.id), ['d', 'a', 'b']);
  assert.deepEqual(L.pushHistory([], { id: 'x' }).map(x => x.id), ['x']);
  const long = Array.from({ length: 400 }, (_, i) => ({ id: 'i' + i }));
  assert.equal(L.pushHistory(long, { id: 'new' }).length, L.HISTORY_LIMIT);
});

test('hydrateHistoryItem rebuilds Xtream urls for each kind (credentials escaped, base trimmed)', () => {
  const live = L.hydrateHistoryItem({ kind: 'live', sId: 7, url: 'stale' }, XS);
  assert.equal(live.url, 'http://h:80/live/u%20s/p%2Fw/7.ts');
  assert.equal(live.altUrl, 'http://h:80/live/u%20s/p%2Fw/7.m3u8');
  const vod = L.hydrateHistoryItem({ kind: 'vod', sId: 8, ext: '.mp4' }, XS);
  assert.equal(vod.url, 'http://h:80/movie/u%20s/p%2Fw/8.mp4');
  assert.equal(vod.altUrl, 'http://h:80/movie/u%20s/p%2Fw/8.mkv');
  const ep = L.hydrateHistoryItem({ kind: 'episode', epId: '99', ext: 'mkv' }, XS);
  assert.equal(ep.url, 'http://h:80/series/u%20s/p%2Fw/99.mkv');
  assert.equal(ep.altUrl, 'http://h:80/series/u%20s/p%2Fw/99.mp4');
  const noAlt = L.hydrateHistoryItem({ kind: 'live', sId: 1 }, { base: 'http://h', user: 'u', pass: 'p' });
  assert.equal(noAlt.url, 'http://h/live/u/p/1.m3u8');
  assert.equal(noAlt.altUrl, '');
});

test('hydrateHistoryItem keeps stored urls without a session or without ids', () => {
  const m3u = { kind: 'vod', url: 'http://x/a.mp4', altUrl: 'http://x/a.mkv', logo: 'L' };
  assert.deepEqual(L.hydrateHistoryItem(m3u, null), m3u);
  assert.equal(L.hydrateHistoryItem(m3u, XS).url, 'http://x/a.mp4', 'no sId: nothing to rebuild');
  assert.equal(L.hydrateHistoryItem(null, XS), null);
  assert.equal(L.hydrateHistoryItem({ kind: 'live', sId: 1 }, { base: '', user: 'u' }).url, '');
});

test('hydrateHistoryItem borrows the series poster for episodes', () => {
  const lookup = L.createSeriesLookup([{ id: 's1', seriesId: 4, name: 'Show', logo: 'poster.jpg' }]);
  assert.equal(L.hydrateHistoryItem({ kind: 'episode', seriesKey: 's1', logo: 'ep.jpg' }, null, lookup).logo, 'poster.jpg');
  assert.equal(L.hydrateHistoryItem({ kind: 'episode', seriesKey: 'nope', logo: 'ep.jpg' }, null, lookup).logo, 'ep.jpg');
  assert.equal(L.hydrateHistoryItem({ kind: 'vod', seriesKey: 's1', logo: 'v.jpg' }, null, lookup).logo, 'v.jpg');
});

test('createSeriesLookup resolves by key, Xtream id and name (first name wins)', () => {
  const a = { id: 'series:1', seriesId: 1, name: 'Dup' }, b = { id: 'series:2', seriesId: 2, name: 'Dup' };
  const find = L.createSeriesLookup([a, b]);
  assert.equal(find({ seriesKey: 'series:2' }), b);
  assert.equal(find({ seriesId: 1 }), a);
  assert.equal(find({ seriesName: 'Dup' }), a);
  assert.equal(find({ seriesKey: 'x', seriesId: 2 }), b);
  assert.equal(find({}), null);
  assert.equal(L.createSeriesLookup([])({ seriesName: 'x' }), null);
});

test('sanitizers drop corrupt stored data instead of crashing the app', () => {
  assert.deepEqual(L.sanitizeHistory('nope'), []);
  assert.deepEqual(L.sanitizeHistory([null, 5, 'x', { id: 'a' }, { name: 'no id' }, [], { id: 'b' }]).map(x => x.id), ['a', 'b']);
  assert.equal(L.sanitizeHistory(Array.from({ length: 600 }, (_, i) => ({ id: 'h' + i }))).length, L.HISTORY_LIMIT);
  assert.deepEqual(L.sanitizeFavorites(['a', 3, null, '', 'b', {}]), ['a', 'b']);
  assert.deepEqual(L.sanitizeFavorites({}), []);
  assert.deepEqual(L.sanitizeProgressMap([1]), {});
  assert.deepEqual(L.sanitizeProgressMap({ a: { pos: 1 }, b: 5, c: null, d: [] }), { a: { pos: 1 } });
  const evil = JSON.parse('{"__proto__":{"x":1},"ok":{"pos":1}}');
  const clean = L.sanitizeProgressMap(evil);
  assert.deepEqual(Object.keys(clean), ['ok']);
  assert.equal(Object.getPrototypeOf(clean), Object.prototype);
});

// ---- loadWatchState -------------------------------------------------------------------------------------------------------
function stateStore(values) {
  const backend = S.memoryBackend();
  for (const [k, v] of Object.entries(values)) backend.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  const log = [];
  return { store: S.createStore(backend, { report: (level, message, details) => log.push({ level, message, details }) }), log };
}

test('loadWatchState reads the four stores, drops unusable entries and says what it dropped', () => {
  const { store, log } = stateStore({
    fav: ['a', '', 5, null, 'b'],
    watchHistory: [{ id: 'h1' }, null, 'x', { name: 'no id' }, [], { id: 'h2' }],
    watchProg: '{"__proto__":{"pos":1},"a":{"pos":10},"b":5,"c":null,"d":[1]}',
    seriesLast: { 's:1': { epId: 'e' }, bad: 'str' }
  });
  const s = L.loadWatchState(store);
  assert.deepEqual([...s.fav], ['a', 'b']);
  assert.deepEqual(s.history.map(h => h.id), ['h1', 'h2']);
  assert.deepEqual(s.watchProg, { a: { pos: 10 } });
  assert.deepEqual(s.seriesLast, { 's:1': { epId: 'e' } });
  assert.equal(Object.getPrototypeOf(s.watchProg), Object.prototype);
  assert.equal({}.pos, undefined, 'a __proto__ key in saved data pollutes nothing');
  assert.deepEqual(s.issues.map(i => i.message), [
    'Dropped 3 unusable entries from the saved "fav"',
    'Dropped 4 unusable entries from the saved "watchHistory"',
    'Dropped 4 unusable entries from the saved "watchProg"',
    'Dropped 1 unusable entry from the saved "seriesLast"'
  ]);
  assert.equal(log.length, 0, 'the JSON itself was fine, so the store stays quiet');
});

test('loadWatchState on empty, damaged and wrong-shaped storage gives a clean, independent state', () => {
  const fresh = L.loadWatchState(stateStore({}).store);
  assert.deepEqual([fresh.fav.size, fresh.history, fresh.watchProg, fresh.seriesLast, fresh.issues], [0, [], {}, {}, []]);
  const { store, log } = stateStore({ fav: '{broken', watchHistory: { a: 1 }, watchProg: [1, 2], seriesLast: '"text"' });
  const s = L.loadWatchState(store);
  assert.deepEqual([s.fav.size, s.history, s.watchProg, s.seriesLast, s.issues], [0, [], {}, {}, []]);
  assert.equal(log.length, 4, 'the store reports each damaged key');
  assert.ok(log.every(l => l.level === 'WARN'));
  const other = L.loadWatchState(stateStore({}).store);
  fresh.fav.add('x');
  fresh.watchProg.k = { pos: 1 };
  assert.equal(other.fav.size, 0);
  assert.deepEqual(other.watchProg, {}, 'states never share containers');
  const long = L.loadWatchState(stateStore({ watchHistory: Array.from({ length: 300 }, (_, i) => ({ id: `h${i}` })) }).store);
  assert.equal(long.history.length, L.HISTORY_LIMIT);
  assert.equal(long.history[0].id, 'h0');
  assert.deepEqual(long.issues, [], 'a long but healthy history is not damage');
});

// ---- sectionView: every lookup must equal the full scan render() used to do ----------------------------------------------
const bruteFav = (pool, fav) => pool.filter(it => L.isFav(fav, it));
function bruteContinue(pool, kind, prog, last) {
  if (kind === 'vod') return pool.filter(m => { const p = L.getProg(prog, m); return p && !p.completed && p.pos >= 5; });
  if (kind === 'series') return pool.filter(s => Boolean(last[s.id]));
  return [];
}
function sameItems(actual, expected, message) {
  assert.equal(actual.length, expected.length, `${message}: length`);
  for (let i = 0; i < expected.length; i++) if (actual[i] !== expected[i]) assert.fail(`${message}: item ${i} differs`);
}
const GROUPS = ['A', 'B', 'مصرية', '', undefined, 'Group With Spaces'];

/** Pools with the awkward shapes real playlists have: duplicate ids, shared urls, id === url, url-only and id-only items. */
function randomPool(r, n, kind) {
  const pool = [];
  for (let i = 0; i < n; i++) {
    const roll = r();
    const item = { id: `${kind}:${Math.floor(r() * n * 0.9)}`, name: `n${i}`, group: pick(r, GROUPS) };
    if (roll < 0.75) item.url = `http://h/${kind}/${Math.floor(r() * n * 0.9)}.mp4`;
    if (roll > 0.8 && roll < 0.85) item.url = item.id;
    if (roll > 0.9) { delete item.id; item.url = `http://h/only/${i}`; }
    pool.push(item);
  }
  return pool;
}
function randomWatchData(r, pool, density = 0.08) {
  const keysOf = it => [it.id, it.url].filter(Boolean);
  const some = (p, extra) => { const out = []; for (const it of pool) if (r() < p) out.push(pick(r, keysOf(it))); out.push(...extra); return out; };
  const fav = new Set(some(density, ['nothing', '', 'vod:999999']));
  const watchProg = {}, seriesLast = {};
  const oddProgress = [{ pos: 10 }, { pos: 5 }, { pos: 4.9 }, { pos: 100, completed: true }, {}, { pos: '7' }, { pos: 3, completed: false }];
  for (const k of some(density, ['junk', 'vod:999999'])) watchProg[k] = pick(r, oddProgress);
  const oddSeries = [{ epId: 'e' }, { epId: 'f', pct: 50 }, null, 0, '', { completed: true }];
  for (const k of some(density, ['junk'])) seriesLast[k] = pick(r, oddSeries);
  return { fav, watchProg, seriesLast };
}

test('sectionView equals the brute-force scans on random catalogs (duplicates, shared urls, id-less items)', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed);
    const n = pick(r, [0, 1, 2, 5, 60, 400]);
    for (const kind of ['vod', 'series', 'live']) {
      const pool = randomPool(r, n, kind), { fav, watchProg, seriesLast } = randomWatchData(r, pool);
      const v = L.sectionView(pool), tag = `seed ${seed} ${kind} n=${n}`;
      sameItems(v.favoriteItems(fav), bruteFav(pool, fav), `${tag} favourites`);
      assert.equal(v.favoriteCount(fav), bruteFav(pool, fav).length, `${tag} favourite count`);
      const cont = bruteContinue(pool, kind, watchProg, seriesLast);
      sameItems(v.continueItems(kind, watchProg, seriesLast), cont, `${tag} continue`);
      assert.equal(v.continueCount(kind, watchProg, seriesLast), cont.length, `${tag} continue count`);
      for (const g of GROUPS.concat(['unknown group'])) sameItems(v.byGroup(g), pool.filter(it => it.group === g), `${tag} group ${JSON.stringify(g)}`);
    }
  }
});

test('sectionView: hand-checked cases for the quirks of the old scans', () => {
  const pool = [
    { id: 'm:1', url: 'http://u/1', group: 'A' },
    { id: 'm:1', url: 'http://u/dup', group: 'B' },
    { id: 'm:2', url: 'http://u/shared', group: 'A' },
    { id: 'm:3', url: 'http://u/shared', group: 'A' },
    { url: 'http://u/only', group: 'B' },
    { id: 'http://u/6', url: 'http://u/6', group: 'A' }
  ];
  const v = L.sectionView(pool);
  assert.deepEqual(v.favoriteItems(new Set(['m:1'])), [pool[0], pool[1]], 'a duplicated id counts both entries, in catalog order');
  assert.deepEqual(v.favoriteItems(new Set(['http://u/shared'])), [pool[2], pool[3]], 'legacy url favourites match every item with that url');
  assert.deepEqual(v.favoriteItems(new Set(['http://u/only'])), [pool[4]], 'url-only items are favourited by url');
  assert.equal(v.favoriteCount(new Set(['http://u/6'])), 1, 'id === url is one item, not two');
  assert.equal(v.favoriteCount(new Set(['m:3', 'http://u/shared'])), 2, 'two favourite keys for the same items count the items once');
  assert.equal(v.favoriteCount(new Set(['m:9'])), 0);
  assert.equal(v.favoriteCount(new Set()), 0);
  assert.deepEqual([v.favoriteItems(null), v.favoriteItems(undefined)], [[], []]);
  const prog = { 'm:2': { pos: 5 }, 'http://u/dup': { pos: 9 }, 'm:3': { pos: 4.99 }, 'http://u/6': { pos: 50, completed: true } };
  assert.deepEqual(v.continueItems('vod', prog, {}), [pool[1], pool[2]], 'position >= 5 s and not completed; found by url too');
  assert.equal(v.continueCount('vod', prog, {}), 2);
  assert.deepEqual(v.continueItems('series', {}, { 'm:3': { epId: 'x' }, 'm:2': null, 'm:1': { epId: 'y' } }), [pool[0], pool[1], pool[3]], 'series: any remembered episode, ids only');
  assert.deepEqual([v.continueItems('live', prog, { 'm:1': { epId: 'x' } }), v.continueItems('vod', null, null), v.continueItems('series', null, null)], [[], [], []]);
  assert.deepEqual(v.byGroup('A'), [pool[0], pool[2], pool[3], pool[5]]);
  assert.deepEqual(v.byGroup('nope'), []);
  assert.throws(() => v.byGroup('nope').push(1), 'the shared empty list is frozen');
});

test('sectionView is cached per array, follows its length, and tolerates holes and non-arrays', () => {
  const pool = [{ id: 'a', group: 'g' }];
  const v1 = L.sectionView(pool);
  assert.equal(L.sectionView(pool), v1, 'the same array gets the same view');
  assert.equal(v1.byGroup('g').length, 1);
  assert.equal(v1.favoriteCount(new Set(['b'])), 0);
  pool.push({ id: 'b', group: 'g' });
  const v2 = L.sectionView(pool);
  assert.notEqual(v2, v1, 'an array that grew is indexed again');
  assert.equal(v2.favoriteCount(new Set(['b'])), 1);
  assert.equal(v2.byGroup('g').length, 2);
  assert.notEqual(L.sectionView([{ id: 'a', group: 'g' }]), v1, 'another array, another view');
  for (const bad of [null, undefined, 'text', {}]) {
    const v = L.sectionView(bad);
    assert.deepEqual([v.favoriteCount(new Set(['a'])), v.continueCount('vod', { a: { pos: 9 } }, {}), v.byGroup('g')], [0, 0, []]);
  }
  const holes = L.sectionView([null, { id: 'a' }, undefined, { url: 'u' }]);
  assert.deepEqual(holes.favoriteItems(new Set(['a', 'u'])).map(x => x.id || x.url), ['a', 'u']);
  assert.equal(holes.continueCount('vod', { a: { pos: 8 } }, {}), 1);
});

test('dropViews() forgets the cached lookups; the next call rebuilds them with the same answers', () => {
  const pool = [{ id: 'a', group: 'g' }, { id: 'b', group: 'g' }, { id: 'c', group: 'h' }];
  L.dropViews();
  const first = L.sectionView(pool);
  assert.equal(L.sectionView(pool), first);
  assert.equal(first.byGroup('g').length, 2);
  const other = [{ id: 'z', group: 'g' }];
  L.sectionView(other);
  assert.equal(L.dropViews(), 2, 'both live views are counted');
  const again = L.sectionView(pool);
  assert.notEqual(again, first, 'rebuilt, not served from the old cache');
  assert.deepEqual(again.byGroup('g').map(x => x.id), ['a', 'b']);
  assert.equal(again.favoriteCount(new Set(['c'])), 1);
  assert.equal(L.dropViews(), 1, 'only the rebuilt one is alive');
  assert.equal(L.dropViews(), 0, 'nothing left to drop');
});

test('the lookup maps are only built when favourites or watch progress exist', () => {
  let reads = 0;
  const pool = Array.from({ length: 50 }, (_, i) => ({ get id() { reads++; return 'i' + i; }, get url() { reads++; return 'u' + i; }, group: 'g' }));
  const v = L.sectionView(pool);
  assert.equal(v.continueCount('vod', {}, {}), 0);
  assert.equal(v.continueCount('series', {}, { a: null, b: 0 }), 0, 'series without a remembered episode');
  assert.equal(v.favoriteCount(new Set()), 0);
  assert.deepEqual(v.favoriteItems(new Set()), []);
  assert.equal(reads, 0, 'nothing was indexed for empty state');
  assert.equal(v.continueCount('vod', { i3: { pos: 20 } }, {}), 1);
  assert.ok(reads >= 50, 'the first real lookup builds the maps');
  const built = reads;
  assert.equal(v.continueCount('series', {}, { i7: { epId: 'e' } }), 1);
  assert.equal(v.favoriteCount(new Set(['u9'])), 1);
  assert.equal(reads, built, 'and they are reused');
});

test('sectionView stays fast on a large catalog (and beats the scans it replaces)', () => {
  const r = rng(5), n = 60000;
  const pool = randomPool(r, n, 'vod'), { fav, watchProg, seriesLast } = randomWatchData(r, pool, 0.005); // ~300 favourites and progress entries
  const t0 = performance.now();
  const count = L.sectionView(pool).favoriteCount(fav);
  const build = performance.now() - t0;
  const t1 = performance.now();
  for (let i = 0; i < 200; i++) {
    L.sectionView(pool).favoriteCount(fav);
    L.sectionView(pool).continueCount('vod', watchProg, seriesLast);
    L.sectionView(pool).byGroup('A');
  }
  const perRender = (performance.now() - t1) / 200;
  const t2 = performance.now();
  for (let i = 0; i < 20; i++) { bruteFav(pool, fav).length; bruteContinue(pool, 'vod', watchProg, seriesLast).length; pool.filter(it => it.group === 'A'); }
  const brute = (performance.now() - t2) / 20;
  assert.equal(count, bruteFav(pool, fav).length);
  assert.ok(build < 400, `first use (maps for ${n} items) took ${build.toFixed(1)} ms`);
  assert.ok(perRender < 3, `a render's lookups took ${perRender.toFixed(2)} ms`);
  assert.ok(perRender < brute, `lookups ${perRender.toFixed(2)} ms vs scans ${brute.toFixed(2)} ms`);
});
