'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../js/core/memory.js');
const Search = require('../../js/core/search.js');
const Library = require('../../js/core/library.js');
const Storage = require('../../js/core/storage.js');
const LRU = require('../../js/core/lru.js');
const Text = require('../../js/core/text.js');

const collector = () => { const lines = []; return { lines, log: (message, details) => lines.push({ message, details }) }; };

// ---- the governor ----------------------------------------------------------------------------------------------------------
test('levelOf understands payloads and names and nothing else', () => {
  assert.equal(M.levelOf({ level: 'moderate', background: false, trim: 5 }), 1);
  assert.equal(M.levelOf({ level: 'low' }), 2);
  assert.equal(M.levelOf('critical'), 3);
  for (const bad of [null, undefined, {}, { level: null }, { level: 'LOW' }, { level: 2 }, 'constructor', '__proto__', { level: 'toString' }, [], 7, true]) assert.equal(M.levelOf(bad), 0, String(JSON.stringify(bad)));
});

test('each level runs its own drops and the gentler ones, cheapest first, with one log line per drop', () => {
  const { lines, log } = collector();
  const ran = [];
  const g = M.create({ log });
  g.add('critical', 'C1', () => { ran.push('C1'); return 'three things'; })
    .add('moderate', 'M1', () => { ran.push('M1'); return 2; })
    .add('low', 'L1', () => { ran.push('L1'); return true; })
    .add('moderate', 'M2', () => { ran.push('M2'); return 'x'; });
  assert.deepEqual(g.releases(), [{ level: 'moderate', name: 'M1' }, { level: 'moderate', name: 'M2' }, { level: 'low', name: 'L1' }, { level: 'critical', name: 'C1' }], 'cheapest first, registration order within a level');

  const mod = g.handle({ level: 'moderate', background: false, trim: 5 });
  assert.deepEqual(ran, ['M1', 'M2']);
  assert.deepEqual(mod.dropped.map(d => [d.name, d.level, d.freed]), [['M1', 'moderate', '2'], ['M2', 'moderate', 'x']]);
  assert.deepEqual(lines.map(l => l.message), ['Low memory (moderate): dropped M1', 'Low memory (moderate): dropped M2']);
  assert.deepEqual(lines.map(l => l.details), ['2', 'x']);

  ran.length = 0; lines.length = 0;
  g.handle({ level: 'low', background: true, trim: 80 });
  assert.deepEqual(ran, ['M1', 'M2', 'L1']);
  assert.deepEqual(lines.map(l => l.message), ['Low memory (low, app in background): dropped M1', 'Low memory (low, app in background): dropped M2', 'Low memory (low, app in background): dropped L1']);
  assert.equal(lines[2].details, '', 'true means "freed something" without numbers');

  ran.length = 0; lines.length = 0;
  const crit = g.handle({ level: 'critical', background: false });
  assert.deepEqual(ran, ['M1', 'M2', 'L1', 'C1']);
  assert.equal(lines.length, 4);
  assert.deepEqual([crit.level, crit.background, crit.failed], ['critical', false, []]);
});

test('a drop with nothing to free logs nothing; unknown events are ignored; a repeat is harmless', () => {
  const { lines, log } = collector();
  let held = 3;
  const g = M.create({ log }).add('low', 'cache', () => { const n = held; held = 0; return n; }).add('moderate', 'nothing', () => 0).add('moderate', 'empty', () => '').add('moderate', 'undef', () => undefined);
  assert.equal(g.handle({ level: null, background: true, trim: 20 }), null, 'the native side sends null for "UI hidden"');
  assert.equal(g.handle(undefined), null);
  assert.equal(g.handle({ level: 'urgent' }), null);
  assert.equal(lines.length, 0);
  g.handle({ level: 'low' });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].details, '3');
  g.handle({ level: 'low' });
  g.handle({ level: 'critical' });
  assert.equal(lines.length, 1, 'the second event had nothing left to free and says nothing');
});

test('a throwing drop is logged and the others still run; a throwing logger changes nothing', () => {
  const { lines, log } = collector();
  const ran = [];
  const g = M.create({ log }).add('moderate', 'bad', () => { throw new Error('broken cache'); }).add('moderate', 'good', () => { ran.push('good'); return 1; }).add('low', 'worse', () => { throw 'a string'; });
  const r = g.handle({ level: 'low' });
  assert.deepEqual(ran, ['good']);
  assert.deepEqual(r.failed, ['bad', 'worse']);
  assert.deepEqual(r.dropped.map(d => d.name), ['good']);
  assert.deepEqual(lines.map(l => [l.message, l.details]), [['Low memory (low): could not drop bad', 'broken cache'], ['Low memory (low): dropped good', '1'], ['Low memory (low): could not drop worse', 'a string']]);
  const loud = M.create({ log() { throw new Error('logger down'); } }).add('moderate', 'x', () => 1);
  assert.doesNotThrow(() => loud.handle({ level: 'critical' }));
  assert.doesNotThrow(() => M.create().add('moderate', 'x', () => 1).handle({ level: 'moderate' }), 'logging is optional');
});

test('underPressure() holds for the cool-down after a low or critical event, not after a moderate one', () => {
  let t = 1000;
  const g = M.create({ now: () => t, cooldownMs: 5000 }).add('moderate', 'x', () => 1);
  assert.equal(g.underPressure(), false);
  g.handle({ level: 'moderate' });
  assert.equal(g.underPressure(), false, 'moderate is a warning, not a reason to stop warming caches');
  g.handle({ level: 'low' });
  assert.equal(g.underPressure(), true);
  t += 4999;
  assert.equal(g.underPressure(), true);
  g.handle({ level: 'critical' });
  t += 4999;
  assert.equal(g.underPressure(), true, 'a new event restarts the clock');
  t += 2;
  assert.equal(g.underPressure(), false);
  assert.equal(M.create().underPressure(), false);
  assert.equal(M.COOLDOWN_MS, 120000);
});

test('add() validates its arguments and chains', () => {
  const g = M.create();
  assert.throws(() => g.add('severe', 'x', () => 1), TypeError);
  assert.throws(() => g.add('low', 'x', 'not a function'), TypeError);
  assert.throws(() => g.add('constructor', 'x', () => 1), TypeError);
  assert.equal(g.add('low', 'x', () => 1), g);
});

// ---- the data layer's policy, against the real modules -------------------------------------------------------------------------
function dataLayer() {
  const engine = Search.createEngine();
  const mk = (id, name, extra) => ({ id, kind: 'vod', group: 'G', name, ...extra });
  const catalog = {
    vod: Array.from({ length: 300 }, (_, i) => mk('vod:' + i, `Midnight Harbor ${i} Lights`, { url: `http://h/movie/${i}.mp4` })),
    series: Array.from({ length: 12 }, (_, i) => mk('series:' + i, `Nile Detectives ${i}`, { kind: 'series', episodes: [{ name: `Episode ${i}` }] })),
    live: Array.from({ length: 100 }, (_, i) => mk('live:' + i, `Channel ${i}`, { kind: 'live' }))
  };
  const kv = Storage.createKv({ indexedDB: null });
  let active = catalog.series[0];
  const episodes = new LRU({ max: 40, canEvict: (id, s) => s !== active, onEvict: (id, s) => { s.episodes = null; engine.refresh(catalog.series, s); } });
  catalog.series.forEach(s => episodes.set(s.id, s));
  const user = { fav: new Set(['vod:3', 'vod:7']), history: [{ id: 'vod:3', name: 'Midnight Harbor 3 Lights' }], watchProg: { 'vod:7': { pos: 90 } }, seriesLast: { 'series:2': { epId: 'e' } } };
  const g = M.create({ log: collector().log });
  const lines = [];
  const logged = M.create({ log: (message, details) => lines.push(`${message}${details ? ' | ' + details : ''}`) });
  M.registerDataLayer(logged, { search: engine, library: Library, kv, episodes, fmtSize: Text.fmtSize });
  const warmUp = async () => {
    engine.warm(() => [catalog.vod, catalog.series, catalog.live], cb => cb());
    engine.search(catalog.vod, 'midnight');
    engine.search(catalog.vod, 'midnigt harbor'); // a typo: word lists
    engine.search(catalog.series, 'nile');
    await kv.set('seriesEps:1', { episodes: [1, 2, 3] });
    await kv.set('subCm:a', ['x']);
    const view = Library.sectionView(catalog.vod);
    view.favoriteCount(user.fav);
  };
  return { engine, catalog, kv, episodes, user, logged, lines, warmUp, setActive: s => { active = s; }, g };
}
const snapshotUser = (u, c) => JSON.stringify({ fav: [...u.fav], history: u.history, watchProg: u.watchProg, seriesLast: u.seriesLast, sizes: [c.vod.length, c.series.length, c.live.length] });

test('moderate: word lists, remembered results and half the episode lists go; the index and everything else stay', async () => {
  const d = dataLayer();
  await d.warmUp();
  const before = snapshotUser(d.user, d.catalog);
  const idx = d.engine.stats().indexes;
  assert.ok(idx >= 3 && d.engine.stats().vocabularies >= 1 && d.engine.stats().memo >= 3 && d.episodes.size === 12);
  d.logged.handle({ level: 'moderate', background: false, trim: 5 });
  const st = d.engine.stats();
  assert.deepEqual([st.vocabularies, st.memo, st.indexes], [0, 0, idx], 'index kept');
  assert.equal(d.episodes.size, 6, 'half of the 12 (the series on screen is pinned and stays)');
  assert.equal(d.catalog.series[0].episodes.length, 1, 'the pinned series kept its episodes');
  assert.equal(d.catalog.series.filter(s => s.episodes === null).length, 6, 'the dropped ones will load again from IndexedDB / the provider');
  assert.equal(d.kv.mem.size, 2, 'in-memory copies stay at this level');
  assert.equal(Library.sectionView(d.catalog.vod).favoriteCount(d.user.fav), 2);
  assert.deepEqual(d.lines.map(l => l.split(' | ')[0]), [
    'Low memory (moderate): dropped the typo word lists',
    'Low memory (moderate): dropped the remembered search results',
    'Low memory (moderate): dropped half of the cached series episode lists'
  ]);
  assert.match(d.lines[0], /\| 3 lists, \d+ words$/, 'one word list per catalog: the fix looks at all three');
  assert.match(d.lines[2], /\| 6 series$/);
  assert.equal(snapshotUser(d.user, d.catalog), before, 'favourites, history, progress and the catalog are untouched');
});

test('low: the search index and the in-memory copies go too, and the first search afterwards still works', async () => {
  const d = dataLayer();
  await d.warmUp();
  const answer = d.engine.search(d.catalog.vod, 'midnight harbor').items.map(i => i.id);
  d.logged.handle({ level: 'low', background: true, trim: 80 });
  const st = d.engine.stats();
  assert.deepEqual([st.indexes, st.memo, st.vocabularies, st.drops], [0, 0, 0, 1]);
  assert.equal(d.kv.mem.size, 0);
  assert.ok(d.lines.some(l => /^Low memory \(low, app in background\): dropped the search index \| \d+ (index|indexes), about [\d.]+ [KM]B$/.test(l)), d.lines.join('\n'));
  assert.ok(d.lines.some(l => /dropped the in-memory copies of cached lookups \| 2 entries$/.test(l)));
  assert.equal(d.lines.length, 5, 'moderate and low drops, one line each');
  assert.deepEqual(d.engine.search(d.catalog.vod, 'midnight harbor').items.map(i => i.id), answer, 'rebuilt on demand, same answer');
  assert.equal(d.engine.search(d.catalog.vod, 'midnigt harbor').corrected, 'midnight harbor');
  assert.equal(d.engine.stats().builds > 3, true);
  assert.equal(Library.sectionView(d.catalog.vod).favoriteCount(d.user.fav), 2, 'list lookups survive a low event');
});

test('critical: all remembered episode lists and the list lookups go, but never what the user sees or owns', async () => {
  const d = dataLayer();
  await d.warmUp();
  const before = snapshotUser(d.user, d.catalog);
  const vodArray = d.catalog.vod, favSet = d.user.fav;
  d.logged.handle({ level: 'critical', background: true, trim: 15 });
  assert.equal(d.episodes.size, 1, 'only the pinned series on screen remains');
  assert.ok(Array.isArray(d.catalog.series[0].episodes));
  assert.equal(d.lines.filter(l => /dropped the rest of the cached series episode lists/.test(l)).length, 1);
  assert.ok(d.lines.some(l => /dropped the list lookups \(favourites, continue watching, categories\) \| \d+ lists?$/.test(l)), d.lines.join('\n'));
  assert.equal(snapshotUser(d.user, d.catalog), before);
  assert.equal(d.catalog.vod, vodArray, 'the very arrays behind the visible list');
  assert.equal(d.user.fav, favSet);
  assert.equal(Library.sectionView(d.catalog.vod).favoriteCount(d.user.fav), 2, 'rebuilt on demand');
  d.setActive(null);
  d.logged.handle({ level: 'critical' });
  assert.equal(d.episodes.size, 0, 'once nothing is on screen the last list can go too');
  const again = d.lines.length;
  d.logged.handle({ level: 'critical' });
  assert.equal(d.lines.length, again, 'a repeat finds nothing and logs nothing');
});

test('registerDataLayer registers exactly the documented drops', () => {
  const g = M.create();
  M.registerDataLayer(g, { search: {}, library: {}, kv: {}, episodes: {}, fmtSize: String });
  assert.deepEqual(g.releases(), [
    { level: 'moderate', name: 'the typo word lists' },
    { level: 'moderate', name: 'the remembered search results' },
    { level: 'moderate', name: 'half of the cached series episode lists' },
    { level: 'low', name: 'the search index' },
    { level: 'low', name: 'the in-memory copies of cached lookups' },
    { level: 'critical', name: 'the rest of the cached series episode lists' },
    { level: 'critical', name: 'the list lookups (favourites, continue watching, categories)' }
  ]);
});

test('an engine without WeakRef still drops everything and says the amount is unknown', () => {
  const saved = globalThis.WeakRef;
  const paths = ['../../js/core/library.js', '../../js/core/search.js'].map(p => require.resolve(p));
  const purge = () => paths.forEach(p => { delete require.cache[p]; });
  globalThis.WeakRef = undefined;
  purge();
  try {
    const L2 = require('../../js/core/library.js'), S2 = require('../../js/core/search.js');
    const engine = S2.createEngine();
    const pool = [{ id: 'a', name: 'Midnight Harbor' }];
    engine.search(pool, 'midnight');
    L2.sectionView(pool);
    assert.equal(L2.dropViews(), null);
    const idx = engine.dropIndexes();
    assert.equal(idx.indexes, null);
    assert.equal(engine.stats().indexes, null);
    assert.equal(engine.search(pool, 'midnight').total, 1, 'and it still rebuilds lazily');
    const lines = [];
    const g = M.create({ log: (m, d) => lines.push(`${m} | ${d}`) });
    M.registerDataLayer(g, { search: engine, library: L2, kv: { dropMemory: () => 0 }, episodes: { size: 0, trimTo: () => 0 }, fmtSize: Text.fmtSize });
    engine.search(pool, 'midnight');
    L2.sectionView(pool);
    g.handle({ level: 'critical' });
    assert.ok(lines.some(l => /dropped the search index \| amount unknown$/.test(l)), lines.join('\n'));
    assert.ok(lines.some(l => /dropped the list lookups.*\| amount unknown$/.test(l)));
  } finally {
    globalThis.WeakRef = saved;
    purge();
  }
});
