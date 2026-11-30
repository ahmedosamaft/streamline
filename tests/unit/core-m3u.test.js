'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M3U = require('../../js/core/m3u.js');
const fx = require('./core-fixtures.js');

const names = list => list.map(e => e.name);

test('parses the basic playlist shape', () => {
  const text = '#EXTM3U\n#EXTINF:-1 tvg-id="bbc1" tvg-name="BBC One HD" tvg-logo="http://l/bbc.png" group-title="UK | News",BBC One\nhttp://s/live/1.m3u8\n#EXTINF:123 group-title="Movies",Heat (1995)\nhttp://s/movie/2.mkv\n';
  const e = M3U.parse(text);
  assert.equal(e.length, 2);
  assert.deepEqual(e[0], { name: 'BBC One', url: 'http://s/live/1.m3u8', logo: 'http://l/bbc.png', group: 'UK | News', tvgId: 'bbc1', tvgName: 'BBC One HD', duration: -1 });
  assert.equal(e[1].name, 'Heat (1995)');
  assert.equal(e[1].duration, 123);
  assert.equal(e[1].group, 'Movies');
  assert.equal(e[1].logo, '');
});

test('BOM, CRLF, LF and CR line endings, with or without a final newline', () => {
  const body = ['#EXTM3U', '#EXTINF:-1,One', 'http://a/1', '#EXTINF:-1,Two', 'http://a/2'];
  for (const [label, text] of [['bom+lf', '\uFEFF' + body.join('\n')], ['crlf', body.join('\r\n') + '\r\n'], ['cr', body.join('\r')], ['lf+trailing', body.join('\n') + '\n\n\n']]) {
    const e = M3U.parse(text);
    assert.deepEqual(names(e), ['One', 'Two'], label);
    assert.deepEqual(e.map(x => x.url), ['http://a/1', 'http://a/2'], label);
  }
});

test('attributes: any order, any case, single/double/no quotes, commas inside quotes, unknown keys', () => {
  const e = M3U.parse([
    '#EXTINF:-1 GROUP-TITLE="A, B" TVG-LOGO=\'http://l/x.png\' tvg-id=abc tvg-chno="7" catchup-days="3",Name',
    'http://u/1',
    '#EXTINF:-1 tvg-name="Only Attr",',
    'http://u/2'
  ].join('\n'), null, { attrs: true });
  assert.equal(e[0].group, 'A, B');
  assert.equal(e[0].logo, 'http://l/x.png');
  assert.equal(e[0].tvgId, 'abc');
  assert.equal(e[0].name, 'Name');
  assert.deepEqual(e[0].attrs, { 'group-title': 'A, B', 'tvg-logo': 'http://l/x.png', 'tvg-id': 'abc', 'tvg-chno': '7', 'catchup-days': '3' });
  assert.equal(e[1].name, 'Only Attr', 'tvg-name is the fallback title');
});

test('titles may contain commas and quotes; a missing comma still yields a title', () => {
  const e = M3U.parse('#EXTINF:-1 group-title="G",Hello, World "quoted"\nhttp://u/1\n#EXTINF:-1 My Channel\nhttp://u/2\n#EXTINF:-1,   spaced   \nhttp://u/3');
  assert.deepEqual(names(e), ['Hello, World "quoted"', 'My Channel', 'spaced']);
});

test('durations: negative, decimal, absent', () => {
  const e = M3U.parse('#EXTINF:-1,a\nhttp://u/1\n#EXTINF:12.5,b\nhttp://u/2\n#EXTINF:,c\nhttp://u/3\n#EXTINF:tvg-id="x",d\nhttp://u/4');
  assert.equal(e[0].duration, -1);
  assert.equal(e[1].duration, 12.5);
  assert.ok(Number.isNaN(e[2].duration));
  assert.ok(Number.isNaN(e[3].duration));
  assert.equal(e[3].tvgId, 'x');
});

test('#EXTGRP is sticky until the next one and only fills a missing group-title', () => {
  const e = M3U.parse(['#EXTGRP:Sports', '#EXTINF:-1,a', 'http://u/1', '#EXTINF:-1 group-title="Own",b', 'http://u/2', '#EXTINF:-1,c', 'http://u/3', '#EXTGRP:News', '#EXTINF:-1,d', 'http://u/4'].join('\n'));
  assert.deepEqual(e.map(x => x.group), ['Sports', 'Own', 'Sports', 'News']);
});

test('#EXTVLCOPT, #KODIPROP and other directives between EXTINF and URL are skipped', () => {
  const e = M3U.parse(['#EXTM3U url-tvg="http://epg"', '#EXTINF:-1,A', '#EXTVLCOPT:http-user-agent=Mozilla', '#KODIPROP:inputstream=inputstream.adaptive', '#EXT-X-SOMETHING:1', '# a comment', 'http://u/1'].join('\n'));
  assert.equal(e.length, 1);
  assert.equal(e[0].url, 'http://u/1');
  assert.equal(e[0].name, 'A');
});

test('malformed input is tolerated', () => {
  assert.deepEqual(M3U.parse(''), []);
  assert.deepEqual(M3U.parse(null), []);
  assert.deepEqual(M3U.parse(undefined), []);
  assert.deepEqual(M3U.parse('   \n\n  '), []);
  assert.deepEqual(M3U.parse('http://only.a/url\nhttp://another/one'), [], 'bare URLs have no title and are ignored');
  assert.deepEqual(M3U.parse('#EXTM3U\n#EXTINF:-1,Dangling'), [], 'EXTINF without URL');
  const twice = M3U.parse('#EXTINF:-1,First\n#EXTINF:-1,Second\nhttp://u/1');
  assert.deepEqual(names(twice), ['Second']);
  assert.equal(M3U.parse('#EXTINF:-1 tvg-logo="unterminated,Name\nhttp://u/1').length, 1);
  assert.equal(M3U.parse('#EXTINF\nhttp://u/1').length, 1);
  assert.equal(M3U.parse('#extinf:-1,lower\nhttp://u/1')[0].name, 'lower');
  assert.equal(M3U.parse(12345).length, 0);
  assert.equal(M3U.parse('#EXTINF:-1,x\n\u00a0http://u/1\u00a0')[0].url, 'http://u/1', 'URL whitespace incl. NBSP is trimmed');
  assert.equal(M3U.parse('#EXTINF:-1,x\nhttp://u/1|User-Agent=Foo')[0].url, 'http://u/1|User-Agent=Foo');
});

test('streaming callback receives entries in order and parse returns the count', () => {
  const seen = [];
  const count = M3U.parse('#EXTINF:-1,a\nhttp://u/1\n#EXTINF:-1,b\nhttp://u/2', e => seen.push(e.name));
  assert.equal(count, 2);
  assert.deepEqual(seen, ['a', 'b']);
});

test('random garbage never throws', () => {
  const rng = fx.rng(77);
  const pieces = ['#EXTINF:', '#EXTINF:-1 ', 'tvg-id="', '"', "'", ',', '\n', '\r\n', '\r', 'http://x/y.m3u8', '#EXTGRP:', 'a=b', '=', ' ', '\ufeff', '#', 'ملف', '\u0000', 'group-title=', '€'];
  for (let i = 0; i < 3000; i++) {
    let s = '';
    for (let k = 0, n = Math.floor(rng() * 25); k < n; k++) s += pieces[Math.floor(rng() * pieces.length)];
    assert.doesNotThrow(() => M3U.parse(s, null, { attrs: true }), JSON.stringify(s));
  }
});

test('a 200k-entry playlist parses without stack problems and in reasonable time', () => {
  const text = fx.makeM3U(200000, 7, { eol: '\r\n' });
  assert.ok(text.length > 20e6);
  const t0 = process.hrtime.bigint();
  const e = M3U.parse(text);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(e.length, 200000);
  assert.equal(e[0].url, 'http://stream.example.test/live/u/p/0.ts');
  assert.ok(e[199999].url.endsWith('/199999.mp4'));
  assert.ok(ms < 3000, `parsing 200k entries took ${ms.toFixed(0)} ms`);
  const count = M3U.parse(text, () => {});
  assert.equal(count, 200000);
});
