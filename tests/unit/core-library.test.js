'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../js/core/library.js');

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
