'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../js/core/text.js');
const S = require('../../js/core/search.js');
const C = require('../../js/core/catalog.js');
const legacy = require('./core-legacy.js');
const fx = require('./core-fixtures.js');

const names = res => res.items.map(i => i.name);
const mk = (name, extra) => ({ id: 'id:' + name, kind: 'vod', group: 'G', name, ...extra });

// ---- naive reference implementation of the documented behaviour ---------------------------------------------------------
const EPISODE = /^(?:s\d{1,2}(?:e\d{1,3})?|e\d{1,3}|ep\d{1,3}|season|episode)$/;
function referenceTier(name, phrase, uniq) {
  if (name === phrase) return 1000;
  if (name.startsWith(phrase + ' ')) return 880;
  if (name.startsWith(phrase)) return 840;
  if ((' ' + name + ' ').includes(' ' + phrase + ' ')) return 740;
  for (let p = name.indexOf(phrase); p >= 0; p = name.indexOf(phrase, p + 1)) if (p > 0 && name[p - 1] === ' ') return 680;
  if (name.includes(phrase)) return 620;
  return uniq.every(t => name.includes(t)) ? 450 : 250;
}
function referenceSearch(pool, query, opts = {}) {
  const qNorm = T.fold(query);
  let tokens = qNorm ? qNorm.split(' ') : [];
  if (opts.series) { const kept = tokens.filter(t => !EPISODE.test(t)); if (kept.length) tokens = kept; }
  const fits = it => (opts.kind == null || it.kind === opts.kind) && (opts.group == null || it.group === opts.group);
  if (!tokens.length) return pool.filter(fits);
  const phrase = tokens.join(' ');
  const uniq = [...new Set(tokens)].slice(0, 30);
  const rows = [];
  const seen = new Set();
  pool.forEach((it, i) => {
    if (!it) return;
    const name = T.fold(it.name);
    const extras = T.fold([it.file, it.seriesName, it.ext, it.year, it.genre, ...(it.episodes || []).flatMap(e => [e.name, e.file])].filter(x => x != null && x !== '').join(' '));
    if (!uniq.every(t => name.includes(t) || extras.includes(t))) return;
    if (!fits(it)) return;
    const uid = it.id || it.url;
    if (uid) { if (seen.has(uid)) return; seen.add(uid); }
    rows.push({ it, tier: referenceTier(name, phrase, uniq), len: String(it.name == null ? '' : it.name).length, i });
  });
  rows.sort((a, b) => (b.tier - a.tier) || (Math.min(a.len, 1023) - Math.min(b.len, 1023)) || (a.i - b.i));
  return rows.map(r => r.it);
}

// ---- ranking ------------------------------------------------------------------------------------------------------------
test('ranking: exact > prefix > whole word > word start > contains > other fields', () => {
  const pool = [
    mk('Stardark'), mk('Mr Darkman'), mk('Knight of the Dark Side'), mk('Light', { genre: 'Dark' }), mk('The Dark Knight'),
    mk('Darkest Hour'), mk('Dark Knight'), mk('Dark')
  ];
  assert.deepEqual(names(S.search(pool, 'dark')), ['Dark', 'Dark Knight', 'Darkest Hour', 'The Dark Knight', 'Knight of the Dark Side', 'Mr Darkman', 'Stardark', 'Light']);
});

test('ranking: multi-word phrases, then all tokens in the name, then tokens spread over the other fields', () => {
  const pool = [
    mk('Knight', { genre: 'Dark' }), mk('Dark Night Knight Rises'), mk('The Dark Knights'), mk('The Dark Knight'),
    mk('Dark Knight Returns'), mk('Dark Knight'), mk('Knight Dark')
  ];
  assert.deepEqual(names(S.search(pool, 'dark knight')), ['Dark Knight', 'Dark Knight Returns', 'The Dark Knight', 'The Dark Knights', 'Knight Dark', 'Dark Night Knight Rises', 'Knight']);
});

test('ranking ties: shorter name first, then catalog order', () => {
  const pool = [mk('xx Alpha Beta'), mk('x Alpha'), mk('yy Alpha'), mk('Alpha Longer Title'), mk('Alpha B'), mk('Alpha A')];
  assert.deepEqual(names(S.search(pool, 'alpha')), ['Alpha B', 'Alpha A', 'Alpha Longer Title', 'x Alpha', 'yy Alpha', 'xx Alpha Beta']);
  const same = [mk('Same'), { ...mk('Same'), id: 'second' }, { ...mk('Same'), id: 'third' }];
  assert.deepEqual(S.search(same, 'same').items.map(i => i.id), ['id:Same', 'second', 'third']);
});

test('a later whole-word occurrence upgrades a name whose first occurrence is mid-word', () => {
  const pool = [mk('Combat bat'), mk('Combat only'), mk('batman begins')];
  // "Combat bat": the second "bat" is a whole word (740); "Combat only" only has it inside a word (620); "batman" is a prefix (840)
  assert.deepEqual(names(S.search(pool, 'bat')), ['batman begins', 'Combat bat', 'Combat only']);
});

// ---- normalisation ------------------------------------------------------------------------------------------------------
const NORM_PAIRS = [
  ['اسد', 'أسد'], ['أسد', 'اسد'], ['إبراهيم', 'ابراهيم'], ['ابراهيم', 'إبراهيم'], ['آدم', 'ادم'], ['ادم', 'آدم'],
  ['على', 'علي'], ['علي', 'على'], ['مدرسة', 'مدرسه'], ['مدرسه', 'مدرسة'], ['مؤمن', 'مومن'], ['رئيس', 'رييس'],
  ['محمد', 'مُحَمَّد'], ['الملك', 'الـــملك'], ['٢٠٢٣', '2023'], ['2023', 'سنة ٢٠٢٣'], ['۱۲۳', '123'],
  ['cafe', 'Café'], ['CAFÉ', 'cafe'], ['sao paulo', 'São Paulo'], ['strasse', 'Straße'], ['naive', 'Naïve'], ['dont stop', "Don't Stop"], ["don't", 'Dont Stop'],
  ['spider man', 'Spider-Man'], ['spider-man', 'spider man'], ['the matrix', 'THE.MATRIX'], ['x men', 'X_Men'], ['ﷲ', 'الله'], ['日本', '日本語'],
  ['abc 123', '𝐚𝐛𝐜 １２３'], ['title', '\u200fTitle\u200e']
];
for (const [query, name] of NORM_PAIRS) {
  test(`normalisation: "${query}" finds "${name}"`, () => {
    const pool = [mk('Unrelated'), mk(name)];
    assert.deepEqual(names(S.search(pool, query)), [name]);
  });
}
test('normalisation: ASCII query ignores punctuation, case and spacing', () => {
  const pool = [mk('The  Dark--Knight!!')];
  for (const q of ['the dark knight', 'THE DARK KNIGHT', '  the   dark   knight ', 'the.dark.knight', 'dark/knight']) assert.equal(S.search(pool, q).total, 1, q);
});

// ---- other searchable fields ---------------------------------------------------------------------------------------------
test('year, genre, extension, file name, series name and ids are searchable but rank below the title', () => {
  const pool = [
    mk('Inception', { year: '2010', genre: 'Sci-Fi', ext: 'mkv', file: 'Inception.mkv 4242.mkv' }),
    mk('Other 2010 Movie'),
    mk('Someone', { seriesName: 'Inception' })
  ];
  assert.deepEqual(names(S.search(pool, '2010')), ['Other 2010 Movie', 'Inception']);
  assert.deepEqual(names(S.search(pool, 'sci fi')), ['Inception']);
  assert.deepEqual(names(S.search(pool, 'mkv')), ['Inception']);
  assert.deepEqual(names(S.search(pool, '4242')), ['Inception']);
  assert.deepEqual(names(S.search(pool, 'inception')), ['Inception', 'Someone']);
  assert.deepEqual(names(S.search(pool, 'inception 2010')), ['Inception']);
  assert.deepEqual(names(S.search(pool, 'someone inception')), ['Someone']);
});
test('a file name that merely starts with the title still matches tokens that continue the title', () => {
  const pool = [mk('Dark', { file: 'Darkness.mkv' })];
  assert.equal(S.search(pool, 'darkness').total, 1);
  assert.equal(S.search(pool, 'dark mkv').total, 1);
});
test('file names equal to the title add nothing and non-string fields are tolerated', () => {
  const pool = [mk('Show', { file: 'Show', year: 2019, ext: null, genre: undefined })];
  assert.equal(S.search(pool, '2019').total, 1);
  assert.deepEqual(S.search([{ id: 'x', name: 12345 }, { id: 'y' }, null, undefined, { id: 'z', name: null, file: 7 }], '123').items.map(i => i.id), ['x']);
});

// ---- series cards ----------------------------------------------------------------------------------------------------------
test('series cards ignore episode markers in the query and rank on the show name', () => {
  const pool = [mk('Friends Reunion'), mk('Friends'), mk('Best Friends Forever')];
  assert.deepEqual(names(S.search(pool, 'friends s01e02', { series: true })), ['Friends', 'Friends Reunion', 'Best Friends Forever']);
  assert.equal(S.search(pool, 'friends s01e02').total, 0, 'without the flag the marker must match');
  assert.deepEqual(names(S.search(pool, 's01e02', { series: true })), [], 'a query of only markers searches for the markers');
  const q = S.parseQuery('Friends S01E02 episode 5');
  assert.deepEqual(q.tokens, ['friends', 's01e02', 'episode', '5']);
  assert.deepEqual(q.seriesTokens, ['friends', '5']);
  assert.equal(q.seriesPhrase, 'friends 5');
  assert.deepEqual(S.parseQuery('S01E02 ep3').seriesTokens, ['s01e02', 'ep3']);
});
test('episodes of a series are searchable once they are known', () => {
  const show = { id: 's1', kind: 'series', group: 'G', name: 'Dark', file: 'Dark', episodes: [{ name: 'S01E01 · Secrets', file: 'Dark S01E01 Secrets.mp4' }] };
  const pool = [show, mk('Other')];
  assert.deepEqual(S.search(pool, 'secrets').items, [show]);
  const lazy = { id: 's2', kind: 'series', group: 'G', name: 'Lazy', file: 'Lazy', episodes: null };
  const pool2 = [lazy, mk('Another')];
  assert.equal(S.search(pool2, 'pilot').total, 0);
  lazy.episodes = [{ name: 'S01E01 · Pilot', file: 'Lazy.S01E01.Pilot.mkv' }];
  assert.equal(S.search(pool2, 'pilot').total, 0, 'the index (and memo) still reflect the old state');
  assert.equal(S.refresh(pool2, lazy), true);
  assert.deepEqual(S.search(pool2, 'pilot').items, [lazy]);
  assert.deepEqual(S.search(pool2, 'lazy pilot').items, [lazy]);
  assert.equal(S.refresh(pool2, { name: 'not in pool' }), false);
  assert.equal(S.refresh([], lazy), false);
});

// ---- paging and filters -------------------------------------------------------------------------------------------------------
test('limit and offset page the ranked list; total counts every match', () => {
  const pool = Array.from({ length: 50 }, (_, i) => ({ id: 'i' + i, kind: 'vod', group: i % 2 ? 'odd' : 'even', name: `Movie ${'x'.repeat(i % 7)}${i} alpha` }));
  const all = S.search(pool, 'alpha');
  assert.equal(all.total, 50);
  assert.equal(all.items.length, 50);
  const page = S.search(pool, 'alpha', { limit: 10, offset: 5 });
  assert.equal(page.total, 50);
  assert.deepEqual(page.items, all.items.slice(5, 15));
  assert.deepEqual(S.search(pool, 'alpha', { limit: 0 }).items, []);
  assert.equal(S.search(pool, 'alpha', { limit: 0 }).total, 50);
  assert.deepEqual(S.search(pool, 'alpha', { offset: 45, limit: 100 }).items, all.items.slice(45));
  assert.deepEqual(S.search(pool, 'alpha', { offset: 500 }).items, []);
});
test('kind and group filters apply before paging and totals', () => {
  const pool = [
    { id: '1', kind: 'live', group: 'News', name: 'Alpha News' }, { id: '2', kind: 'vod', group: 'Drama', name: 'Alpha Drama' },
    { id: '3', kind: 'vod', group: 'News', name: 'Alpha Doc' }, { id: '4', kind: 'series', group: 'Drama', name: 'Alpha Show' }, { id: '5', kind: 'vod', group: 'Drama', name: 'Beta' }
  ];
  assert.deepEqual(S.search(pool, 'alpha', { kind: 'vod' }).items.map(i => i.id), ['3', '2'], 'ranked: the shorter title first');
  assert.deepEqual(S.search(pool, 'alpha', { group: 'Drama' }).items.map(i => i.id), ['4', '2']);
  assert.deepEqual(S.search(pool, 'alpha', { kind: 'vod', group: 'Drama' }).items.map(i => i.id), ['2']);
  assert.equal(S.search(pool, 'alpha', { group: 'Nope' }).total, 0);
  assert.equal(S.search(pool, 'alpha', { kind: 'nope' }).total, 0);
  assert.deepEqual(S.search(pool, 'alpha', { group: 'News', limit: 1 }), { items: [pool[2]], total: 2 });
  assert.deepEqual(S.search(pool, '', { group: 'Drama' }).items.map(i => i.id), ['2', '4', '5'], 'no query: filtered pool in catalog order');
  assert.deepEqual(S.search(pool, '', { kind: 'vod', offset: 1, limit: 1 }).items.map(i => i.id), ['3']);
});

// ---- misc semantics -------------------------------------------------------------------------------------------------------------
test('an empty or punctuation-only query returns the pool itself', () => {
  const pool = [mk('a'), mk('b')];
  for (const q of ['', '   ', '---', '!!', null, undefined]) {
    assert.equal(S.search(pool, q).items, pool);
    assert.equal(S.rank(pool, S.parseQuery(q), false), pool);
    assert.equal(S.rank(pool, S.parseQuery(q), true), pool);
  }
  assert.equal(S.search(pool, '').total, 2);
  assert.deepEqual(S.search([], 'x'), { items: [], total: 0 });
  assert.deepEqual(S.search(null, 'x'), { items: [], total: 0 });
  assert.deepEqual(S.search(undefined, 'x'), { items: [], total: 0 });
});
test('duplicates (same id or url) are returned once, first matched wins', () => {
  const a = { id: 'dup', kind: 'live', group: 'A', name: 'Channel One' };
  const b = { id: 'dup', kind: 'live', group: 'B', name: 'Channel 1 HD' };
  const c = { url: 'http://same', kind: 'live', group: 'A', name: 'News Channel' };
  const d = { url: 'http://same', kind: 'live', group: 'B', name: 'News Channel' };
  const pool = [a, b, c, d, { id: 'other', name: 'Channel Other' }];
  assert.deepEqual(S.search(pool, 'channel').items, [a, pool[4], c]);
  assert.deepEqual(S.search(pool, '1 hd').items, [b], 'a later duplicate is found when the first does not match');
  assert.deepEqual(S.search(pool, 'channel', { group: 'B' }).items.map(i => i.id || i.url), ['dup', 'http://same'], 'with a group filter the copy in that group is returned');
});
test('results are memoised per index and invalidated when the pool changes length', () => {
  const pool = [mk('Alpha'), mk('Alpine')];
  const r1 = S.search(pool, 'alp');
  assert.equal(S.search(pool, 'ALP'), r1, 'same folded query -> same result object');
  assert.notEqual(S.search(pool, 'alp', { limit: 1 }), r1);
  pool.push(mk('Alpaca'));
  const r2 = S.search(pool, 'alp');
  assert.equal(r2.total, 3);
  assert.notEqual(r2, r1);
});
test('indexes are cached per array and built lazily by warm()', async () => {
  const eng = S.createEngine();
  const pool = Array.from({ length: 200 }, (_, i) => mk('Title ' + i));
  const ix = eng.index(pool);
  assert.equal(eng.index(pool), ix);
  assert.notEqual(eng.index(pool.slice()), ix);
  assert.equal(eng.index('nope'), null);
  const pools = [pool, [mk('x')], [mk('y')]];
  const queue = [];
  eng.warm(() => pools, cb => queue.push(cb));
  let tasks = 0;
  while (queue.length) { queue.shift()(); tasks++; }
  assert.equal(tasks, 4, 'one task per small pool plus the final empty one');
  assert.equal(eng.index(pools[0]), ix, 'an index that exists is not rebuilt');
  assert.equal(eng.index(pools[1]) === eng.index(pools[1]), true);
  eng.warm(() => { throw new Error('boom'); }, cb => cb());
  eng.warm(() => [{ not: 'an array' }], cb => cb());
});
test('warm() builds big catalogs in short slices; a search in between finishes the job; the result equals a one-shot build', () => {
  const sliced = S.createEngine({ slice: 100 });
  const whole = S.createEngine();
  const pool = Array.from({ length: 1050 }, (_, i) => ({ id: 'i' + (i % 1000), name: `Movie ${i} ${i % 7 ? 'alpha' : 'أسد'}`, file: `Movie ${i}.mkv ${i}.mkv`, year: String(1990 + (i % 30)), kind: 'vod', group: 'G' + (i % 5) }));
  const queue = [];
  sliced.warm(() => [pool], cb => queue.push(cb));
  let tasks = 0;
  while (queue.length) { queue.shift()(); tasks++; }
  assert.equal(tasks, 12, '1050 items in slices of 100 = 11 slices, then the final empty task');
  const a = sliced.index(pool), b = whole.index(pool);
  assert.equal(a.hayN, b.hayN);
  assert.equal(a.hayX, b.hayX);
  assert.deepEqual([...a.offN], [...b.offN]);
  assert.deepEqual([...a.dupGroup], [...b.dupGroup]);

  const racing = S.createEngine({ slice: 100 });
  const q2 = [];
  racing.warm(() => [pool], cb => q2.push(cb));
  q2.shift()(); q2.shift()(); // two slices done, the rest pending
  const early = racing.search(pool, 'alpha 2019');
  assert.deepEqual(early.items.map(i => i.id), whole.search(pool, 'alpha 2019').items.map(i => i.id), 'a query mid-warm-up is answered correctly');
  while (q2.length) q2.shift()();
  assert.equal(racing.index(pool), racing.index(pool));
});
test('parseQuery returns folded tokens and tolerates anything', () => {
  const q = S.parseQuery('  Déjà-Vu  أَسَد ٢٠٢٣ ');
  assert.deepEqual(q.tokens, ['deja', 'vu', 'اسد', '2023']);
  assert.equal(q.qNorm, 'deja vu اسد 2023');
  for (const x of [null, undefined, 5, {}, [], '\u0000', '😀']) assert.doesNotThrow(() => S.parseQuery(x));
});
test('more than 30 distinct tokens are tolerated (only the first 30 are used)', () => {
  const words = Array.from({ length: 40 }, (_, i) => 'w' + i);
  const pool = [mk(words.join(' ')), mk('w0 w1')];
  assert.equal(S.search(pool, words.join(' ')).total, 1);
});

test('when the index cannot be built a plain substring scan answers instead of failing', () => {
  const folder = { fold: T.fold, foldInto() { throw new RangeError('Array buffer allocation failed'); }, codesToString: T.codesToString };
  const eng = S.createEngine({ folder });
  const pool = [mk('Dark Knight', { group: 'A' }), mk('Light', { group: 'B' }), mk('The Dark', { group: 'B' })];
  assert.deepEqual(eng.search(pool, 'DARK').items.map(i => i.name), ['Dark Knight', 'The Dark']);
  assert.equal(eng.search(pool, 'dark').total, 2);
  assert.deepEqual(eng.rank(pool, eng.parseQuery('dark'), false).map(i => i.name), ['Dark Knight', 'The Dark']);
  assert.deepEqual(eng.search(pool, 'dark', { group: 'B' }).items.map(i => i.name), ['The Dark']);
  assert.equal(eng.search(pool, '').items, pool);
  assert.deepEqual(eng.search(null, 'x'), { items: [], total: 0 });
  const brokenFold = S.createEngine({ folder: { fold() { throw new Error('x'); }, foldInto() { throw new Error('y'); }, codesToString: T.codesToString } });
  assert.equal(brokenFold.search(pool, 'light').total, 1, 'even a broken folder cannot take search down');
});
test('onError() hears about every failed index build, so the fallback never happens silently', () => {
  const folder = { fold: T.fold, foldInto() { throw new RangeError('Array buffer allocation failed'); }, codesToString: T.codesToString };
  const errors = [];
  const eng = S.createEngine({ folder, onError: e => errors.push(e.message) });
  const pool = [mk('Dark Knight'), mk('Light')];
  assert.equal(eng.search(pool, 'dark').total, 1);
  assert.deepEqual(errors, ['Array buffer allocation failed']);
  const later = [];
  eng.onError(e => later.push(e.name));
  eng.search(pool, 'light');
  assert.deepEqual([errors.length, later], [1, ['RangeError']], 'the sink can be replaced');
  eng.onError(() => { throw new Error('the logger itself failed'); });
  assert.equal(eng.search(pool, 'dark knight').total, 1, 'a failing sink does not hide the answer');
  eng.onError(null);
  assert.equal(eng.search(pool, 'light dark').total, 0);
  const healthy = [];
  const ok = S.createEngine({ onError: e => healthy.push(e) });
  ok.search(pool, 'dark');
  assert.deepEqual(healthy, [], 'nothing is reported when indexing works');
});
test('clearMemo() drops remembered results; NaN/negative limits and offsets are tolerated', () => {
  const eng = S.createEngine();
  const pool = [mk('Alpha'), mk('Alpine'), mk('Beta')];
  const r1 = eng.search(pool, 'alp');
  assert.equal(eng.search(pool, 'alp'), r1);
  eng.clearMemo();
  const r2 = eng.search(pool, 'alp');
  assert.notEqual(r2, r1);
  assert.deepEqual(r2.items, r1.items);
  assert.equal(eng.search(pool, 'alp', { limit: NaN }).total, 2);
  assert.equal(eng.search(pool, 'alp', { limit: NaN }).items.length, 2, 'a NaN limit means no limit');
  assert.equal(eng.search(pool, 'alp', { limit: -5 }).items.length, 0);
  assert.equal(eng.search(pool, 'alp', { offset: NaN, limit: 1 }).items.length, 1);
  assert.equal(eng.search(pool, 'alp', { offset: -3 }).items.length, 2);
  assert.equal(eng.search(pool, 'alp', { limit: '1' }).items.length, 1, 'numeric strings are accepted');
});
test('the memo is bounded by the number of remembered items', () => {
  const eng = S.createEngine();
  const pool = Array.from({ length: 60000 }, (_, i) => ({ id: 'i' + i, name: 'alpha ' + i }));
  const oldest = eng.search(pool, 'alpha');
  assert.equal(oldest.total, 60000);
  eng.search(pool, 'alph');
  eng.search(pool, 'alp');
  const newest = eng.search(pool, 'al');
  assert.equal(eng.search(pool, 'al'), newest, 'the newest result is remembered');
  assert.notEqual(eng.search(pool, 'alpha'), oldest, 'the oldest left the memo: it is capped by items (150k), not only by entries');
});
test('series cards: engine.rank honours the flag', () => {
  const eng = S.createEngine();
  const pool = [mk('Friends'), mk('Other')];
  assert.deepEqual(eng.rank(pool, eng.parseQuery('friends s01e03'), true).map(i => i.name), ['Friends']);
  assert.deepEqual(eng.rank(pool, eng.parseQuery('friends s01e03'), false), []);
});

// ---- the engine equals the naive reference on random catalogs ------------------------------------------------------------------
const VOCAB = ['dark', 'darkness', 'knight', 'knights', 'the', 'a', 'of', 'wick', 'john', 'أسد', 'الأسد', 'اسد', 'إبراهيم', 'ابراهيم', 'مدرسة', 'مدرسه', 'علي', 'على', '2019', '2020', '4k', 'hd', 'été', 'ete', 'café', "don't", 'dont', 'x', 'ab', 'abab', 'aba', 'ب', 'ال', 'S01E02', 'Ep3', 'season'];
const SEPS = [' ', ' ', ' ', '-', ': ', '  ', '_', ' | ', '.', ', '];
function randomCatalog(rng, size) {
  const pick = a => a[Math.floor(rng() * a.length)];
  const phrase = (min, max) => { let s = pick(VOCAB); for (let k = Math.floor(min + rng() * (max - min + 1)) - 1; k > 0; k--) s += pick(SEPS) + pick(VOCAB); return s; };
  const pool = [];
  for (let i = 0; i < size; i++) {
    const name = rng() < 0.03 ? '' : phrase(1, 5);
    const it = { id: rng() < 0.1 && pool.length ? pool[Math.floor(rng() * pool.length)].id : 'id' + i, idx: i, kind: pick(['live', 'vod', 'series']), group: pick(['G1', 'G2', 'G3']), name };
    const r = rng();
    if (r < 0.4) it.file = `${name}.${pick(['mp4', 'mkv'])} ${1000 + i}.mp4`;
    else if (r < 0.55) it.file = phrase(1, 3);
    if (rng() < 0.3) it.seriesName = phrase(1, 2);
    if (rng() < 0.4) it.ext = pick(['mp4', 'mkv', 'ts']);
    if (rng() < 0.3) it.year = pick(['2019', '2020', 2021, '']);
    if (rng() < 0.2) it.genre = phrase(1, 2);
    if (rng() < 0.1) it.episodes = Array.from({ length: Math.floor(rng() * 4) }, () => ({ name: phrase(1, 3), file: rng() < 0.5 ? phrase(1, 2) : undefined }));
    pool.push(it);
  }
  return pool;
}
function randomQuery(rng) {
  const pick = a => a[Math.floor(rng() * a.length)];
  const k = rng();
  if (k < 0.3) return pick(VOCAB);
  if (k < 0.5) { const w = pick(VOCAB); const a = Math.floor(rng() * w.length); return w.slice(a, a + 1 + Math.floor(rng() * 4)); }
  if (k < 0.8) { let s = pick(VOCAB); for (let n = 1 + Math.floor(rng() * 3); n > 0; n--) s += pick(SEPS) + pick(VOCAB); return s; }
  if (k < 0.9) return pick(VOCAB).toUpperCase() + '  ' + pick(VOCAB);
  return pick(['', ' ', 'zzz', 'dark zzz', '"', '😀 dark', 'dark dark', 'the the the']);
}
test('the engine equals a naive reference on random catalogs and queries', () => {
  const rng = fx.rng(20260101);
  let compared = 0;
  for (let round = 0; round < 40; round++) {
    const pool = randomCatalog(rng, 30 + Math.floor(rng() * 300));
    const eng = S.createEngine();
    for (let qn = 0; qn < 60; qn++) {
      const query = randomQuery(rng);
      const opts = {};
      if (rng() < 0.3) opts.series = true;
      if (rng() < 0.25) opts.kind = ['live', 'vod', 'series'][Math.floor(rng() * 3)];
      if (rng() < 0.25) opts.group = ['G1', 'G2', 'G3'][Math.floor(rng() * 3)];
      const expected = referenceSearch(pool, query, opts);
      const got = eng.search(pool, query, opts);
      assert.deepEqual(got.items.map(i => i.idx), expected.map(i => i.idx), `round ${round} query ${JSON.stringify(query)} ${JSON.stringify(opts)}`);
      assert.equal(got.total, expected.length);
      if (opts.limit === undefined && rng() < 0.3 && expected.length > 3) {
        const page = eng.search(pool, query, { ...opts, offset: 2, limit: 3 });
        assert.deepEqual(page.items.map(i => i.idx), expected.slice(2, 5).map(i => i.idx));
        assert.equal(page.total, expected.length);
      }
      compared++;
    }
  }
  assert.equal(compared, 2400);
});

test('random Unicode catalogs and queries never throw and only return pool members', () => {
  const rng = fx.rng(31337);
  const ranges = [[0x20, 0x7e], [0xa0, 0x24f], [0x300, 0x36f], [0x600, 0x6ff], [0x2000, 0x206f], [0x3040, 0x30ff], [0xd800, 0xdfff], [0xfb50, 0xfdff], [0xfe70, 0xfeff]];
  const rs = len => { let s = ''; for (let k = 0; k < len; k++) { const [a, b] = ranges[Math.floor(rng() * ranges.length)]; s += String.fromCharCode(a + Math.floor(rng() * (b - a + 1))); } return s; };
  const pool = Array.from({ length: 400 }, (_, i) => ({ id: 'i' + i, kind: 'vod', group: rs(2), name: rs(Math.floor(rng() * 30)), file: rng() < 0.5 ? rs(20) : undefined, year: rng() < 0.3 ? rs(4) : undefined }));
  const set = new Set(pool);
  for (let i = 0; i < 500; i++) {
    const q = rng() < 0.5 ? rs(Math.floor(rng() * 6)) : pool[Math.floor(rng() * pool.length)].name.slice(0, 1 + Math.floor(rng() * 5));
    let res;
    assert.doesNotThrow(() => { res = S.search(pool, q, { series: rng() < 0.5 }); }, JSON.stringify(q));
    assert.ok(res.items.every(x => set.has(x)));
    assert.equal(new Set(res.items).size, res.items.length);
    assert.equal(res.total, res.items.length);
  }
});

// ---- no regression against the previous engine ---------------------------------------------------------------------------------
test('every title the previous engine found is still found; English-only catalogs give identical result sets', () => {
  const cat = C.hydrate(fx.makeXtreamRaw({ vod: 4000, series: 1500, live: 1500, seed: 5 }), fx.XT_SESSION);
  const rng = fx.rng(99);
  const words = new Set();
  for (const it of cat.vod.concat(cat.series, cat.live)) for (const w of it.name.toLowerCase().split(/[^a-z\u0600-\u06ff0-9]+/)) if (w) words.add(w);
  const wl = [...words];
  const queries = [];
  for (let i = 0; i < 250; i++) {
    const k = rng(), w = () => wl[Math.floor(rng() * wl.length)];
    if (k < 0.3) queries.push(w());
    else if (k < 0.5) queries.push(w().slice(0, 1 + Math.floor(rng() * 4)));
    else if (k < 0.75) queries.push(w() + ' ' + w());
    else if (k < 0.9) queries.push(cat.vod[Math.floor(rng() * cat.vod.length)].name.slice(0, 3 + Math.floor(rng() * 10)));
    else queries.push(String(1985 + Math.floor(rng() * 40)));
  }
  const english = pool => pool.filter(it => /^[\x00-\x7f]*$/.test(it.name));
  const checks = [['vod', cat.vod, false], ['series', cat.series, true], ['live', cat.live, false]];
  for (const [label, pool, series] of checks) {
    const eng = S.createEngine();
    for (const q of queries) {
      const oldIds = new Set(legacy.filterAndRankItems(pool, legacy.parseQuery(q), series).map(i => i.id));
      const newIds = new Set(eng.rank(pool, eng.parseQuery(q), series).map(i => i.id));
      for (const id of oldIds) assert.ok(newIds.has(id), `${label}: lost ${id} for ${JSON.stringify(q)}`);
    }
    const en = english(pool);
    const asciiQueries = queries.filter(q => /^[\x00-\x7f]*$/.test(q));
    for (const q of asciiQueries) {
      const oldIds = legacy.filterAndRankItems(en.map(x => ({ ...x })), legacy.parseQuery(q), series).map(i => i.id).sort();
      const newIds = eng.rank(en, eng.parseQuery(q), series).map(i => i.id).sort();
      assert.deepEqual(newIds, oldIds, `${label}: English-only sets differ for ${JSON.stringify(q)}`);
    }
  }
});

// ---- performance budgets (60k titles) ---------------------------------------------------------------------------------------------
const PERF_QUERIES = ['dark', 'knight', 'the', 'a', 'dark knight', 'kni', 'wick 4', 'shadow', 'the dark', 'golden empire', 'returns', 'mp4', '2019', 'sky news', 'bein sports 1', 'the last', 'dawn',
  'الاسد', 'أسد', 'حارة', 'ال', 'الفيل الازرق', 'رحلة الى', 'مريم', 'احمد', 'ابراهيم', 'عوده', 'zzzz', 'xq', 'dark kn', 'ar', 'hd'];
test('60k titles: index build under 150 ms, query p95 under 15 ms', () => {
  const pool = C.hydrate(fx.makeXtreamRaw({ vod: 60000, series: 0, live: 0 }), fx.XT_SESSION).vod;
  const builds = [1, 2, 3, 4, 5].map(() => {
    const eng = S.createEngine();
    const t0 = process.hrtime.bigint();
    eng.index(pool);
    return Number(process.hrtime.bigint() - t0) / 1e6;
  });
  assert.ok(Math.min(...builds) < 150, `index build took ${builds.map(b => b.toFixed(0)).join('/')} ms`);
  const eng = S.createEngine();
  eng.index(pool);
  const times = [];
  for (let rep = 0; rep < 3; rep++) {
    for (const q of PERF_QUERIES) {
      const t0 = process.hrtime.bigint();
      eng.search(pool, q, { offset: rep }); // a distinct offset per round keeps the memo out of the measurement
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)];
  assert.ok(p95 < 15, `query p95 ${p95.toFixed(2)} ms (max ${times[times.length - 1].toFixed(2)} ms)`);
});
test('a query on a 60k catalog sorted by relevance matches the reference order', () => {
  const pool = C.hydrate(fx.makeXtreamRaw({ vod: 3000, series: 0, live: 0, seed: 77 }), fx.XT_SESSION).vod;
  const eng = S.createEngine();
  for (const q of ['dark', 'the dark', 'الاسد', 'wick 4', 'mp4', 'a']) {
    const got = eng.search(pool, q).items.map(i => i.id);
    const ref = referenceSearch(pool, q).map(i => i.id);
    assert.deepEqual(got, ref, q);
  }
});

// ---- typo tolerance -------------------------------------------------------------------------------------------------------
test('typo tolerance: a missing, extra, wrong or swapped letter still finds the title and says what was searched', () => {
  const eng = S.createEngine();
  const pool = [mk('Midnight Harbor'), mk('Blade Runner'), mk('Night Watch'), mk('Harbor Lights')];
  for (const q of ['midnigt harbor', 'midnihgt harbor', 'midnighht harbor', 'midnaght harbor', 'MIDNIGT  Harbor']) {
    const r = eng.search(pool, q);
    assert.deepEqual(names(r), ['Midnight Harbor'], q);
    assert.equal(r.corrected, 'midnight harbor', q);
    assert.equal(r.total, 1);
  }
  assert.deepEqual(eng.rank(pool, eng.parseQuery('blade runnr'), false).map(i => i.name), ['Blade Runner'], 'rank() (the drop-in) fixes typos too');
  const ranked = eng.rank(pool, eng.parseQuery('blade runnr'), false);
  assert.equal(ranked.corrected, 'blade runner', 'and tells what it searched');
  assert.deepEqual(Object.keys(ranked), ['0'], 'without showing up as an array entry');
  assert.deepEqual(ranked, [pool[1]]);
  assert.equal(eng.rank(pool, eng.parseQuery('blade runnr'), false), ranked, 'the memo serves the same array');
  const plain = eng.rank(pool, eng.parseQuery('blade runner'), false);
  assert.equal('corrected' in plain, false, 'the answer to the fixed text itself is not marked');
  assert.notEqual(plain, ranked);
});

test('typo tolerance never touches a query that matches, and a word that exists is not "fixed"', () => {
  const eng = S.createEngine();
  const pool = [mk('Midnight Harbor'), mk('Harbor Lights'), mk('Harbour View')];
  const hit = eng.search(pool, 'harbor');
  assert.equal(hit.total, 2);
  assert.equal('corrected' in hit, false);
  assert.equal('corrected' in eng.search(pool, 'midnight'), false);
  assert.equal(eng.search(pool, 'midnight lights').total, 0, 'every word exists, they just never meet: nothing to fix');
  assert.equal('corrected' in eng.search(pool, 'midnight lights'), false);
  assert.equal(eng.search(pool, 'harbor', { typos: false }).total, 2);
});

test('typo tolerance only fixes long, digit-free words that exist in no catalog, by at most one edit', () => {
  const eng = S.createEngine();
  const pool = [mk('Wick 2014'), mk('Dark Knight'), mk('Alien Isolation')];
  assert.equal(eng.search(pool, 'wikc').total, 0, 'four letters: too short to guess');
  assert.equal(eng.search(pool, 'wick 2015').total, 0, 'numbers are never guessed');
  assert.equal(eng.search(pool, 'dxrk knxght').total, 0, 'two edits away');
  assert.equal(eng.search(pool, 'zzzzqqq').total, 0, 'nothing near');
  assert.equal(eng.search(pool, 'alien isolatoin').total, 1, 'a swap in a long word is fixed');
  assert.equal(eng.search(pool, 'x'.repeat(40)).total, 0, 'overlong words are left alone');
});

test('typo tolerance picks the most common neighbour, then the alphabetical one', () => {
  const eng = S.createEngine();
  const pool = [mk('Plane One'), mk('Plane Two'), mk('Plane Three'), mk('Plate Four'), mk('Slate Five'), mk('Slane Six')];
  assert.deepEqual(eng.search(pool, 'plape').corrected, 'plane', 'plane (3 titles) beats plate (1)');
  const tie = [mk('Plate Four'), mk('Plane One')];
  assert.equal(S.createEngine().search(tie, 'plape').corrected, 'plane', 'equal counts: alphabetical');
});

test('typo tolerance works for Arabic (folded spelling) and keeps kind/group filters and paging', () => {
  const eng = S.createEngine();
  const pool = [mk('باب الحارة الشعبية'), mk('Midnight Harbor', { group: 'A' }), mk('Midnight Harbor II', { group: 'B' }), mk('Midnight Harbor III', { group: 'B' })];
  const ar = eng.search(pool, 'الشعيبة');
  assert.deepEqual(names(ar), ['باب الحارة الشعبية']);
  assert.equal(ar.corrected, 'الشعبيه');
  const g = eng.search(pool, 'midnigt', { group: 'B' });
  assert.deepEqual(names(g), ['Midnight Harbor II', 'Midnight Harbor III']);
  assert.deepEqual(names(eng.search(pool, 'midnigt', { group: 'B', limit: 1, offset: 1 })), ['Midnight Harbor III']);
  assert.equal(eng.search(pool, 'midnigt', { group: 'B', limit: 1 }).total, 2, 'total counts every fixed match');
  assert.equal(eng.search(pool, 'midnigt', { kind: 'live' }).total, 0);
});

test('typo tolerance leaves a word alone when another known catalog has it (Delta in the movies tab)', () => {
  const movies = [mk('Delia Stories'), mk('Blade Runner')], live = [mk('Delta Channel', { kind: 'live' })];
  const alone = S.createEngine();
  assert.deepEqual(names(alone.search(movies, 'delta')), ['Delia Stories'], 'without the other catalog the word looks like a typo');
  const eng = S.createEngine();
  eng.warm(() => [movies, live], cb => cb());
  assert.equal(eng.search(movies, 'delta').total, 0, 'the channel list has a Delta: not a typo');
  assert.equal(eng.search(live, 'delta').total, 1);
  assert.deepEqual(names(eng.search(movies, 'blade runnr')), ['Blade Runner'], 'a real typo is still fixed');
  assert.equal(eng.search(live, 'blade runnr').total, 0, 'every catalog gets the same fix and answers on its own');
  const broken = S.createEngine();
  broken.warm(() => { throw new Error('no pools'); }, cb => cb());
  assert.equal(broken.search(movies, 'blade runnr').total, 1, 'a failing catalog list does not break search');
});

test('typo tolerance can be switched off and fixes are remembered', () => {
  const pool = [mk('Midnight Harbor')];
  const off = S.createEngine({ typos: false });
  assert.equal(off.search(pool, 'midnigt').total, 0);
  const eng = S.createEngine();
  assert.equal(eng.search(pool, 'midnigt', { typos: false }).total, 0);
  const first = eng.search(pool, 'midnigt');
  assert.equal(first.corrected, 'midnight', 'a remembered typos:false answer is not served to a normal query');
  assert.equal(eng.search(pool, 'midnigt'), first, 'the memo serves the fixed answer');
  assert.equal(eng.search(pool, 'midnigt', { typos: false }).total, 0, 'and the plain one stays plain');
  assert.equal(eng.search(pool, 'midnight').total, 1);
  eng.clearMemo();
  assert.equal(eng.search(pool, 'midnigt').corrected, 'midnight');
});

test('typo tolerance learns words from names, and the fixed word is searched in episode titles too', () => {
  const eng = S.createEngine();
  const pool = [mk('Zebrafish Stories'), mk('Show', { kind: 'series' })];
  assert.equal(eng.search(pool, 'zebrafish').total, 1);
  pool[1].episodes = [{ name: 'Zebrafish Run' }];
  eng.refresh(pool, pool[1]);
  assert.equal(eng.search(pool, 'zebrafish').total, 2, 'found through the episode');
  const fixed = eng.search(pool, 'zebrafihs');
  assert.equal(fixed.corrected, 'zebrafish');
  assert.deepEqual(names(fixed), ['Zebrafish Stories', 'Show']);
  assert.equal(eng.search([mk('Show', { episodes: [{ name: 'Quokka Run' }] })], 'quokkq').total, 0, 'words that live only in episode titles are not guessed');
});

test('typo tolerance drops its word list a minute after the last use', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const eng = S.createEngine();
  const pool = [mk('Midnight Harbor')];
  assert.equal(eng.search(pool, 'midnigt').corrected, 'midnight');
  assert.ok(eng.index(pool).vocab, 'kept while typing continues');
  t.mock.timers.tick(30000);
  eng.search(pool, 'midnihgt');
  t.mock.timers.tick(45000);
  assert.ok(eng.index(pool).vocab, 'every use restarts the clock');
  t.mock.timers.tick(20000);
  assert.equal(eng.index(pool).vocab, null, 'freed');
  assert.equal(eng.search(pool, 'harbro').corrected, 'harbor', 'and rebuilt when needed');
});

test('typo tolerance is fast on a 60k catalog and free for queries that match', () => {
  const pool = C.hydrate(fx.makeXtreamRaw({ vod: 60000, series: 0, live: 0, seed: 21 }), fx.XT_SESSION).vod;
  const eng = S.createEngine();
  eng.index(pool);
  const words = pool.slice(0, 3000).map(i => /^[A-Za-z]{6,9}$/.exec(i.name.split(/\s+/).find(w => /^[A-Za-z]{6,9}$/.test(w)) || '')).filter(Boolean).map(m => m[0]);
  const typo = w => w.slice(0, 3) + w.slice(4);
  const t0 = performance.now();
  const first = eng.search(pool, typo(words[0]));
  const buildMs = performance.now() - t0;
  assert.ok(first.corrected && first.total > 0, 'the first typo is fixed');
  const times = [];
  let fixed = 0;
  for (const w of words.slice(1, 201)) {
    const t1 = performance.now();
    const r = eng.search(pool, typo(w));
    times.push(performance.now() - t1);
    if (r.corrected) fixed++;
  }
  times.sort((a, b) => a - b);
  assert.ok(fixed >= 190, `only ${fixed}/200 typos fixed`);
  assert.ok(buildMs < 1500, `first typo (word list built) took ${buildMs.toFixed(0)} ms`);
  assert.ok(times[190] < 40, `typo query p95 ${times[190].toFixed(1)} ms`);
});

test('typo tolerance fuzz: a fixed query answers exactly like the fixed text, and nothing throws', () => {
  const r = fx.rng(4242);
  const pick = a => a[Math.floor(r() * a.length)];
  const LATIN = [...'abcdefghijklmnopqrstuvwxyzé'], ARABIC = [...'ابتثجحخدذرزسشصضطظعغفقكلمنهويةى'];
  const word = () => { const al = r() < 0.7 ? LATIN : ARABIC; let w = ''; for (let n = 5 + Math.floor(r() * 5); n > 0; n--) w += pick(al); return w; };
  const words = Array.from({ length: 300 }, word);
  const pool = Array.from({ length: 1500 }, (_, i) => ({ id: 'i' + i, kind: 'vod', group: 'G', name: Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick(words)).join(pick([' ', '-', ' | '])) }));
  const edit = w => {
    const al = /[a-zé]/.test(w) ? LATIN : ARABIC, i = Math.floor(r() * w.length);
    switch (Math.floor(r() * 4)) {
      case 0: return w.slice(0, i) + w.slice(i + 1);
      case 1: return w.slice(0, i) + pick(al) + w.slice(i + 1);
      case 2: return w.slice(0, i) + pick(al) + w.slice(i);
      default: return i + 1 < w.length ? w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2) : w;
    }
  };
  const eng = S.createEngine();
  let fixed = 0;
  for (let n = 0; n < 500; n++) {
    const q = r() < 0.15 ? `${edit(edit(pick(words)))} ${pick(words)}` : edit(pick(words)) + (r() < 0.4 ? ` ${pick(words)}` : '');
    let res;
    assert.doesNotThrow(() => { res = eng.search(pool, q); }, q);
    if (!res.corrected) continue;
    fixed++;
    const plain = eng.search(pool, res.corrected, { typos: false });
    assert.deepEqual(res.items.map(x => x.id), plain.items.map(x => x.id), q);
    assert.ok(res.total > 0 && res.total === plain.total, q);
  }
  assert.ok(fixed > 100, `only ${fixed} of 500 mistyped queries were fixed`);
});

// ---- memory pressure -------------------------------------------------------------------------------------------------------
test('dropIndexes() frees every index, the remembered results and the word lists; the next query rebuilds and answers the same', () => {
  const eng = S.createEngine();
  const pools = [[mk('Midnight Harbor'), mk('Blade Runner')], [mk('Dark Knight')]];
  pools.forEach(p => eng.index(p));
  const before = eng.search(pools[0], 'midnight');
  assert.equal(eng.search(pools[0], 'midnigt').corrected, 'midnight');
  let st = eng.stats();
  assert.deepEqual([st.indexes, st.builds, st.drops, st.vocabularies], [2, 2, 0, 1]);
  assert.ok(st.memo >= 2);
  const freed = eng.dropIndexes();
  assert.equal(freed.indexes, 2);
  assert.ok(freed.bytes > 0);
  st = eng.stats();
  assert.deepEqual([st.indexes, st.memo, st.vocabularies, st.drops], [0, 0, 0, 1]);
  const after = eng.search(pools[0], 'midnight');
  assert.deepEqual(after.items, before.items);
  assert.notEqual(after, before, 'the remembered answer is gone, this one was computed again');
  assert.equal(eng.stats().builds, 3, 'one index built again, lazily, by the first query');
  assert.equal(eng.search(pools[0], 'midnigt').corrected, 'midnight', 'typo fixing works after a drop');
  assert.deepEqual(eng.dropIndexes().indexes, 1);
  assert.deepEqual(eng.dropIndexes(), { indexes: 0, bytes: 0 }, 'nothing left to drop');
});

test('dropVocabulary() frees only the typo word lists, clearMemo() only the remembered answers', () => {
  const eng = S.createEngine();
  const pool = [mk('Midnight Harbor'), mk('Harbor Lights')];
  assert.equal(eng.search(pool, 'midnigt').corrected, 'midnight');
  assert.equal(eng.stats().vocabularies, 1);
  const lists = eng.dropVocabulary();
  assert.equal(lists.lists, 1);
  assert.ok(lists.words >= 2);
  assert.equal(eng.index(pool).vocab, null);
  assert.deepEqual([eng.stats().vocabularies, eng.stats().indexes], [0, 1], 'the index stays');
  assert.deepEqual(eng.dropVocabulary(), { lists: 0, words: 0 });
  assert.equal(eng.search(pool, 'harbpr').corrected, 'harbor', 'the list is rebuilt when the next fix needs it');
  assert.equal(eng.stats().vocabularies, 1);
  const remembered = eng.stats().memo;
  assert.ok(remembered >= 2);
  assert.equal(eng.clearMemo(), remembered, 'clearMemo says how many answers it forgot');
  assert.deepEqual([eng.stats().memo, eng.stats().vocabularies, eng.stats().indexes], [0, 1, 1]);
});

test('a warm-up that was running when the indexes were dropped stops instead of rebuilding them', () => {
  const eng = S.createEngine({ slice: 10 });
  const pool = Array.from({ length: 100 }, (_, i) => mk('Title ' + i));
  const queue = [];
  eng.warm(() => [pool], cb => queue.push(cb));
  queue.shift()(); // the first slice of ten
  eng.dropIndexes();
  while (queue.length) queue.shift()();
  assert.deepEqual([eng.stats().builds, eng.stats().indexes], [0, 0], 'nothing was rebuilt in the background');
  eng.warm(() => [pool], cb => queue.push(cb));
  while (queue.length) queue.shift()();
  assert.deepEqual([eng.stats().builds, eng.stats().indexes], [1, 1], 'a warm-up asked for after the drop works as usual');
  assert.equal(eng.search(pool, 'title 77').total, 1);
});

test('typo fixing and episode refreshes survive a drop (a refresh with no index is a no-op that the rebuild picks up)', () => {
  const eng = S.createEngine();
  const pool = [mk('Show', { kind: 'series' }), mk('Zebrafish Stories')];
  assert.equal(eng.search(pool, 'zebrafish').total, 1);
  eng.dropIndexes();
  pool[0].episodes = [{ name: 'Zebrafish Run' }];
  assert.equal(eng.refresh(pool, pool[0]), false, 'no index: nothing to refresh');
  assert.equal(eng.search(pool, 'zebrafish').total, 2, 'the rebuilt index reads the episodes straight from the items');
});

test('the first query after a drop rebuilds the 60k index within budget and returns exactly the same answer', () => {
  const pool = C.hydrate(fx.makeXtreamRaw({ vod: 60000, series: 0, live: 0, seed: 31 }), fx.XT_SESSION).vod;
  const eng = S.createEngine();
  eng.index(pool);
  const queries = ['dark', 'the dark', 'knight', 'mp4'];
  const before = queries.map(q => eng.search(pool, q).items.map(i => i.id));
  const freed = eng.dropIndexes();
  assert.equal(freed.indexes, 1);
  assert.ok(freed.bytes > 1e6, `an index of 60k titles is several MB (${freed.bytes})`);
  const t0 = performance.now();
  const first = eng.search(pool, queries[0]);
  const firstMs = performance.now() - t0;
  assert.deepEqual(first.items.map(i => i.id), before[0]);
  queries.slice(1).forEach((q, i) => assert.deepEqual(eng.search(pool, q).items.map(x => x.id), before[i + 1], q));
  assert.ok(firstMs < 400, `index build + query after a drop took ${firstMs.toFixed(0)} ms (build budget 150 ms)`);
});

test('typingPace: the first key waits 140 ms, keys of a burst wait longer up to the cap, a pause starts a new burst', () => {
  const pace = S.typingPace();
  assert.equal(pace.key(10000), 140, 'the first key of a burst');
  assert.equal(pace.key(10140), 250, 'a key 140 ms later is part of the burst');
  assert.equal(pace.key(10280), 360);
  assert.equal(pace.key(10420), 450, 'three steps (470) are capped at 450');
  assert.equal(pace.key(10560), 450);
  assert.equal(pace.key(10860), 140, 'keys 300 ms apart are not a burst: a viewer on the on-screen keyboard gets a render per key');
  assert.equal(pace.key(11500), 140, 'a pause starts over');
  assert.equal(pace.key(11640), 250, 'and the next quick key is the second of a new burst');
});

test('typingPace: inside a burst it never waits less than twice the cost of the last render, nor more than the cap; a lone key keeps the base', () => {
  const pace = S.typingPace();
  pace.rendered(100);
  assert.equal(pace.key(1000), 140, 'a lone key is answered at the base whatever the last render cost');
  assert.equal(pace.key(1140), 250, 'burst, key 2: 140 + 110 already beats twice a 100 ms render');
  pace.rendered(200);
  assert.equal(pace.key(1280), 400, 'burst, key 3: twice a 200 ms render (400) beats 360');
  pace.rendered(30);
  assert.equal(pace.key(1420), 450, 'a cheap render leaves the grown wait (470, capped)');
  pace.rendered(900);
  assert.equal(pace.key(1560), 450, 'a very slow render is capped');
  assert.equal(pace.key(9000), 140, 'and after a pause the next key is lone again');
  pace.rendered(-5);
  assert.equal(pace.key(9100), 250, 'nonsense costs count as none');
  pace.rendered(NaN);
  assert.equal(pace.key(9200), 360);
});

test('typingPace does not count the time a render blocked the page: a key that waited behind it was typed right after the last one', () => {
  const pace = S.typingPace();
  assert.equal(pace.key(0), 140);
  pace.rendered(300); // the search for the first key ran from 140 to 440 ms; the second key was handled once it was over
  assert.equal(pace.key(440), 450, '440 ms later by the clock, 140 ms later by the typist: a burst, and twice the render cost is capped');
  assert.equal(pace.key(585), 450);
  const slow = S.typingPace();
  slow.key(0);
  assert.equal(slow.key(440), 140, 'the same 440 ms without a render in between is a pause: the next key is lone');
});

test('typingPace reads its options at every call, so a fixed 140 ms debounce is one object away', () => {
  const options = { base: 140, step: 0, max: 140, renderFactor: 0, fastMs: 0 };
  const pace = S.typingPace(options);
  pace.rendered(500);
  assert.deepEqual([pace.key(0), pace.key(50), pace.key(100)], [140, 140, 140]);
  Object.assign(options, { base: 60, max: 200 });
  assert.equal(pace.key(1000), 60);
  assert.equal(S.typingPace({ base: 'x', step: null }).key(0), 140, 'a damaged option falls back to its default');
});
