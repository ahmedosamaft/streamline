'use strict';
/* server.js (LAN browser build + CORS/User-Agent proxy): static caching and compression, hostile URLs, and proxy
 * hygiene (timeouts, size caps, abort-on-client-close). Spawns the real server on an ephemeral port. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER_JS = path.join(ROOT, 'server.js');
const CAP_BYTES = 1024 * 1024;

let child;
let base;
let upstream;
let upstreamBase;
const upstreamLog = { closed: [], uas: [], ranges: [] };

function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [SERVER_JS], {
      cwd: ROOT,
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', PROXY_TIMEOUT_MS: '1500', PROXY_MAX_BYTES: String(CAP_BYTES), ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
    proc.stdout.on('data', chunk => {
      out += chunk;
      const m = /Local:\s+http:\/\/localhost:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]) });
      }
    });
    proc.stderr.on('data', chunk => { out += chunk; });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited early (${code}): ${out}`)); });
  });
}

function request(pathAndQuery, { method = 'GET', headers = {}, abortAfterMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(new URL(base).port), path: pathAndQuery, method, headers, agent: false }, res => {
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
});

after(async () => {
  child?.kill();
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
  assert.equal(pre.headers['access-control-allow-origin'], '*');
});

test('server is still healthy after the whole barrage', async () => {
  const res = await request('/ping');
  assert.equal(res.body.toString(), 'ok');
});
