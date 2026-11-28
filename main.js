const { app, BrowserWindow, Menu, session, ipcMain, shell, safeStorage } = require('electron');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');

const DEFAULT_UA = 'IPTVSmartersPlayer';
let currentUA = DEFAULT_UA;

const MAX_LOG_ENTRIES = 600;
const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024;
const logEntries = [];
const secrets = new Set();
const relaxedTlsHosts = new Set();
const pendingRequests = new Map();
let logFilePath = '';

if (process.platform === 'win32') app.setAppUserModelId('com.streamline.iptv');
if (!app.requestSingleInstanceLock()) app.quit();

function redact(input) {
  if (input == null) return '';
  let s = typeof input === 'string' ? input : JSON.stringify(input);
  for (const sec of secrets) {
    if (sec && sec.length >= 2) s = s.split(sec).join('***');
  }
  s = s.replace(/([?&](?:password|pass|pwd)=)[^&#\s"']*/gi, '$1***');
  s = s.replace(/(\/(?:live|movie|series)\/[^/\s"']+\/)[^/\s"']+(\/)/gi, '$1***$2');
  s = s.replace(/(https?:\/\/[^/\s"']+\/(?!(?:hls|live|movie|series|play|stream)\/)[^/\s"']+\/)([^/\s"']+)(\/\d+(?:\.[a-z0-9]+)?(?:[?#\s"']|$))/gi, '$1***$3');
  return s;
}

function initLogFile() {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    logFilePath = path.join(dir, 'streamline.log');
    if (fs.existsSync(logFilePath) && fs.statSync(logFilePath).size > MAX_LOG_FILE_BYTES) {
      fs.writeFileSync(logFilePath, '');
    }
  } catch (err) {
    console.error('Failed to initialize log file:', err);
  }
}

function getCatalogPath() {
  return path.join(app.getPath('userData'), 'catalog-cache.json');
}

async function encryptSecret(plain) {
  if (!plain) return { enc: '', mode: 'none' };
  try {
    if (typeof safeStorage.isAsyncEncryptionAvailable === 'function') {
      if (await safeStorage.isAsyncEncryptionAvailable()) {
        const buf = await safeStorage.encryptStringAsync(String(plain));
        return { enc: buf.toString('base64'), mode: 'dpapi' };
      }
    } else if (safeStorage.isEncryptionAvailable()) {
      return { enc: safeStorage.encryptString(String(plain)).toString('base64'), mode: 'dpapi' };
    }
  } catch {}
  return { enc: Buffer.from(String(plain), 'utf8').toString('base64'), mode: 'b64' };
}

async function decryptSecret(enc, mode) {
  if (!enc) return '';
  try {
    if (mode === 'dpapi') {
      if (typeof safeStorage.isAsyncEncryptionAvailable === 'function') {
        if (await safeStorage.isAsyncEncryptionAvailable()) {
          const dec = await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'));
          return typeof dec === 'string' ? dec : (dec?.result || '');
        }
      } else if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(enc, 'base64'));
      }
    }
    if (mode === 'b64') {
      return Buffer.from(enc, 'base64').toString('utf8');
    }
  } catch {}
  return '';
}

function registerSecretValue(secret) {
  if (secret && typeof secret === 'string' && secret.trim().length >= 2) {
    secrets.add(secret);
    secrets.add(secret.trim());
    secrets.add(encodeURIComponent(secret));
    secrets.add(encodeURIComponent(secret.trim()));
  }
}

function addLog(level, source, message, details) {
  const entry = {
    ts: new Date().toISOString(),
    level: String(level || 'INFO').toUpperCase(),
    source: source || 'main',
    message: redact(message),
    details: details ? redact(details) : ''
  };
  logEntries.push(entry);
  if (logEntries.length > MAX_LOG_ENTRIES) logEntries.shift();

  const line = `[${entry.ts}] [${entry.level}] [${entry.source}] ${entry.message}${entry.details ? ' | ' + entry.details : ''}`;
  if (entry.level === 'ERROR') console.error(line);
  else console.log(line);

  if (logFilePath) {
    fs.appendFile(logFilePath, line + '\n', () => {});
  }
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('log:entry', entry);
  }
}

function sanitizeHeaders(rawHeaders, ua) {
  const isBrowserUA = /^Mozilla\/5\.0\b/i.test(ua);
  const clean = {};
  for (const [k, v] of Object.entries(rawHeaders || {})) {
    const lk = k.toLowerCase();
    if (lk === 'user-agent' || lk === 'origin' || lk === 'referer') continue;
    if (!isBrowserUA && (lk.startsWith('sec-fetch-') || lk.startsWith('sec-ch-ua'))) continue;
    clean[k] = v;
  }
  clean['User-Agent'] = ua;
  return clean;
}

function decodeBody(buf, encoding) {
  if (!buf || !buf.length) return buf;
  const enc = String(encoding || '').toLowerCase().trim();
  let out = buf;
  try {
    if (enc.includes('gzip') || enc.includes('x-gzip')) out = zlib.gunzipSync(out);
    else if (enc.includes('br')) out = zlib.brotliDecompressSync(out);
    else if (enc.includes('deflate')) {
      try { out = zlib.inflateSync(out); } catch { out = zlib.inflateRawSync(out); }
    }
  } catch {
    // Some IPTV PHP panels send invalid Content-Encoding headers on plain-text error pages
  }
  if (out.length > 2 && out[0] === 0x1f && out[1] === 0x8b) {
    try { out = zlib.gunzipSync(out); } catch {}
  }
  return out;
}

function mapCharset(hint) {
  const h = String(hint || '').toLowerCase().trim();
  if (!h) return 'windows-1252';
  if (h.includes('1256') || h === 'ara' || h === 'per' || h === 'fas' || h === 'urd' || h === 'kur') return 'windows-1256';
  if (h.includes('1254') || h === 'tur' || h === 'aze') return 'windows-1254';
  if (h.includes('1251') || ['rus', 'ukr', 'bul', 'srp', 'mac', 'bel', 'kaz'].includes(h)) return 'windows-1251';
  if (h.includes('1250') || ['pol', 'cze', 'ces', 'slo', 'slk', 'hun', 'ron', 'rum', 'hrv', 'slv', 'bos', 'alb'].includes(h)) return 'windows-1250';
  if (h.includes('1253') || h === 'ell' || h === 'gre') return 'windows-1253';
  if (h.includes('1255') || h === 'heb') return 'windows-1255';
  if (h.includes('1258') || h === 'vie') return 'windows-1258';
  if (h.includes('874') || h === 'tha') return 'windows-874';
  if (h.includes('gb') || h === 'chi' || h === 'zho') return 'gb18030';
  if (h.includes('big5') || h === 'zht') return 'big5';
  if (h.includes('949') || h.includes('euc-kr') || h === 'kor') return 'euc-kr';
  if (h.includes('shift') || h.includes('932') || h === 'jpn') return 'shift_jis';
  if (h.startsWith('iso-8859-')) return h;
  return 'windows-1252';
}

function decodeTextBuffer(buf, charsetHint) {
  if (!buf || !buf.length) return '';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  if (!charsetHint) return buf.toString('utf8');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder(mapCharset(charsetHint)).decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function nodeHttpRequest({ url, ua = currentUA, charsetHint = '', timeoutMs = 25000, maxRedirects = 5, allowInsecureTls = false }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${redact(url)}`));
    }
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const isBrowserUA = /^Mozilla\/5\.0\b/i.test(ua);
    const headers = {
      'User-Agent': ua,
      'Accept': '*/*',
      'Accept-Encoding': 'gzip, deflate',
      'Connection': 'keep-alive'
    };
    if (isBrowserUA) headers['Accept-Language'] = 'en-US,en;q=0.9';

    const start = Date.now();
    const req = lib.request(parsed, {
      method: 'GET',
      headers,
      rejectUnauthorized: !(allowInsecureTls || relaxedTlsHosts.has(parsed.hostname))
    }, (res) => {
      const status = res.statusCode || 0;
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && loc && maxRedirects > 0) {
        res.resume();
        const nextUrl = new URL(loc, parsed).toString();
        addLog('HTTP', 'net', `Redirect ${status} ${parsed.href} -> ${nextUrl}`, `UA="${ua}"`);
        return resolve(nodeHttpRequest({ url: nextUrl, ua, charsetHint, timeoutMs, maxRedirects: maxRedirects - 1, allowInsecureTls }));
      }

      const chunks = [];
      let total = 0;
      const maxBytes = 80 * 1024 * 1024;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total <= maxBytes) chunks.push(chunk);
        else req.destroy(new Error('Response exceeded 80 MB limit'));
      });
      res.on('end', () => {
        const elapsed = Date.now() - start;
        const rawBuf = Buffer.concat(chunks);
        const decoded = decodeBody(rawBuf, res.headers['content-encoding']);
        const text = decodeTextBuffer(decoded, charsetHint);
        const hdrSummary = ['server', 'cf-ray', 'cf-mitigated', 'content-type', 'www-authenticate', 'x-powered-by']
          .filter((h) => res.headers[h])
          .map((h) => `${h}=${res.headers[h]}`)
          .join(', ');
        const bodyPreview = status >= 400 ? text.replace(/\s+/g, ' ').trim().slice(0, 240) : `${rawBuf.length}B`;
        addLog(
          status >= 400 ? 'ERROR' : 'HTTP',
          'net',
          `GET ${parsed.href} -> ${status} ${res.statusMessage || ''} (${elapsed}ms)`,
          `UA="${ua}"${hdrSummary ? ' | ' + hdrSummary : ''}${bodyPreview ? ' | body: ' + bodyPreview : ''}`
        );
        resolve({
          ok: status >= 200 && status < 300,
          status,
          statusText: res.statusMessage || '',
          headers: res.headers,
          finalUrl: parsed.href,
          text,
          ua
        });
      });
    });

    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`)));
    req.on('error', (err) => {
      const tlsCodes = new Set([
        'DEPTH_ZERO_SELF_SIGNED_CERT',
        'SELF_SIGNED_CERT_IN_CHAIN',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        'CERT_HAS_EXPIRED',
        'ERR_TLS_CERT_ALTNAME_INVALID'
      ]);
      if (isHttps && !allowInsecureTls && tlsCodes.has(err.code)) {
        relaxedTlsHosts.add(parsed.hostname);
        addLog('WARN', 'net', `TLS certificate issue (${err.code}) on ${parsed.hostname}; retrying with relaxed TLS check`);
        return resolve(nodeHttpRequest({ url, ua, timeoutMs, maxRedirects, allowInsecureTls: true }));
      }
      addLog('ERROR', 'net', `GET ${parsed.href} failed: ${err.code || err.message}`, `UA="${ua}"`);
      reject(err);
    });
    req.end();
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360, height: 840, minWidth: 900, minHeight: 600,
    title: 'Streamline', icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0f0f0f', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: false,                       // lets the app load playlists/streams from any server (no CORS limits)
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F11') win.setFullScreen(!win.isFullScreen());
    else if (i.key === 'F12' || ((i.control || i.meta) && i.shift && i.key.toLowerCase() === 'i')) {
      win.webContents.toggleDevTools();
    }
  });
}

app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  try {
    const host = new URL(url).hostname;
    if (relaxedTlsHosts.has(host)) {
      event.preventDefault();
      return callback(true);
    }
  } catch {}
  callback(false);
});

app.whenReady().then(() => {
  initLogFile();
  addLog('INFO', 'app', `Streamline started (Electron ${process.versions.electron}, default UA="${currentUA}")`, `logFile=${logFilePath}`);
  Menu.setApplicationMenu(null);

  ipcMain.handle('http:request', (_e, opts) => nodeHttpRequest(opts || {}));
  ipcMain.handle('net:set-ua', (_e, ua) => {
    if (ua && typeof ua === 'string') {
      if (currentUA !== ua) addLog('INFO', 'net', `Active User-Agent set to "${ua}"`);
      currentUA = ua;
    }
    return currentUA;
  });
  ipcMain.handle('log:register-secret', (_e, secret) => {
    registerSecretValue(secret);
  });
  ipcMain.handle('catalog:save', async (_e, data) => {
    try {
      const file = getCatalogPath();
      const tmp = file + '.tmp';
      const out = {
        version: 2,
        savedAt: new Date().toISOString(),
        live: Array.isArray(data?.live) ? data.live : [],
        vod: Array.isArray(data?.vod) ? data.vod : [],
        series: Array.isArray(data?.series) ? data.series : [],
        xtSession: null
      };
      if (data?.xtSession?.base && data?.xtSession?.user) {
        const { enc, mode } = await encryptSecret(data.xtSession.pass || '');
        out.xtSession = {
          base: data.xtSession.base,
          user: data.xtSession.user,
          passEnc: enc,
          encMode: mode,
          ua: data.xtSession.ua || currentUA,
          primaryExt: data.xtSession.primaryExt || 'm3u8',
          altExt: data.xtSession.altExt || ''
        };
      }
      await fs.promises.writeFile(tmp, JSON.stringify(out), 'utf8');
      await fs.promises.rename(tmp, file);
      return true;
    } catch (err) {
      addLog('WARN', 'app', `Failed to save catalog cache: ${err.message}`);
      return false;
    }
  });
  ipcMain.handle('catalog:load', async () => {
    try {
      const file = getCatalogPath();
      if (!fs.existsSync(file)) return null;
      const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (raw?.xtSession) {
        const pass = await decryptSecret(raw.xtSession.passEnc, raw.xtSession.encMode);
        registerSecretValue(pass);
        if (raw.xtSession.ua) currentUA = raw.xtSession.ua;
        raw.xtSession = {
          base: raw.xtSession.base,
          user: raw.xtSession.user,
          pass,
          ua: raw.xtSession.ua || currentUA,
          primaryExt: raw.xtSession.primaryExt || 'm3u8',
          altExt: raw.xtSession.altExt || ''
        };
      }
      return raw;
    } catch (err) {
      addLog('WARN', 'app', `Failed to load catalog cache: ${err.message}`);
      return null;
    }
  });
  ipcMain.on('log:write', (_e, p) => {
    if (p) addLog(p.level || 'INFO', 'ui', p.message || '', p.details || '');
  });
  ipcMain.handle('log:get-all', () => ({ entries: logEntries, logFilePath, currentUA }));
  ipcMain.handle('log:clear', () => {
    logEntries.length = 0;
    if (logFilePath) fs.writeFile(logFilePath, '', () => {});
    addLog('INFO', 'app', 'Logs cleared');
    return true;
  });
  ipcMain.handle('log:open-file', async () => {
    if (logFilePath && fs.existsSync(logFilePath)) {
      shell.showItemInFolder(logFilePath);
      return logFilePath;
    }
    return '';
  });
  ipcMain.handle('win:devtools', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.webContents.toggleDevTools();
  });

  // Present as an IPTV player and strip browser-only fingerprint headers (Sec-Fetch-*, sec-ch-ua*, Origin, Referer).
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (d, cb) => {
    const clean = sanitizeHeaders(d.requestHeaders, currentUA);
    if (d.resourceType !== 'image') {
      if (pendingRequests.size > 500) pendingRequests.clear();
      pendingRequests.set(d.id, { ts: Date.now(), ua: currentUA, resourceType: d.resourceType });
    }
    cb({ requestHeaders: clean });
  });

  session.defaultSession.webRequest.onBeforeRedirect({ urls: ['http://*/*', 'https://*/*'] }, (d) => {
    if (d.resourceType === 'image') return;
    addLog('HTTP', 'stream', `Redirect ${d.statusCode} ${d.url} -> ${d.redirectURL}`);
  });

  session.defaultSession.webRequest.onCompleted({ urls: ['http://*/*', 'https://*/*'] }, (d) => {
    const meta = pendingRequests.get(d.id);
    pendingRequests.delete(d.id);
    if (d.resourceType === 'image') return;
    const isSegment = /\.(ts|m4s|aac|mp4)(\?|$)/i.test(d.url) && d.statusCode < 400 && d.resourceType === 'xhr';
    if (isSegment && meta && !/\/live\/|\/(?:\d+)\.ts(\?|$)/i.test(d.url)) return;
    const elapsed = meta ? `${Date.now() - meta.ts}ms` : '';
    const resHdrs = d.responseHeaders || {};
    const serverHdr = resHdrs.server || resHdrs.Server || '';
    const cfRay = resHdrs['cf-ray'] || resHdrs['CF-Ray'] || '';
    addLog(
      d.statusCode >= 400 ? 'ERROR' : 'HTTP',
      'stream',
      `${d.method} ${d.url} -> ${d.statusCode}${elapsed ? ` (${elapsed})` : ''}`,
      [meta ? `UA="${meta.ua}"` : '', serverHdr ? `server=${serverHdr}` : '', cfRay ? `cf-ray=${cfRay}` : ''].filter(Boolean).join(' | ')
    );
  });

  session.defaultSession.webRequest.onErrorOccurred({ urls: ['http://*/*', 'https://*/*'] }, (d) => {
    pendingRequests.delete(d.id);
    if (d.resourceType === 'image' || d.error === 'net::ERR_ABORTED') return;
    addLog('ERROR', 'stream', `${d.method} ${d.url} failed: ${d.error}`);
  });

  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('second-instance', () => {
  const [w] = BrowserWindow.getAllWindows();
  if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
