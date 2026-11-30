const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream');

// PORT=0 asks the OS for a free port; unset (or not a number) keeps the classic 8787.
const envPort = process.env.PORT;
const PORT = envPort === undefined || envPort === '' || Number.isNaN(Number(envPort)) ? 8787 : Number(envPort);
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_UA = 'IPTVSmartersPlayer';
const ROOT = __dirname;
const UPSTREAM_TIMEOUT_MS = Number(process.env.PROXY_TIMEOUT_MS) || 25000;
const MAX_BUFFERED_BYTES = Number(process.env.PROXY_MAX_BYTES) || 80 * 1024 * 1024;
const MAX_DECODED_BYTES = MAX_BUFFERED_BYTES * 4;
const MAX_REDIRECTS = 5;
const relaxedTlsHosts = new Set();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};
const COMPRESSIBLE = new Set(['.html', '.js', '.json', '.css', '.map', '.svg', '.txt']);

// The LAN browser build serves the web app only: never the Android project, build output, tooling or dotfiles.
const BLOCKED_TOP_DIRS = new Set(['android', 'dist', 'www']);
const BLOCKED_ROOT_FILES = new Set(['server.js', 'main.js', 'preload.js', 'package.json', 'package-lock.json', 'capacitor.config.json', 'build-android.js', 'build-lg-tv.js']);
const SERVED_LIBS = ['node_modules/hls.js/dist/', 'node_modules/mpegts.js/dist/'];
const VENDOR_ALIASES = {
  '/vendor/hls.min.js': '/node_modules/hls.js/dist/hls.min.js',
  '/vendor/mpegts.js': '/node_modules/mpegts.js/dist/mpegts.js'
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

function sendText(res, status, text, extra = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...extra });
  res.end(text);
}

/* ---------- static files ---------- */

const gzipCache = new Map(); // "path|mtime|size" -> Buffer; insertion order doubles as eviction order
let gzipCacheBytes = 0;
const GZIP_CACHE_MAX_BYTES = 32 * 1024 * 1024;

function cacheGzip(key, buf) {
  gzipCache.set(key, buf);
  gzipCacheBytes += buf.length;
  for (const [k, v] of gzipCache) {
    if (gzipCacheBytes <= GZIP_CACHE_MAX_BYTES) break;
    gzipCache.delete(k);
    gzipCacheBytes -= v.length;
  }
}

async function gzipFile(file, st) {
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  const hit = gzipCache.get(key);
  if (hit) return hit;
  const raw = await fs.promises.readFile(file);
  const packed = await new Promise((resolve, reject) => zlib.gzip(raw, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))));
  cacheGzip(key, packed);
  return packed;
}

/** Maps a decoded URL path to a file inside ROOT, or null when it must not be served. */
function resolveStaticPath(pathname) {
  if (pathname.includes('\0')) return null;
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = VENDOR_ALIASES[rel] || rel;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some(p => p.startsWith('.') || p.includes(':'))) return null; // dotfiles, drive letters, NTFS streams
  if (BLOCKED_TOP_DIRS.has(parts[0]) || (parts.length === 1 && BLOCKED_ROOT_FILES.has(parts[0]))) return null;
  const normalized = parts.join('/');
  if (parts[0] === 'node_modules' && !SERVED_LIBS.some(prefix => normalized.startsWith(prefix))) return null;
  const abs = path.resolve(ROOT, ...parts);
  const inside = path.relative(ROOT, abs);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
  return abs;
}

function cacheControlFor(pathname, ext) {
  if (pathname.startsWith('/node_modules/') || pathname.startsWith('/vendor/')) return 'public, max-age=86400';
  if (ext === '.ico' || ext === '.png' || ext === '.svg') return 'public, max-age=3600';
  return 'no-cache'; // always revalidate (cheap 304 thanks to the ETag), so edits show up on the TV straight away
}

function isNotModified(req, etag, mtimeMs) {
  const inm = req.headers['if-none-match'];
  if (inm) {
    const strip = tag => tag.trim().replace(/^W\//, '');
    return inm.split(',').some(tag => tag.trim() === '*' || strip(tag) === strip(etag));
  }
  const ims = Date.parse(req.headers['if-modified-since'] || '');
  return Number.isFinite(ims) && Math.floor(mtimeMs / 1000) * 1000 <= ims;
}

async function serveStatic(req, res, pathname) {
  const file = resolveStaticPath(pathname);
  if (!file) return sendText(res, 404, 'Not found');
  let st;
  try {
    st = await fs.promises.stat(file);
  } catch {
    return sendText(res, 404, 'Not found');
  }
  if (!st.isFile()) return sendText(res, 404, 'Not found');

  const ext = path.extname(file).toLowerCase();
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'ETag': etag,
    'Last-Modified': st.mtime.toUTCString(),
    'Cache-Control': cacheControlFor(pathname, ext),
    'X-Content-Type-Options': 'nosniff'
  };
  const compressible = COMPRESSIBLE.has(ext) && st.size >= 1024;
  if (compressible) headers.Vary = 'Accept-Encoding';

  setCors(res);
  if (isNotModified(req, etag, st.mtimeMs)) {
    delete headers['Content-Type'];
    res.writeHead(304, headers);
    return res.end();
  }
  if (compressible && /\bgzip\b/i.test(req.headers['accept-encoding'] || '')) {
    const body = await gzipFile(file, st);
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  pipeline(fs.createReadStream(file), res, () => {});
}

/* ---------- upstream proxy ---------- */

function decodeCompressed(buf, encoding) {
  if (!buf || !buf.length) return Promise.resolve(buf);
  const enc = String(encoding || '').toLowerCase().trim();
  const opts = { maxOutputLength: MAX_DECODED_BYTES };
  const run = (fn, input) => new Promise((resolve, reject) => fn(input, opts, (err, out) => (err ? reject(err) : resolve(out))));
  const decode = async () => {
    if (enc.includes('gzip') || enc.includes('x-gzip')) return run(zlib.gunzip, buf);
    if (enc.includes('br')) return run(zlib.brotliDecompress, buf);
    if (enc.includes('deflate')) return run(zlib.inflate, buf).catch(() => run(zlib.inflateRaw, buf));
    return buf;
  };
  // Some IPTV panels label plain-text error pages with a Content-Encoding they never applied: keep the raw bytes then.
  return decode().catch(() => buf).then(async out => (out.length > 2 && out[0] === 0x1f && out[1] === 0x8b ? run(zlib.gunzip, out).catch(() => out) : out));
}

function readBuffered(stream, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    stream.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        stream.destroy(Object.assign(new Error(`Response exceeded ${Math.round(limit / 1048576)} MB limit`), { code: 'E_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)));
    stream.on('error', reject);
    stream.on('aborted', () => reject(Object.assign(new Error('Upstream closed the connection'), { code: 'ECONNRESET' })));
  });
}

/** A real HLS playlist carries #EXT-X- tags (STREAM-INF, TARGETDURATION, VERSION...). An IPTV M3U (#EXTINF + URLs) does not,
 *  and must pass through untouched even when the provider serves it as audio/x-mpegurl or under a .m3u8 name. */
function isHlsPlaylist(body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  if (!buf.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')) return false;
  for (let at = buf.indexOf('#EXT-X-'); at !== -1; at = buf.indexOf('#EXT-X-', at + 7)) {
    if (at === 0 || buf[at - 1] === 0x0a) return true; // a tag, not a channel name that happens to contain the text
  }
  return false;
}

function rewriteHlsManifest(text, baseUrl, ua) {
  return text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
        try {
          const abs = new URL(uri, baseUrl).toString();
          return `URI="/proxy?url=${encodeURIComponent(abs)}${ua ? '&ua=' + encodeURIComponent(ua) : ''}"`;
        } catch {
          return _m;
        }
      });
    }
    try {
      const abs = new URL(trimmed, baseUrl).toString();
      return `/proxy?url=${encodeURIComponent(abs)}${ua ? '&ua=' + encodeURIComponent(ua) : ''}`;
    } catch {
      return line;
    }
  }).join('\n');
}

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID'
]);

function proxyErrorStatus(err) {
  const code = err && err.code;
  if (code === 'E_TIMEOUT' || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 504;
  if (code === 'E_TOO_LARGE') return 413;
  return 502;
}

function handleProxy(req, res, reqUrlObj) {
  const job = { upstream: null };
  // A viewer who leaves (channel zap, closed tab) must not keep the upstream connection alive.
  res.once('close', () => {
    if (!res.writableEnded) job.upstream?.destroy();
  });
  const ua = (reqUrlObj.searchParams.get('ua') || DEFAULT_UA).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 300) || DEFAULT_UA;
  const rawTarget = reqUrlObj.searchParams.get('url') || '';
  if (!rawTarget) return sendText(res, 400, 'Missing url parameter');
  fetchUpstream(job, req, res, rawTarget, ua, MAX_REDIRECTS, false);
}

function fetchUpstream(job, req, res, rawTarget, ua, redirectsLeft, allowInsecureTls) {
  if (res.destroyed) return;
  let parsed;
  try {
    parsed = new URL(rawTarget);
  } catch {
    return sendText(res, 400, 'Invalid target URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return sendText(res, 400, 'Only http and https targets are supported');

  const isHttps = parsed.protocol === 'https:';
  const headers = {
    'User-Agent': ua,
    'Accept': '*/*',
    'Accept-Encoding': 'gzip, deflate',
    'Connection': 'keep-alive'
  };
  if (req.headers.range) headers.Range = req.headers.range;

  let upstream;
  try {
    upstream = (isHttps ? https : http).request(parsed, {
      method: 'GET',
      headers,
      rejectUnauthorized: !(allowInsecureTls || relaxedTlsHosts.has(parsed.hostname))
    }, (upRes) => onUpstreamResponse(job, req, res, parsed, ua, redirectsLeft, allowInsecureTls, upstream, upRes));
  } catch (err) {
    return sendText(res, 400, `Bad upstream request: ${err.code || err.message}`);
  }
  job.upstream = upstream;

  upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => upstream.destroy(Object.assign(new Error('Upstream request timed out'), { code: 'E_TIMEOUT' })));
  upstream.on('error', (err) => {
    if (isHttps && !allowInsecureTls && TLS_ERROR_CODES.has(err.code)) {
      relaxedTlsHosts.add(parsed.hostname);
      return fetchUpstream(job, req, res, parsed.href, ua, redirectsLeft, true);
    }
    if (res.destroyed) return;
    sendText(res, proxyErrorStatus(err), `Proxy error: ${err.code || err.message}`);
  });
  upstream.end();
}

function onUpstreamResponse(job, req, res, parsed, ua, redirectsLeft, allowInsecureTls, upstream, upRes) {
  const status = upRes.statusCode || 502;
  const loc = upRes.headers.location;
  if ([301, 302, 303, 307, 308].includes(status) && loc) {
    upRes.resume();
    let next;
    try {
      next = new URL(loc, parsed).toString();
    } catch {
      return sendText(res, 502, 'Upstream sent an invalid redirect');
    }
    if (redirectsLeft <= 0) return sendText(res, 502, 'Too many redirects');
    return fetchUpstream(job, req, res, next, ua, redirectsLeft - 1, allowInsecureTls);
  }

  const ct = String(upRes.headers['content-type'] || '').toLowerCase();
  const isHlsManifest = /\.m3u8(\?|$)/i.test(parsed.pathname) || ct.includes('mpegurl') || ct.includes('x-mpegurl');
  const isDirectMedia = /\.(ts|mp4|mkv|m4s|aac|webm|avi|mov)(\?|$)/i.test(parsed.pathname)
    || (ct.startsWith('video/') || ct.startsWith('audio/') || ct === 'application/octet-stream');

  setCors(res);
  if (isDirectMedia && !isHlsManifest) {
    const outHeaders = { 'Content-Type': upRes.headers['content-type'] || 'application/octet-stream' };
    if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
    if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];
    if (upRes.headers['accept-ranges']) outHeaders['Accept-Ranges'] = upRes.headers['accept-ranges'];
    res.writeHead(status, outHeaders);
    pipeline(upRes, res, () => res.destroy());
    return;
  }

  readBuffered(upRes, MAX_BUFFERED_BYTES)
    .then(raw => decodeCompressed(raw, upRes.headers['content-encoding']))
    .then(decoded => {
      if (res.destroyed) return;
      if (isHlsManifest && status >= 200 && status < 300 && isHlsPlaylist(decoded)) {
        decoded = Buffer.from(rewriteHlsManifest(decoded.toString('utf8'), parsed.href, ua), 'utf8');
      }
      res.writeHead(status, {
        'Content-Type': upRes.headers['content-type'] || 'text/plain; charset=utf-8',
        'Content-Length': decoded.length
      });
      res.end(decoded);
    })
    .catch(err => {
      if (res.destroyed) return;
      if (upstream && !upstream.destroyed) upstream.destroy();
      sendText(res, proxyErrorStatus(err), `Proxy error: ${err.code || err.message}`);
    });
}

/* ---------- server ---------- */

function handleRequest(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed', { Allow: 'GET, HEAD, OPTIONS' });

  let reqUrlObj, pathname;
  try {
    reqUrlObj = new URL(req.url || '/', 'http://localhost');
    pathname = decodeURIComponent(reqUrlObj.pathname);
  } catch {
    return sendText(res, 400, 'Bad request URL');
  }

  if (pathname === '/ping') return sendText(res, 200, 'ok');
  if (pathname === '/proxy') return handleProxy(req, res, reqUrlObj);
  serveStatic(req, res, pathname).catch(err => sendText(res, 500, `Server error: ${err.code || err.message}`));
}

function createServer() {
  const server = http.createServer((req, res) => {
    try {
      handleRequest(req, res);
    } catch (err) {
      console.error('Request handler failed:', err);
      sendText(res, 500, 'Server error');
    }
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  return server;
}

function listLanUrls(port) {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) urls.push(`http://${iface.address}:${port}`);
    }
  }
  return urls;
}

if (require.main === module) {
  // A stray rejected socket or an upstream reset must never take the TV dev server down.
  process.on('uncaughtException', err => console.error('Uncaught exception (server kept alive):', err));
  process.on('unhandledRejection', err => console.error('Unhandled rejection (server kept alive):', err));

  const server = createServer();
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Set PORT=<free port> (PORT=0 picks one).` : `Server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    const port = server.address().port;
    console.log(`Streamline Smart TV Server & Proxy listening on:`);
    console.log(`  Local:   http://localhost:${port}`);
    for (const u of listLanUrls(port)) console.log(`  LAN TV:  ${u}`);
  });
}

module.exports = { createServer, resolveStaticPath, rewriteHlsManifest, isHlsPlaylist };
