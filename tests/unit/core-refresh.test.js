'use strict';
// A provider list that fails must not replace the good cached section; one junk row must not take a list down.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../js/core/catalog.js');
const fx = require('./core-fixtures.js');

const ok = value => ({ ok: true, value, why: '' });
const down = why => ({ ok: false, value: undefined, why });

// ---- the mappers the app used inline before they were extracted (verbatim, for the golden comparison) ----------------------------
const legacy = {
  vod: (s, catMap) => {
    const ext = String(s.container_extension || 'mp4').replace(/^\./, '');
    const name = String(s.name || s.title || `Movie ${s.stream_id}`).trim();
    const rating = s.rating && Number(s.rating) > 0 ? String(Number(s.rating).toFixed(1)).replace(/\.0$/, '') : '';
    const yrMatch = name.match(/\b(19\d{2}|20\d{2})\b/);
    return { id: `vod:${s.stream_id}`, sId: s.stream_id, name, logo: s.stream_icon || '', group: catMap.get(String(s.category_id)) || 'Movies', ext, file: `${name}.${ext} ${s.stream_id}.${ext}`, rating, year: s.year || (yrMatch ? yrMatch[1] : '') };
  },
  live: (s, catMap) => ({ id: `live:${s.stream_id}`, sId: s.stream_id, name: String(s.name || `Channel ${s.stream_id}`).trim(), logo: s.stream_icon || '', group: catMap.get(String(s.category_id)) || 'Live TV' }),
  series: (s, catMap) => {
    const name = String(s.name || s.title || `Series ${s.series_id}`).trim();
    const rating = s.rating && Number(s.rating) > 0 ? String(Number(s.rating).toFixed(1)).replace(/\.0$/, '') : '';
    const yr = String(s.releaseDate || s.year || '').slice(0, 4);
    return { id: `series:${s.series_id}`, seriesId: s.series_id, name, logo: s.cover || s.stream_icon || '', group: catMap.get(String(s.category_id)) || 'Series', genre: s.genre || '', rating, year: /^\d{4}$/.test(yr) ? yr : '', file: name };
  }
};
const ID_KEY = { vod: 'stream_id', live: 'stream_id', series: 'series_id' };

function randomRows(kind, r, n) {
  const pick = fx.pick;
  const names = ['Midnight Harbor (2019)', 'الأسد الملك', 'Dark Knight 2008', '  padded  ', 'Wonder Woman 1984', 'X', 'Ça va ?', 'S01E02 Pilot'];
  return Array.from({ length: n }, (_, i) => {
    const row = { [ID_KEY[kind]]: r() < 0.5 ? 1000 + i : String(1000 + i), category_id: r() < 0.7 ? pick(r, [1, 2, '3', 40]) : undefined };
    if (r() < 0.85) row.name = pick(r, names); else row.title = pick(r, names);
    if (r() < 0.6) row[kind === 'series' ? 'cover' : 'stream_icon'] = `http://img/${i}.jpg`;
    if (r() < 0.6) row.rating = pick(r, [7.5, '8.1', '0', 0, '', 'n/a', '5', 9.04, '7.0']);
    if (r() < 0.5) row.container_extension = pick(r, ['mp4', '.mkv', 'avi']);
    if (r() < 0.5) row.year = pick(r, ['2019', 2020, '', undefined]);
    if (r() < 0.4) row.releaseDate = pick(r, ['2018-05-01', '2021', 'soon', '']);
    if (r() < 0.4) row.genre = pick(r, ['Drama', 'Action / Crime', '']);
    return row;
  });
}
const CATS = [{ category_id: 1, category_name: 'Action' }, { category_id: '2', category_name: 'Top 100 IMDB | افضل 100 فيلم' }, { category_id: 3, category_name: 'EG | مسلسلات مصرية' }];

test('well-formed lists map exactly as the inline mappers did (golden, 3 x 400 random rows)', () => {
  const r = fx.rng(11);
  const catMap = new Map(CATS.map(c => [String(c.category_id), c.category_name]));
  for (const kind of ['vod', 'live', 'series']) {
    const rows = randomRows(kind, r, 400);
    const got = C.xtreamSection(kind, ok(rows), ok(CATS));
    assert.deepEqual(got.items, rows.map(s => legacy[kind](s, catMap)), kind);
    assert.deepEqual([got.failed, got.degraded, got.skipped, got.skippedCats], ['', '', 0, 0]);
  }
});

test('an object keyed by id (PHP arrays with gaps) is a list too', () => {
  const rows = { 0: { stream_id: 1, name: 'A' }, 2: { stream_id: 2, name: 'B' } };
  const got = C.xtreamSection('vod', ok(rows), ok([]));
  assert.deepEqual(got.items.map(i => i.name), ['A', 'B']);
  assert.equal(got.failed, '');
});

// ---- what counts as a failed answer ---------------------------------------------------------------------------------------------
test('readAnswer tells a healthy empty list from every way of not answering', () => {
  assert.deepEqual(C.readAnswer(ok([])), { state: 'ok', rows: [], why: '' });
  assert.deepEqual(C.readAnswer(ok({})), { state: 'ok', rows: [], why: '' }, 'an empty PHP array can arrive as {}');
  assert.equal(C.readAnswer(ok([{ stream_id: 1 }])).state, 'ok');
  assert.deepEqual(C.readAnswer(down('HTTP 503')), { state: 'failed', rows: [], why: 'HTTP 503' });
  assert.deepEqual(C.readAnswer({ ok: false }), { state: 'failed', rows: [], why: 'no answer' });
  assert.deepEqual(C.readAnswer(undefined), { state: 'failed', rows: [], why: 'no answer' });
  for (const [label, value, why] of [['not JSON', undefined, 'not JSON'], ['JSON null', null, 'not JSON'], ['false', false, 'unexpected answer'], ['0', 0, 'unexpected answer'], ['a string', 'Access denied', 'unexpected answer'], ['an error object', { error: 'nope', code: 7 }, 'unexpected answer'], ['true', true, 'unexpected answer']]) {
    assert.deepEqual(C.readAnswer(ok(value)), { state: 'failed', rows: [], why }, label);
  }
});

test('a list is failed when nothing in it is usable, and empty when the provider says so', () => {
  assert.equal(C.xtreamSection('live', ok([]), ok(CATS)).failed, '', 'a healthy empty list is not a failure');
  assert.equal(C.xtreamSection('live', ok([null, 7, 'x', [], {}]), ok(CATS)).failed, 'no usable rows');
  assert.equal(C.xtreamSection('vod', ok({ user_info: { auth: 1 }, server_info: {} }), ok(CATS)).failed, 'no usable rows', 'a login echo is not a movie list');
  assert.equal(C.xtreamSection('vod', down('HTTP 500'), ok(CATS)).failed, 'HTTP 500');
  assert.equal(C.xtreamSection('series', ok('<html>blocked</html>'), ok(CATS)).failed, 'unexpected answer');
  const failed = C.xtreamSection('series', down('HTTP 429'), ok(CATS));
  assert.deepEqual(failed.items, []);
});

test('junk rows are skipped and counted; the good ones stay (null rows used to abort the whole refresh)', () => {
  const real = [{ stream_id: 1, name: 'One' }, { stream_id: 2, name: 'Two' }];
  const junk = [null, undefined, 7, 'text', [], {}, { stream_id: null, name: 'x' }, { stream_id: '', name: 'y' }, { name: { nested: 1 } }, { stream_id: NaN }, { stream_id: {} }];
  const got = C.xtreamSection('vod', ok([junk[0], real[0], junk[1], junk[2], real[1], ...junk.slice(3)]), ok(CATS));
  assert.deepEqual(got.items.map(i => i.id), ['vod:1', 'vod:2']);
  assert.equal(got.skipped, junk.length);
  assert.equal(got.failed, '');
  const odd = C.xtreamSection('vod', ok([{ stream_id: 9, name: { x: 1 }, stream_icon: { u: 1 }, rating: { r: 1 }, year: { y: 1 }, container_extension: ['mp4'] }]), ok(CATS));
  assert.deepEqual(odd.items[0], { id: 'vod:9', sId: 9, name: 'Movie 9', logo: '', group: 'Movies', ext: 'mp4', file: 'Movie 9.mp4 9.mp4', rating: '', year: '' }, 'wrong-typed fields fall back instead of leaking "[object Object]"');
});

test('categories: junk rows are skipped, and a failed categories answer only degrades the group names', () => {
  const rows = [{ stream_id: 1, name: 'A', category_id: 5 }];
  const some = C.xtreamSection('live', ok(rows), ok([{ category_id: 5, category_name: 'News' }, null, { category_id: null, category_name: 'x' }, { category_id: 6 }, { category_id: 7, category_name: {} }]));
  assert.deepEqual([some.items[0].group, some.skippedCats, some.degraded, some.failed], ['News', 4, '', '']);
  const none = C.xtreamSection('live', ok(rows), down('HTTP 404'));
  assert.deepEqual([none.items[0].group, none.degraded, none.failed, none.items.length], ['Live TV', 'HTTP 404', '', 1]);
  assert.equal(C.xtreamSection('live', ok(rows), ok('html')).degraded, 'unexpected answer');
});

// ---- merging with what the app had --------------------------------------------------------------------------------------------------
const item = (id, group) => ({ id, sId: id, name: id, group });
const PREV = { live: [item('l1', 'News'), item('l2', 'Sport')], vod: [item('v1', 'Action')], series: [item('s1', 'Drama')] };
const FRESH = { live: [item('l9', 'Live TV')], vod: [item('v8', 'Movies'), item('v9', 'Movies')], series: [] };

test('a failed section keeps its saved content, the others update', () => {
  const r = C.mergeSections(PREV, FRESH, { live: 'HTTP 503' });
  assert.deepEqual(r.catalog.live, PREV.live);
  assert.deepEqual(r.catalog.vod, FRESH.vod);
  assert.deepEqual(r.catalog.series, [], 'a healthy provider with no series: accepted');
  assert.deepEqual([r.kept, r.missing], [['live'], ['live']]);
});

test('every section can fail at once; the result is the saved catalog, all of it reported missing', () => {
  const r = C.mergeSections(PREV, { live: [], vod: [], series: [] }, { live: 'a', vod: 'b', series: 'c' });
  assert.deepEqual(r.catalog, PREV);
  assert.deepEqual(r.kept, ['live', 'vod', 'series']);
  assert.deepEqual(r.missing, ['live', 'vod', 'series']);
});

test('nothing saved (first run) or another account: a failed section stays empty, but is still reported missing', () => {
  const first = C.mergeSections({ live: [], vod: [], series: [] }, { live: [], vod: FRESH.vod, series: [] }, { live: 'HTTP 500' });
  assert.deepEqual([first.catalog.live, first.kept, first.missing], [[], [], ['live']]);
  const nothing = C.mergeSections(null, FRESH, { vod: 'x' });
  assert.deepEqual([nothing.catalog.vod.length, nothing.kept, nothing.missing], [2, [], ['vod']]);
  const other = C.mergeSections(PREV, { live: [], vod: FRESH.vod, series: [] }, { live: 'HTTP 500' }, { sameAccount: false });
  assert.deepEqual([other.catalog.live, other.kept, other.missing], [[], [], ['live']], 'the saved channels belong to another login');
});

test('degraded categories: the new items arrive, old group names are kept by id, the cache is not marked incomplete', () => {
  const next = { live: [item('l1', 'Live TV'), item('l3', 'Live TV')], vod: [], series: [] };
  const r = C.mergeSections(PREV, next, {}, { degraded: { live: 'HTTP 500' } });
  assert.deepEqual(r.catalog.live.map(i => [i.id, i.group]), [['l1', 'News'], ['l3', 'Live TV']]);
  assert.deepEqual([r.kept, r.missing], [[], []]);
  const other = C.mergeSections(PREV, next, {}, { degraded: { live: 'x' }, sameAccount: false });
  assert.equal(other.catalog.live[0].group, 'Live TV', 'another account: nothing to inherit');
  const plain = C.mergeSections(PREV, next, {});
  assert.equal(plain.catalog.live[0].group, 'Live TV', 'without a degraded flag the provider\'s groups are taken as they are');
  assert.equal(next.live[0].group, 'Live TV', 'the input is left alone');
});

test('a section that was not asked for keeps the saved list and is not reported (a refresh of only what is due)', () => {
  const r = C.mergeSections(PREV, { live: FRESH.live, vod: [], series: [] }, {}, { skipped: ['vod', 'series'] });
  assert.equal(r.catalog.live, FRESH.live, 'the asked-for section takes the new list');
  assert.equal(r.catalog.vod, PREV.vod);
  assert.equal(r.catalog.series, PREV.series);
  assert.deepEqual([r.kept, r.missing], [[], []]);
  const failed = C.mergeSections(PREV, { live: [], vod: [], series: [] }, { live: 'HTTP 503' }, { skipped: ['vod', 'series'] });
  assert.deepEqual([failed.catalog.live, failed.kept, failed.missing], [PREV.live, ['live'], ['live']], 'the asked-for section that fails keeps its list');
  const other = C.mergeSections(PREV, { live: FRESH.live, vod: [], series: [] }, {}, { skipped: ['vod'], sameAccount: false });
  assert.deepEqual([other.catalog.vod, other.missing], [[], ['vod']], 'another login: the saved list cannot be kept, and the cache says it lacks it');
});

test('property: a section is empty only when the provider said so, or when it failed (or was not asked for) and nothing could be kept', () => {
  const r = fx.rng(77);
  for (let n = 0; n < 500; n++) {
    const mk = () => Array.from({ length: Math.floor(r() * 3) }, (_, i) => item(`x${i}`, 'g'));
    const prev = { live: mk(), vod: mk(), series: mk() }, next = { live: mk(), vod: mk(), series: mk() };
    const failed = {}, skipped = [];
    for (const s of C.SECTIONS) { if (r() < 0.3) skipped.push(s); else if (r() < 0.4) failed[s] = 'HTTP 5xx'; }
    const same = r() < 0.7;
    const out = C.mergeSections(prev, next, failed, { sameAccount: same, skipped });
    for (const s of C.SECTIONS) {
      if (skipped.includes(s)) { assert.equal(out.catalog[s], same ? prev[s] : out.catalog[s]); continue; }
      if (out.catalog[s].length === 0) assert.ok(failed[s] ? !(same && prev[s].length) : next[s].length === 0, `${s}: empty although saved content could be kept`);
      if (failed[s] && same && prev[s].length) assert.equal(out.catalog[s], prev[s]);
      if (!failed[s]) assert.equal(out.catalog[s], next[s]);
    }
    assert.deepEqual(out.missing, C.SECTIONS.filter(s => failed[s] || (!same && skipped.includes(s))));
    assert.ok(out.kept.every(s => out.missing.includes(s)));
  }
});

test('mergeSections tolerates anything', () => {
  for (const bad of [undefined, null, 5, 'x', [], { live: 'nope', vod: null, series: 7 }]) {
    assert.doesNotThrow(() => C.mergeSections(bad, bad, bad, bad));
    const r = C.mergeSections(bad, bad, bad);
    assert.deepEqual(Object.keys(r.catalog), ['live', 'vod', 'series']);
    assert.ok(Object.values(r.catalog).every(Array.isArray));
  }
});

test('kept items get the new login: serialised items drop their urls, hydrate rebuilds them', () => {
  const oldXs = { base: 'http://p:80', user: 'u', pass: 'OLD', primaryExt: 'm3u8', altExt: '' };
  const newXs = { ...oldXs, pass: 'NEW' };
  const shown = C.hydrate({ live: [{ id: 'live:7', sId: 7, name: 'Chan', group: 'News' }], vod: [], series: [] }, oldXs);
  assert.match(shown.live[0].url, /OLD/);
  const saved = C.serialize(shown, oldXs);
  assert.ok(!('url' in saved.live[0]));
  const merged = C.mergeSections(saved, { live: [], vod: [], series: [] }, { live: 'HTTP 503' });
  const now = C.hydrate(merged.catalog, newXs);
  assert.match(now.live[0].url, /NEW/);
  assert.ok(!/OLD/.test(now.live[0].url), 'the old password is not carried over');
});

test('sameAccount compares server and user, not the password or the spelling of the address', () => {
  const a = { base: 'http://Host:8080/', user: 'bob', pass: '1' };
  assert.equal(C.sameAccount(a, { base: 'http://host:8080', user: 'bob', pass: '2' }), true);
  assert.equal(C.sameAccount(a, { base: 'http://host:8080', user: 'alice' }), false);
  assert.equal(C.sameAccount(a, { base: 'http://other:8080', user: 'bob' }), false);
  for (const bad of [null, undefined, {}, { base: '', user: '' }, { base: 5, user: 'bob' }]) {
    assert.equal(C.sameAccount(a, bad), false);
    assert.equal(C.sameAccount(bad, a), false);
  }
  assert.equal(C.sameAccount(null, null), false, 'two M3U catalogs have no account to compare');
});

// ---- the cache payload ----------------------------------------------------------------------------------------------------------
test('persistPayload: stamped now, with its source; a catalog that lacks sections names them', () => {
  const cat = { live: [], vod: [item('v1', 'g')], series: [] };
  const xs = { base: 'http://p:80', user: 'u', pass: 'x' };
  assert.deepEqual(Object.keys(C.persistPayload(cat, null, 1234)).sort(), ['live', 'savedAt', 'series', 'source', 'vod', 'xtSession']);
  assert.equal(C.persistPayload(cat, null, 1234).savedAt, 1234);
  assert.equal(C.persistPayload(cat, null, 1234).source, 'm3u', 'no session: the playlist is an M3U one');
  assert.equal(C.persistPayload(cat, xs, 1234).source, 'xtream', 'a session: the lists came from player_api');
  assert.equal(C.persistPayload(cat, xs, 1234, { source: 'm3u' }).source, 'm3u', 'an explicit source wins');
  assert.equal(C.persistPayload(cat, xs, 1234, { source: 'weird' }).source, 'xtream', 'an unknown one is ignored');
  assert.ok(!('partial' in C.persistPayload(cat, null, 1234, { partial: [] })), 'an empty partial list is a complete catalog');
  const partial = C.persistPayload(cat, null, 1234, { partial: ['live', 'bogus'] });
  assert.deepEqual([partial.savedAt, partial.partial], [1234, ['live']], 'what did arrive is fresh; only the missing sections are asked for again');
  assert.deepEqual(C.partialOf(partial), ['live']);
  for (const bad of [null, undefined, {}, { partial: 'live' }, { partial: [1, null] }, 5]) assert.deepEqual(C.partialOf(bad), []);
  assert.deepEqual(C.partialOf({ partial: ['series', 'x', 'vod'] }), ['series', 'vod']);
  const back = C.hydrate(partial, null);
  assert.ok(!('partial' in back) && !('source' in back), 'hydrate ignores the markers');
});

test('fastBootSnapshot says where the catalog came from', () => {
  const xs = { base: 'http://p:80', user: 'u', pass: 'x' };
  assert.equal(C.fastBootSnapshot({ live: [], vod: [item('v1', 'g')], series: [] }, xs).source, 'xtream');
  assert.equal(C.fastBootSnapshot({ live: [], vod: [item('v1', 'g')], series: [] }, null).source, 'm3u');
});

test('labels and failure texts for the log', () => {
  assert.equal(C.sectionLabels(['live']), 'Live TV');
  assert.equal(C.sectionLabels(['live', 'series']), 'Live TV and Series');
  assert.equal(C.sectionLabels(['live', 'vod', 'series']), 'Live TV, Movies and Series');
  assert.equal(C.sectionLabels([]), '');
  assert.equal(C.describeFailure('live', 'HTTP 503'), 'get_live_streams: HTTP 503');
  assert.equal(C.describeFailure('series', 'not JSON'), 'get_series: not JSON');
  assert.equal(C.describeFailure('vod', 'x'), 'get_vod_streams: x');
});

// ---- fuzz ----------------------------------------------------------------------------------------------------------------------------
test('fuzz: any JSON value as an answer never throws and never yields a non-array', () => {
  const r = fx.rng(5);
  const values = [];
  const gen = (d = 0) => {
    const k = r();
    if (d > 3 || k < 0.25) return [null, true, false, 0, 7, -1.5, 'text', '', NaN, Infinity][Math.floor(r() * 10)];
    if (k < 0.55) return Array.from({ length: Math.floor(r() * 4) }, () => gen(d + 1));
    return Object.fromEntries(Array.from({ length: Math.floor(r() * 4) }, (_, i) => [['stream_id', 'series_id', 'name', 'category_id', 'x'][Math.floor(r() * 5)] || `k${i}`, gen(d + 1)]));
  };
  for (let i = 0; i < 2000; i++) values.push(gen());
  for (const v of values) {
    for (const kind of ['vod', 'live', 'series']) {
      let s;
      assert.doesNotThrow(() => { s = C.xtreamSection(kind, ok(v), ok(gen())); });
      assert.ok(Array.isArray(s.items) && typeof s.failed === 'string');
      assert.ok(s.items.every(i => typeof i.id === 'string' && typeof i.name === 'string' && typeof i.group === 'string'));
    }
  }
});
