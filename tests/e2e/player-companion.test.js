'use strict';
/* The TV Companion Proxy end to end, the way the webOS app uses it. The packaged app runs from file:// (an opaque origin, so
 * every request it sends to the proxy is cross-site), its "Proxy" setting points at this PC's server.js, and that server was
 * started with --allow-cross-site (the flag the documented TV Companion Proxy setup needs). The catalog, a search and a movie then
 * all travel through /proxy with the User-Agent the app asks for. Web security stays ON in this browser, unlike in package-tv:
 * CORS is the whole point. Without the flag the same page is refused.
 *
 *   node tests/e2e/run.js --file player-companion
 * Needs build-lg-tv.js and server.js in the checkout under test (the .ipk is built with the built-in packager). */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const h = require('../helpers/harness');
const pkg = require('../helpers/package-tv');

const ROOT = h.config().root;
const SERVER_JS = path.join(ROOT, 'server.js');
const WORK = path.join(h.REPO, 'tests', '.cache', `companion-${process.pid}`);
const SKIP = fs.existsSync(SERVER_JS) && fs.existsSync(path.join(ROOT, 'build-lg-tv.js')) ? false : 'the checkout under test has no server.js and build-lg-tv.js';
const BROWSER_ARGS = ['--allow-file-access-from-files'];
const ENGINE_NOISE = [/TransmuxingController|Unsupported media|MEDIA_ERR|Hls|mpegts/i]; // the mock serves webm for .m3u8/.ts

describe('TV Companion Proxy (packaged app from file:// -> server.js --allow-cross-site -> provider)', { skip: SKIP }, () => {
  let stack;
  let browser;
  let appRoot;
  const servers = [];

  // Behind a "#" the "?tv=1" of the TV profile becomes part of the fragment: the page recognises the TV from its user agent alone.
  const fileStack = () => Object.assign(Object.create(stack), { appUrl: `${pathToFileURL(path.join(appRoot, 'index.html')).href}#` });

  /** Starts server.js on a free port with these command-line flags only (no environment switches); resolves { base, banner }. */
  async function startProxy(args) {
    const proc = spawn(process.execPath, [SERVER_JS, ...args], {
      cwd: ROOT,
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', PROXY_ALLOW_LOOPBACK: '', PROXY_ALLOW_CROSS_SITE: '', PROXY_ALLOWED_HOSTS: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    servers.push(proc);
    let out = '';
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server.js did not start: ${out}`)), 10000);
      proc.stdout.on('data', (chunk) => {
        out += chunk;
        const m = /Local:\s+http:\/\/localhost:(\d+)/.exec(out);
        if (m && /Extra Host names:/.test(out)) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      proc.stderr.on('data', (chunk) => { out += chunk; });
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`server.js exited (${code}): ${out}`)); });
    });
    return { base: `http://127.0.0.1:${port}`, banner: out };
  }

  /** What "through the proxy" means once the catalog is on screen: the provider only ever saw the app's own User-Agent, and a movie plays from the proxy. */
  async function assertThroughProxy(app, proxy) {
    assert.ok((await app.cardCount()) > 0, 'cards are on screen');
    const api = stack.stats().log.filter((e) => /player_api/.test(e.p));
    assert.ok(api.length >= 3, `the provider saw ${api.length} API requests`);
    assert.ok(api.every((e) => !/Web0S/.test(e.ua)), `a request reached the provider with the browser's own User-Agent: ${[...new Set(api.map((e) => e.ua))]}`);
    assert.equal(api[0].ua, 'IPTVSmartersPlayer', 'the app asked the proxy for its first User-Agent');

    await app.search('Midnight Harbor');
    assert.ok((await app.cardTitles()).some((t) => /Midnight Harbor/.test(t)), 'the title is found');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
    const src = await app.evaluate(() => document.querySelector('#v').currentSrc);
    assert.ok(src.startsWith(`${proxy.base}/proxy?url=`), `the movie plays from the proxy, not from the provider: ${src}`);
    const movie = stack.stats().log.filter((e) => e.p.startsWith('/movie/'));
    assert.ok(movie.length > 0, 'the provider served the movie');
    assert.ok(movie.every((e) => !/Web0S/.test(e.ua)), 'the movie was fetched with the proxy\'s User-Agent');
    app.assertNoErrors({ allow: ENGINE_NOISE });
  }

  /** The first-run "+ Playlist" dialog filled in the way a viewer does it, the proxy address typed into its own field. */
  async function loginWithProxyTyped(app, typed) {
    await app.page.waitForSelector('#dlg[open]', { timeout: 15000 });
    await app.evaluate((value) => { document.getElementById('proxyUrl').value = value; }, typed);
    await app.loginViaUi();
  }

  before(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    const built = pkg.buildPackage({ packager: 'builtin', outDir: WORK });
    appRoot = pkg.extractIpk(built.ipk, path.join(WORK, 'unpacked')).appRoot;
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser({ args: BROWSER_ARGS });
  });

  after(async () => {
    if (browser) await browser.close().catch(() => {});
    for (const proc of servers) proc.kill();
    if (stack) await stack.stop();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  test('the catalog loads, a search finds a movie and it plays, all through the proxy with the app\'s User-Agent', async () => {
    const proxy = await startProxy(['--allow-loopback', '--allow-cross-site']);
    assert.match(proxy.banner, /Cross-site callers:\s+ALLOWED \(--allow-cross-site\)/);
    await stack.resetStats();
    const app = await h.openApp({ profile: 'tv', stack: fileStack(), browser, storage: { proxyUrl: proxy.base } });
    try {
      assert.equal(await app.evaluate(() => location.protocol), 'file:');
      assert.equal(app.loginPath, 'seed', 'the catalog loaded');
      await assertThroughProxy(app, proxy);
    } finally {
      await app.close();
    }
  });

  test('configured the way a viewer does it: the address typed without http:// into the playlist dialog is saved in full and works', async () => {
    const proxy = await startProxy(['--allow-loopback', '--allow-cross-site']);
    await stack.resetStats();
    const app = await h.openApp({ profile: 'tv', stack: fileStack(), browser, login: 'none', ready: 'none' });
    try {
      await loginWithProxyTyped(app, proxy.base.replace(/^http:\/\//, ''));
      await app.waitReady();
      await app.waitNoDialogs();
      assert.equal(await app.evaluate(() => localStorage.getItem('proxyUrl')), JSON.stringify(proxy.base), 'saved with the http:// added');
      await assertThroughProxy(app, proxy);
    } finally {
      await app.close();
    }
  });

  test('without --allow-cross-site the same page is refused: the browser blocks the answer, the provider is never asked and the viewer is told what to do', async () => {
    const proxy = await startProxy(['--allow-loopback']);
    assert.match(proxy.banner, /Cross-site callers:\s+refused \(default\)/);
    await stack.resetStats();
    const app = await h.openApp({ profile: 'tv', stack: fileStack(), browser, login: 'none', ready: 'none' });
    try {
      const outcome = await app.evaluate(async ({ base, target }) => {
        try {
          return `status ${(await fetch(`${base}/proxy?url=${encodeURIComponent(target)}`)).status}`;
        } catch (err) {
          return `blocked ${err.name}`;
        }
      }, { base: proxy.base, target: `${stack.mockUrl}/ping` });
      assert.equal(outcome, 'blocked TypeError');

      await loginWithProxyTyped(app, proxy.base);
      await app.page.waitForFunction(() => !document.getElementById('load').disabled && document.getElementById('err').textContent !== '', null, { timeout: 30000 });
      const message = await app.evaluate(() => document.getElementById('err').textContent);
      assert.match(message, new RegExp(`Could not reach the proxy at ${proxy.base.replace(/[.]/g, '\\.')}`));
      assert.match(message, /--allow-cross-site/);
      assert.equal(stack.stats().log.length, 0, 'the proxy refused before asking the provider');
    } finally {
      await app.close();
    }
  });
});
