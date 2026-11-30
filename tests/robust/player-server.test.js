'use strict';
/* server.js (LAN browser build + User-Agent proxy): static caching and compression, the static allow-list, hostile URLs,
 * what /proxy may reach (no loopback, link-local or own port; every redirect hop re-checked), who may call it (no cross-site
 * browsers, no foreign Host names), and proxy hygiene (timeouts, size caps, abort-on-client-close).
 * Spawns the real server on ephemeral ports. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER_JS = path.join(ROOT, 'server.js');
const CAP_BYTES = 1024 * 1024;

let child; // PROXY_ALLOW_LOOPBACK=1: the mock providers of these tests live on 127.0.0.1
let strict; // the defaults: what a user who just runs `node server.js` gets
let base;
let upstream;
let upstreamBase;
const spare = new Set(); // servers started by single tests; the after hook stops what a failing test left behind
const upstreamLog = { closed: [], uas: [], ranges: [], paths: [] };

/** Starts server.js with `env` on top of the test defaults and `args` as its command line; resolves once the whole banner is out. */
function startServer(env = {}, args = []) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [SERVER_JS, ...args], {
      cwd: ROOT,
      // The mock providers of these tests live on 127.0.0.1, which the proxy refuses unless told otherwise (PROXY_ALLOW_LOOPBACK).
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', PROXY_TIMEOUT_MS: '1500', PROXY_MAX_BYTES: String(CAP_BYTES), PROXY_ALLOW_LOOPBACK: '1', PROXY_ALLOW_CROSS_SITE: '', PROXY_ALLOWED_HOSTS: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
    proc.stdout.on('data', chunk => {
      out += chunk;
      const m = /Local:\s+http:\/\/localhost:(\d+)/.exec(out);
      if (m && /Extra Host names:/.test(out)) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]), banner: out });
      }
    });
    proc.stderr.on('data', chunk => { out += chunk; });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited early (${code}): ${out}`)); });
  });
}

function request(pathAndQuery, { method = 'GET', headers = {}, abortAfterMs = 0, port = Number(new URL(base).port) } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathAndQuery, method, headers, agent: false }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), aborted: true }));
      res.on('aborted', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), aborted: true }));
    });
    req.on('error', reject);
    if (abortAfterMs) setTimeout(() => { req.destroy(); resolve({ status: 0, aborted: true, body: Buffer.alloc(0), headers: {} }); }, abortAfterMs);
    req.end();
  });
}

const proxyPath = (target, extra = '') => `/proxy?url=${encodeURIComponent(target)}${extra}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const IPTV_M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-logo="" group-title="Movies",Heat #EXT-X-1',
  'http://provider.example:8080/movie/u/p/10000.mp4',
  '#EXTINF:-1 tvg-logo="" group-title="News",Channel One',
  'http://provider.example:8080/live/u/p/500000.m3u8',
  ''
].join('\n');

/** Sends raw bytes (for malformed HTTP) and resolves with whatever the server answers before closing. */
function raw(bytes) {
  return new Promise(resolve => {
    const sock = net.connect(Number(new URL(base).port), '127.0.0.1');
    let data = '';
    sock.on('data', d => { data += d; });
    sock.on('close', () => resolve(data));
    sock.on('error', () => resolve(data));
    sock.setTimeout(600, () => sock.destroy());
    sock.write(bytes);
  });
}

before(async () => {
  upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.once('close', () => { if (!res.writableFinished) upstreamLog.closed.push(url.pathname); }); // the viewer's connection ended early
    upstreamLog.uas.push(req.headers['user-agent']);
    upstreamLog.paths.push(url.pathname);
    if (req.headers.range) upstreamLog.ranges.push(req.headers.range);
    switch (url.pathname) {
      case '/json-gz': {
        const body = zlib.gzipSync(Buffer.from(JSON.stringify({ hello: 'wörld', n: 42 })));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
        return res.end(body);
      }
      case '/lying-encoding':
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' });
        return res.end('plain text that claims to be gzip');
      case '/missing':
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('nope');
      case '/redir-a':
        res.writeHead(302, { Location: '/redir-b' });
        return res.end();
      case '/redir-b':
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('landed');
      case '/redir-bad':
        res.writeHead(302, { Location: 'http://[::1' });
        return res.end();
      case '/redir-loop':
        res.writeHead(302, { Location: '/redir-loop' });
        return res.end();
      case '/hang':
        return; // never answers
      case '/huge':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write(Buffer.alloc(CAP_BYTES + 4096, 0x20));
        return void setTimeout(() => res.end(), 50);
      case '/media.mp4': {
        const total = 1000;
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (m) {
          const from = Number(m[1]);
          const to = m[2] ? Number(m[2]) : total - 1;
          res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${from}-${to}/${total}`, 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes' });
          return res.end(Buffer.alloc(to - from + 1, 7));
        }
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': total });
        return res.end(Buffer.alloc(total, 7));
      }
      case '/endless.ts': {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.write(Buffer.alloc(1024, 1));
        const timer = setInterval(() => res.write(Buffer.alloc(1024, 1)), 20);
        return void res.once('close', () => clearInterval(timer));
      }
      case '/reset.ts':
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': 100000 });
        res.write(Buffer.alloc(2048, 1));
        return void setTimeout(() => req.socket.destroy(), 80);
      case '/live.m3u8':
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\nseg1.ts\n#EXTINF:4,\nhttp://other.example/seg2.ts\n');
      case '/iptv.m3u':
      case '/iptv-named.m3u8':
        res.writeHead(200, { 'Content-Type': url.pathname === '/iptv.m3u' ? 'audio/x-mpegurl' : 'application/x-mpegURL' });
        return res.end(IPTV_M3U);
      case '/master.m3u8':
        res.writeHead(200, { 'Content-Type': 'application/x-mpegURL' });
        return res.end('\uFEFF#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=800000\r\nlow/index.m3u8\r\n');
      case '/media-octet.m3u8':
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg9.ts\n#EXT-X-ENDLIST\n');
      default:
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('ok:' + url.pathname);
    }
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  const started = await startServer();
  child = started.proc;
  base = `http://127.0.0.1:${started.port}`;
  const defaults = await startServer({ PROXY_ALLOW_LOOPBACK: '' });
  strict = { proc: defaults.proc, port: defaults.port };
});

after(async () => {
  child?.kill();
  strict?.proc.kill();
  for (const proc of spare) proc.kill();
  upstream?.closeAllConnections?.();
  await new Promise(resolve => (upstream ? upstream.close(resolve) : resolve()));
});

test('PORT=0 binds an ephemeral port, never the reserved 8787', () => {
  const port = Number(new URL(base).port);
  assert.ok(port > 0 && port !== 8787, `got port ${port}`);
});

test('a second server on a taken port exits with a clear message instead of a stack trace', async () => {
  const taken = Number(new URL(base).port);
  const second = spawn(process.execPath, [SERVER_JS], { cwd: ROOT, env: { ...process.env, PORT: String(taken), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  second.stderr.on('data', c => { out += c; });
  const code = await new Promise(resolve => second.on('exit', resolve));
  assert.equal(code, 1);
  assert.match(out, /already in use/i);
});

test('index.html: revalidating cache headers, ETag and 304', async () => {
  const first = await request('/');
  assert.equal(first.status, 200);
  assert.match(first.headers['content-type'], /text\/html/);
  assert.equal(first.headers['cache-control'], 'no-cache');
  assert.ok(first.headers.etag);
  assert.equal(first.body.toString('utf8'), fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
  const again = await request('/', { headers: { 'If-None-Match': first.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  const stale = await request('/', { headers: { 'If-None-Match': 'W/"nope"' } });
  assert.equal(stale.status, 200);
});

test('text assets are gzipped when the client accepts it, and round-trip exactly', async () => {
  for (const file of ['/index.html', '/js/app.js', '/styles/app.css']) {
    const plain = await request(file);
    const packed = await request(file, { headers: { 'Accept-Encoding': 'gzip, deflate' } });
    assert.equal(packed.status, 200, file);
    assert.equal(packed.headers['content-encoding'], 'gzip', file);
    assert.match(packed.headers.vary, /Accept-Encoding/i);
    assert.ok(packed.body.length < plain.body.length * 0.6, `${file}: ${packed.body.length} vs ${plain.body.length}`);
    assert.deepEqual(zlib.gunzipSync(packed.body), plain.body);
    assert.equal(plain.headers['content-encoding'], undefined);
  }
});

test('vendor aliases resolve to the playback libraries with long-lived caching', async () => {
  for (const [alias, real] of [['/vendor/hls.min.js', 'node_modules/hls.js/dist/hls.min.js'], ['/vendor/mpegts.js', 'node_modules/mpegts.js/dist/mpegts.js']]) {
    const res = await request(alias);
    assert.equal(res.status, 200, alias);
    assert.match(res.headers['content-type'], /javascript/);
    assert.match(res.headers['cache-control'], /max-age=\d{5,}/);
    assert.equal(res.body.length, fs.statSync(path.join(ROOT, real)).size);
    const direct = await request('/' + real);
    assert.equal(direct.status, 200, real);
  }
});

test('HEAD returns headers only', async () => {
  const res = await request('/js/app.js', { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 0);
  assert.equal(Number(res.headers['content-length']), fs.statSync(path.join(ROOT, 'js', 'app.js')).size);
});

test('files that are not part of the web app are never served', async () => {
  for (const p of ['/.git/config', '/.gitignore', '/server.js', '/package.json', '/main.js', '/android/app/build.gradle', '/node_modules/electron/package.json', '/node_modules/hls.js/package.json']) {
    const res = await request(p);
    assert.equal(res.status, 404, p);
  }
});

test('hostile and malformed URLs get a 4xx and never crash the server', async () => {
  const paths = ['/%', '/%E0%A4%A', '/%zz', '/..%2f..%2fpackage.json', '/js/..%5c..%5cpackage.json', '/%2e%2e/%2e%2e/package.json', '//index.html', '/C:/Windows/win.ini', '/js', '/js/', '/index.html%00.png', '/' + 'a'.repeat(6000)];
  for (const p of paths) {
    const res = await request(p).catch(err => ({ status: -1, err }));
    assert.ok(res.status >= 400 || res.status === 200, `${p.slice(0, 40)} -> ${res.status} ${res.err?.message || ''}`);
    assert.notEqual(res.status, 500, p.slice(0, 40));
  }
  for (const bytes of ['GARBAGE\r\n\r\n', 'GET /x HTTP/1.1\r\nHost: bad host name\r\n\r\n', 'GET /ping HTTP/1.1\r\nHost: [::1\r\nConnection: close\r\n\r\n', 'POST /proxy HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc']) {
    await raw(bytes);
  }
  const alive = await request('/ping');
  assert.equal(alive.body.toString(), 'ok');
});

test('proxy rejects bad targets with 400', async () => {
  for (const q of ['/proxy', '/proxy?url=', '/proxy?url=not-a-url', `/proxy?url=${encodeURIComponent('file:///C:/Windows/win.ini')}`, `/proxy?url=${encodeURIComponent('ftp://example.com/x')}`, `/proxy?url=${encodeURIComponent('javascript:alert(1)')}`]) {
    const res = await request(q);
    assert.equal(res.status, 400, q);
  }
  assert.equal((await request('/ping')).body.toString(), 'ok');
});

test('proxy strips control characters from the requested User-Agent instead of crashing', async () => {
  const res = await request(proxyPath(`${upstreamBase}/ua`, `&ua=${encodeURIComponent('Evil\r\nX-Injected: 1')}`));
  assert.equal(res.status, 200);
  assert.equal(upstreamLog.uas.at(-1), 'EvilX-Injected: 1');
});

test('proxy decodes gzip JSON and keeps Content-Length truthful', async () => {
  const res = await request(proxyPath(`${upstreamBase}/json-gz`));
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], undefined);
  assert.equal(Number(res.headers['content-length']), res.body.length);
  assert.deepEqual(JSON.parse(res.body.toString('utf8')), { hello: 'wörld', n: 42 });
});

test('proxy keeps the raw body when Content-Encoding lies, and relays upstream status codes', async () => {
  const lying = await request(proxyPath(`${upstreamBase}/lying-encoding`));
  assert.equal(lying.status, 200);
  assert.equal(lying.body.toString(), 'plain text that claims to be gzip');
  const missing = await request(proxyPath(`${upstreamBase}/missing`));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.toString(), 'nope');
});

test('proxy follows redirects, rejects bad Location headers and redirect loops', async () => {
  assert.equal((await request(proxyPath(`${upstreamBase}/redir-a`))).body.toString(), 'landed');
  assert.equal((await request(proxyPath(`${upstreamBase}/redir-bad`))).status, 502);
  assert.equal((await request(proxyPath(`${upstreamBase}/redir-loop`))).status, 502);
  assert.equal((await request('/ping')).body.toString(), 'ok');
});

test('proxy answers 502 for an unreachable upstream', async () => {
  const closed = http.createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const res = await request(proxyPath(`http://127.0.0.1:${port}/x`));
  assert.equal(res.status, 502);
});

test('proxy gives up on a silent upstream (504) and frees the connection when the viewer leaves', async () => {
  const started = Date.now();
  const res = await request(proxyPath(`${upstreamBase}/hang`));
  assert.equal(res.status, 504);
  assert.ok(Date.now() - started < 5000, 'timed out too slowly');

  upstreamLog.closed.length = 0;
  await request(proxyPath(`${upstreamBase}/hang?abort=1`), { abortAfterMs: 300 });
  await sleep(600);
  assert.ok(upstreamLog.closed.includes('/hang'), 'upstream request was not cancelled after the client left');
});

test('proxy caps buffered responses (413) instead of exhausting memory', async () => {
  const res = await request(proxyPath(`${upstreamBase}/huge`));
  assert.equal(res.status, 413);
});

test('media streams: Range is forwarded and 206 relayed unchanged', async () => {
  const res = await request(proxyPath(`${upstreamBase}/media.mp4`), { headers: { Range: 'bytes=100-199' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers['content-range'], 'bytes 100-199/1000');
  assert.equal(res.body.length, 100);
  assert.ok(upstreamLog.ranges.includes('bytes=100-199'));
  const full = await request(proxyPath(`${upstreamBase}/media.mp4`));
  assert.equal(full.status, 200);
  assert.equal(full.body.length, 1000);
});

test('media streams: leaving mid-stream closes the upstream, an upstream reset does not hang the viewer', async () => {
  upstreamLog.closed.length = 0;
  await request(proxyPath(`${upstreamBase}/endless.ts`), { abortAfterMs: 400 });
  await sleep(500);
  assert.ok(upstreamLog.closed.includes('/endless.ts'), 'endless stream still open upstream');

  const cut = await request(proxyPath(`${upstreamBase}/reset.ts`));
  assert.ok(cut.aborted || cut.body.length < 100000, 'viewer should see the truncated stream end');
  assert.equal((await request('/ping')).body.toString(), 'ok');
});

test('HLS manifests are rewritten so every segment and key goes through the proxy', async () => {
  const res = await request(proxyPath(`${upstreamBase}/live.m3u8`, '&ua=TestUA'));
  assert.equal(res.status, 200);
  const text = res.body.toString();
  assert.match(text, /URI="\/proxy\?url=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fkey\.bin&ua=TestUA"/);
  assert.match(text, /^\/proxy\?url=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fseg1\.ts&ua=TestUA$/m);
  assert.match(text, /^\/proxy\?url=http%3A%2F%2Fother\.example%2Fseg2\.ts&ua=TestUA$/m);
});

test('a plain IPTV M3U passes through untouched whatever its content type or file name says', async () => {
  for (const name of ['iptv.m3u', 'iptv-named.m3u8']) {
    const res = await request(proxyPath(`${upstreamBase}/${name}`));
    assert.equal(res.status, 200, name);
    assert.equal(res.body.toString(), IPTV_M3U, `${name} keeps its entries`);
    assert.match(res.headers['content-type'], /mpegurl/i);
    assert.equal(Number(res.headers['content-length']), Buffer.byteLength(IPTV_M3U));
  }
});

test('HLS is told apart by its tags: master with a BOM and CRLF, and a media playlist served as octet-stream', async () => {
  const master = (await request(proxyPath(`${upstreamBase}/master.m3u8`))).body.toString();
  assert.match(master, /\/proxy\?url=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Flow%2Findex\.m3u8/);
  const media = (await request(proxyPath(`${upstreamBase}/media-octet.m3u8`))).body.toString();
  assert.match(media, /^\/proxy\?url=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fseg9\.ts(&ua=[^\n]*)?$/m);
});

test('isHlsPlaylist needs #EXTM3U plus a tag at the start of a line', () => {
  const { isHlsPlaylist } = require('../../server.js');
  assert.equal(isHlsPlaylist('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\na.ts\n'), true);
  assert.equal(isHlsPlaylist('#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=1\r\nlow.m3u8\r\n'), true);
  assert.equal(isHlsPlaylist(Buffer.from('\uFEFF  #EXTM3U\n#EXT-X-TARGETDURATION:6\n')), true);
  assert.equal(isHlsPlaylist(IPTV_M3U), false, 'a channel name containing the text is not a tag');
  assert.equal(isHlsPlaylist('#EXTM3U\n#EXTINF:-1,One\nhttp://x/1.ts\n'), false);
  assert.equal(isHlsPlaylist('<html>#EXT-X-VERSION</html>'), false);
  assert.equal(isHlsPlaylist(''), false);
  const big = `#EXTM3U\n${'#EXTINF:-1,Channel\nhttp://x/live/1.ts\n'.repeat(50000)}`;
  assert.equal(isHlsPlaylist(big), false, 'a long playlist is scanned without blowing up');
});

test('only GET, HEAD and OPTIONS are accepted', async () => {
  assert.equal((await request('/ping', { method: 'POST' })).status, 405);
  const pre = await request('/proxy', { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers['access-control-allow-origin'], undefined, 'no CORS permission unless PROXY_ALLOW_CROSS_SITE=1');
});

/* ---------- static files: an allow-list, not a block-list ---------- */

const server = require('../../server.js');

const caseVariants = name => {
  const alternating = [...name].map((c, i) => (i % 2 ? c.toLowerCase() : c.toUpperCase())).join('');
  const titled = name.replace(/(^|[/._-])([a-z])/g, (_m, sep, c) => sep + c.toUpperCase());
  const firstSegment = name.replace(/^[^/]+/, s => s.toUpperCase());
  return [...new Set([name, name.toLowerCase(), name.toUpperCase(), titled, alternating, firstSegment])];
};
const SERVED_LIBS = ['node_modules/hls.js/dist/hls.min.js', 'node_modules/mpegts.js/dist/mpegts.js'];
const isWebAppFile = rel => ['index.html', 'icon.ico', 'icon.png', 'largeicon.png'].includes(rel.toLowerCase())
  || /^js\/.+\.(js|map)$/i.test(rel) || /^styles\/.+\.(css|map|png|jpe?g|webp|gif|svg|ico|woff2)$/i.test(rel) || SERVED_LIBS.includes(rel.toLowerCase());
const CONTENT_TYPES = { '.js': /javascript/, '.css': /text\/css/, '.ico': /icon/, '.png': /image\/png/, '.html': /text\/html/, '.map': /json/, '.svg': /svg/ };

function walkProject(dir = ROOT, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '.cache', '.gradle', 'build'].includes(entry.name) || out.length > 5000) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkProject(full, out);
    else out.push(path.relative(ROOT, full).split(path.sep).join('/'));
  }
  return out;
}

/** Local files index.html loads (scripts, styles, icons) plus the playback libraries listed in its JSON block. */
function referencedByIndex() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const found = new Set();
  for (const m of html.matchAll(/<(?:script|link|img|source)\b[^>]*?\b(?:src|href)="([^"#]+)"/g)) found.add(m[1]);
  const libs = /<script id="playback-libs"[^>]*>([^<]*)<\/script>/.exec(html);
  if (libs) for (const rel of Object.values(JSON.parse(libs[1]))) found.add(rel);
  return [...found].filter(ref => !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)).map(ref => ref.split('?')[0]);
}

test('the reported bypasses (other letter cases of private files) answer 404', async () => {
  for (const p of ['/Server.js', '/ANDROID/app/build.gradle', '/PACKAGE.json', '/BUILD-LG-TV.JS', '/NODE_MODULES/electron/package.json']) {
    const res = await request(p);
    assert.equal(res.status, 404, p);
    assert.equal(res.body.toString(), 'Not found', p);
  }
});

test('private files stay private in every letter case (Windows and macOS file systems ignore case)', async () => {
  const names = ['server.js', 'main.js', 'preload.js', 'package.json', 'package-lock.json', 'capacitor.config.json', 'appinfo.json', 'build-android.js', 'build-lg-tv.js',
    'README.md', 'AGENTS.md', '.gitignore', 'scripts/stage-web.js', 'android/build.gradle', 'android/app/build.gradle', 'tests/helpers/stack.js', 'docs/ARCHITECTURE.md',
    'assets/brand/icon.svg', 'node_modules/electron/package.json', 'node_modules/hls.js/package.json', 'node_modules/hls.js/dist/hls.js', 'node_modules/mpegts.js/package.json']
    .filter(name => fs.existsSync(path.join(ROOT, name)));
  assert.ok(names.length >= 12, `only ${names.length} of the private files exist here`);
  for (const name of names) {
    for (const variant of caseVariants(name)) {
      const res = await request('/' + variant);
      assert.equal(res.status, 404, `/${variant} -> ${res.status}`);
    }
  }
});

test('allow-list: of every file in the project only the web app files can be reached, in any letter case', () => {
  const files = walkProject();
  assert.ok(files.length > 100, `walked only ${files.length} files`);
  const libDir = dir => (fs.existsSync(path.join(ROOT, 'node_modules', dir)) ? fs.readdirSync(path.join(ROOT, 'node_modules', dir)).map(f => `node_modules/${dir}/${f}`) : []);
  const everything = [...files, ...libDir('hls.js/dist'), ...libDir('mpegts.js/dist'), ...libDir('hls.js'), 'node_modules/electron/package.json', 'node_modules/.package-lock.json', 'node_modules/.bin/electron'];
  let reached = 0;
  for (const rel of everything) {
    const allowed = isWebAppFile(rel);
    for (const variant of caseVariants(rel)) {
      const found = server.resolveStaticPath('/' + variant);
      if (!allowed) {
        assert.equal(found, null, `/${variant} must not resolve`);
      } else if (found) {
        reached++;
        assert.ok(isWebAppFile(path.relative(ROOT, found).split(path.sep).join('/')), `/${variant} -> ${found}`);
      }
    }
    if (allowed) assert.equal(server.resolveStaticPath('/' + rel), path.join(ROOT, ...rel.split('/')), `${rel} resolves to itself`);
  }
  assert.ok(reached > 50, `only ${reached} allowed spellings resolved`);
});

test('encoded, decorated and look-alike spellings never reach a file', async () => {
  const refused = [
    '/%73erver.js', '/%53ERVER.JS', '/ser%76er.js', '/server.js.', '/server.js..', '/server.js%20', '/server.js%2e', '/server.js::$DATA', '/server.js:x', '/SERVER~1.JS', '/PACKAG~1.JSO',
    '/index.html.', '/index.html%20', '/index.html::$DATA', '/js/app.js::$DATA', '/js/app.js.', '/js/app.js%20', '/js/.hidden', '/js/%2ehidden', '/%2egit/config', '/.GIT/config', '/.env',
    '/js/../server.js', '/js/./../server.js', '/js/%2e%2e/server.js', '/%2e%2e/server.js', '/%2E%2E/%2E%2E/package.json', '/%252e%252e/server.js', '/js/%252e%252e/server.js',
    '/js/..%252fserver.js', '/server.js%00', '/server.js%00.js', '/index.html%00.png', '/js/app.js%00.css', '/js/app.js%0d%0a', '/js/app.js%09',
    '/%C5%BFerver.js', '/%EF%BD%93erver.js', '/%D8%B3erver.js', '/js/%C3%A9.js', '/js/app.js%C2%A0',
    '/con', '/CON.js', '/js/nul.js', '/js/COM1.js', '/styles/aux.css', '/js/LPT1', '/js/prn.js.map',
    '/js/..%2fserver.js', '/js/..%2Fserver.js', '/js/%2e%2e%2fserver.js', '/js%2f..%2fserver.js', '/js%5c..%5cserver.js', '/..%5cserver.js', '/js/app.js%2f', '/js%2fapp.js'
  ];
  for (const p of refused) {
    const res = await request(p);
    assert.ok(res.status === 400 || res.status === 404, `${p} -> ${res.status}`);
    assert.ok(!res.body.toString().includes('Streamline LAN server'), `${p} leaked server.js`);
  }
});

test('request targets that are not plain /paths get 400 and never a file', async () => {
  const statusOf = text => Number((/^HTTP\/1\.[01] (\d{3})/.exec(text) || [])[1]) || 0;
  const targets = ['/js\\..\\server.js', '/js\\app.js', '/..\\server.js', '//index.html', '//evil.example/js/app.js', '//', 'http://localhost/js/app.js', 'http://localhost/server.js', '*', '/js/app.js\t', '/index.html\x7f'];
  for (const target of targets) {
    const reply = await raw(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    const status = statusOf(reply);
    assert.ok(status === 400 || status === 0, `${JSON.stringify(target)} -> ${status}`);
    assert.ok(!reply.includes('Streamline LAN server'), `${JSON.stringify(target)} leaked server.js`);
  }
  assert.equal((await request('/ping')).body.toString(), 'ok');
});

test('directories are never listed or served', async () => {
  const dirs = ['/js', '/js/', '/js/core', '/js/core/', '/styles', '/styles/', '/assets', '/assets/', '/assets/brand/', '/node_modules', '/node_modules/', '/node_modules/hls.js/dist/', '/android/', '/dist/',
    '/docs/', '/tests/', '/scripts/', '/vendor', '/vendor/', '/.git/', '/index.html/', '/js/app.js/', '/JS/', '/ANDROID/'];
  for (const p of dirs) assert.equal((await request(p)).status, 404, p);
});

test('every file index.html loads is still served, byte for byte, with the right type', async () => {
  const refs = referencedByIndex();
  assert.ok(refs.length >= 20, `found only ${refs.length} references`);
  assert.ok(refs.includes('icon.ico') && refs.some(r => r.startsWith('styles/')) && refs.some(r => r.startsWith('js/core/')) && refs.some(r => r.startsWith('node_modules/')), refs.join(', '));
  for (const ref of refs) {
    const res = await request('/' + ref);
    assert.equal(res.status, 200, ref);
    assert.match(res.headers['content-type'], CONTENT_TYPES[path.extname(ref).toLowerCase()] || /./, ref);
    assert.deepEqual(res.body, fs.readFileSync(path.join(ROOT, ref)), `${ref} bytes`);
  }
  const root = await request('/');
  assert.equal(root.status, 200);
  assert.deepEqual(root.body, fs.readFileSync(path.join(ROOT, 'index.html')));
});

test('every script, style and image under js/ and styles/ is served with its own type', async () => {
  const files = walkProject().filter(rel => /^(js|styles)\//.test(rel) && isWebAppFile(rel));
  assert.ok(files.length >= 25, `only ${files.length} files`);
  for (const rel of files) {
    const res = await request('/' + rel);
    assert.equal(res.status, 200, rel);
    assert.match(res.headers['content-type'], CONTENT_TYPES[path.extname(rel).toLowerCase()] || /./, rel);
    assert.equal(res.body.length, fs.statSync(path.join(ROOT, rel)).size, rel);
  }
});

test('the allowed names answer in any letter case', async () => {
  const pairs = { '/INDEX.HTML': '/index.html', '/Icon.ICO': '/icon.ico', '/LARGEICON.PNG': '/largeIcon.png', '/Favicon.ICO': '/icon.ico', '/JS/app.js': '/js/app.js', '/Styles/app.css': '/styles/app.css',
    '/VENDOR/HLS.MIN.JS': '/vendor/hls.min.js', '/Node_Modules/HLS.js/DIST/hls.min.js': '/node_modules/hls.js/dist/hls.min.js' };
  for (const [odd, plain] of Object.entries(pairs)) {
    const [a, b] = [await request(odd), await request(plain)];
    assert.equal(a.status, 200, odd);
    assert.deepEqual(a.body, b.body, odd);
  }
});

/* ---------- /proxy: what it may reach and who may call it ---------- */

const { targetBlockReason, guardedLookup, crossSiteReason, hostAllowed, ipv6Bytes, embeddedIPv4 } = server;
const OWN = new Set(['127.0.0.1', '::1', '192.168.1.20']); // injected, so the table does not depend on this machine's interfaces
const blockedBecause = (address, extra = {}) => targetBlockReason(address, { allowLoopback: false, own: OWN, ...extra });
const answers = (...addresses) => (_host, options, cb) => {
  const entries = addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
  if (options.all) return cb(null, entries);
  return cb(null, entries[0].address, entries[0].family);
};
const lookupOf = (context, resolver) => (host = 'provider.example', options = {}) => new Promise(resolve => guardedLookup(context, resolver)(host, options, (err, address, family) => resolve({ err, address, family })));
const strictRequest = (target, opts = {}) => request(proxyPath(target), { port: strict.port, ...opts });
const upstreamPort = () => Number(new URL(upstreamBase).port);
const childPort = () => Number(new URL(base).port);
const LAN = (() => {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) if ((iface.family === 'IPv4' || iface.family === 4) && !iface.internal && !iface.address.startsWith('169.254.')) return iface.address;
  }
  return null;
})();

async function withServer(env, run, args = []) {
  const started = await startServer(env, args);
  spare.add(started.proc);
  try {
    return await run(started.port, started.banner);
  } finally {
    started.proc.kill();
    spare.delete(started.proc);
  }
}

/** A provider on this machine's LAN address (not loopback) that answers or redirects, so redirect hops can be tested. */
async function withLanProvider(run) {
  const hits = [];
  const provider = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    hits.push(pathname);
    const lan = `http://${LAN}:${provider.address().port}`;
    const redirect = location => { res.writeHead(302, { Location: location }); res.end(); };
    switch (pathname) {
      case '/ok': res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('lan ok');
      case '/hop': return redirect(`${lan}/ok`);
      case '/chain': return redirect(`${lan}/hop`);
      case '/to-loopback': return redirect(`${upstreamBase}/secret`);
      case '/to-localhost': return redirect(`http://localhost:${upstreamPort()}/secret`);
      case '/to-v6': return redirect(`http://[::1]:${upstreamPort()}/secret`);
      case '/to-decimal': return redirect(`http://2130706433:${upstreamPort()}/secret`);
      case '/to-metadata': return redirect('http://169.254.169.254/latest/meta-data/');
      case '/to-zero': return redirect(`http://0.0.0.0:${upstreamPort()}/secret`);
      default: res.writeHead(404); return res.end();
    }
  });
  await new Promise(resolve => provider.listen(0, LAN, resolve));
  try {
    return await run(`http://${LAN}:${provider.address().port}`, hits);
  } finally {
    provider.closeAllConnections?.();
    await new Promise(resolve => provider.close(resolve));
  }
}

test('address policy: loopback, link-local, metadata, unspecified and multicast are refused; LAN and public addresses pass', () => {
  const never = ['0.0.0.0', '0.1.2.3', '169.254.169.254', '169.254.0.1', '169.254.255.255', '100.100.100.200', '168.63.129.16', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '::', 'fe80::1', 'febf::1', 'fe80::1%eth0', '[fe80::1]', 'ff02::1', 'fd00:ec2::254', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::ffff:0.0.0.0', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1'];
  const loopback = ['127.0.0.1', '127.0.0.2', '127.255.255.254', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::1'];
  const fine = ['10.0.0.5', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.255', 'fc00::1', 'fd12:3456:789a::1', '8.8.8.8', '1.1.1.1', '172.15.255.255',
    '172.32.0.1', '192.169.0.1', '100.100.100.201', '168.63.129.17', '2001:4860:4860::8888', '2606:4700::1111', '::ffff:192.168.1.5', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1'];
  for (const address of never) {
    assert.match(blockedBecause(address) || '', /link-local|unspecified|metadata/, address);
    assert.match(blockedBecause(address, { allowLoopback: true }) || '', /link-local|unspecified|metadata/, `${address} with loopback allowed`);
  }
  for (const address of loopback) {
    assert.match(blockedBecause(address) || '', /PROXY_ALLOW_LOOPBACK/, address);
    assert.equal(blockedBecause(address, { allowLoopback: true }), null, `${address} with loopback allowed`);
  }
  for (const address of fine) assert.equal(blockedBecause(address), null, address);
});

test('address policy: names and junk are not addresses; the server never targets its own port', () => {
  for (const junk of ['', 'example.com', '1.2.3', '999.1.1.1', null, undefined]) assert.equal(blockedBecause(junk), 'not an IP address', String(junk));
  assert.match(blockedBecause('192.168.1.20', { port: 8787, selfPort: 8787 }), /itself/);
  assert.equal(blockedBecause('192.168.1.21', { port: 8787, selfPort: 8787 }), null, 'another LAN host may use the same port number');
  assert.equal(blockedBecause('192.168.1.20', { port: 8788, selfPort: 8787 }), null);
  for (const loop of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.match(blockedBecause(loop, { port: 8787, selfPort: 8787, allowLoopback: true }), /itself/, loop);
  assert.equal(blockedBecause('127.0.0.1', { port: 9000, selfPort: 8787, allowLoopback: true }), null);
  assert.equal(blockedBecause('127.0.0.1', { port: 80, selfPort: 0, allowLoopback: true }), null, 'unknown own port');
});

test('IPv6 parsing: every spelling gives the same 16 bytes, junk gives null; embedded IPv4 forms are unwrapped', () => {
  const hex = text => { const bytes = ipv6Bytes(text); return bytes && Buffer.from(bytes).toString('hex'); };
  assert.equal(hex('::1'), '00000000000000000000000000000001');
  assert.equal(hex('::'), '0'.repeat(32));
  assert.equal(hex('2001:db8::ff00:42:8329'), '20010db8000000000000ff0000428329');
  assert.equal(hex('2001:0DB8:0:0:0:FF00:42:8329'), '20010db8000000000000ff0000428329');
  assert.equal(hex('[FE80::1%eth0]'), 'fe80' + '0'.repeat(27) + '1');
  assert.equal(hex('::ffff:1.2.3.4'), '00000000000000000000ffff01020304');
  assert.equal(hex('::ffff:102:304'), hex('::ffff:1.2.3.4'));
  assert.equal(hex('1:2:3:4:5:6:7:8'), '00010002000300040005000600070008');
  for (const junk of ['', ':::', '1::2::3', 'gggg::1', '1:2:3:4:5:6:7:8:9', '1::2:3:4:5:6:7:8', '12345::1', '::1.2.3.256', '1.2.3.4', 'localhost']) assert.equal(ipv6Bytes(junk), null, junk);
  const carried = text => embeddedIPv4(ipv6Bytes(text));
  for (const wrapped of ['::ffff:1.2.3.4', '::1.2.3.4', '64:ff9b::1.2.3.4', '2002:102:304::1']) assert.equal(carried(wrapped), '1.2.3.4', wrapped);
  for (const plain of ['::1', '::', '2001:db8::1', 'fe80::1', '1::ffff:1.2.3.4', '64:ff9c::1.2.3.4']) assert.equal(carried(plain), null, plain);
});

test('guardedLookup passes public and LAN answers through and refuses a name that resolves to a refused address', async () => {
  const strictContext = { allowLoopback: false, own: OWN };
  assert.deepEqual(await lookupOf(strictContext, answers('93.184.216.34'))(), { err: null, address: '93.184.216.34', family: 4 });
  assert.deepEqual(await lookupOf(strictContext, answers('192.168.1.7'))(), { err: null, address: '192.168.1.7', family: 4 });
  const all = await lookupOf(strictContext, answers('93.184.216.34', '2606:2800:220:1::1'))('provider.example', { all: true });
  assert.deepEqual(all.address, [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }]);

  for (const bad of ['127.0.0.1', '::1', '169.254.169.254', '0.0.0.0', '::ffff:127.0.0.1', 'fe80::1']) {
    const refused = await lookupOf(strictContext, answers(bad))('rebind.example');
    assert.equal(refused.err?.code, 'E_BLOCKED_TARGET', bad);
    assert.ok(refused.err.message.includes('rebind.example') && refused.err.message.includes(bad), refused.err.message);
    assert.equal(refused.address, undefined);
  }
  const mixed = await lookupOf(strictContext, answers('93.184.216.34', '127.0.0.1'))('two-faced.example', { all: true });
  assert.equal(mixed.err?.code, 'E_BLOCKED_TARGET', 'one bad answer among good ones is enough');

  assert.equal((await lookupOf({ allowLoopback: true, own: OWN }, answers('127.0.0.1'))()).err, null);
  assert.equal((await lookupOf({ allowLoopback: true, own: OWN }, answers('169.254.169.254'))()).err?.code, 'E_BLOCKED_TARGET');
  const failed = await lookupOf(strictContext, (_h, _o, cb) => cb(Object.assign(new Error('no such host'), { code: 'ENOTFOUND' })))();
  assert.equal(failed.err.code, 'ENOTFOUND', 'resolver errors pass through');
});

test('guardedLookup checks what each lookup returns right then (DNS rebinding), whatever call shape Node uses', async () => {
  const strictContext = { allowLoopback: false, own: OWN };
  let calls = 0;
  const flipping = (_host, _options, cb) => cb(null, calls++ === 0 ? '93.184.216.34' : '127.0.0.1', 4);
  assert.equal((await lookupOf(strictContext, flipping)()).err, null);
  assert.equal((await lookupOf(strictContext, flipping)()).err?.code, 'E_BLOCKED_TARGET');
  const shapes = await Promise.all([
    new Promise(resolve => guardedLookup(strictContext, answers('93.184.216.34'))('h.example', (err, address) => resolve({ err, address }))),
    new Promise(resolve => guardedLookup(strictContext, answers('93.184.216.34'))('h.example', 4, (err, address) => resolve({ err, address })))
  ]);
  assert.deepEqual(shapes, [{ err: null, address: '93.184.216.34' }, { err: null, address: '93.184.216.34' }]);
});

test('guardedLookup works as the lookup option of a real connection (the all:true shape of happy eyeballs included)', async () => {
  const get = context => new Promise(resolve => {
    const req = http.get({ host: 'rebind.test', port: upstreamPort(), path: '/guarded', agent: false, lookup: guardedLookup(context, answers('127.0.0.1')) }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', error => resolve({ error }));
  });
  const seen = upstreamLog.paths.length;
  const refused = await get({ allowLoopback: false, own: OWN });
  assert.equal(refused.error?.code, 'E_BLOCKED_TARGET');
  assert.equal(upstreamLog.paths.length, seen, 'the provider mock was never contacted');
  const allowed = await get({ allowLoopback: true, own: OWN });
  assert.equal(allowed.status, 200);
  assert.equal(upstreamLog.paths.at(-1), '/guarded');
});

test('cross-site detection: Sec-Fetch-Site: cross-site, or an Origin that is not the Host', () => {
  const reason = headers => crossSiteReason({ headers });
  for (const ok of [{}, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'same-site' }, { origin: 'http://pc:8787', host: 'pc:8787' }, { origin: 'http://PC:8787', host: 'pc:8787' },
    { origin: 'http://192.168.1.5:8787', host: '192.168.1.5:8787', 'sec-fetch-site': 'same-origin' }]) assert.equal(reason(ok), null, JSON.stringify(ok));
  for (const bad of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'Cross-Site' }, { origin: 'http://evil.example', host: 'pc:8787' }, { origin: 'null', host: 'pc:8787' }, { origin: 'file://', host: 'pc:8787' },
    { origin: 'http://pc:8788', host: 'pc:8787' }, { origin: 'http://pc.evil.example:8787', host: 'pc:8787' }, { origin: 'http://localhost:8787', host: '127.0.0.1:8787' }, { origin: 'junk', host: 'pc:8787' },
    { origin: 'http://pc:8787', host: 'pc:8787', 'sec-fetch-site': 'cross-site' }]) assert.match(reason(bad) || '', /another (site|origin)/, JSON.stringify(bad));
});

test('Host check: IP addresses, localhost, this machine and LAN-only names pass; other DNS names do not (DNS rebinding)', () => {
  const good = ['localhost:8787', 'LOCALHOST', '127.0.0.1:8787', '[::1]:8787', '192.168.1.5:8787', '10.0.0.2', '8.8.8.8:80', '[fe80::1]:8787', 'mypc', 'mypc:8787', 'pc.local:8787', 'nas.lan', 'media.home', 'router.home.arpa',
    'svc.internal', 'x.localhost', 'foo.localdomain', os.hostname(), `${os.hostname().toUpperCase()}:8787`, undefined];
  const bad = ['evil.example', 'evil.example:8787', 'a.b.c', 'localhost.evil.example', '127.0.0.1.evil.example', 'pc.local.evil.example', 'nas.lan.example.com', '', 'bad host', 'a b', '[::1', '@', 'user@evil.example', 'evil.example#', ' '];
  for (const host of good) assert.equal(hostAllowed(host), true, String(host));
  for (const host of bad) assert.equal(hostAllowed(host), false, JSON.stringify(host));
});

test('by default the proxy refuses targets on this machine (403) in every spelling, and never connects', async () => {
  const p = upstreamPort();
  const spellings = [`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`, `127.1:${p}`, `2130706433:${p}`, `0x7f.0.0.1:${p}`, `017700000001:${p}`, `127.0.0.1.:${p}`, `[::ffff:127.0.0.1]:${p}`, `[::ffff:7f00:1]:${p}`,
    `[0:0:0:0:0:0:0:1]:${p}`, `0.0.0.0:${p}`, `0:${p}`, `[::]:${p}`];
  const seen = upstreamLog.paths.length;
  for (const host of spellings) {
    const res = await strictRequest(`http://${host}/must-not-be-fetched`);
    assert.equal(res.status, 403, `${host} -> ${res.status} ${res.body}`);
  }
  assert.equal(upstreamLog.paths.length, seen, 'the provider mock was contacted');
  assert.equal((await request('/ping', { port: strict.port })).body.toString(), 'ok');
});

test('link-local and cloud-metadata targets are refused even when loopback is allowed', async () => {
  const targets = ['169.254.169.254/latest/meta-data/', '169.254.170.2/v2/credentials', '[fd00:ec2::254]/latest/', '[fe80::1]/', '100.100.100.200/latest/meta-data/', '168.63.129.16/metadata',
    '[::ffff:169.254.169.254]/latest/', '0.0.0.0/', '224.0.0.251/', '255.255.255.255/'];
  for (const target of targets) {
    for (const port of [strict.port, childPort()]) {
      const res = await request(proxyPath(`http://${target}`), { port });
      assert.equal(res.status, 403, `${target} on ${port}: ${res.status}`);
      assert.match(res.body.toString(), /refused/i);
    }
  }
});

test('PROXY_ALLOW_LOOPBACK=1 (also true, yes, on) allows loopback targets; any other value leaves them refused', async () => {
  const target = `${upstreamBase}/switch`;
  assert.equal((await strictRequest(target)).status, 403, 'unset');
  assert.equal((await request(proxyPath(target))).status, 200, '1');
  for (const [value, expected] of [['true', 200], ['ON', 200], ['0', 403], ['no', 403], ['2', 403]]) {
    await withServer({ PROXY_ALLOW_LOOPBACK: value }, async port => {
      assert.equal((await request(proxyPath(target), { port })).status, expected, `PROXY_ALLOW_LOOPBACK=${value}`);
    });
  }
});

test('the proxy never fetches itself (loops), even with loopback allowed', async () => {
  const own = childPort();
  const hosts = [`127.0.0.1:${own}`, `localhost:${own}`, `[::1]:${own}`, `[::ffff:127.0.0.1]:${own}`];
  if (LAN) hosts.push(`${LAN}:${own}`);
  for (const host of hosts) {
    const res = await request(proxyPath(`http://${host}/ping`));
    assert.equal(res.status, 403, `${host} -> ${res.status} ${res.body}`);
  }
  assert.equal((await request(proxyPath(`${upstreamBase}/ok`))).status, 200, 'other ports on this machine still work');
});

test('a LAN target is allowed, and every redirect hop is checked again', { skip: !LAN && 'this machine has no non-loopback IPv4 address' }, async () => {
  await withLanProvider(async lan => {
    for (const p of ['/ok', '/hop', '/chain']) {
      const res = await strictRequest(`${lan}${p}`);
      assert.equal(res.status, 200, p);
      assert.equal(res.body.toString(), 'lan ok', p);
    }
    const seen = upstreamLog.paths.length;
    for (const p of ['/to-loopback', '/to-localhost', '/to-v6', '/to-decimal', '/to-metadata', '/to-zero']) {
      const res = await strictRequest(`${lan}${p}`);
      assert.equal(res.status, 403, `${p} -> ${res.status} ${res.body}`);
    }
    assert.equal(upstreamLog.paths.length, seen, 'a redirect target was fetched');
    assert.equal((await request(proxyPath(`${lan}/to-loopback`))).body.toString(), 'ok:/secret', 'with loopback allowed the redirect is followed');
    for (const p of ['/to-metadata', '/to-zero']) assert.equal((await request(proxyPath(`${lan}${p}`))).status, 403, `${p} stays refused`);
  });
});

test('cross-site browsers are refused (403) before anything is fetched; same-origin pages and plain clients are served', async () => {
  const target = proxyPath(`${upstreamBase}/xsite`);
  const port = childPort();
  const seen = upstreamLog.paths.length;
  const refused = [{ 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'http://evil.example' }, { Origin: 'null' }, { Origin: 'file://' }, { Origin: `http://127.0.0.1:${port + 1}` }, { Origin: `http://localhost:${port}` },
    { Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' }];
  for (const headers of refused) {
    const res = await request(target, { headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.match(res.body.toString(), /PROXY_ALLOW_CROSS_SITE/);
    assert.equal(res.headers['access-control-allow-origin'], undefined, JSON.stringify(headers));
  }
  assert.equal(upstreamLog.paths.length, seen, 'a refused request reached the provider');
  const served = [{}, { 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Site': 'none' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: `http://127.0.0.1:${port}` },
    { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' }, { 'User-Agent': 'curl/8.0', Accept: '*/*' }];
  for (const headers of served) {
    const res = await request(target, { headers });
    assert.equal(res.status, 200, JSON.stringify(headers));
    assert.equal(res.body.toString(), 'ok:/xsite');
    assert.equal(res.headers['access-control-allow-origin'], undefined, 'same-origin needs no CORS headers');
  }
});

test('proxied bodies carry nosniff and a sandbox policy, whether buffered or streamed', async () => {
  for (const p of ['/ok', '/media.mp4', '/live.m3u8']) {
    const res = await request(proxyPath(`${upstreamBase}${p}`));
    assert.equal(res.status, 200, p);
    assert.equal(res.headers['x-content-type-options'], 'nosniff', p);
    assert.equal(res.headers['content-security-policy'], 'sandbox', p);
  }
});

test('Host names that are not this machine are refused on /proxy (DNS rebinding); LAN-style names pass', async () => {
  const port = childPort();
  const target = proxyPath(`${upstreamBase}/rebind`);
  const seen = upstreamLog.paths.length;
  for (const host of ['evil.example', `evil.example:${port}`, 'rebind.attacker.net', 'localhost.evil.example']) {
    const res = await request(target, { headers: { Host: host } });
    assert.equal(res.status, 403, host);
    assert.match(res.body.toString(), /PROXY_ALLOWED_HOSTS/);
  }
  assert.equal(upstreamLog.paths.length, seen, 'a refused request reached the provider');
  for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `192.168.1.5:${port}`, `mypc:${port}`, 'nas.local', 'tv.lan', os.hostname()]) {
    assert.equal((await request(target, { headers: { Host: host } })).status, 200, host);
  }
});

test('PROXY_ALLOWED_HOSTS adds names to the Host allow-list', async () => {
  await withServer({ PROXY_ALLOWED_HOSTS: 'media.example.com, Other.Example.org' }, async port => {
    const target = proxyPath(`${upstreamBase}/hosts`);
    for (const host of ['media.example.com', 'media.example.com:8787', 'other.example.org']) assert.equal((await request(target, { port, headers: { Host: host } })).status, 200, host);
    assert.equal((await request(target, { port, headers: { Host: 'evil.example.com' } })).status, 403);
  });
});

test('by default no response carries CORS headers and the preflight grants nothing', async () => {
  const cors = ['access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers'];
  for (const p of ['/index.html', '/js/app.js', '/ping', proxyPath(`${upstreamBase}/ok`), '/proxy?url=', '/nope']) {
    const res = await request(p);
    for (const name of cors) assert.equal(res.headers[name], undefined, `${p} ${name}`);
  }
  const pre = await request('/proxy', { method: 'OPTIONS', headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' } });
  assert.equal(pre.status, 204);
  for (const name of cors) assert.equal(pre.headers[name], undefined, name);
});

test('PROXY_ALLOW_CROSS_SITE=1 accepts cross-site callers and sends CORS * again (the TV Companion Proxy), the Host check stays', async () => {
  await withServer({ PROXY_ALLOW_CROSS_SITE: '1' }, async port => {
    const target = proxyPath(`${upstreamBase}/companion`);
    for (const headers of [{ Origin: 'null' }, { Origin: 'file://' }, { 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://localhost', 'Sec-Fetch-Site': 'cross-site' }]) {
      const res = await request(target, { port, headers });
      assert.equal(res.status, 200, JSON.stringify(headers));
      assert.equal(res.headers['access-control-allow-origin'], '*', JSON.stringify(headers));
    }
    const pre = await request('/proxy', { port, method: 'OPTIONS', headers: { Origin: 'file://', 'Access-Control-Request-Method': 'GET' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers['access-control-allow-origin'], '*');
    assert.match(pre.headers['access-control-allow-methods'], /GET/);
    assert.equal((await request(target, { port, headers: { Host: 'evil.example' } })).status, 403, 'a foreign Host name is still refused');
  });
});

/* ---------- command-line flags: the same settings as the environment variables, without $env: syntax ---------- */

const { readSettings, securityLines } = server;

test('readSettings: defaults, environment variables, and flags that win over them in both directions', () => {
  const defaults = readSettings({}, []);
  assert.deepEqual([defaults.port, defaults.host, defaults.allowLoopback, defaults.allowCrossSite, [...defaults.allowedHosts], defaults.errors, defaults.help], [8787, '0.0.0.0', false, false, [], [], false]);

  const env = readSettings({ PORT: '9000', HOST: '127.0.0.1', PROXY_ALLOW_LOOPBACK: '1', PROXY_ALLOW_CROSS_SITE: 'true', PROXY_ALLOWED_HOSTS: 'A.example, b.example' });
  assert.deepEqual([env.port, env.host, env.allowLoopback, env.allowCrossSite, [...env.allowedHosts]], [9000, '127.0.0.1', true, true, ['a.example', 'b.example']]);
  assert.deepEqual(env.from, { allowLoopback: 'PROXY_ALLOW_LOOPBACK', allowCrossSite: 'PROXY_ALLOW_CROSS_SITE', allowedHosts: 'PROXY_ALLOWED_HOSTS' });
  assert.equal(readSettings({ PORT: 'abc' }).port, 8787, 'an unusable PORT keeps the classic port (the variable has always been forgiving)');
  assert.equal(readSettings({ PORT: '0' }).port, 0);

  const flags = readSettings({}, ['--allow-loopback', '--allow-cross-site', '--allowed-hosts=nas.example.com,pc.example.com', '--port=8799', '--host=127.0.0.1']);
  assert.deepEqual([flags.port, flags.host, flags.allowLoopback, flags.allowCrossSite, [...flags.allowedHosts], flags.errors], [8799, '127.0.0.1', true, true, ['nas.example.com', 'pc.example.com'], []]);

  const over = readSettings({ PROXY_ALLOW_CROSS_SITE: '1', PROXY_ALLOW_LOOPBACK: '', PORT: '8000', PROXY_ALLOWED_HOSTS: 'old.example' }, ['--allow-cross-site=false', '--allow-loopback', '--port=0', '--allowed-hosts=new.example']);
  assert.deepEqual([over.allowCrossSite, over.allowLoopback, over.port, [...over.allowedHosts]], [false, true, 0, ['new.example']]);
  assert.deepEqual(over.from, { allowCrossSite: '--allow-cross-site=false', allowLoopback: '--allow-loopback', allowedHosts: '--allowed-hosts' });
});

test('readSettings: every spelling a Windows shell produces', () => {
  const parse = (...argv) => readSettings({}, argv);
  assert.deepEqual([...parse('--allowed-hosts=a.example,b.example').allowedHosts], ['a.example', 'b.example']);
  assert.deepEqual([...parse('--allowed-hosts', 'a.example', 'b.example').allowedHosts], ['a.example', 'b.example'], 'PowerShell hands "a,b" over as two arguments');
  const split = parse('--allowed-hosts=a.example', 'b.example', '--allow-loopback');
  assert.deepEqual([[...split.allowedHosts], split.allowLoopback], [['a.example', 'b.example'], true], 'the next flag ends the list');
  assert.deepEqual([...parse('--allowed-hosts=').allowedHosts], [], 'an empty list clears it');
  assert.equal(parse('--port', '8799').port, 8799);
  assert.equal(parse('--host', '127.0.0.1').host, '127.0.0.1');
  assert.equal(parse('--ALLOW-LOOPBACK').allowLoopback, true, 'flag names ignore the case');
  for (const on of ['--allow-loopback', '--allow-loopback=1', '--allow-loopback=true', '--allow-loopback=YES', '--allow-loopback=on']) assert.equal(parse(on).allowLoopback, true, on);
  for (const off of ['--allow-loopback=0', '--allow-loopback=false', '--allow-loopback=no', '--allow-loopback=off']) assert.equal(readSettings({ PROXY_ALLOW_LOOPBACK: '1' }, [off]).allowLoopback, false, off);
  assert.deepEqual([parse('--help').help, parse('-h').help, parse().help], [true, true, false]);
});

test('readSettings: a wrong command line is reported, with a hint for a typo', () => {
  const errors = (...argv) => readSettings({}, argv).errors;
  assert.match(errors('--allow-crosssite')[0], /Unknown option --allow-crosssite \(did you mean --allow-cross-site\?\)/);
  assert.match(errors('--allow-loopbak')[0], /did you mean --allow-loopback\?/);
  assert.match(errors('--completely-different')[0], /^Unknown option --completely-different$/);
  assert.match(errors('stray')[0], /Unexpected argument "stray"/);
  for (const bad of [['--port=99999'], ['--port=abc'], ['--port'], ['--port=-1']]) assert.match(errors(...bad)[0], /port number/, bad.join(' '));
  assert.match(errors('--allow-loopback=maybe')[0], /use true or false/);
  assert.match(errors('--allowed-hosts')[0], /needs a list/);
  assert.match(errors('--host=')[0], /needs an address/);
  assert.deepEqual(errors('--allow-loopback', '--allow-cross-site', '--port=0'), []);
  assert.equal(errors('--a', '--b', 'c').length, 3, 'every problem is listed, not just the first');
});

test('securityLines: one line per setting, saying what is on and what turned it on', () => {
  const lines = (env, argv) => securityLines(readSettings(env, argv));
  const defaults = lines({}, []);
  assert.equal(defaults.length, 3);
  assert.match(defaults[0], /^Loopback targets:\s+refused \(default\)/);
  assert.match(defaults[1], /^Cross-site callers:\s+refused \(default\).*--allow-cross-site/);
  assert.match(defaults[2], /^Extra Host names:\s+none \(default\)/);
  const flagged = lines({}, ['--allow-loopback', '--allow-cross-site', '--allowed-hosts=nas.example.com,pc.example.com']);
  assert.match(flagged[0], /^Loopback targets:\s+ALLOWED \(--allow-loopback\)/);
  assert.match(flagged[1], /^Cross-site callers:\s+ALLOWED \(--allow-cross-site\)/);
  assert.match(flagged[2], /^Extra Host names:\s+nas\.example\.com, pc\.example\.com \(--allowed-hosts\)/);
  const mixed = lines({ PROXY_ALLOW_CROSS_SITE: '1', PROXY_ALLOW_LOOPBACK: '1' }, ['--allow-cross-site=false']);
  assert.match(mixed[0], /ALLOWED \(PROXY_ALLOW_LOOPBACK\)/);
  assert.match(mixed[1], /refused \(--allow-cross-site=false\)/);
});

test('node server.js --help prints the options and exits 0; a wrong command line exits 2 and starts nothing', () => {
  const run = (...args) => spawnSync(process.execPath, [SERVER_JS, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 10000, env: { ...process.env, PORT: '0', HOST: '127.0.0.1' } });
  const help = run('--help');
  assert.equal(help.status, 0);
  for (const name of ['--port', '--host', '--allow-loopback', '--allow-cross-site', '--allowed-hosts']) assert.ok(help.stdout.includes(name), name);
  const typo = run('--allow-crosssite');
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /did you mean --allow-cross-site\?/);
  assert.match(typo.stderr, /--help/);
  assert.equal(typo.stdout, '', 'nothing was started');
  assert.equal(run('--port=99999').status, 2);
  assert.equal(run('stray').status, 2);
});

test('the start-up banner names the security mode, one line per setting, next to the lines the harness reads', async () => {
  const modeLines = banner => banner.split(/\r?\n/).filter(line => /^\s+(Loopback targets|Cross-site callers|Extra Host names):/.test(line));
  await withServer({ PROXY_ALLOW_LOOPBACK: '' }, async (_port, banner) => {
    assert.match(banner, /Local:\s+http:\/\/localhost:\d+/);
    const [loopback, crossSite, hosts] = modeLines(banner);
    assert.match(loopback, /refused \(default\)/);
    assert.match(crossSite, /refused \(default\)/);
    assert.match(hosts, /none \(default\)/);
  });
  await withServer({ PROXY_ALLOW_LOOPBACK: '' }, async (_port, banner) => {
    const [loopback, crossSite, hosts] = modeLines(banner);
    assert.match(loopback, /ALLOWED \(--allow-loopback\)/);
    assert.match(crossSite, /ALLOWED \(--allow-cross-site\)/);
    assert.match(hosts, /nas\.example\.com \(--allowed-hosts\)/);
  }, ['--allow-loopback', '--allow-cross-site', '--allowed-hosts=nas.example.com']);
  await withServer({ PROXY_ALLOW_LOOPBACK: '1', PROXY_ALLOW_CROSS_SITE: '1' }, async (_port, banner) => {
    const [loopback, crossSite] = modeLines(banner);
    assert.match(loopback, /ALLOWED \(PROXY_ALLOW_LOOPBACK\)/);
    assert.match(crossSite, /refused \(--allow-cross-site=false\)/);
  }, ['--allow-cross-site=false']);
});

test('--port and --host win over PORT and HOST', async () => {
  const taken = await new Promise(resolve => { const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  await withServer({ PORT: String(taken), HOST: '0.0.0.0' }, async port => {
    assert.notEqual(port, taken, 'the flag chose the port, not the variable');
    if (LAN) {
      const reachable = await new Promise(resolve => { const sock = net.connect(port, LAN); sock.setTimeout(700, () => { sock.destroy(); resolve(false); }); sock.on('connect', () => { sock.destroy(); resolve(true); }); sock.on('error', () => resolve(false)); });
      assert.equal(reachable, false, '--host=127.0.0.1 keeps the server off the LAN address');
    }
    assert.equal((await request('/ping', { port })).body.toString(), 'ok');
  }, ['--port=0', '--host=127.0.0.1']);
});

test('--allow-loopback does what PROXY_ALLOW_LOOPBACK=1 does, and --allow-loopback=false undoes the variable', async () => {
  const target = proxyPath(`${upstreamBase}/flag-loopback`);
  await withServer({ PROXY_ALLOW_LOOPBACK: '' }, async port => assert.equal((await request(target, { port })).status, 200), ['--allow-loopback']);
  await withServer({ PROXY_ALLOW_LOOPBACK: '1' }, async port => {
    const res = await request(target, { port });
    assert.equal(res.status, 403);
    assert.match(res.body.toString(), /--allow-loopback/);
  }, ['--allow-loopback=false']);
});

test('--allow-cross-site is the TV Companion Proxy: a cross-site Origin: null page reaches /proxy, gets CORS headers, and ua= still spoofs the User-Agent', async () => {
  await withServer({}, async port => {
    const page = { Origin: 'null', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' };
    const answer = await request(proxyPath(`${upstreamBase}/companion-flag`, '&ua=IPTVSmartersPlayer'), { port, headers: page });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.toString(), 'ok:/companion-flag');
    assert.equal(answer.headers['access-control-allow-origin'], '*');
    assert.match(answer.headers['access-control-expose-headers'], /Content-Range/);
    assert.equal(upstreamLog.uas.at(-1), 'IPTVSmartersPlayer');

    const media = await request(proxyPath(`${upstreamBase}/media.mp4`, '&ua=Spoofed%2F1.0'), { port, headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', Range: 'bytes=0-99' } });
    assert.equal(media.status, 206, 'a <video> request from file:// (no Origin, Sec-Fetch-Site: cross-site) is served');
    assert.equal(media.headers['content-range'], 'bytes 0-99/1000');
    assert.equal(upstreamLog.uas.at(-1), 'Spoofed/1.0');

    const preflight = await request('/proxy', { port, method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], '*');
    assert.equal(preflight.headers['access-control-allow-headers'], '*');
    assert.equal((await request(proxyPath(`${upstreamBase}/x`), { port, headers: { ...page, Host: 'evil.example' } })).status, 403, 'a foreign Host name is still refused');
  }, ['--allow-cross-site']);
});

test('a flag turns --allow-cross-site off even when the variable turns it on', async () => {
  await withServer({ PROXY_ALLOW_CROSS_SITE: '1' }, async port => {
    const res = await request(proxyPath(`${upstreamBase}/off`), { port, headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(res.status, 403);
    assert.match(res.body.toString(), /--allow-cross-site/);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  }, ['--allow-cross-site=false']);
});

test('--allowed-hosts takes a comma list, PowerShell\'s split form, and replaces the variable', async () => {
  const target = proxyPath(`${upstreamBase}/hosts-flag`);
  const status = (port, host) => request(target, { port, headers: { Host: host } }).then(res => res.status);
  await withServer({}, async port => {
    assert.deepEqual([await status(port, 'media.example.com'), await status(port, 'Other.Example.org:8787'), await status(port, 'evil.example')], [200, 200, 403]);
  }, ['--allowed-hosts=media.example.com,other.example.org']);
  await withServer({}, async port => {
    assert.deepEqual([await status(port, 'media.example.com'), await status(port, 'other.example.org'), await status(port, 'evil.example')], [200, 200, 403]);
  }, ['--allowed-hosts', 'media.example.com', 'other.example.org']);
  await withServer({ PROXY_ALLOWED_HOSTS: 'old.example.com' }, async port => {
    assert.deepEqual([await status(port, 'new.example.com'), await status(port, 'old.example.com')], [200, 403], 'the flag replaces the variable');
  }, ['--allowed-hosts=new.example.com']);
});

test('server is still healthy after the whole barrage', async () => {
  const res = await request('/ping');
  assert.equal(res.body.toString(), 'ok');
  assert.equal((await request('/ping', { port: strict.port })).body.toString(), 'ok');
});