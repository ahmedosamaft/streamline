const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const PORT = Number(process.env.PORT) || 8787;
const DEFAULT_UA = 'IPTVSmartersPlayer';
const ROOT = __dirname;
const relaxedTlsHosts = new Set();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

function decodeCompressed(buf, encoding) {
  if (!buf || !buf.length) return buf;
  const enc = String(encoding || '').toLowerCase().trim();
  let out = buf;
  try {
    if (enc.includes('gzip') || enc.includes('x-gzip')) out = zlib.gunzipSync(out);
    else if (enc.includes('br')) out = zlib.brotliDecompressSync(out);
    else if (enc.includes('deflate')) {
      try { out = zlib.inflateSync(out); } catch { out = zlib.inflateRawSync(out); }
    }
  } catch {}
  if (out.length > 2 && out[0] === 0x1f && out[1] === 0x8b) {
    try { out = zlib.gunzipSync(out); } catch {}
  }
  return out;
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

function handleProxy(req, res, reqUrlObj, redirectsLeft = 5, targetOverride = '', allowInsecureTls = false) {
  const rawTarget = targetOverride || reqUrlObj.searchParams.get('url') || '';
  const ua = reqUrlObj.searchParams.get('ua') || DEFAULT_UA;
  if (!rawTarget) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Missing url parameter');
    return;
  }
  let parsed;
  try {
    parsed = new URL(rawTarget);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid target URL');
    return;
  }

  const isHttps = parsed.protocol === 'https:';
  const lib = isHttps ? https : http;
  const headers = {
    'User-Agent': ua,
    'Accept': '*/*',
    'Accept-Encoding': 'gzip, deflate',
    'Connection': 'keep-alive'
  };
  if (req.headers.range) headers['Range'] = req.headers.range;

  const upstream = lib.request(parsed, {
    method: 'GET',
    headers,
    rejectUnauthorized: !(allowInsecureTls || relaxedTlsHosts.has(parsed.hostname))
  }, (upRes) => {
    const status = upRes.statusCode || 502;
    const loc = upRes.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && loc && redirectsLeft > 0) {
      upRes.resume();
      const nextTarget = new URL(loc, parsed).toString();
      return handleProxy(req, res, reqUrlObj, redirectsLeft - 1, nextTarget, allowInsecureTls);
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
      upRes.pipe(res);
      req.on('close', () => upstream.destroy());
      return;
    }

    const chunks = [];
    let total = 0;
    const maxBytes = 80 * 1024 * 1024;
    upRes.on('data', (c) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
      else upstream.destroy(new Error('Response exceeded 80 MB limit'));
    });
    upRes.on('end', () => {
      let decoded = decodeCompressed(Buffer.concat(chunks), upRes.headers['content-encoding']);
      if (isHlsManifest && status >= 200 && status < 300) {
        const text = decoded.toString('utf8');
        if (text.trim().startsWith('#EXTM3U')) {
          decoded = Buffer.from(rewriteHlsManifest(text, parsed.href, ua), 'utf8');
        }
      }
      res.writeHead(status, {
        'Content-Type': upRes.headers['content-type'] || 'text/plain; charset=utf-8',
        'Content-Length': decoded.length
      });
      res.end(decoded);
    });
  });

  upstream.setTimeout(25000, () => upstream.destroy(new Error('Upstream request timed out')));
  upstream.on('error', (err) => {
    const tlsCodes = new Set([
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID'
    ]);
    if (isHttps && !allowInsecureTls && tlsCodes.has(err.code)) {
      relaxedTlsHosts.add(parsed.hostname);
      return handleProxy(req, res, reqUrlObj, redirectsLeft, parsed.href, true);
    }
    if (!res.headersSent) {
      setCors(res);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Proxy error: ${err.code || err.message}`);
    }
  });
  upstream.end();
}

const server = http.createServer((req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const reqUrlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(reqUrlObj.pathname);

  if (pathname === '/ping') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  if (pathname === '/proxy') {
    handleProxy(req, res, reqUrlObj);
    return;
  }

  let relPath = pathname === '/' ? '/index.html' : pathname;
  if (relPath === '/vendor/hls.min.js') relPath = '/node_modules/hls.js/dist/hls.min.js';
  if (relPath === '/vendor/mpegts.js') relPath = '/node_modules/mpegts.js/dist/mpegts.js';

  const safePath = path.normalize(path.join(ROOT, relPath));
  if (!safePath.startsWith(ROOT) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(safePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(safePath).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  const nets = os.networkInterfaces();
  const lanUrls = [];
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        lanUrls.push(`http://${iface.address}:${PORT}`);
      }
    }
  }
  console.log(`Streamline Smart TV Server & Proxy listening on:`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const u of lanUrls) console.log(`  LAN TV:  ${u}`);
});
