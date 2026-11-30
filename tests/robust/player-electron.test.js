'use strict';
/* Electron main process (main.js / preload.js), driven through Playwright's _electron: the IPC HTTP client (gzip, caps,
 * cancel, redirects), crash recovery, and background throttling. Skips itself where Electron cannot be started. */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..', '..');
let electronPath = null;
let playwright = null;
try {
  electronPath = require(path.join(ROOT, 'node_modules', 'electron'));
  playwright = require('playwright-core');
} catch { /* reported by skip */ }
const available = Boolean(electronPath && fs.existsSync(electronPath) && playwright && playwright._electron);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { createMockServer, CREDENTIALS } = require('../mock/xtream-server');

describe('Electron main process', { skip: available ? false : 'Electron is not installed here' }, () => {
  let upstream;
  let upstreamUrl;
  const aborted = [];
  let mock;
  let mockUrl;
  let userData;
  let electronApp;
  let win;

  const request = (opts) => win.evaluate((o) => window.streamline.httpRequest(o).then((r) => ({ ok: true, status: r.status, text: r.text, len: r.text.length }), (e) => ({ ok: false, error: String(e && e.message) })), opts);
  // Playwright's page handle is dead after a crash, so recovery is observed from the main process
  const inWindow = (code) => electronApp.evaluate(({ BrowserWindow }, src) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    return wc.isCrashed() ? 'crashed' : wc.executeJavaScript(src);
  }, code).catch(() => 'unavailable');
  const waitForCards = async (limit = 80) => {
    for (let i = 0; i < limit; i++) {
      await sleep(500);
      const value = await inWindow('document.readyState === "complete" ? document.querySelectorAll("#list .ch").length : 0');
      if (typeof value === 'number' && value > 0) return value;
    }
    return 0;
  };

  before(async () => {
    upstream = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      res.on('close', () => { if (!res.writableFinished) aborted.push(url.pathname); });
      switch (url.pathname) {
        case '/json-gz':
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
          return res.end(zlib.gzipSync(Buffer.from(JSON.stringify({ name: 'wörld', items: [1, 2, 3] }))));
        case '/bomb':
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
          return res.end(zlib.gzipSync(Buffer.alloc(24 * 1024 * 1024, 0x20)));
        case '/big':
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(Buffer.alloc(4 * 1024 * 1024, 0x20));
        case '/hang':
          return undefined;
        case '/redir-bad':
          res.writeHead(302, { Location: 'http://[::1' });
          return res.end();
        case '/missing':
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('nope');
        default:
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end('{"ok":true}');
      }
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
    mock = createMockServer({ size: 'small' });
    mockUrl = (await mock.listen(0)).url;

    userData = path.join(ROOT, 'tests', '.cache', `electron-profile-${process.pid}`);
    // Playwright's launcher now and then yields a first document without the preload API (a native launch never does, and
    // any later navigation has it): reload once, and only then launch again
    for (let attempt = 1; !win; attempt++) {
      fs.rmSync(userData, { recursive: true, force: true });
      fs.mkdirSync(userData, { recursive: true });
      electronApp = await playwright._electron.launch({
        executablePath: electronPath,
        args: [ROOT, `--user-data-dir=${userData}`],
        cwd: ROOT,
        env: { ...process.env, STREAMLINE_MAX_WIRE_MB: '1', STREAMLINE_MAX_DECODED_MB: '8', STREAMLINE_HANG_RELOAD_MS: '1500' }
      });
      try {
        const first = await electronApp.firstWindow();
        const hasApi = (timeout) => first.waitForFunction(() => Boolean(window.streamline), null, { timeout, polling: 100 });
        await hasApi(10000).catch(async () => {
          await first.reload();
          await hasApi(20000);
        });
        win = first;
      } catch (err) {
        await electronApp.close().catch(() => {});
        if (attempt >= 3) throw err;
      }
    }
  });

  after(async () => {
    if (electronApp) await electronApp.close().catch(() => {});
    if (mock) await mock.close().catch(() => {});
    await new Promise((resolve) => (upstream ? upstream.close(resolve) : resolve()));
    if (userData) fs.rmSync(userData, { recursive: true, force: true });
  });

  test('the app boots in Electron and loads a catalog through the IPC HTTP client', async () => {
    await win.evaluate((v) => localStorage.setItem('xtMeta', JSON.stringify(v)), { s: mockUrl, u: CREDENTIALS.username, p: CREDENTIALS.password });
    await win.reload();
    await win.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0, null, { timeout: 40000 });
    assert.equal(await win.evaluate(() => typeof window.streamline.abortRequest), 'function');
    await win.waitForFunction(() => document.getElementById('appLoadingScreen').hidden, null, { timeout: 20000 });
  });

  test('gzip responses are inflated off the main thread and relayed with their status', async () => {
    const ok = await request({ url: `${upstreamUrl}/json-gz`, ua: 'test' });
    assert.equal(ok.ok, true);
    assert.deepEqual(JSON.parse(ok.text), { name: 'wörld', items: [1, 2, 3] });
    const missing = await request({ url: `${upstreamUrl}/missing`, ua: 'test' });
    assert.deepEqual([missing.ok, missing.status], [true, 404]);
  });

  test('a decompression bomb and an oversized body are refused, and the app keeps working', async () => {
    const bomb = await request({ url: `${upstreamUrl}/bomb`, ua: 'test' });
    assert.equal(bomb.ok, false);
    assert.match(bomb.error, /expands beyond 8 MB/);
    const big = await request({ url: `${upstreamUrl}/big`, ua: 'test' });
    assert.equal(big.ok, false);
    assert.match(big.error, /exceeded 1 MB limit/);
    assert.equal((await request({ url: `${upstreamUrl}/anything`, ua: 'test' })).ok, true, 'main process is still serving requests');
  });

  test('a bad redirect or a non-http URL is an error for that request, not a crash of the main process', async () => {
    assert.match((await request({ url: `${upstreamUrl}/redir-bad`, ua: 'test' })).error, /invalid redirect/i);
    assert.match((await request({ url: 'file:///C:/Windows/win.ini', ua: 'test' })).error, /Unsupported protocol/i);
    assert.match((await request({ url: 'not a url', ua: 'test' })).error, /Invalid URL/i);
    assert.equal((await request({ url: `${upstreamUrl}/anything`, ua: 'test' })).ok, true);
  });

  test('a request can be cancelled by id and the connection is released', async () => {
    aborted.length = 0;
    const started = Date.now();
    const result = await win.evaluate(async (url) => {
      const job = window.streamline.httpRequest({ url, ua: 't', requestId: 'cancel-me' }).then(() => 'finished', (e) => String(e.message));
      await new Promise((r) => setTimeout(r, 400));
      window.streamline.abortRequest('cancel-me');
      return job;
    }, `${upstreamUrl}/hang`);
    assert.match(result, /cancelled/i);
    assert.ok(Date.now() - started < 5000);
    await sleep(300);
    assert.ok(aborted.includes('/hang'), 'the upstream connection was closed');
  });

  test('background throttling is off so a hidden or covered window keeps its timers', async () => {
    assert.equal(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.backgroundThrottling), false);
  });

  test('a crashed renderer is reloaded by itself and the app comes back', async () => {
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
    assert.ok(await waitForCards() > 0, 'the window reloaded itself and the catalog is back after the crash');
    const logs = await inWindow('window.streamline.getLogs().then((l) => l.entries.map((e) => e.message))');
    assert.ok(Array.isArray(logs) && logs.some((m) => /Renderer process gone/.test(m)), 'the crash was logged');
    assert.ok(logs.some((m) => /Reloading the window/.test(m)), 'the reload was logged');
  });

  test('a window that stays unresponsive is reloaded, one that recovers is left alone', async () => {
    const emit = (kinds) => electronApp.evaluate(({ BrowserWindow }, list) => {
      const w = BrowserWindow.getAllWindows()[0];
      list.forEach(([name, delay]) => setTimeout(() => w.emit(name), delay));
    }, kinds);
    await inWindow('window.__marker = 1');
    await emit([['unresponsive', 0], ['responsive', 200]]);
    await sleep(2600);
    assert.equal(await inWindow('window.__marker'), 1, 'a window that answers again is not reloaded');
    await emit([['unresponsive', 0]]);
    let reloaded = false;
    for (let i = 0; i < 40 && !reloaded; i++) {
      await sleep(250);
      reloaded = (await inWindow('window.__marker === undefined')) === true;
    }
    assert.ok(reloaded, 'the hung window was reloaded');
    assert.ok(await waitForCards() > 0, 'and the catalog is back');
    const logs = await inWindow('window.streamline.getLogs().then((l) => l.entries.map((e) => e.message))');
    assert.ok(logs.some((m) => /Reloading the window \(unresponsive/.test(m)));
  });

  test('catalog saves in flight together are written one after the other: all succeed and the last one is the file', async () => {
    // A first load saves twice a few milliseconds apart (the movies as soon as they arrive, the whole catalog when the rest is in);
    // here six saves arrive in one go, so every one of them would write the same temp file at the same time
    const payload = (n) => ({
      savedAt: Date.now(),
      source: 'xtream',
      partial: n < 5 ? ['live', 'series'] : [],
      live: [],
      vod: Array.from({ length: 1000 + n * 250 }, (_, i) => ({ id: `vod:${i}`, sId: i, name: `save ${n} ${i}`, logo: '', group: 'G', ext: 'mp4' })),
      series: [],
      xtSession: null
    });
    await inWindow('window.streamline.clearLogs()');
    const all = JSON.stringify([0, 1, 2, 3, 4, 5].map(payload));
    const results = await inWindow(`(() => { const all = ${all}; return Promise.all(all.map((p) => window.streamline.saveCatalog(p))); })()`);
    assert.deepEqual(results, [true, true, true, true, true, true], 'a save used to fail renaming a temp file another save had already moved');
    const saved = JSON.parse(fs.readFileSync(path.join(userData, 'catalog-cache.json'), 'utf8'));
    assert.equal(saved.vod.length, 2250);
    assert.equal(saved.vod[0].name, 'save 5 0');
    assert.deepEqual(saved.partial, []);
    const logs = await inWindow('window.streamline.getLogs().then((l) => l.entries.map((e) => e.message))');
    assert.ok(!logs.some((m) => /Failed to save catalog cache/.test(m)), 'no save was reported as failed');
  });
});
