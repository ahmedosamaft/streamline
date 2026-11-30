'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createCatalog, SIZES, ANCHORS } = require('../mock/catalog');

const CTX = { base: 'http://mock.test' };
const all = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));

describe('mock catalog', () => {
  test('is deterministic: same seed, same catalog; another seed, another catalog', () => {
    const a = createCatalog({ size: 'small' });
    const b = createCatalog({ size: 'small' });
    const c = createCatalog({ size: 'small', seed: 99 });
    const names = (cat) => all(60, (i) => cat.vodItem(i + 20, CTX).name);
    assert.deepEqual(names(a), names(b));
    assert.notDeepEqual(names(a), names(c));
    assert.deepEqual(a.seriesInfo(a.idOf('series', 5), CTX), b.seriesInfo(b.idOf('series', 5), CTX));
  });

  test('counts follow the requested size', () => {
    for (const [size, dims] of Object.entries(SIZES)) assert.deepEqual(createCatalog({ size }).counts, dims);
    assert.throws(() => createCatalog({ size: 'gigantic' }), /Unknown mock size/);
  });

  test('anchor titles sit at the same indices in every size', () => {
    for (const size of ['tiny', 'small', 'default']) {
      const cat = createCatalog({ size });
      ANCHORS.vod.forEach((a, i) => assert.equal(cat.vodItem(i, CTX).name, a.name, `${size} vod ${i}`));
      ANCHORS.series.forEach((a, i) => assert.equal(cat.seriesItem(i, CTX).name, a.name, `${size} series ${i}`));
      ANCHORS.live.forEach((a, i) => assert.equal(cat.liveItem(i, CTX).name, a.name, `${size} live ${i}`));
    }
  });

  test('ids are unique, ascending and map back to their index', () => {
    const cat = createCatalog({ size: 'small' });
    const ids = all(cat.counts.vod, (i) => cat.vodItem(i, CTX).stream_id);
    assert.equal(new Set(ids).size, ids.length);
    ids.forEach((id, i) => assert.equal(cat.indexOf('vod', id), i));
    assert.equal(cat.indexOf('vod', 1), -1);
    assert.equal(cat.indexOf('vod', ids[ids.length - 1] + 1), -1);
  });

  test('every item points at a real category (except the deliberate orphans) and categories carry the pinned groups', () => {
    const cat = createCatalog({ size: 'default' });
    const known = new Set(cat.categoryList('vod').map((c) => c.category_id));
    const orphans = all(cat.counts.vod, (i) => cat.vodItem(i, CTX)).filter((it) => !known.has(it.category_id));
    assert.ok(orphans.length > 0 && orphans.every((it) => it.category_id === '999'), 'orphans exist and use category 999');
    assert.ok(cat.categoryList('series').some((c) => c.category_name === 'EG | مسلسلات مصرية'));
    assert.ok(cat.categoryList('vod').some((c) => c.category_name === '2026 Arabic | عربي'));
  });

  test('hostile mode adds odd movies and categories right after the anchors, and leaves the normal catalog alone', () => {
    const plain = createCatalog({ size: 'tiny' });
    const hostile = createCatalog({ size: 'tiny', hostile: true });
    const odd = hostile.known.vod.filter((k) => /^hostile/.test(k.note));
    assert.ok(odd.length >= 15);
    assert.equal(odd[0].index, ANCHORS.vod.length);
    assert.ok(odd[odd.length - 1].index < SIZES.tiny.vod, 'the hostile movies fit the smallest size');
    assert.equal(plain.known.vod.filter((k) => /^hostile/.test(k.note)).length, 0);
    assert.deepEqual(all(ANCHORS.vod.length, (i) => plain.vodItem(i, CTX).name), all(ANCHORS.vod.length, (i) => hostile.vodItem(i, CTX).name));
    const names = new Set(hostile.categoryList('vod').map((c) => c.category_name));
    for (const name of ['__proto__', 'constructor', 'Favorites']) assert.ok(names.has(name), name);
    assert.equal(plain.categoryList('vod').length + 6, hostile.categoryList('vod').length);
    // Random items never land in the hostile categories (their weight is zero).
    const hostileIds = new Set(['91', '92', '93', '94', '95', '96']);
    const small = createCatalog({ size: 'small', hostile: true });
    const stray = all(SIZES.small.vod, (i) => small.vodItem(i, CTX)).filter((it) => hostileIds.has(it.category_id) && !small.known.vod.some((k) => k.id === it.stream_id));
    assert.equal(stray.length, 0);
    for (const k of odd) assert.equal(hostile.vodItem(k.index, CTX).name, k.name);
  });

  test('titles cover the awkward cases the app has to render', () => {
    const cat = createCatalog({ size: 'default' });
    const names = all(cat.counts.vod, (i) => cat.vodItem(i, CTX).name);
    assert.ok(names.some((n) => /[\u0600-\u06ff]/.test(n)), 'arabic');
    assert.ok(names.some((n) => /^[\x20-\x7e]+$/.test(n)), 'english');
    assert.ok(names.some((n) => /[\u0600-\u06ff]/.test(n) && /[A-Za-z]/.test(n)), 'mixed');
    assert.ok(names.some((n) => /\(\d{4}\)/.test(n)), 'year in parentheses');
    assert.ok(names.some((n) => /\s(19|20)\d{2}$/.test(n)), 'bare trailing year');
    assert.ok(names.some((n) => /\p{Extended_Pictographic}/u.test(n)), 'emoji');
    assert.ok(names.some((n) => n.length >= 400), 'very long');
    assert.ok(names.some((n) => /[\u200b\u200e\u200f]/.test(n)), 'zero-width / bidi marks');
    assert.ok(new Set(names).size < names.length, 'duplicates');
  });

  test('metadata is sometimes missing or garbage, as real providers send it', () => {
    const cat = createCatalog({ size: 'default' });
    const items = all(cat.counts.vod, (i) => cat.vodItem(i, CTX));
    assert.ok(items.some((it) => it.rating === ''), 'empty rating');
    assert.ok(items.some((it) => it.rating === 'N/A'), 'N/A rating');
    assert.ok(items.some((it) => it.rating === '0'), 'zero rating');
    assert.ok(items.some((it) => typeof it.rating === 'number'), 'numeric rating');
    assert.ok(items.some((it) => it.stream_icon === '' || it.stream_icon === null), 'no poster');
    assert.ok(items.some((it) => !('year' in it)), 'no year field');
    assert.ok(items.every((it) => /^\d{10}$/.test(it.added)), 'added timestamps');
    assert.ok(items.some((it) => it.container_extension === 'mkv') && items.some((it) => it.container_extension === 'avi'), 'container variety');
  });

  test('anchors that promise a poster, rating or year deliver them', () => {
    const cat = createCatalog({ size: 'tiny' });
    const harbor = cat.vodItem(0, CTX);
    assert.deepEqual([harbor.rating, harbor.year, harbor.stream_icon], ['7.4', '2019', `${CTX.base}/img/vod/10000.svg`]);
    const bare = cat.vodItem(9, CTX);
    assert.deepEqual([bare.stream_icon, bare.rating], ['', '']);
    assert.equal(cat.imageClass('vod', cat.idOf('vod', 14)), 'missing');
    assert.equal(cat.imageClass('vod', cat.idOf('vod', 15)), 'slow');
    assert.equal(cat.imageClass('vod', cat.idOf('vod', 16)), 'huge');
    assert.equal(cat.imageClass('vod', cat.idOf('vod', 0)), 'ok');
  });

  test('series info: seasons and episodes match the anchors, ids are unique and stay inside the stride', () => {
    const cat = createCatalog({ size: 'small' });
    const nile = cat.seriesInfo(cat.idOf('series', 0), CTX);
    assert.deepEqual(Object.keys(nile.episodes), ['1', '2', '3']);
    assert.ok(Object.values(nile.episodes).every((eps) => eps.length === 8));
    assert.equal(nile.seasons.length, 3);
    const empty = cat.seriesInfo(cat.idOf('series', 3), CTX);
    assert.deepEqual([empty.seasons, empty.episodes], [[], []]);
    const long = cat.seriesInfo(cat.idOf('series', 2), CTX);
    const ids = Object.values(long.episodes).flat().map((e) => Number(e.id));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every((id) => id >= cat.ID_BASE.episode + 2 * cat.EPISODE_STRIDE && id < cat.ID_BASE.episode + 3 * cat.EPISODE_STRIDE));
    assert.equal(cat.seriesInfo(1, CTX), null);
  });

  test('some series send episodes as an array of arrays and some have none, across a big catalog', () => {
    const cat = createCatalog({ size: 'default' });
    const infos = all(120, (i) => cat.seriesInfo(cat.idOf('series', i + 10), CTX));
    assert.ok(infos.some((s) => Array.isArray(s.episodes) && s.episodes.length && Array.isArray(s.episodes[0])), 'array of arrays');
    assert.ok(infos.every((s) => s.info && typeof s.info.name === 'string'));
  });
});
