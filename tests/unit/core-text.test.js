'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../js/core/text.js');

test('esc escapes markup characters and treats null/undefined as empty', () => {
  assert.equal(T.esc(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(T.esc(undefined), '');
  assert.equal(T.esc(null), '');
  assert.equal(T.esc(0), '0');
  assert.equal(T.esc('plain text'), 'plain text');
  assert.equal(T.esc('&amp;'), '&amp;amp;');
});

test('norm (legacy normaliser) keeps its exact behaviour', () => {
  assert.equal(T.norm("Spider-Man: Don't Stop [HD]_x+y"), 'spider man don t stop hd x y');
  assert.equal(T.norm('  A   B  '), 'a b');
  assert.equal(T.norm(null), '');
  assert.equal(T.norm('EG | مسلسلات'), 'eg مسلسلات');
});

const TITLE_CASES = [
  // [input, display title]
  ['Title (2019)', 'Title'],
  ['Title 2019', 'Title'],
  ['2019 Title', 'Title'],
  ['Blade Runner 2049', 'Blade Runner 2049'],
  ['Blade Runner 2049 2017', 'Blade Runner 2049'],
  ['Blade Runner 2049 (2017)', 'Blade Runner 2049'],
  ['2012', '2012'],
  ['(2019)', '(2019)'],
  ['1917 (2019)', '1917'],
  ['300 (2006)', '300'],
  ['The 100', 'The 100'],
  ['Title [2019]', 'Title'],
  ['Title (2019-2021)', 'Title'],
  ['Title - 2019', 'Title'],
  ['Title 2023-24', 'Title 2023-24'],
  ['Show 28.11.2026', 'Show 28.11.2026'],
  ['Title.2019.1080p', 'Title.2019.1080p'],
  ['Title (2019) 1080p', 'Title 1080p'],
  ['Movie | 2019 | HD', 'Movie | HD'],
  ['EN| Title 2019', 'EN| Title'],
  ['Spider-Man: No Way Home (2021)', 'Spider-Man: No Way Home'],
  ['Dune Part Two 2024 4K', 'Dune Part Two 4K'],
  ['Title (1899)', 'Title (1899)'],
  ['Title 2030', 'Title 2030'],
  ['فيلم الأسد 2024', 'فيلم الأسد'],
  ['AR| الفيل الأزرق 2 (2019)', 'AR| الفيل الأزرق 2'],
  ['مسلسل (2024) الحلقة 1', 'مسلسل الحلقة 1'],
  ['', ''],
  [null, ''],
  [undefined, '']
];
for (const [input, expected] of TITLE_CASES) {
  test(`cleanTitle(${JSON.stringify(input)}) -> ${JSON.stringify(expected)}`, () => assert.equal(T.cleanTitle(input), expected));
}

test('cleanTitle is idempotent and never empties a title', () => {
  for (const [input] of TITLE_CASES) {
    const once = T.cleanTitle(input);
    assert.equal(T.cleanTitle(once), once, `idempotent for ${JSON.stringify(input)}`);
    if (input && /\S/.test(input)) assert.ok(once.length > 0);
  }
});

test('dispName keeps live names untouched; itemTitle prefixes the series', () => {
  assert.equal(T.dispName({ kind: 'live', name: 'BBC One 2019' }), 'BBC One 2019');
  assert.equal(T.dispName({ kind: 'vod', name: 'Movie (2019)' }), 'Movie');
  assert.equal(T.dispName({ kind: 'live' }), '');
  assert.equal(T.itemTitle({ kind: 'episode', seriesName: 'Show (2020)', name: 'S01E02 · Pilot' }), 'Show — S01E02 · Pilot');
  assert.equal(T.itemTitle({ kind: 'vod', name: 'Movie 2019' }), 'Movie');
});

test('fmtCount abbreviates thousands', () => {
  assert.deepEqual([0, 999, 9999, 10000, 12345, 99999, 100000, 250000].map(T.fmtCount), ['0', '999', '9999', '10k', '12.3k', '100k', '100k', '250k']);
});

test('fmtTime formats h:mm:ss and m:ss and tolerates junk', () => {
  assert.deepEqual([0, 5, 65, 3599, 3600, 3661, 86399].map(T.fmtTime), ['0:00', '0:05', '1:05', '59:59', '1:00:00', '1:01:01', '23:59:59']);
  assert.deepEqual([-5, NaN, 'abc', null, undefined, '90', 61.9].map(T.fmtTime), ['0:00', '0:00', '0:00', '0:00', '0:00', '1:30', '1:01']);
});

test('fmtAgo buckets elapsed time', () => {
  const now = 1_700_000_000_000;
  const ago = s => T.fmtAgo(now - s * 1000, now);
  assert.equal(T.fmtAgo(0, now), '');
  assert.equal(ago(0), 'Just now');
  assert.equal(ago(59), 'Just now');
  assert.equal(ago(60), '1m ago');
  assert.equal(ago(3599), '59m ago');
  assert.equal(ago(3600), '1h ago');
  assert.equal(ago(86399), '23h ago');
  assert.equal(ago(86400), 'Yesterday');
  assert.equal(ago(172799), 'Yesterday');
  assert.equal(ago(172800), '2d ago');
  assert.equal(T.fmtAgo(now + 5000, now), 'Just now'); // future timestamps never go negative
});

test('fmtSize formats byte counts', () => {
  assert.deepEqual([0, 1, 1023, 1024, 1536, 1048576, 123 * 1048576, 5.5 * 1024 ** 3, 3 * 1024 ** 4].map(T.fmtSize), ['0 B', '1 B', '1023 B', '1 KB', '1.5 KB', '1 MB', '123 MB', '5.5 GB', '3 TB']);
  assert.deepEqual([-1, NaN, 'x', Infinity, undefined].map(T.fmtSize), ['', '', '', '', '']);
  assert.equal(T.fmtSize('2048'), '2 KB');
});

// The previous implementation, as the reference for the fast path.
function urlBaseNameReference(u) {
  try {
    const p = new URL(u).pathname;
    return decodeURIComponent(p.slice(p.lastIndexOf('/') + 1));
  } catch {
    const clean = String(u || '').split('?')[0];
    return clean.slice(clean.lastIndexOf('/') + 1);
  }
}
test('urlBaseName returns the decoded file name', () => {
  const cases = [
    ['http://h:8080/movie/u/p/123.mkv?x=1#frag', '123.mkv'],
    ['http://h', ''], ['http://h/', ''], ['http://h/a/b/', ''],
    ['http://h/a%20b.mkv', 'a b.mkv'],
    ['http://h/%D9%81%D9%8A%D9%84%D9%85.mp4', 'فيلم.mp4'],
    ['http://h/ملف.mp4', 'ملف.mp4'],
    ['relative/path/x.ts?y', 'x.ts'],
    ['file:///C:/v/a.mp4', 'a.mp4'],
    ['http://user:pw@h/x/y.m3u8', 'y.m3u8'],
    ['http://h/100%.mp4', '100%.mp4'],
    ['', ''], [null, ''], [undefined, '']
  ];
  for (const [input, expected] of cases) assert.equal(T.urlBaseName(input), expected, String(input));
});
test('urlBaseName matches the previous implementation on typical stream urls', () => {
  const urls = [];
  for (const host of ['http://a.example:8080', 'https://b.example', 'rtmp://c.example/live', 'http://127.0.0.1:9000'])
    for (const path of ['/live/u/p/1.m3u8', '/movie/u/p/22.mkv', '/series/u/p/3.mp4', '/x/y/z', '/a%20b/c%2Fd.ts', '/', ''])
      for (const tail of ['', '?token=abc', '?a=1&b=2#h', '#only'])
        urls.push(host + path + tail);
  for (const u of urls) assert.equal(T.urlBaseName(u), urlBaseNameReference(u), u);
});

// ---- fold ------------------------------------------------------------------------------------------------------------
const FOLD_CASES = [
  // [label, input, folded]
  ['case', 'The DARK Knight', 'the dark knight'],
  ['punctuation and spaces', '  Spider-Man:  No_Way.Home!! ', 'spider man no way home'],
  ['apostrophes join', "Don't Stop — Don’t", 'dont stop dont'],
  ['digits', 'Se7en 1995', 'se7en 1995'],
  ['Latin diacritics', 'CAFÉ Münchën Crème Brûlée', 'cafe munchen creme brulee'],
  ['Latin ligatures and special letters', 'Straße ÆØ œ Łódź', 'strasse aeo oe lodz'],
  ['dotted capital I', 'İstanbul', 'istanbul'],
  ['fullwidth forms', 'Ａｂｃ１２３', 'abc123'],
  ['superscripts and TM/R marks', 'x™ y® 2²', 'x y 22'],
  ['alef with hamza/madda/wasla', 'أحمد وإبراهيم وآدم', 'احمد وابراهيم وادم'],
  ['alef maqsura to ya', 'على ليلى موسى', 'علي ليلي موسي'],
  ['taa marbuta to heh', 'مدرسة المشاغبين', 'مدرسه المشاغبين'],
  ['hamza on waw/ya', 'مؤمن رئيس', 'مومن رييس'],
  ['tashkeel', 'أَحْمَد مُحَمَّد', 'احمد محمد'],
  ['tatweel', 'الـــمـلـك', 'الملك'],
  ['Arabic-Indic digits', 'مدرسة ٢٠٢٣ - ١٠', 'مدرسه 2023 10'],
  ['Persian digits and letters', 'کتاب ۱۲۳ ی', 'كتاب 123 ي'],
  ['Arabic punctuation', 'مرحبا، كيف؟ حالك؛', 'مرحبا كيف حالك'],
  ['bidi and zero-width marks', '\u200fTitle\u200e \u202bX\u202c\u200b', 'title x'],
  ['presentation forms', 'ﻻ ﷲ', 'لا الله'],
  ['Cyrillic', 'ЁЖ Йод', 'еж иод'],
  ['CJK is kept', '日本語 タイトル', '日本語 タイトル'],
  ['math alphanumerics (astral)', '𝐒𝐩𝐢𝐝𝐞𝐫-𝐌𝐚𝐧', 'spider man'],
  ['emoji are separators', 'Party 🎉🎊 Time', 'party time'],
  ['only separators', ' --- ', ''],
  ['empty', '', '']
];
for (const [label, input, expected] of FOLD_CASES) test(`fold: ${label}`, () => assert.equal(T.fold(input), expected));

test('fold is idempotent and handles non-strings', () => {
  for (const [, input] of FOLD_CASES) assert.equal(T.fold(T.fold(input)), T.fold(input));
  assert.equal(T.fold(null), '');
  assert.equal(T.fold(undefined), '');
  assert.equal(T.fold(12.5), '12 5');
});

test('taa marbuta folding is optional', () => {
  const keep = T.createFolder({ taaMarbuta: false });
  assert.equal(keep.fold('مدرسة'), 'مدرسة');
  assert.equal(T.createFolder().fold('مدرسة'), 'مدرسه');
  assert.equal(keep.fold('أحمد'), 'احمد'); // other folds still apply
});

test('fold truncates absurdly long input instead of exhausting memory', () => {
  const folded = T.fold('ab '.repeat(50000));
  assert.ok(folded.length <= T.MAX_INPUT);
  assert.ok(T.fold('x'.repeat(100000)).length <= T.MAX_INPUT);
});

test('fold maps ASCII exactly like the plain regex approach', () => {
  const rng = require('./core-fixtures.js').rng(11);
  const alphabet = 'abcXYZ019 -_.,:;!?/\\()[]{}"\'+*&%$#@~`|<>\t\n';
  for (let i = 0; i < 2000; i++) {
    let s = '';
    for (let k = 0, len = Math.floor(rng() * 40); k < len; k++) s += alphabet[Math.floor(rng() * alphabet.length)];
    const expected = s.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    assert.equal(T.fold(s), expected, JSON.stringify(s));
  }
});

test('fold never throws and always yields a trimmed single-spaced string (random Unicode)', () => {
  const rng = require('./core-fixtures.js').rng(2024);
  const ranges = [[0x20, 0x7e], [0xa0, 0x24f], [0x300, 0x36f], [0x400, 0x4ff], [0x600, 0x6ff], [0x750, 0x77f], [0x900, 0x97f], [0x2000, 0x206f], [0x3040, 0x30ff], [0x4e00, 0x4f00], [0xd800, 0xdfff], [0xfb50, 0xfdff], [0xfe70, 0xfeff], [0xfff0, 0xffff]];
  for (let i = 0; i < 3000; i++) {
    let s = '';
    for (let k = 0, len = Math.floor(rng() * 60); k < len; k++) {
      const [a, b] = ranges[Math.floor(rng() * ranges.length)];
      s += String.fromCharCode(a + Math.floor(rng() * (b - a + 1)));
      if (rng() < 0.05) s += String.fromCodePoint(0x1d400 + Math.floor(rng() * 800));
      if (rng() < 0.03) s += String.fromCodePoint(0x1f300 + Math.floor(rng() * 200));
    }
    const out = T.fold(s);
    assert.equal(typeof out, 'string');
    assert.ok(!/^ | $|  /.test(out), JSON.stringify(out));
    assert.equal(T.fold(out), out, 'idempotent');
    assert.ok(!/[\u0640\u064b-\u065f\u0300-\u036f\u200b-\u200f]/.test(out));
  }
});

test('foldInto appends into a shared buffer', () => {
  const buf = new Uint16Array(256);
  let p = T.foldInto('Hello  World', buf, 0);
  buf[p++] = 10;
  const q = p;
  p = T.foldInto('أحمد', buf, p);
  assert.equal(T.codesToString(buf, 0, q), 'hello world\n');
  assert.equal(T.codesToString(buf, q, p), 'احمد');
});

test('tokenize splits folded text', () => {
  assert.deepEqual(T.tokenize('a bc d'), ['a', 'bc', 'd']);
  assert.deepEqual(T.tokenize(''), []);
});

test('fold stays fast on a 60k title catalog', () => {
  const { makeXtreamRaw } = require('./core-fixtures.js');
  const names = makeXtreamRaw({ vod: 60000, series: 0, live: 0 }).vod.map(v => v.name);
  const buf = new Uint16Array(names.length * 90);
  const best = [1, 2, 3].map(() => {
    const t0 = process.hrtime.bigint();
    let p = 0;
    for (let i = 0; i < names.length; i++) { p = T.foldInto(names[i], buf, p); buf[p++] = 10; }
    return Number(process.hrtime.bigint() - t0) / 1e6;
  });
  assert.ok(Math.min(...best) < 120, `folding 60k titles took ${Math.min(...best).toFixed(1)} ms`);
});
