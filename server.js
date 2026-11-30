/* Streamline LAN server: the web app's static files plus a User-Agent/CORS proxy for IPTV providers.
 *
 *   node server.js                      http://localhost:8787, also reachable from the LAN (--host=127.0.0.1 keeps it local)
 *   node server.js --allow-cross-site   the same, and the webOS/Android app's "TV Companion Proxy" setting can use it
 *
 * Every setting is a command-line flag or an environment variable. A flag wins over its variable, and --flag=false turns an
 * option off. The flags read the same in cmd, PowerShell and a Unix shell, so nobody needs $env: syntax (node server.js --help).
 *   --port=N             PORT                    port to listen on (default 8787, 0 = any free port)
 *   --host=ADDRESS       HOST                    address to bind (default 0.0.0.0)
 *   --allow-loopback     PROXY_ALLOW_LOOPBACK=1  (below)
 *   --allow-cross-site   PROXY_ALLOW_CROSS_SITE=1
 *   --allowed-hosts=a,b  PROXY_ALLOWED_HOSTS=a,b
 *                        PROXY_TIMEOUT_MS        upstream timeout (default 25000)
 *                        PROXY_MAX_BYTES         cap for buffered upstream bodies (default 80 MB)
 * The security settings that are in force are printed at start-up, one line each.
 *
 * Static files: only what the web app loads (index.html, the icons, js/, styles/ and the two playback libraries); never the
 * Android project, build output, server and tooling scripts, package files, node_modules in general or dotfiles.
 *
 * /proxy relays requests for anyone who can reach this port, so by default it refuses
 *   - targets on this machine: loopback (127/8, ::1), link-local (169.254/16, which is where cloud metadata lives, fe80::/10),
 *     unspecified, multicast and reserved addresses, and this server's own port. The address a name resolves to is checked when
 *     the connection is made (no DNS-rebinding window) and again on every redirect. LAN targets (10/8, 172.16/12, 192.168/16...)
 *     stay allowed: plenty of people run their IPTV server at home.
 *   - browsers on other sites: a request with Sec-Fetch-Site: cross-site, or with an Origin that is not this server's host,
 *     answers 403, and no CORS headers are sent (same-origin pages need none, and curl-like clients send neither header).
 *   - Host headers that are not this machine (an IP address, localhost, a single-label or .local/.lan/.home/.internal name):
 *     that is what a DNS-rebinding page looks like.
 *   --allow-loopback         allow targets on 127.0.0.0/8 and ::1 (tests with a mock provider on this machine, or an IPTV
 *                            service running on this PC). Link-local and this server's own port stay refused.
 *   --allow-cross-site       accept cross-site callers and send Access-Control-Allow-Origin: * again. The app's "TV Companion
 *                            Proxy" setting needs it: a webOS TV or Android app calls this server from file:// or https://localhost.
 *   --allowed-hosts=a,b      more Host names accepted on /proxy (a DNS name of this machine that is not .local/.lan...). */
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream');

const DEFAULT_UA = 'IPTVSmartersPlayer';
const ROOT = __dirname;
const UPSTREAM_TIMEOUT_MS = Number(process.env.PROXY_TIMEOUT_MS) || 25000;
const MAX_BUFFERED_BYTES = Number(process.env.PROXY_MAX_BYTES) || 80 * 1024 * 1024;
const MAX_DECODED_BYTES = MAX_BUFFERED_BYTES * 4;
const MAX_REDIRECTS = 5;
const relaxedTlsHosts = new Set();

/* ---------- settings: environment variables, then command-line flags ---------- */

const truthy = value => /^(1|true|yes|on)$/i.test(String(value == null ? '' : value).trim());
const falsy = value => /^(0|false|no|off)$/i.test(String(value == null ? '' : value).trim());
const hostList = value => String(value || '').split(/[,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);

// flag -> the settings key, the variable it stands for and what it takes
const OPTIONS = {
  '--port': { key: 'port', env: 'PORT', takes: 'port' },
  '--host': { key: 'host', env: 'HOST', takes: 'text' },
  '--allow-loopback': { key: 'allowLoopback', env: 'PROXY_ALLOW_LOOPBACK', takes: 'switch' },
  '--allow-cross-site': { key: 'allowCrossSite', env: 'PROXY_ALLOW_CROSS_SITE', takes: 'switch' },
  '--allowed-hosts': { key: 'allowedHosts', env: 'PROXY_ALLOWED_HOSTS', takes: 'list' }
};

const USAGE = `Usage: node server.js [options]

  --port=N              port to listen on (PORT; default 8787, 0 = any free port)
  --host=ADDRESS        address to bind (HOST; default 0.0.0.0, 127.0.0.1 keeps the server on this machine)
  --allow-loopback      let /proxy reach services on this machine (PROXY_ALLOW_LOOPBACK=1)
  --allow-cross-site    accept cross-site callers and send CORS headers, which the TV Companion Proxy needs (PROXY_ALLOW_CROSS_SITE=1)
  --allowed-hosts=a,b   more Host names accepted on /proxy (PROXY_ALLOWED_HOSTS=a,b)
  --help                this text

A flag wins over its environment variable. --allow-loopback=false and --allow-cross-site=false switch an option off.`;

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

function suggestOption(name) {
  const known = [...Object.keys(OPTIONS), '--help'];
  const near = known.map(option => [editDistance(option, name.toLowerCase()), option]).filter(([distance]) => distance <= 3).sort((a, b) => a[0] - b[0])[0];
  return near ? ` (did you mean ${near[1]}?)` : '';
}

/**
 * The settings from the environment, then from the command line: a flag wins over its variable. `from` remembers what set a value
 * (for the start-up lines), `errors` holds what is wrong with the command line, `help` is set by --help. Pure: it reads no globals.
 */
function readSettings(env = {}, argv = []) {
  const envPort = env.PORT;
  const settings = {
    port: envPort === undefined || envPort === '' || Number.isNaN(Number(envPort)) ? 8787 : Number(envPort), // PORT=0 asks the OS for a free port
    host: env.HOST || '0.0.0.0',
    allowLoopback: truthy(env.PROXY_ALLOW_LOOPBACK),
    allowCrossSite: truthy(env.PROXY_ALLOW_CROSS_SITE),
    allowedHosts: new Set(hostList(env.PROXY_ALLOWED_HOSTS)),
    from: {},
    errors: [],
    help: false
  };
  for (const spec of Object.values(OPTIONS)) {
    const given = env[spec.env] !== undefined && env[spec.env] !== '';
    if (given && (spec.takes === 'switch' || (spec.takes === 'list' && settings.allowedHosts.size))) settings.from[spec.key] = spec.env;
  }
  const isValue = arg => !/^-/.test(String(arg));
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg === '--help' || arg === '-h' || arg === '-?') { settings.help = true; continue; }
    const m = /^(--[^=]+)(?:=([\s\S]*))?$/.exec(arg);
    const name = m && m[1].toLowerCase();
    const spec = name && OPTIONS[name];
    if (!spec) { settings.errors.push(m ? `Unknown option ${m[1]}${suggestOption(m[1])}` : `Unexpected argument "${arg}": options start with --`); continue; }
    let value = m[2];
    if (spec.takes === 'switch') {
      if (value === undefined || truthy(value)) settings[spec.key] = true;
      else if (falsy(value)) settings[spec.key] = false;
      else { settings.errors.push(`${name}=${value}: use true or false`); continue; }
      settings.from[spec.key] = value === undefined ? name : `${name}=${value}`;
    } else if (spec.takes === 'list') {
      // PowerShell passes "--allowed-hosts a,b" as three arguments: the names that follow a list flag belong to it
      const names = value === undefined ? [] : [value];
      while (i + 1 < argv.length && isValue(argv[i + 1])) names.push(String(argv[++i]));
      if (!names.length) { settings.errors.push(`${name} needs a list of names, for example ${name}=nas.example.com,pc.example.com`); continue; }
      settings.allowedHosts = new Set(hostList(names.join(',')));
      if (settings.allowedHosts.size) settings.from.allowedHosts = name; else delete settings.from.allowedHosts;
    } else {
      if (value === undefined && i + 1 < argv.length && isValue(argv[i + 1])) value = String(argv[++i]); // "--port 8799"
      if (spec.takes === 'port') {
        if (value === undefined || !/^\d+$/.test(value.trim()) || Number(value) > 65535) { settings.errors.push(`${name} needs a port number from 0 to 65535 (0 picks a free one)`); continue; }
        settings.port = Number(value);
      } else {
        if (!value) { settings.errors.push(`${name} needs an address, for example ${name}=127.0.0.1`); continue; }
        settings.host = value;
      }
    }
  }
  return settings;
}

/** What is in force, one line per security setting: printed at start-up so nobody has to guess which mode the server is in. */
function securityLines(s) {
  const loopback = s.allowLoopback
    ? `ALLOWED (${s.from.allowLoopback}): /proxy can reach services running on this machine`
    : `refused (${s.from.allowLoopback || 'default'}): --allow-loopback or PROXY_ALLOW_LOOPBACK=1 allows them`;
  const crossSite = s.allowCrossSite
    ? `ALLOWED (${s.from.allowCrossSite}): any web page open in a browser on this network can use /proxy`
    : `refused (${s.from.allowCrossSite || 'default'}): the TV Companion Proxy needs --allow-cross-site or PROXY_ALLOW_CROSS_SITE=1`;
  const hosts = s.allowedHosts.size
    ? `${[...s.allowedHosts].join(', ')} (${s.from.allowedHosts})`
    : 'none (default): --allowed-hosts=a,b or PROXY_ALLOWED_HOSTS adds some';
  return [`Loopback targets:   ${loopback}`, `Cross-site callers: ${crossSite}`, `Extra Host names:   ${hosts}`];
}

// The environment at load time; the command line is layered on top when this file is run (not when a test requires it).
const settings = readSettings(process.env);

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

// What the LAN browser build serves, as an allow-list compared on lower-cased names (Windows and macOS file systems ignore case,
// so a block-list keyed on "server.js" also let "Server.js" through). The right-hand sides are the real file names.
const ROOT_FILES = new Map([['index.html', 'index.html'], ['icon.ico', 'icon.ico'], ['icon.png', 'icon.png'], ['largeicon.png', 'largeIcon.png']]);
const SERVED_LIBS = new Set(['node_modules/hls.js/dist/hls.min.js', 'node_modules/mpegts.js/dist/mpegts.js']);
const ALIASES = new Map([
  ['favicon.ico', 'icon.ico'],
  ['vendor/hls.min.js', 'node_modules/hls.js/dist/hls.min.js'],
  ['vendor/mpegts.js', 'node_modules/mpegts.js/dist/mpegts.js']
]);
const ASSET_DIRS = new Map([
  ['js', new Set(['.js', '.map'])],
  ['styles', new Set(['.css', '.map', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.woff2'])]
]);
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/; // no dot-files, spaces, colons (NTFS streams, drive letters), "~1" short names, % or non-ASCII
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

// CORS headers only when cross-site callers are explicitly allowed: same-origin pages need none.
function setCors(res) {
  if (!settings.allowCrossSite) return;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges'); // players read these from a cross-origin answer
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

/** Maps a decoded URL path to a file inside ROOT, or null when it must not be served (anything that is not on the allow-list above). */
function resolveStaticPath(pathname) {
  if (typeof pathname !== 'string' || pathname.charAt(0) !== '/') return null;
  if (pathname.length > 1 && pathname.endsWith('/')) return null; // a directory
  const parts = pathname === '/' ? ['index.html'] : pathname.slice(1).split('/');
  if (parts.length > 6) return null;
  for (const part of parts) {
    // trailing dots are dropped by Windows ("server.js." opens server.js); device names open devices even with an extension
    if (!SAFE_SEGMENT.test(part) || part.endsWith('.') || WINDOWS_DEVICE.test(part)) return null;
  }
  const lower = parts.map(part => part.toLowerCase());
  const key = ALIASES.get(lower.join('/')) || lower.join('/');
  const keyParts = key.split('/');
  if (keyParts.length === 1 && ROOT_FILES.has(key)) return path.join(ROOT, ROOT_FILES.get(key));
  if (SERVED_LIBS.has(key)) return path.join(ROOT, ...keyParts);
  const extensions = ASSET_DIRS.get(keyParts[0]);
  if (extensions && keyParts.length >= 2 && key === lower.join('/') && extensions.has(path.extname(lower[lower.length - 1]))) {
    return path.join(ROOT, keyParts[0], ...parts.slice(1)); // the directory name comes from the list, the rest as requested (safe characters only)
  }
  return null;
}

function cacheControlFor(file, ext) {
  if (file.startsWith(path.join(ROOT, 'node_modules') + path.sep)) return 'public, max-age=86400';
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
    'Cache-Control': cacheControlFor(file, ext),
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

/* ---------- what the proxy may reach, and who may use it ---------- */

// Never reachable through the proxy: unspecified and "this network" (0.0.0.0/8, ::), link-local (169.254/16 holds the cloud
// metadata service, fe80::/10), multicast, reserved and broadcast, and the metadata addresses outside of 169.254/16.
const ALWAYS_REFUSED = new net.BlockList();
ALWAYS_REFUSED.addSubnet('0.0.0.0', 8, 'ipv4');
ALWAYS_REFUSED.addSubnet('169.254.0.0', 16, 'ipv4');
ALWAYS_REFUSED.addSubnet('224.0.0.0', 4, 'ipv4');
ALWAYS_REFUSED.addSubnet('240.0.0.0', 4, 'ipv4');
ALWAYS_REFUSED.addAddress('100.100.100.200', 'ipv4'); // Alibaba Cloud metadata
ALWAYS_REFUSED.addAddress('168.63.129.16', 'ipv4'); // Azure host endpoint
ALWAYS_REFUSED.addAddress('::', 'ipv6');
ALWAYS_REFUSED.addSubnet('fe80::', 10, 'ipv6');
ALWAYS_REFUSED.addSubnet('ff00::', 8, 'ipv6');
ALWAYS_REFUSED.addSubnet('fd00:ec2::', 32, 'ipv6'); // AWS metadata over IPv6
// Refused unless --allow-loopback (PROXY_ALLOW_LOOPBACK=1).
const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

/** 16 bytes of an IPv6 address (zone, brackets and a dotted IPv4 tail accepted), or null when the text is not one. */
function ipv6Bytes(text) {
  let s = String(text).trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (dotted) {
    const o = dotted.slice(1, 5).map(Number);
    if (o.some(n => n > 255)) return null;
    s = `${s.slice(0, dotted.index)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = part => (part ? part.split(':') : []);
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  if (halves.length === 1 ? head.length !== 8 : head.length + tail.length > 7) return null;
  const all = halves.length === 1 ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(all[i])) return null;
    const value = parseInt(all[i], 16);
    bytes[i * 2] = value >> 8;
    bytes[i * 2 + 1] = value & 255;
  }
  return bytes;
}

/** The IPv4 address an IPv6 address carries (mapped ::ffff:a.b.c.d, compatible ::a.b.c.d, NAT64 64:ff9b::/96, 6to4 2002::/16), else null. */
function embeddedIPv4(bytes) {
  const zero = (from, to) => bytes.subarray(from, to).every(b => b === 0);
  const v4 = at => `${bytes[at]}.${bytes[at + 1]}.${bytes[at + 2]}.${bytes[at + 3]}`;
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return v4(12);
  if (zero(0, 12) && !zero(12, 16) && !(zero(12, 15) && bytes[15] === 1)) return v4(12); // ::1 is the IPv6 loopback, not 0.0.0.1
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12)) return v4(12);
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return v4(2);
  return null;
}

/** This machine's own addresses: where a "LAN" target is really this server. */
function ownAddresses() {
  const own = new Set(['127.0.0.1', '::1']);
  for (const list of Object.values(os.networkInterfaces())) for (const iface of list || []) own.add(String(iface.address).toLowerCase());
  return own;
}

/**
 * Why the proxy must not connect to this address, or null when it may. Private LAN addresses (10/8, 172.16/12, 192.168/16, fc00::/7,
 * 100.64/10) are fine. `port` is the target port and `selfPort` the port this server listens on: a proxy that fetches itself is a loop.
 */
function targetBlockReason(address, { port = 0, selfPort = 0, own = null, allowLoopback = settings.allowLoopback } = {}) {
  const text = String(address == null ? '' : address).trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const family = net.isIP(text);
  if (!family) return 'not an IP address';
  const candidates = [text];
  if (family === 6) {
    const bytes = ipv6Bytes(text);
    if (!bytes) return 'not an IP address';
    const carried = embeddedIPv4(bytes);
    if (carried) candidates.push(carried);
  }
  const kindOf = ip => (net.isIP(ip) === 4 ? 'ipv4' : 'ipv6');
  if (candidates.some(ip => ALWAYS_REFUSED.check(ip, kindOf(ip)))) return 'a link-local, unspecified, multicast or cloud-metadata address';
  const loopback = candidates.some(ip => LOOPBACK.check(ip, kindOf(ip)));
  const mine = loopback || (own || ownAddresses()).has(text) || candidates.some(ip => (own || ownAddresses()).has(ip));
  if (port && port === selfPort && mine) return 'this server itself';
  if (loopback && !allowLoopback) return 'a loopback address (--allow-loopback or PROXY_ALLOW_LOOPBACK=1 allows it)';
  return null;
}

/**
 * A dns.lookup that refuses names resolving to a refused address. The connection uses the very address that was checked, so a
 * name that flips between a public and an internal address (DNS rebinding) cannot slip between the check and the connect.
 */
function guardedLookup(context, resolve = dns.lookup) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (typeof options === 'number') options = { family: options };
    resolve(hostname, options || {}, (err, address, family) => {
      if (err) return callback(err);
      const all = Array.isArray(address) ? address.map(entry => entry.address) : [address];
      for (const candidate of all) {
        const reason = targetBlockReason(candidate, context);
        if (reason) return callback(Object.assign(new Error(`${hostname} resolves to ${candidate}, ${reason}`), { code: 'E_BLOCKED_TARGET' }));
      }
      callback(null, address, family);
    });
  };
}

/** Why a browser request must not be served (cross-site use could read what the proxy reaches), or null. */
function crossSiteReason(req) {
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return 'the request comes from another site';
  const origin = req.headers.origin;
  if (origin === undefined) return null;
  let host = '';
  try { host = new URL(String(origin)).host.toLowerCase(); } catch { /* "null" or junk */ }
  return host && host === String(req.headers.host || '').toLowerCase() ? null : `the request comes from another origin (${String(origin).slice(0, 60)})`;
}

// Names that only exist on a LAN: a page on the public internet cannot own them.
const LOCAL_NAME_SUFFIXES = ['.localhost', '.local', '.lan', '.home', '.home.arpa', '.internal', '.localdomain'];
/** True for the Host values a LAN user types: an IP address, localhost, this machine's name, a single-label or local-looking name, or a configured one. */
function hostAllowed(hostHeader) {
  if (hostHeader === undefined) return true; // HTTP/1.0 clients without a Host header are not browsers
  let name;
  try { name = new URL(`http://${hostHeader}`).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return false; }
  if (!name) return false;
  if (net.isIP(name) || name === 'localhost' || !name.includes('.')) return true;
  if (LOCAL_NAME_SUFFIXES.some(suffix => name.endsWith(suffix))) return true;
  return name === os.hostname().toLowerCase() || settings.allowedHosts.has(name);
}

function proxyErrorStatus(err) {
  const code = err && err.code;
  if (code === 'E_BLOCKED_TARGET') return 403;
  if (code === 'E_TIMEOUT' || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 504;
  if (code === 'E_TOO_LARGE') return 413;
  return 502;
}

// Proxied bodies are not documents of this site: never let a browser render or sniff them as one.
const PROXIED_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' };

function handleProxy(req, res, reqUrlObj) {
  if (!settings.allowCrossSite) {
    const reason = crossSiteReason(req);
    if (reason) return sendText(res, 403, `Proxy refused: ${reason}. Pages served by this server need no cross-site access; the TV Companion Proxy app needs the server started with --allow-cross-site (or PROXY_ALLOW_CROSS_SITE=1).`);
  }
  if (!hostAllowed(req.headers.host)) return sendText(res, 403, 'Proxy refused: this Host name is not one of this machine (DNS rebinding?). --allowed-hosts=<name> (or PROXY_ALLOWED_HOSTS) allows it.');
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
  // Every hop, redirects included, is checked: an address typed into the URL here, a name when the connection is made (guardedLookup).
  const policy = { port: Number(parsed.port) || (isHttps ? 443 : 80), selfPort: req.socket.localPort, own: ownAddresses() };
  const literal = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(literal)) {
    const reason = targetBlockReason(literal, policy);
    if (reason) return sendText(res, 403, `Proxy refused: ${parsed.hostname} is ${reason}`);
  }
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
      lookup: guardedLookup(policy),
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
    const outHeaders = { ...PROXIED_HEADERS, 'Content-Type': upRes.headers['content-type'] || 'application/octet-stream' };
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
        ...PROXIED_HEADERS,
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
    // Only origin-form targets ("/path?query"): "//host/path" and "http://host/path" would be re-read by the URL parser as another
    // host. Encoded slashes and backslashes (%2f, %5c, \) have no business in the paths this server answers either: a request that
    // spells one is trying to mean something else to the next layer than to this one.
    const target = req.url || '/';
    const rawPath = target.split(/[?#]/)[0];
    if (!rawPath.startsWith('/') || rawPath.startsWith('//') || /%2f|%5c|\\|[\u0000-\u001f\u007f]/i.test(rawPath)) return sendText(res, 400, 'Bad request URL');
    reqUrlObj = new URL(target, 'http://localhost');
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
  const cli = readSettings(process.env, process.argv.slice(2));
  if (cli.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (cli.errors.length) {
    for (const error of cli.errors) console.error(error);
    console.error('Run "node server.js --help" for the options.');
    process.exit(2);
  }
  Object.assign(settings, cli);

  // A stray rejected socket or an upstream reset must never take the TV dev server down.
  process.on('uncaughtException', err => console.error('Uncaught exception (server kept alive):', err));
  process.on('unhandledRejection', err => console.error('Unhandled rejection (server kept alive):', err));

  const server = createServer();
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${settings.port} is already in use. Use --port=<free port> or PORT=<free port> (0 picks one).` : `Server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(settings.port, settings.host, () => {
    const port = server.address().port;
    console.log(`Streamline Smart TV Server & Proxy listening on:`);
    console.log(`  Local:   http://localhost:${port}`);
    for (const u of listLanUrls(port)) console.log(`  LAN TV:  ${u}`);
    console.log('  Security (node server.js --help):');
    for (const line of securityLines(settings)) console.log(`    ${line}`);
  });
}

module.exports = { createServer, resolveStaticPath, rewriteHlsManifest, isHlsPlaylist, targetBlockReason, guardedLookup, crossSiteReason, hostAllowed, ipv6Bytes, embeddedIPv4, readSettings, securityLines };
