'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../js/core/catalog.js');
const S = require('../../js/core/search.js');
const legacy = require('./core-legacy.js');
const fx = require('./core-fixtures.js');

const SESSION = fx.XT_SESSION;

// ---- hydrate ----------------------------------------------------------------------------------------------------------
test('hydrate builds playable Xtream urls from ids and the session', () => {
  const h = C.hydrate({
    live: [{ id: 'live:7', sId: 7, name: 'BBC', logo: 'l.png', group: 'UK' }],
    vod: [{ id: 'vod:9', sId: 9, name: 'Heat', ext: 'mkv', rating: '8.2', year: '1995' }],
    series: [{ id: 'series:3', seriesId: 3, name: 'Dark', genre: 'Drama' }]
  }, SESSION);
  const base = SESSION.base;
  assert.equal(h.live[0].url, `${base}/live/demo_user/demo_pass/7.m3u8`);
  assert.equal(h.live[0].altUrl, `${base}/live/demo_user/demo_pass/7.ts`);
  assert.equal(h.live[0].file, '7.m3u8');
  assert.equal(h.vod[0].url, `${base}/movie/demo_user/demo_pass/9.mkv`);
  assert.equal(h.vod[0].altUrl, `${base}/movie/demo_user/demo_pass/9.mp4`);
  assert.equal(h.vod[0].file, 'Heat.mkv 9.mkv');
  assert.equal(h.vod[0].isVod, true);
  assert.equal(h.vod[0].group, 'Movies');
  assert.equal(h.live[0].group, 'UK');
  assert.equal(h.series[0].episodes, null);
  assert.equal(h.series[0].group, 'Series');
  assert.equal(h.series[0].file, 'Dark');
  assert.equal(h.xtSession, SESSION);
});

test('hydrate escapes credentials, trims the base url and honours missing alt/primary extensions', () => {
  const xs = { base: 'http://h:1///', user: 'a b', pass: 'p&w/d', primaryExt: 'ts', altExt: '' };
  const h = C.hydrate({ live: [{ sId: 5, name: 'x' }], vod: [{ sId: 6, name: 'y', ext: '.mp4' }] }, xs);
  assert.equal(h.live[0].url, 'http://h:1/live/a%20b/p%26w%2Fd/5.ts');
  assert.equal(h.live[0].altUrl, '');
  assert.equal(h.vod[0].url, 'http://h:1/movie/a%20b/p%26w%2Fd/6.mp4');
  assert.equal(h.vod[0].altUrl, 'http://h:1/movie/a%20b/p%26w%2Fd/6.mkv');
});

test('hydrate takes the session from the payload and tolerates empty/odd input', () => {
  const h = C.hydrate({ live: [{ sId: 1, name: 'c' }], xtSession: SESSION });
  assert.ok(h.live[0].url.includes('/live/demo_user/'));
  assert.deepEqual(C.hydrate(null), { live: [], vod: [], series: [], xtSession: null });
  assert.deepEqual(C.hydrate({}), { live: [], vod: [], series: [], xtSession: null });
  const m = C.hydrate({ vod: [{}, { url: 'http://x/y/z.mp4' }], live: [{}], series: [{}] });
  assert.equal(m.vod[0].id, 'vod:0');
  assert.equal(m.vod[1].id, 'http://x/y/z.mp4');
  assert.equal(m.vod[1].file, 'z.mp4');
  assert.equal(m.live[0].id, 'live:0');
  assert.equal(m.live[0].name, 'Channel');
  assert.equal(m.series[0].id, 'm3u-series:0');
});

test('hydrate skips damaged entries and reports them; a cache with nothing usable throws', () => {
  const h = C.hydrate({ live: { not: 'array' }, vod: [null, 5, 'x', { sId: 3, name: 'ok' }, []], series: [undefined, { seriesId: 4, name: 'S', episodes: [null, { id: 'e' }, 7] }] }, SESSION);
  assert.deepEqual(h.live, []);
  assert.equal(h.vod.length, 1);
  assert.equal(h.vod[0].url, `${SESSION.base}/movie/demo_user/demo_pass/3.mp4`);
  assert.equal(h.vod[0].id, 'vod:3');
  assert.equal(h.series.length, 1);
  assert.deepEqual(h.series[0].episodes.map(e => e.id), ['e']);
  assert.deepEqual(h.skipped, { live: 0, vod: 4, series: 1, episodes: 2, sections: ['live'] });
  assert.equal(C.damageText(h.skipped), '4 movies, 1 series, 2 episodes, unreadable list: live');
  assert.equal('skipped' in C.hydrate({ vod: [{ sId: 1 }] }, SESSION), false, 'nothing skipped, nothing to report');
  assert.deepEqual(C.hydrate({ live: [], vod: [], series: [] }, null), { live: [], vod: [], series: [], xtSession: null }, 'an empty catalog is not a damaged one');
  // Nothing usable left: the start-up guard needs the error to drop the cache and load from the provider.
  assert.throws(() => C.hydrate({ live: 'x', vod: 5, series: true }, null), /damaged.*unreadable lists: live, vod, series/);
  assert.throws(() => C.hydrate({ vod: [null, 7] }, null), /no usable entries \(2 movies\)/);
  assert.throws(() => C.hydrate({ vod: [{ sId: 3 }] }, { base: '', user: 'u', pass: 'p' }), /no server address/);
  assert.throws(() => C.hydrate({ vod: [{ sId: 3 }] }, { user: 'u' }), /no server address/);
});

test('hydrate keeps M3U episodes and marks them as VOD with the series name', () => {
  const h = C.hydrate({ series: [{ id: 's', name: 'Show', episodes: [{ id: 'e1', name: 'ep' }] }] });
  assert.deepEqual(h.series[0].episodes, [{ id: 'e1', name: 'ep', isVod: true, seriesName: 'Show' }]);
});

test('hydrate is identical to the previous implementation on a generated Xtream catalog', () => {
  const raw = fx.makeXtreamRaw({ vod: 1500, series: 700, live: 900, seed: 3 });
  assert.deepEqual(C.hydrate(raw, SESSION), legacy.hydrateCatalog(raw, SESSION));
  assert.deepEqual(C.hydrate({ ...raw, xtSession: SESSION }), legacy.hydrateCatalog({ ...raw, xtSession: SESSION }));
});

test('hydrate is identical to the previous implementation on a hydrated M3U catalog', () => {
  const parsed = legacy.parseM3UCatalog(fx.makeM3U(3000));
  assert.deepEqual(C.hydrate(parsed, null), legacy.hydrateCatalog(parsed, null));
});

// ---- serialize / persist ----------------------------------------------------------------------------------------------
test('serialize shrinks Xtream items to ids and round-trips through hydrate', () => {
  const raw = fx.makeXtreamRaw({ vod: 400, series: 200, live: 300, seed: 4 });
  const cat = C.hydrate(raw, SESSION);
  const slim = C.serialize(cat, SESSION);
  assert.equal(slim.xtSession, SESSION);
  assert.deepEqual(Object.keys(slim.live[0]), ['id', 'sId', 'name', 'logo', 'group']);
  assert.ok(!('url' in slim.vod[0]));
  assert.deepEqual(C.serialize(cat, SESSION), legacy.serializeCatalogForDisk(cat, SESSION));
  assert.deepEqual(C.hydrate(JSON.parse(JSON.stringify(slim)), SESSION), cat);
});

test('serialize stores M3U catalogs whole, without an Xtream session', () => {
  const cat = C.fromM3U(fx.makeM3U(100));
  const out = C.serialize(cat, null);
  assert.equal(out.xtSession, null);
  assert.equal(out.live, cat.live);
  assert.deepEqual(C.hydrate(JSON.parse(JSON.stringify(out)), null), C.hydrate(cat, null));
});

test('persistPayload stamps savedAt', () => {
  const p = C.persistPayload({ live: [], vod: [], series: [] }, null, 1234);
  assert.equal(p.savedAt, 1234);
  assert.ok(C.persistPayload({ live: [], vod: [], series: [] }, null).savedAt > 1e12);
});

// ---- fast boot / preferred group ---------------------------------------------------------------------------------------
test('findPreferredVodGroup prefers 2026 Arabic, then IMDb lists', () => {
  const g = names => names.map(group => ({ group }));
  assert.equal(C.findPreferredVodGroup(g(['Action', '2026 Arabic | عربي', 'Top 100 IMDB'])), '2026 Arabic | عربي');
  assert.equal(C.findPreferredVodGroup(g(['Action', 'عربي 2026'])), 'عربي 2026');
  assert.equal(C.findPreferredVodGroup(g(['Action', 'Top 100 IMDB', 'IMDB picks'])), 'Top 100 IMDB');
  assert.equal(C.findPreferredVodGroup(g(['Action', 'My IMDB favourites'])), 'My IMDB favourites');
  assert.equal(C.findPreferredVodGroup(g(['Action', 'Drama'])), 'All');
  assert.equal(C.findPreferredVodGroup([]), 'All');
  assert.equal(C.findPreferredVodGroup(null), 'All');
  const raw = fx.makeXtreamRaw({ vod: 3000, series: 0, live: 0, seed: 8 });
  assert.equal(C.findPreferredVodGroup(raw.vod), legacy.findPreferredVodGroup(raw.vod));
});

test('fastBootSnapshot carries only a small first screen of movies', () => {
  const raw = fx.makeXtreamRaw({ vod: 4000, series: 300, live: 300, seed: 9 });
  const cat = C.hydrate(raw, SESSION);
  const snap = C.fastBootSnapshot(cat, SESSION);
  assert.equal(snap.live.length, 0);
  assert.equal(snap.series.length, 0);
  assert.ok(snap.vod.length > 0 && snap.vod.length <= 220);
  const pref = C.findPreferredVodGroup(cat.vod);
  assert.ok(snap.vod.every(m => m.group === pref || /imdb|افضل/i.test(m.group)));
  assert.ok(!('url' in snap.vod[0]), 'slim ids only');
  const hydrated = C.hydrate(snap, SESSION);
  assert.equal(hydrated.vod[0].url, cat.vod.find(m => m.id === hydrated.vod[0].id).url);
  // No preferred group: the first 160 movies
  const plain = C.hydrate({ vod: Array.from({ length: 500 }, (_, i) => ({ sId: i + 1, name: `m${i}`, group: 'Action' })) }, SESSION);
  assert.equal(C.fastBootSnapshot(plain, SESSION).vod.length, 160);
});

// ---- group index ---------------------------------------------------------------------------------------------------------
test('buildGroupIndex counts items per group once and sorts/pins like before', () => {
  const raw = fx.makeXtreamRaw({ vod: 5000, series: 3000, live: 2000, seed: 12 });
  const cat = C.hydrate(raw, SESSION);
  const idx = C.buildGroupIndex(cat);
  const old = legacy.buildCatalogGroupIndex(cat);
  for (const sec of ['live', 'vod', 'series']) {
    assert.deepEqual({ ...idx[sec].gs }, old[sec].gs, `${sec} counts`);
    assert.deepEqual(idx[sec].pinned, old[sec].pinned, `${sec} pinned`);
    assert.deepEqual(idx[sec].sorted, old[sec].sorted, `${sec} sorted`);
    const sum = Object.values(idx[sec].gs).reduce((a, b) => a + b, 0);
    assert.equal(sum, cat[sec].length);
    assert.equal(idx[sec].total, cat[sec].length);
  }
  assert.deepEqual(idx.totals, { live: 2000, vod: 5000, series: 3000, all: 10000 });
});

test('buildGroupIndex: pinning rules and odd group names', () => {
  const cat = {
    live: [{ group: 'constructor' }, { group: '__proto__' }, { group: 'constructor' }, {}],
    vod: [{ group: 'Top 100 IMDB' }, { group: 'IMDB Picks' }, { group: '2026 Arabic | عربي' }, { group: 'Zeta' }, { group: 'Alpha' }],
    series: [{ group: 'مسلسلات أجنبية EG' }, { group: 'EG | مسلسلات مصرية' }, { group: 'مسلسلات عربية تعرض' }, { group: 'Turkish مصر' }]
  };
  const idx = C.buildGroupIndex(cat);
  assert.equal(idx.live.gs.constructor, 2);
  assert.equal(idx.live.gs['__proto__'], 1);
  assert.equal(idx.live.gs.Other, 1);
  assert.deepEqual(idx.vod.pinned.map(p => p[0]), ['2026 Arabic | عربي', 'Top 100 IMDB']);
  assert.deepEqual(idx.vod.sorted.map(p => p[0]), ['Alpha', 'IMDB Picks', 'Zeta']);
  assert.deepEqual(idx.series.pinned.map(p => p[0]), ['EG | مسلسلات مصرية', 'مسلسلات عربية تعرض']);
  assert.deepEqual(C.buildGroupIndex({}).totals, { live: 0, vod: 0, series: 0, all: 0 });
});

// ---- dedupe ----------------------------------------------------------------------------------------------------------------
test('dedupe keeps the first of identical entries and the same array when nothing is dropped', () => {
  const a = { id: '1', group: 'g', name: 'n' };
  const list = [a, { ...a }, { id: '1', group: 'other', name: 'n' }, { id: '2', group: 'g', name: 'n' }, { ...a }];
  const out = C.dedupe(list);
  assert.deepEqual(out.map(x => x.id + x.group), ['1g', '1other', '2g']);
  assert.equal(out[0], a);
  const clean = [{ id: 'a', group: 'g', name: 'n' }, { id: 'b', group: 'g', name: 'n' }];
  assert.equal(C.dedupe(clean), clean);
  assert.deepEqual(C.dedupe([{ k: 1 }, { k: 1 }, { k: 2 }], x => x.k), [{ k: 1 }, { k: 2 }]);
  assert.deepEqual(C.dedupe([]), []);
});

// ---- M3U classification ------------------------------------------------------------------------------------------------------
test('parseEpisodeName understands S01E02, 1x02 and "Episode N" styles (also Arabic)', () => {
  assert.deepEqual(C.parseEpisodeName('Breaking.Bad.S02E05.Breakage'), { show: 'Breaking Bad', season: 2, episode: 5, sub: 'Breakage' });
  assert.deepEqual(C.parseEpisodeName('Friends - S1 E12 - The One'), { show: 'Friends', season: 1, episode: 12, sub: 'The One' });
  assert.deepEqual(C.parseEpisodeName('Lost 3x07 Title'), { show: 'Lost', season: 3, episode: 7, sub: 'Title' });
  assert.deepEqual(C.parseEpisodeName('Show Episode 5 - Sub'), { show: 'Show', season: 1, episode: 5, sub: '- Sub' });
  assert.deepEqual(C.parseEpisodeName('باب الحارة الحلقة 12'), { show: 'باب الحارة', season: 1, episode: 12, sub: '' });
  assert.equal(C.parseEpisodeName('BBC One HD'), null);
  assert.equal(C.parseEpisodeName('The 100'), null);
  assert.equal(C.parseEpisodeName(''), null);
});

test('classifyEntry: series by episode name, /series/ url or series group; movies by url, extension or group', () => {
  const k = (group, url, ext, episode = null) => C.classifyEntry({ group, url }, ext, episode);
  assert.equal(k('News', 'http://h/x.m3u8', 'm3u8', { show: 's' }), 'series');
  assert.equal(k('News', 'http://h/series/u/p/1.mp4', 'mp4'), 'series');
  assert.equal(k('Series | Drama', 'http://h/u/p/1.mp4', 'mp4'), 'series');
  assert.equal(k('مسلسلات عربية', 'http://h/u/p/1.mp4', 'mp4'), 'series');
  assert.equal(k('Series Live', 'http://h/live/u/p/1.m3u8', 'm3u8'), 'live', 'a /live/ url overrides the group');
  assert.equal(k('News', 'http://h/movie/u/p/1.mkv', 'mkv'), 'vod');
  assert.equal(k('Misc', 'http://h/files/clip.mp4', 'mp4'), 'vod', 'video file outside /live/');
  assert.equal(k('Misc', 'http://h/live/clip.mp4', 'mp4'), 'live');
  assert.equal(k('Movies HD', 'http://h/u/p/1', ''), 'vod');
  assert.equal(k('أفلام أجنبية', 'http://h/u/p/1.m3u8', 'm3u8'), 'vod', 'movie group wins whatever the extension without a /live/ url (unchanged behaviour)');
  assert.equal(k('EN | Movies', 'http://h/live/u/p/9.ts', 'ts'), 'live', 'a channel in a group called Movies is still a channel');
  assert.equal(k('أفلام', 'http://h/live/u/p/9.m3u8', 'm3u8'), 'live');
  assert.equal(k('Movies', 'http://h/movie/u/p/9.mp4', 'mp4'), 'vod');
  assert.equal(k('Movies', 'http://h/u/p/9.ts', 'ts'), 'vod', 'without /live/ in the url the group still decides');
  assert.equal(k('News', 'http://h/u/p/1.m3u8', 'm3u8'), 'live');
  assert.equal(k('Sports', 'http://h/u/p/1.ts', 'ts'), 'live');
});

// ---- fromM3U ------------------------------------------------------------------------------------------------------------------
test('fromM3U equals the previous parser on a generated playlist (CRLF, directives, noise lines)', () => {
  for (const eol of ['\n', '\r\n']) {
    const text = fx.makeM3U(6000, 21, { eol });
    assert.deepEqual(C.fromM3U(text), legacy.parseM3UCatalog(text));
  }
});

test('fromM3U splits live / movies / series and merges episodes', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-logo="a.png" group-title="News",BBC One', 'http://h/live/1.m3u8',
    '#EXTINF:-1 group-title="Movies",Heat (1995)', 'http://h/movie/2.mkv',
    '#EXTINF:-1 tvg-logo="show.png" group-title="Shows",Dark S01E02 Secrets', 'http://h/e/12.mp4',
    '#EXTINF:-1 group-title="Shows",Dark S01E01 Pilot', 'http://h/e/11.mp4',
    '#EXTINF:-1 group-title="Shows",Dark S02E01 Back', 'http://h/e/21.mp4',
    '#EXTINF:-1 group-title="Other Shows",Dark S01E01 Pilot', 'http://h/e/99.mp4'
  ].join('\n');
  const c = C.fromM3U(text);
  assert.equal(c.live.length, 1);
  assert.equal(c.vod.length, 1);
  assert.equal(c.series.length, 2, 'same show name in a different group is a separate series');
  const dark = c.series[0];
  assert.equal(dark.name, 'Dark');
  assert.equal(dark.logo, 'show.png');
  assert.deepEqual(dark.episodes.map(e => e.name), ['S01E01 · Pilot', 'S01E02 · Secrets', 'S02E01 · Back']);
  assert.ok(dark.episodes.every(e => e.logo === 'show.png' && e.seriesKey === dark.id && e.isVod && e.kind === 'episode'));
  assert.equal(dark.episodes[0].group, 'Dark · Season 1');
  assert.equal(c.vod[0].file, 'Heat (1995) 2.mkv');
});

test('fromM3U deliberate improvements: commas in titles, nameless entries, #EXTGRP, duplicates', () => {
  const text = [
    '#EXTINF:-1 group-title="G",Hello, World', 'http://h/a/1.m3u8',
    '#EXTINF:-1 group-title="G",', 'http://h/a/nameless.m3u8',
    '#EXTGRP:Grouped', '#EXTINF:-1,Plain', 'http://h/a/2.m3u8',
    '#EXTINF:-1 group-title="G",Dup', 'http://h/a/3.m3u8',
    '#EXTINF:-1 group-title="G",Dup', 'http://h/a/3.m3u8',
    '#EXTINF:-1 group-title="H",Dup', 'http://h/a/3.m3u8',
    '#EXTINF:-1 group-title="Series",Show S01E01', 'http://h/s/1.mp4',
    '#EXTINF:-1 group-title="Series",Show S01E01', 'http://h/s/1.mp4'
  ].join('\n');
  const c = C.fromM3U(text);
  assert.deepEqual(c.live.map(x => [x.name, x.group]), [['Hello, World', 'G'], ['nameless.m3u8', 'G'], ['Plain', 'Grouped'], ['Dup', 'G'], ['Dup', 'H']]);
  assert.equal(c.series[0].episodes.length, 1);
});

test('fromM3U keeps /live/ entries as channels even in groups called Movies or Series', () => {
  const text = [
    '#EXTINF:-1 group-title="EN | Movies",Movie Channel', 'http://h/live/u/p/1.ts',
    '#EXTINF:-1 group-title="Series",Series Channel HD', 'http://h/live/u/p/2.m3u8',
    '#EXTINF:-1 group-title="EN | Movies",Heat', 'http://h/movie/u/p/3.mp4',
    '#EXTINF:-1 group-title="Movies",Old Film', 'http://h/files/old-film.ts'
  ].join('\n');
  const c = C.fromM3U(text);
  assert.deepEqual(c.live.map(x => x.name), ['Movie Channel', 'Series Channel HD']);
  assert.deepEqual(c.vod.map(x => x.name), ['Heat', 'Old Film']);
  assert.equal(c.series.length, 0);
});

test('fromM3U falls back to the group "Other" and handles empty input', () => {
  assert.equal(C.fromM3U('#EXTINF:-1,X\nhttp://h/x.m3u8').live[0].group, 'Other');
  assert.deepEqual(C.fromM3U(''), { live: [], vod: [], series: [] });
  assert.deepEqual(C.fromM3U('garbage'), { live: [], vod: [], series: [] });
});

test('fromM3U + hydrate + group index handle a 200k-entry playlist', () => {
  const text = fx.makeM3U(200000, 31);
  const t0 = process.hrtime.bigint();
  const parsed = C.fromM3U(text);
  const parseMs = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(parsed.live.length + parsed.vod.length + parsed.series.reduce((n, s) => n + s.episodes.length, 0), 200000);
  const cat = C.hydrate(parsed, null);
  const idx = C.buildGroupIndex(cat);
  assert.equal(idx.totals.live + idx.totals.vod, parsed.live.length + parsed.vod.length);
  assert.ok(parseMs < 6000, `parsing and classifying 200k entries took ${parseMs.toFixed(0)} ms`);
});

// ---- seriesEpisodes (Xtream get_series_info) -------------------------------------------------------------------------------------
const SHOW = { id: 'series:7', seriesId: 7, name: 'Dark (2017) [HD]', logo: 'poster.jpg' };
const ep = (id, n, extra) => ({ id: String(id), episode_num: n, title: `Dark (2017) [HD] S01E0${n} Title ${n}`, container_extension: 'mkv', info: { duration: '45:10', movie_image: `e${n}.jpg` }, ...extra });
const SERIES_PAYLOADS = {
  'object keyed by season': {
    seasons: [{ season_number: 1, name: 'Winter' }, { season_number: 2, name: '' }, null],
    info: { plot: 'A small town...', cover: 'cover.jpg' },
    episodes: { 2: [ep(21, 1, { season: 2 })], 1: [ep(11, 1), ep(12, 2)] }
  },
  'array of seasons': { episodes: [[ep(11, 1), ep(12, 2)], [ep(21, 1)]] },
  'flat array with season fields': { episodes: [ep(12, 2, { season: 1 }), ep(21, 1, { season: 2 }), ep(11, 1, { season: 1 })] },
  'empty array / no episodes': { episodes: [] },
  'missing everything': {},
  'junk entries and missing ids': { episodes: { 1: [null, { title: 'no id' }, { stream_id: 55, title: 'by stream id' }, ep(0, 3), { id: 9 }] } },
  'numeric strings and odd values': { episodes: { 3: [{ id: 5, season: '4', episode_num: '7', title: '  ', container_extension: '.mp4' }, { id: 6 }] } },
  'object instead of arrays': { episodes: { 1: { a: ep(11, 1), b: ep(12, 2) } } }
};
for (const [label, payload] of Object.entries(SERIES_PAYLOADS)) {
  test(`seriesEpisodes equals the previous openSeries builder: ${label}`, () => {
    assert.deepEqual(C.seriesEpisodes(payload, SHOW, SESSION), legacy.seriesEpisodes(payload, SHOW, SESSION));
  });
}
test('seriesEpisodes: titles lose the series prefix and SxxEyy, urls come from the session', () => {
  const out = C.seriesEpisodes(SERIES_PAYLOADS['object keyed by season'], SHOW, SESSION);
  assert.deepEqual(out.episodes.map(e => e.name), ['S01E01 · Title 1', 'S01E02 · Title 2', 'S02E01 · Title 1']);
  assert.deepEqual(out.episodes.map(e => e.season), ['Winter', 'Winter', 'Season 2']);
  assert.equal(out.plot, 'A small town...');
  assert.equal(out.episodes[0].url, `${SESSION.base}/series/demo_user/demo_pass/11.mkv`);
  assert.equal(out.episodes[0].altUrl, `${SESSION.base}/series/demo_user/demo_pass/11.mp4`);
  assert.equal(out.episodes[0].logo, 'e1.jpg');
  assert.equal(out.episodes[0].seriesKey, 'series:7');
  assert.equal(out.episodes[0].group, 'Dark (2017) [HD] · Winter · 45:10');
  const bare = C.seriesEpisodes({ episodes: { 1: [{ id: 1 }] } }, SHOW, SESSION);
  assert.equal(bare.episodes[0].name, 'S01E01 · Episode 1');
  assert.equal(bare.episodes[0].logo, 'poster.jpg');
  assert.equal(bare.plot, '');
  assert.deepEqual(C.seriesEpisodes(null, SHOW, SESSION), { episodes: [], plot: '' });
});
test('seriesEpisodes copes with regex characters in the series name', () => {
  const show = { id: 's', seriesId: 1, name: 'C++ (Part 1) [x]*?' };
  const out = C.seriesEpisodes({ episodes: { 1: [{ id: 1, title: 'C++ (Part 1) [x]*? - Hello' }] } }, show, SESSION);
  assert.equal(out.episodes[0].name, 'S01E01 · Hello');
});

// ---- the next episode -------------------------------------------------------------------------------------------------
const EPISODES = [
  { id: 'ep:1', kind: 'episode', seriesKey: 'series:3', seriesId: 3, seriesName: 'Dark', seasonNum: 1, epNum: 1 },
  { id: 'ep:2', kind: 'episode', seriesKey: 'series:3', seriesId: 3, seriesName: 'Dark', seasonNum: 1, epNum: 2 },
  { id: 'ep:3', kind: 'episode', seriesKey: 'series:3', seriesId: 3, seriesName: 'Dark', seasonNum: 2, epNum: 1 }
];
const SHOWS = [{ id: 'series:9', seriesId: 9, name: 'Other', episodes: null }, { id: 'series:3', seriesId: 3, name: 'Dark', episodes: EPISODES }];
test('nextEpisode: the episode after it in the list, across a season, and nothing after the last', () => {
  assert.equal(C.nextEpisode(SHOWS[1], EPISODES[0]).id, 'ep:2');
  assert.equal(C.nextEpisode(SHOWS[1], EPISODES[1]).id, 'ep:3', 'the first of season 2 follows the last of season 1');
  assert.equal(C.nextEpisode(SHOWS[1], EPISODES[2]), null, 'the last episode has none');
});
test('nextEpisode: an episode list that is not loaded, an unknown episode or no series give null, never a throw', () => {
  assert.equal(C.nextEpisode(SHOWS[0], EPISODES[0]), null, 'episodes not loaded yet (null)');
  assert.equal(C.nextEpisode({ episodes: [] }, EPISODES[0]), null);
  assert.equal(C.nextEpisode(SHOWS[1], { id: 'ep:99' }), null, 'not in the list');
  assert.equal(C.nextEpisode(null, EPISODES[0]), null);
  assert.equal(C.nextEpisode(SHOWS[1], null), null);
});
test('seriesOfEpisode: by series key, else provider series id, else name; movies, channels and a name-less guess match nothing', () => {
  assert.equal(C.seriesOfEpisode(SHOWS, EPISODES[0]).id, 'series:3');
  assert.equal(C.seriesOfEpisode(SHOWS, { kind: 'episode', seriesKey: 'gone', seriesId: '3' }).id, 'series:3', 'the id of a history entry may be a string');
  assert.equal(C.seriesOfEpisode(SHOWS, { kind: 'episode', seriesName: 'Dark' }).id, 'series:3');
  assert.equal(C.seriesOfEpisode(SHOWS, { kind: 'vod', seriesKey: 'series:3' }), null, 'only episodes have a series');
  assert.equal(C.seriesOfEpisode([{ id: 'x' }], { kind: 'episode' }), null, 'two missing names are not a match');
  assert.equal(C.seriesOfEpisode(null, EPISODES[0]), null);
  assert.equal(C.seriesOfEpisode(SHOWS, null), null);
});

test('hydrate + group index on a 58k-item Xtream catalog stay within budget', () => {
  const raw = fx.makeXtreamRaw({});
  const best = [1, 2, 3].map(() => {
    const t0 = process.hrtime.bigint();
    const cat = C.hydrate(raw, SESSION);
    C.buildGroupIndex(cat);
    return Number(process.hrtime.bigint() - t0) / 1e6;
  });
  assert.ok(Math.min(...best) < 400, `hydrate + group index took ${Math.min(...best).toFixed(0)} ms`);
});

// ---- the provider's "added" time: what the NEW badge reads (UI.flags needs it.added, seconds) -------------------------------------
const AT = 1780000000;
const answer = value => ({ ok: true, value, why: '' });

test('added: movies carry the provider\'s added time, series carry added or else last_modified, live carries none', () => {
  const vod = C.xtreamSection('vod', answer([
    { stream_id: 1, name: 'text', added: '1780000000' },
    { stream_id: 2, name: 'number', added: 1780000000 },
    { stream_id: 3, name: 'milliseconds', added: '1780000000123' },
    { stream_id: 4, name: 'missing' },
    { stream_id: 5, name: 'zero', added: '0' },
    { stream_id: 6, name: 'junk', added: { x: 1 } },
    { stream_id: 7, name: 'negative', added: -5 },
    { stream_id: 8, name: 'empty', added: '' },
    { stream_id: 9, name: 'words', added: 'yesterday' },
    { stream_id: 10, name: 'infinite', added: Infinity }
  ]), answer([])).items;
  assert.deepEqual(vod.map(m => m.added), [AT, AT, AT, ...Array(7).fill(undefined)]);
  assert.ok(vod.slice(3).every(m => !('added' in m)), 'no time, no property: the item keeps its old shape');

  const series = C.xtreamSection('series', answer([
    { series_id: 1, name: 'last_modified only', last_modified: '1780000000' },
    { series_id: 2, name: 'added wins', added: '1790000000', last_modified: '1780000000' },
    { series_id: 3, name: 'junk added falls back', added: 'n/a', last_modified: '1780000000' },
    { series_id: 4, name: 'nothing' }
  ]), answer([])).items;
  assert.deepEqual(series.map(s => s.added), [AT, 1790000000, AT, undefined]);

  const live = C.xtreamSection('live', answer([{ stream_id: 1, name: 'News', added: '1780000000' }]), answer([])).items;
  assert.equal('added' in live[0], false, 'channels have no NEW badge');
});

test('added survives serialize -> JSON -> hydrate and the fast-start snapshot', () => {
  const vodRows = [{ stream_id: 1, name: 'A', added: '1780000000', category_id: 1 }, { stream_id: 2, name: 'B', category_id: 1 }];
  const seriesRows = [{ series_id: 1, name: 'S', last_modified: '1780000500' }, { series_id: 2, name: 'T' }];
  const cats = answer([{ category_id: 1, category_name: 'Action' }]);
  const raw = { live: [], vod: C.xtreamSection('vod', answer(vodRows), cats).items, series: C.xtreamSection('series', answer(seriesRows), cats).items };
  const cat = C.hydrate(raw, SESSION);
  assert.deepEqual([cat.vod[0].added, 'added' in cat.vod[1], cat.series[0].added, 'added' in cat.series[1]], [AT, false, 1780000500, false]);

  const slim = C.serialize(cat, SESSION);
  assert.deepEqual([slim.vod[0].added, 'added' in slim.vod[1], slim.series[0].added, 'added' in slim.series[1]], [AT, false, 1780000500, false]);
  const again = C.hydrate(JSON.parse(JSON.stringify(slim)), SESSION);
  assert.deepEqual(again, cat);
  assert.deepEqual(C.serialize(again, SESSION), slim);

  const snap = C.fastBootSnapshot(cat, SESSION);
  assert.equal(snap.vod.find(m => m.id === 'vod:1').added, AT);
  assert.equal(C.hydrate(snap, SESSION).vod.find(m => m.id === 'vod:1').added, AT);
  assert.equal(C.persistPayload(cat, SESSION, 5).vod[0].added, AT, 'the disk copies (IndexedDB, Electron, localStorage) get the same payload');
});

test('added: a cache written before it existed hydrates as before; a damaged one is cleaned, not trusted', () => {
  const old = C.hydrate({ vod: [{ id: 'vod:9', sId: 9, name: 'Old' }], series: [{ id: 'series:3', seriesId: 3, name: 'Show' }], live: [{ id: 'live:1', sId: 1, name: 'TV' }] }, SESSION);
  assert.ok(!('added' in old.vod[0]) && !('added' in old.series[0]), 'nothing to show, and nothing invented');
  const damaged = C.hydrate({ vod: [{ sId: 1, added: 'x' }, { sId: 2, added: -5 }, { sId: 3, added: {} }, { sId: 4, added: [1780000000] }, { sId: 5, added: '1780000000' }, { sId: 6, added: 1780000000123 }] }, SESSION);
  assert.deepEqual(damaged.vod.map(m => m.added), [undefined, undefined, undefined, undefined, AT, AT]);
  // M3U items never get one: a 200k-entry playlist must not grow
  const m3u = C.hydrate(C.fromM3U(fx.makeM3U(60)), null);
  assert.ok([...m3u.live, ...m3u.vod, ...m3u.series].every(x => !('added' in x)));
});

test('added is not searchable text', () => {
  const pool = [{ id: 'vod:1', sId: 1, kind: 'vod', name: 'Alpha', group: 'Action', added: 1780000000 }, { id: 'vod:2', sId: 2, kind: 'vod', name: 'Beta', group: 'Action' }];
  for (const q of ['1780000000', '178000', 'added']) assert.equal(S.search(pool, q).total, 0, q);
  assert.deepEqual(S.search(pool, 'alpha').items.map(i => i.id), ['vod:1']);
});
