'use strict';
/* Core.Redact: credentials never reach a log line, whatever shape the provider's URLs have. Run by `npm test`. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Redact = require('../../js/core/redact.js');

const T = Redact.text;
const U = 'USERX';
const P = 'PW-S3cr3t';
const ROOT = path.join(__dirname, '..', '..');

test.beforeEach(() => Redact.forget());

// [what it is, what a log line holds, what must be left of it]
const SHAPES = [
  // Xtream API and playlist links
  ['player_api login', `http://h:8080/player_api.php?username=${U}&password=${P}`, 'http://h:8080/player_api.php?username=***&password=***'],
  ['player_api keeps the action and ids', `http://h:8080/player_api.php?username=${U}&password=${P}&action=get_series_info&series_id=12`, 'http://h:8080/player_api.php?username=***&password=***&action=get_series_info&series_id=12'],
  ['password before username, https, no port', `https://host.example.com/player_api.php?password=${P}&username=${U}&action=get_vod_info&vod_id=7`, 'https://host.example.com/player_api.php?password=***&username=***&action=get_vod_info&vod_id=7'],
  ['get.php m3u_plus', `http://h/get.php?username=${U}&password=${P}&type=m3u_plus&output=ts`, 'http://h/get.php?username=***&password=***&type=m3u_plus&output=ts'],
  ['panel_api', `http://h/panel_api.php?username=${U}&password=${P}`, 'http://h/panel_api.php?username=***&password=***'],
  ['xmltv', `http://h:8080/xmltv.php?username=${U}&password=${P}`, 'http://h:8080/xmltv.php?username=***&password=***'],
  ['streaming/timeshift.php', `http://h/streaming/timeshift.php?username=${U}&password=${P}&stream=123&start=2024-01-01:12-00&duration=60`, 'http://h/streaming/timeshift.php?username=***&password=***&stream=123&start=2024-01-01:12-00&duration=60'],
  ['user and pass', 'http://h/x?user=bob99&pass=hunter22', 'http://h/x?user=***&pass=***'],
  ['login and pwd', 'http://h/x?login=bob99&pwd=hunter22', 'http://h/x?login=***&pwd=***'],
  ['upper-case names', `http://h/p.php?USERNAME=${U}&PASSWORD=${P}`, 'http://h/p.php?USERNAME=***&PASSWORD=***'],
  ['html entity separator', `http://h/player_api.php?username=${U}&amp;password=${P}&amp;action=x`, 'http://h/player_api.php?username=***&amp;password=***&amp;action=x'],
  ['an encoded & and = inside the password', `http://h/p.php?username=${U}&password=a%26b%3Dc&x=1`, 'http://h/p.php?username=***&password=***&x=1'],
  ['an apostrophe inside the password', "http://h/p.php?username=U1&password=it's%20ok&x=1", 'http://h/p.php?username=***&password=***&x=1'],
  ['a quoted link', `'http://h/player_api.php?username=${U}&password=${P}' failed`, "'http://h/player_api.php?username=***&password=***' failed"],
  ['an empty password stays visible as empty', 'http://h/p.php?username=&password=&x=1', 'http://h/p.php?username=&password=&x=1'],
  ['undefined stays visible: it is the bug, not a secret', 'http://h/p.php?username=undefined&password=undefined', 'http://h/p.php?username=undefined&password=undefined'],
  // tokens and keys in query strings
  ['token', 'https://cdn.example.com/hls/index.m3u8?token=abc123XYZ', 'https://cdn.example.com/hls/index.m3u8?token=***'],
  ['access_token', 'https://api.example.com/v1/list?access_token=ya29.a0AfH6&expires=3600', 'https://api.example.com/v1/list?access_token=***&expires=3600'],
  ['api_key', 'https://api.example.com/search?q=dune&api_key=k3y123', 'https://api.example.com/search?q=dune&api_key=***'],
  ['key and secret', 'http://h/x?key=abc&secret=def&n=1', 'http://h/x?key=***&secret=***&n=1'],
  ['auth', 'http://h/stream.ts?auth=abcdef123456', 'http://h/stream.ts?auth=***'],
  ['signature', 'https://cdn.example.com/seg.ts?sig=abc123&exp=1700000000', 'https://cdn.example.com/seg.ts?sig=***&exp=1700000000'],
  ['stalker mac', 'http://h/play/live.php?mac=00:1A:79:AB:CD:EF&stream=123&extension=ts', 'http://h/play/live.php?mac=***&stream=123&extension=ts'],
  // credentials in the path
  ['live', `http://h:8080/live/${U}/${P}/123.ts`, 'http://h:8080/live/***/***/123.ts'],
  ['live m3u8 over https', `https://host.example.com/live/${U}/${P}/123.m3u8`, 'https://host.example.com/live/***/***/123.m3u8'],
  ['movie', `http://h:8080/movie/${U}/${P}/456.mp4`, 'http://h:8080/movie/***/***/456.mp4'],
  ['series', `http://h:8080/series/${U}/${P}/789.mkv`, 'http://h:8080/series/***/***/789.mkv'],
  ['host/user/pass/id', `http://h:8080/${U}/${P}/789`, 'http://h:8080/***/***/789'],
  ['host/user/pass/id.ts', `http://h:8080/${U}/${P}/789.ts`, 'http://h:8080/***/***/789.ts'],
  ['host/user/pass/id.m3u8 with a query', `http://h:8080/${U}/${P}/789.m3u8?x=1`, 'http://h:8080/***/***/789.m3u8?x=1'],
  ['an IPv6 host', `http://[::1]:8080/${U}/${P}/55.m3u8`, 'http://[::1]:8080/***/***/55.m3u8'],
  ['timeshift', `http://h:8080/timeshift/${U}/${P}/60/2024-01-01:12-00/123.ts`, 'http://h:8080/timeshift/***/***/60/2024-01-01:12-00/123.ts'],
  ['playlist', `http://h:8080/playlist/${U}/${P}/m3u_plus`, 'http://h:8080/playlist/***/***/m3u_plus'],
  ['playlist with output', `http://h:8080/playlist/${U}/${P}/m3u_plus/ts`, 'http://h:8080/playlist/***/***/m3u_plus/ts'],
  ['hlsr: token, user and password', 'http://h/hlsr/TOK123456789/USERX/PW-S3cr3t/123/1700/1800/index.m3u8', 'http://h/hlsr/***/***/***/123/1700/1800/index.m3u8'],
  ['live/play/<token>', 'http://h/live/play/abcdefghijklmnopqrstuvwxyz012345/123.ts', 'http://h/live/***/***/123.ts'],
  ['play/<opaque token>', 'http://h/play/abcdefghijklmnopqrstuvwxyz0123456789', 'http://h/play/***'],
  ['path and query together', `http://h:8080/live/${U}/${P}/123.ts?token=zzz9`, 'http://h:8080/live/***/***/123.ts?token=***'],
  ['PHP-escaped slashes in a JSON body', 'http:\\/\\/h:8080\\/live\\/USERX\\/PW-S3cr3t\\/123.ts', 'http:\\/\\/h:8080\\/live\\/***\\/***\\/123.ts'],
  ['a link inside a log sentence', `GET http://h/live/${U}/${P}/123.ts -> 404`, 'GET http://h/live/***/***/123.ts -> 404'],
  ['an unencoded link in a query', `url=http://h/${U}/${P}/123&ua=x`, 'url=http://h/***/***/123&ua=x'],
  ['a path echoed by an error page', `Cannot GET /${U}/${P}/123.ts`, 'Cannot GET /***/***/123.ts'],
  ['a family path echoed by an error page', `404 Not Found: "/live/${U}/${P}/123.ts"`, '404 Not Found: "/live/***/***/123.ts"'],
  // user:pass@host
  ['userinfo', `http://${U}:${P}@h:8080/live/1.ts`, 'http://***@h:8080/live/1.ts'],
  ['a token as the user name', 'https://ghp_abc123@github.com/org/repo.git', 'https://***@github.com/org/repo.git'],
  ['an @ inside the password', `http://${U}:p@ss@h/x.ts`, 'http://***@h/x.ts'],
  // a URL percent-encoded inside the proxy's query
  ['proxy: player_api login', `/proxy?url=http%3A%2F%2Fh%3A8080%2Fplayer_api.php%3Fusername%3D${U}%26password%3D${P}&ua=Foo`, '/proxy?url=http%3A%2F%2Fh%3A8080%2Fplayer_api.php%3Fusername%3D***%26password%3D***&ua=Foo'],
  ['proxy: live stream', `/proxy?url=http%3A%2F%2Fh%3A8080%2Flive%2F${U}%2F${P}%2F123.ts&ua=Foo`, '/proxy?url=http%3A%2F%2Fh%3A8080%2Flive%2F***%2F***%2F123.ts&ua=Foo'],
  ['proxy: host/user/pass/id', `/proxy?url=http%3A%2F%2Fh%3A8080%2F${U}%2F${P}%2F789.ts`, '/proxy?url=http%3A%2F%2Fh%3A8080%2F***%2F***%2F789.ts'],
  ['proxy: userinfo', `/proxy?url=http%3A%2F%2F${U}%3A${P}%40h%3A8080%2Fx.ts`, '/proxy?url=http%3A%2F%2F***%40h%3A8080%2Fx.ts'],
  ['proxy: get.php', `/proxy?url=http%3A%2F%2Fh%2Fget.php%3Fusername%3D${U}%26password%3D${P}%26type%3Dm3u_plus&ua=x`, '/proxy?url=http%3A%2F%2Fh%2Fget.php%3Fusername%3D***%26password%3D***%26type%3Dm3u_plus&ua=x'],
  ['proxy: lower-case hex digits', `/proxy?url=http%3a%2f%2fh%2fplayer_api.php%3fusername%3d${U}%26password%3d${P}`, '/proxy?url=http%3a%2f%2fh%2fplayer_api.php%3fusername%3d***%26password%3d***'],
  ['proxy: an encoded & inside the password', '/proxy?url=http%3A%2F%2Fh%2Fp.php%3Fusername%3DU1%26password%3Da%2526b%26x%3D1&ua=Foo', '/proxy?url=http%3A%2F%2Fh%2Fp.php%3Fusername%3D***%26password%3D***%26x%3D1&ua=Foo'],
  // headers, JSON and plain text
  ['Authorization: Basic', 'Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic ***'],
  ['Authorization: Bearer', 'Authorization: Bearer abc.def.ghi123', 'Authorization: Bearer ***'],
  ['Proxy-Authorization', 'Proxy-Authorization: Basic dXNlcjpwYXNz', 'Proxy-Authorization: Basic ***'],
  ['a JSON authorization header', '{"authorization":"Bearer abc.def.ghi123","x":1}', '{"authorization":"Bearer ***","x":1}'],
  ['Cookie', 'Cookie: sid=abc123; theme=dark', 'Cookie: ***'],
  ['Set-Cookie', 'Set-Cookie: sessionid=abc123; Path=/; HttpOnly', 'Set-Cookie: ***'],
  ['a Bearer value in a sentence', 'sent Bearer abc123def456 to the server', 'sent Bearer *** to the server'],
  ['a JWT', 'rejected eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl by the server', 'rejected *** by the server'],
  ['the Xtream session object', '{"base":"http://h:8080","user":"USERX","pass":"PW-S3cr3t","ua":"Foo","primaryExt":"m3u8"}', '{"base":"http://h:8080","user":"***","pass":"***","ua":"Foo","primaryExt":"m3u8"}'],
  ['the encrypted password of the disk cache', '{"base":"http://h","user":"USERX","passEnc":"AbCd1234==","encMode":"dpapi"}', '{"base":"http://h","user":"***","passEnc":"***","encMode":"dpapi"}'],
  ['the saved login {s,u,p}', '{"s":"http://h:8080","u":"USERX","p":"PW-S3cr3t"}', '{"s":"http://h:8080","u":"***","p":"***"}'],
  ['the user_info of a player_api answer', '{"user_info":{"username":"USERX","password":"PW-S3cr3t","status":"Active","max_connections":"1"}}', '{"user_info":{"username":"***","password":"***","status":"Active","max_connections":"1"}}'],
  ['an answer cut in the middle of the password', '{"user_info":{"username":"USERX","password":"PW-S3', '{"user_info":{"username":"***","password":"***'],
  ['a numeric password', '{"password":12345}', '{"password":***}'],
  ['a Python-style dict', "{'pass': 'x1y2', 'user': 'bob99'}", "{'pass': '***', 'user': '***'}"],
  ['JSON escaped inside a JSON string', '{\\"pass\\":\\"PW-S3cr3t\\",\\"user\\":\\"USERX\\"}', '{\\"pass\\":\\"***\\",\\"user\\":\\"***\\"}'],
  ['plain text', 'login failed: password=hunter2 user=bob99', 'login failed: password=*** user=***'],
  ['a value that is itself a pair', 'a=b=c password=password=x', 'a=b=c password=***']
];

// What a reader needs for debugging must survive: none of these holds a credential.
const READABLE = [
  'GET http://host:8080/player_api.php?action=get_live_streams -> 200',
  'http://h/player_api.php?action=get_live_streams&category_id=12',
  'series_id=12&stream_id=5&vod_id=7&action=get_series_info',
  'Playing "Movie" (resume @ 12:30)',
  'Loaded 400 channels, 2000 movies, 600 series',
  'http://h/img/live/12.svg',
  'https://image.tmdb.org/t/p/w500/kqjL17yufvn9OVLyXYpvtyrFfak.jpg',
  'https://opensubtitles-v3.strem.io/subtitles/movie/tt1234567.json',
  'https://rest.opensubtitles.org/search/episode-1/imdbid-123/season-1/sublanguageid-eng',
  'https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/12345',
  'https://api.themoviedb.org/3/movie/123',
  'https://api.themoviedb.org/3/movie/123/credits',
  'https://example.com/2024/05/12',
  'http://h/live/12345.ts',
  'http://h/hls/channel1/index.m3u8',
  'http://h:8080/series/12/1',
  'GET /img/live/12.svg 404 and /images/posters/123.jpg and /api/v1/123 and /2024/05/12 and /3/movie/123',
  'path /home/user/notes.txt, 12/05/2024, 3/4/5 and size 1920/1080/25',
  '/proxy?url=http%3A%2F%2Fh%2Fimg%2F1.png&ua=Foo',
  'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  'UA="IPTVSmartersPlayer" user-agent=VLC/3.0.20 user_agent: okhttp/4.9.3',
  'Tests passed: 5, compass=north, keyword=abc, signal=strong, Basic authentication failed',
  'Active user: 3, auth: required, key: fastBootV1',
  'الاسم: أحمد، البريد: bob@example.com',
  'mailto:bob@example.com and see https://a.b/c?d=e#frag',
  "tests: don't mask this 'quoted'"
];

test('every URL shape a provider uses is masked, and only the credentials', () => {
  assert.ok(SHAPES.length >= 40, 'the table covers 40+ shapes');
  for (const [label, input, expected] of SHAPES) {
    assert.equal(T(input), expected, label);
    assert.equal(T(expected), expected, `${label}: masking is idempotent`);
    assert.equal(Redact.url(input), expected, `${label}: url() is the same rule set`);
  }
});

test('text that holds no credential comes back unchanged', () => {
  for (const line of READABLE) assert.equal(T(line), line);
});

test('non-string inputs: null/undefined are empty, numbers and objects are written out, errors keep their message', () => {
  assert.equal(T(null), '');
  assert.equal(T(undefined), '');
  assert.equal(T(0), '0');
  assert.equal(T(false), 'false');
  assert.equal(T(12.5), '12.5');
  assert.equal(T(10n), '10');
  assert.equal(T(new Error('boom password=abc')), 'Error: boom password=***');
  assert.equal(T({ pass: 'x1', a: [1, { token: 't1' }] }), '{"pass":"***","a":[1,{"token":"***"}]}');
  assert.equal(T(['http://h/live/USERX/PW-S3cr3t/1.ts']), '["http://h/live/***/***/1.ts"]');
});

test('register(): an exact password is masked wherever it shows up, raw and URL-encoded, even in prose', () => {
  assert.equal(Redact.register('p@ss word!'), true);
  assert.equal(T('echo: p@ss word! end'), 'echo: *** end');
  assert.equal(T('echo: p%40ss%20word! end'), 'echo: *** end', 'encodeURIComponent form');
  assert.equal(T('echo: p%40ss%20word%21 end'), 'echo: *** end', 'URLSearchParams form');
  assert.equal(T('echo: p%40ss+word%21 end'), 'echo: *** end', 'form-encoded space');
  assert.equal(Redact.register('p@ss word!'), false, 'nothing new the second time');
  assert.equal(T(T('echo: p@ss word! end')), 'echo: *** end');
});

test('register(): the trimmed form too, the longest secret first, and nothing that would make the output unstable', () => {
  assert.equal(Redact.register('  abcd  '), true);
  assert.equal(T('x abcd y'), 'x *** y', 'the trimmed form');
  assert.equal(T('x   abcd   y'), 'x *** y', 'the padded form as typed');
  Redact.register('swordfish');
  Redact.register('swordfish99');
  assert.equal(T('a swordfish99 b'), 'a *** b', 'not "***99"');
  for (const bad of [undefined, null, 5, {}, '', ' ', 'x', '***', '*', ' ** ', 'y'.repeat(300)]) assert.equal(Redact.register(bad), false, `ignored: ${String(bad).slice(0, 12)}`);
  assert.equal(T('plain text stays'), 'plain text stays');
});

test('register(): at most 64 secrets are kept, the oldest go first', () => {
  const secrets = Array.from({ length: 80 }, (_, i) => `secret-number-${String(i).padStart(2, '0')}`);
  for (const s of secrets) Redact.register(s);
  assert.equal(T(secrets[0]), secrets[0], 'the oldest was forgotten');
  assert.equal(T(secrets[15]), secrets[15]);
  assert.equal(T(secrets[16]), '***', 'the 64 newest are kept');
  assert.equal(T(secrets[79]), '***');
});

test('object(): secret keys are masked, strings are cleaned, the input is never changed', () => {
  const session = { base: 'http://user:pw99@h:8080', user: U, pass: P, ua: 'Foo', passEnc: 'abc==', primaryExt: 'm3u8', altExt: '', n: 5, nested: { token: 't0k3n', url: `http://h/live/${U}/${P}/1.ts`, list: [`?password=${P}`, 3] } };
  const before = JSON.stringify(session);
  const out = Redact.object(session);
  assert.deepEqual(out, { base: 'http://***@h:8080', user: '***', pass: '***', ua: 'Foo', passEnc: '***', primaryExt: 'm3u8', altExt: '', n: 5, nested: { token: '***', url: 'http://h/live/***/***/1.ts', list: ['?password=***', 3] } });
  assert.equal(JSON.stringify(session), before, 'the input is untouched');
  assert.deepEqual(Redact.object({ s: 'http://h:8080', u: U, p: P }), { s: 'http://h:8080', u: '***', p: '***' }, 'the saved login');
  assert.deepEqual(Redact.object({ Authorization: 'Bearer x', 'User-Agent': 'VLC', 'X-Api-Key': 'k' }), { Authorization: '***', 'User-Agent': 'VLC', 'X-Api-Key': '***' });
  assert.deepEqual(Redact.object({ password: '', token: null, user: undefined }), { password: '', token: null, user: undefined }, 'empty values stay empty');
  assert.equal(Redact.object('?password=abc12'), '?password=***');
  assert.equal(Redact.object(null), null);
  assert.equal(Redact.object(7), 7);
});

test('object(): cycles, depth, huge or hostile objects are handled without throwing', () => {
  const loop = { name: 'a', pass: 'x1' };
  loop.self = loop;
  assert.deepEqual(Redact.object(loop), { name: 'a', pass: '***', self: '[circular]' });
  const shared = { v: 1 };
  assert.deepEqual(Redact.object({ a: shared, b: shared }), { a: { v: 1 }, b: { v: 1 } }, 'the same object twice is not a cycle');
  let deep = { end: true };
  for (let i = 0; i < 20; i++) deep = { deep };
  assert.ok(JSON.stringify(Redact.object(deep)).includes('[...]'));
  assert.equal(Redact.object(Array.from({ length: 1000 }, (_, i) => i)).length, 200);
  assert.equal(Object.keys(Redact.object(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, i])))).length, 200);
  const hostile = { get boom() { throw new Error('nope'); }, ok: 1 };
  assert.deepEqual(Redact.object(hostile), { boom: '[unreadable]', ok: 1 });
  const proto = JSON.parse('{"__proto__":{"polluted":true},"a":1}');
  const copied = Redact.object(proto);
  assert.equal(Object.getPrototypeOf(copied), Object.prototype, 'a "__proto__" key is data, not a prototype swap');
  assert.equal(copied.polluted, undefined);
  assert.deepEqual(Redact.object(new Error('x password=abc12')), { name: 'Error', message: 'x password=***' });
  assert.equal(typeof Redact.object(new Date(0)), 'string', 'a Date is written out, not walked');
  const trap = new Proxy({}, { get() { throw new Error('trap'); }, ownKeys() { throw new Error('trap'); }, getPrototypeOf() { throw new Error('trap'); } });
  assert.doesNotThrow(() => Redact.object(trap));
  assert.doesNotThrow(() => T(trap));
});

test('isSecretName(): credential-like names only', () => {
  for (const name of ['password', 'PASSWORD', 'pass', 'passEnc', 'pwd', 'token', 'access_token', 'accessToken', 'x-auth-token', 'api_key', 'apiKey', 'X-Api-Key', 'secret', 'client_secret', 'username', 'user', 'user_name', 'login', 'session', 'sessionId', 'mac', 'Authorization', 'Cookie', 'u', 'p']) {
    assert.equal(Redact.isSecretName(name), true, name);
  }
  for (const name of ['User-Agent', 'user_agent', 'userAgent', 'ua', 'url', 'action', 'series_id', 'stream', 'compass', 'keyword', 'monkey', 'passed', 'signal', 'design', 'base', 'status', 'type', 'output', '']) {
    assert.equal(Redact.isSecretName(name), false, name);
  }
});

// A small seeded generator: the same sequence on every run, so a failure can be replayed.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
const pick = (r, list) => list[Math.floor(r() * list.length)];

const CRED_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~!*\'()@:$,;+&?#/=%[]{}^`|<> "\\\u00e9\u0627\u4e2d';
const randomCred = (r, mark) => {
  let s = mark;
  const n = 6 + Math.floor(r() * 10);
  for (let i = 0; i < n; i++) s += CRED_CHARS[Math.floor(r() * CRED_CHARS.length)];
  return s;
};

// The app encodes what it puts into a URL, so the templates take encoded credentials; the property is that no 4-character piece of a
// credential (raw, encoded or JSON-escaped) survives, whatever characters it was made of.
const LEAKY = [
  (u, p) => `http://h:8080/player_api.php?username=${u}&password=${p}`,
  (u, p) => `http://h:8080/player_api.php?password=${p}&username=${u}&action=get_live_streams`,
  (u, p) => `http://h:8080/get.php?username=${u}&password=${p}&type=m3u_plus&output=ts`,
  (u, p) => `http://h:8080/live/${u}/${p}/123.ts`,
  (u, p) => `https://h/movie/${u}/${p}/123.mp4?x=1`,
  (u, p) => `http://h:8080/series/${u}/${p}/123.mkv`,
  (u, p) => `http://h:8080/${u}/${p}/123`,
  (u, p) => `http://h:8080/${u}/${p}/123.m3u8`,
  (u, p) => `http://h:8080/timeshift/${u}/${p}/60/2024-01-01:12-00/123.ts`,
  (u, p) => `http://h:8080/playlist/${u}/${p}/m3u_plus`,
  (u, p) => `http://${u}:${p}@h:8080/live/1.ts`,
  (u, p) => `/proxy?url=${encodeURIComponent(`http://h:8080/player_api.php?username=${u}&password=${p}`)}&ua=Foo`,
  (u, p) => `/proxy?url=${encodeURIComponent(`http://h:8080/live/${u}/${p}/123.ts`)}&ua=Foo`,
  (u, p) => `/proxy?url=${encodeURIComponent(`http://h:8080/${u}/${p}/123.ts`)}&ua=Foo`,
  (u, p) => `Playing "Movie" mode=hls, url=http://h:8080/live/${u}/${p}/123.m3u8`,
  (u, p) => `GET http://h:8080/live/${u}/${p}/123.ts -> 404`,
  (u, p) => JSON.stringify({ base: 'http://h:8080', user: decodeURIComponent(u), pass: decodeURIComponent(p), ua: 'Foo' })
];

function pieces(value) {
  const out = new Set();
  for (const form of [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)]) {
    for (let i = 0; i + 4 <= form.length; i++) {
      const piece = form.slice(i, i + 4);
      if (!piece.includes('*')) out.add(piece); // a mask is made of stars: a piece with one can match the mask next to a delimiter
    }
  }
  return out;
}

test('property: no piece of any credential survives, for every shape and any characters', () => {
  const r = rng(20240607);
  for (let round = 0; round < 300; round++) {
    const rawU = randomCred(r, 'Zq');
    const rawP = randomCred(r, 'Xw');
    const u = encodeURIComponent(rawU);
    const p = encodeURIComponent(rawP);
    for (const make of LEAKY) {
      const input = make(u, p);
      const skeleton = make('\u0001', '\u0002');
      const out = T(input);
      for (const piece of [...pieces(rawU), ...pieces(rawP)]) {
        if (skeleton.includes(piece)) continue;
        assert.ok(!out.includes(piece), `"${piece}" survived in\n  ${input}\n  ${out}`);
      }
      assert.equal(T(out), out, `idempotent: ${input}`);
      for (const keep of ['h:8080', 'Foo', 'ua=']) if (input.includes(keep)) assert.ok(out.includes(keep), `${keep} stays readable in ${out}`);
    }
  }
});

test('property: the host, port, ids and extension stay readable around the masks', () => {
  const r = rng(7);
  for (let i = 0; i < 300; i++) {
    const host = `${pick(r, ['h', 'tv.example.com', '10.0.0.7', 'cdn-3.provider.net'])}:${pick(r, [80, 8080, 25461, 2095])}`;
    const id = Math.floor(r() * 1e7);
    const ext = pick(r, ['ts', 'm3u8', 'mp4', 'mkv']);
    const kind = pick(r, ['live', 'movie', 'series', '']);
    const url = `http://${host}/${kind ? kind + '/' : ''}${randomCredSafe(r)}/${randomCredSafe(r)}/${id}.${ext}`;
    const out = T(url);
    assert.ok(out.startsWith(`http://${host}/`) && out.endsWith(`/${id}.${ext}`), `${url} -> ${out}`);
    assert.equal(out, `http://${host}/${kind ? kind + '/' : ''}***/***/${id}.${ext}`);
  }
  function randomCredSafe(rr) { return randomCred(rr, 'Kk').replace(/[\/?#\\%\s"'<>]/g, '_'); }
});

// Random text built from the pieces that matter to the rules: everything that can start or end a pattern.
const FRAGMENTS = ['http://', 'https://', '://', '/', '//', '?', '&', '&amp;', '=', ':', '@', '%', '%2F', '%3F', '%26', '%3D', '%40', '%3A%2F%2F', '#', '"', "'", '\\', '\\"', '{', '}', '[', ']', ',', ';', ' ', '\n', '\t',
  'password', 'pass', 'pwd', 'user', 'username', 'token', 'key', 'secret', 'auth', 'Authorization', 'Cookie', 'Bearer ', 'Basic ', 'eyJ', 'live', 'movie', 'series', 'timeshift', 'playlist', 'hlsr', 'play', 'get.php', 'player_api.php',
  'USERX', 'PW-S3cr3t', '123', '123.ts', '.m3u8', 'h:8080', '***', 'null', 'undefined', 'a', 'Z', '0', '\u0627\u0644\u0639\u0631\u0628\u064a\u0629', '\ud83d\ude00', '\ud800', '\udc00', '\u0000', '\u202e', '\u00e9'];

test('fuzz: random text never throws and is already stable after one pass', () => {
  const r = rng(99);
  for (let i = 0; i < 4000; i++) {
    let s = '';
    const n = 1 + Math.floor(r() * 40);
    for (let k = 0; k < n; k++) s += pick(r, FRAGMENTS);
    let once;
    assert.doesNotThrow(() => { once = T(s); }, s);
    assert.equal(typeof once, 'string');
    assert.equal(T(once), once, `not idempotent: ${JSON.stringify(s)}`);
  }
});

test('fuzz: random Unicode (lone surrogates, controls, astral characters) never throws', () => {
  const r = rng(5);
  for (let i = 0; i < 2000; i++) {
    let s = '';
    const n = Math.floor(r() * 120);
    for (let k = 0; k < n; k++) s += String.fromCharCode(Math.floor(r() * 0x10000));
    assert.doesNotThrow(() => Redact.text(s));
    assert.doesNotThrow(() => Redact.object({ [s]: s, nested: [s] }));
  }
});

test('hostile values: odd objects and types do not throw', () => {
  const hostile = [Symbol('s'), () => 1, class A {}, new Map([[1, 2]]), new Set([1]), new Uint8Array(4), Object.create(null), { toString() { throw new Error('no'); } }, { toJSON() { throw new Error('no'); } }, new Date(NaN), /re/g, NaN, -0, [[[[[[[[1]]]]]]]]];
  for (const value of hostile) assert.doesNotThrow(() => assert.equal(typeof T(value), 'string'));
});

// Every scan is bounded by a delimiter, so no input can make a rule re-read the same text again and again.
const ADVERSARIAL = {
  slashes: n => '/'.repeat(n), questions: n => '?'.repeat(n), ampersands: n => '&'.repeat(n), equals: n => '='.repeat(n), colons: n => ':'.repeat(n),
  percents: n => '%'.repeat(n), ats: n => '@'.repeat(n), quotes: n => '"'.repeat(n), backslashes: n => '\\'.repeat(n), spaces: n => ' '.repeat(n), apostrophes: n => "'".repeat(n),
  pairs: n => 'a='.repeat(n / 2), keys: n => 'a:'.repeat(n / 2), passwords: n => 'password='.repeat(n / 9), quotedPasswords: n => 'password="'.repeat(n / 10),
  escapedPasswords: n => 'password:\\"'.repeat(n / 11), unclosedQuote: n => `password="${'x'.repeat(n)}`, backslashRun: n => `password:"${'\\'.repeat(n)}`,
  schemes: n => 'http://'.repeat(n / 7), userinfos: n => 'http://a@'.repeat(n / 9), colonHost: n => `http://${'a:'.repeat(n / 2)}`, emptySchemes: n => '://'.repeat(n / 3),
  families: n => '/live/a/'.repeat(n / 8), familyOnly: n => '/live/'.repeat(n / 6), bare: n => '/a/b/1'.repeat(n / 6), deepPath: n => `http://h/${'a/'.repeat(n / 2)}`,
  longId: n => `http://h/a/b/${'1'.repeat(n)}`, longExt: n => `http://h/a/b/1.${'x'.repeat(n)}`, bareUrls: n => 'http://h/a/b/12345678901234'.repeat(n / 28),
  encodedSlashes: n => '%2F'.repeat(n / 3), encodedQuestions: n => '%3F'.repeat(n / 3), encodedSchemes: n => '%3A%2F%2F'.repeat(n / 9), encodedPaths: n => '%2Flive%2Fa%2Fb'.repeat(n / 15),
  encodedPairs: n => '%26a%3D'.repeat(n / 7), encodedHost: n => `http%3A%2F%2F${'a'.repeat(n)}`, encodedUserinfo: n => `http%3A%2F%2F${'a%40'.repeat(n / 4)}`, encodedPassword: n => `x%3Fpassword%3D${'a%2526'.repeat(n / 6)}`,
  headers: n => 'Authorization:'.repeat(n / 14), headerSpaces: n => `authorization${' '.repeat(n)}x`, spacedWords: n => (`a${' '.repeat(n / 10)}`).repeat(10),
  bearers: n => 'Bearer '.repeat(n / 7), longBearer: n => `Bearer ${'a'.repeat(n)}`, jwts: n => 'eyJaaaaaaa.bbbbbbbb.'.repeat(n / 20), longJwt: n => `eyJ${'a'.repeat(n)}`,
  mixed: n => 'http://u:p@h/live/a/b/1?x=1&password=2#f '.repeat(n / 40), queries: n => '?a=1'.repeat(n / 4), emptyQueries: n => `?password=${'&'.repeat(n)}`, entities: n => '&amp;'.repeat(n / 5),
  dottedKeys: n => `${'a.'.repeat(n / 2)}=`, longKeys: n => `${'a-'.repeat(30)} `.repeat(n / 61), whitespace: n => ' \t\r\n'.repeat(n / 4), arabic: n => '\u0627\u0644'.repeat(n / 2),
  braces: n => '{"a":'.repeat(n / 5), cookies: n => 'cookie:'.repeat(n / 7), cookieSpaces: n => `cookie${' '.repeat(n)}`
};

test('linear time: 100,000-character adversarial inputs for every rule finish quickly and stay stable', () => {
  const N = 100000;
  const slow = [];
  for (const [name, make] of Object.entries(ADVERSARIAL)) {
    const input = make(N);
    const t0 = process.hrtime.bigint();
    const out = T(input);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms > 400) slow.push(`${name}: ${Math.round(ms)} ms`);
    assert.equal(T(out), out, `${name}: stable`);
  }
  assert.deepEqual(slow, [], 'each input stays far below the budget (typically 1-10 ms)');
});

test('linear time: four times the input takes about four times as long, not sixteen', () => {
  for (const name of ['pairs', 'quotedPasswords', 'colonHost', 'deepPath', 'encodedPairs', 'mixed', 'braces']) {
    const make = ADVERSARIAL[name];
    const time = n => { const s = make(n); const t0 = process.hrtime.bigint(); T(s); return Number(process.hrtime.bigint() - t0) / 1e6; };
    time(20000); // warm up
    const small = Math.min(time(40000), time(40000), time(40000));
    const big = Math.min(time(160000), time(160000), time(160000));
    assert.ok(big < small * 12 + 15, `${name}: 40k took ${small.toFixed(1)} ms, 160k took ${big.toFixed(1)} ms`);
  }
});

test('a runaway line is cut at LIMIT characters instead of stalling the log', () => {
  const huge = `password=${'x'.repeat(5000000)}`;
  const t0 = Date.now();
  const out = T(huge);
  assert.ok(Date.now() - t0 < 1500, 'bounded work');
  assert.ok(out.length <= Redact.LIMIT);
  assert.equal(out, 'password=***');
  const long = `${'ok '.repeat(300000)}`;
  assert.equal(T(long).length, Redact.LIMIT);
  assert.equal(T(T(long)), T(long), 'a cut text is stable');
});

function loadSafetyNet(sharedRedactor) {
  const sandbox = {
    document: { readyState: 'complete', body: null, head: null, addEventListener() {}, getElementById: () => null, createElement: () => ({}) },
    navigator: { onLine: true }, location: { reload() {} }, addEventListener() {}, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame() {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  if (sharedRedactor) sandbox.StreamlineCore = { Redact: sharedRedactor };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js', 'safety-net.js'), 'utf8'), sandbox, { filename: 'safety-net.js' });
  return sandbox.SafetyNet;
}

test('safety net: its log lines go through the shared redactor, and still hide the password when that is missing or broken', () => {
  const failure = `fetch failed: http://h:8080/live/${U}/${P}/1.ts?password=${P}&token=zz99`;
  const lastEntry = net => { net.report(new Error(failure), { source: 'test' }); return JSON.stringify(net.recent().at(-1)); };
  const shared = lastEntry(loadSafetyNet(Redact));
  assert.ok(shared.includes('/live/***/***/1.ts?password=***&token=***'), shared);
  assert.ok(!shared.includes(U) && !shared.includes(P));
  for (const [label, net] of [['missing', loadSafetyNet(null)], ['broken', loadSafetyNet({ text() { throw new Error('broken'); } })]]) {
    const entry = lastEntry(net);
    assert.ok(!entry.includes(P) && !entry.includes('zz99'), `${label}: the fallback still masks the password and the token`);
  }
});

test('wiring: the one redactor is what main.js loads, and the Electron package ships it', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /require\('\.\/js\/core\/redact\.js'\)/);
  assert.ok(fs.existsSync(path.join(ROOT, 'js', 'core', 'redact.js')));
  const files = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build.files;
  assert.ok(files.some(f => f === 'js/**/*' || f === 'js/**'), 'electron-builder packages js/**, so main.js finds js/core/redact.js');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.indexOf('js/core/redact.js') < html.indexOf('js/safety-net.js'), 'the safety net finds it');
});
