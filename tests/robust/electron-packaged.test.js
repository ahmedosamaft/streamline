'use strict';
/* The PACKAGED Windows app: dist\win-unpacked\Streamline.exe (built by `npm.cmd run dist`), driven through Playwright's
 * _electron against the mock provider. player-electron.test.js runs main.js from the source tree, so it cannot see what
 * packaging loses or changes. This file checks the package itself:
 *   - app.asar holds every file the app loads, identical to the source, and nothing that is only for development;
 *   - the window opens from inside the asar with the preload bridge and without a renderer error, and nothing talks to a
 *     host other than the provider;
 *   - hls.js and mpegts.js load lazily from inside the asar, the catalog renders, search finds a title, a movie plays;
 *   - no log, log file or disk cache holds the login (the mock account has an unmistakable password);
 *   - the catalog cache on disk brings the catalog back after a relaunch while the provider is blocked, also when the
 *     browser storage of the profile is gone, and the saved login survives the encryption round trip;
 *   - closing the window ends every process of the app.
 * The profile is a throw-away --user-data-dir under tests/.cache: the real Streamline profile is never touched. The test
 * skips itself, saying why, where there is no package to test.
 *   npm.cmd run dist; node tests\robust\run.js --file electron-packaged        (--root DIR / SL_ROOT: another checkout's dist) */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { startStack, config } = require('../helpers/stack');
const { decodePng, readIco, iconProblems } = require('../helpers/icon-check');
const { waitUntil, withTimeout } = require('../helpers/util');

const run = promisify(execFile);
const ROOT = config().root;
const PACKAGE_DIR = path.join(ROOT, 'dist', 'win-unpacked');
const EXE = path.join(PACKAGE_DIR, 'Streamline.exe');
const RESOURCES = path.join(PACKAGE_DIR, 'resources');
const ASAR = path.join(RESOURCES, 'app.asar');

let playwright = null;
try { playwright = require('playwright-core'); } catch { /* reported by skip */ }
const skipPackage = process.platform !== 'win32' ? 'the packaged app is a Windows build'
  : !fs.existsSync(EXE) ? `there is no packaged app at ${EXE}: build it with npm.cmd run dist`
    : false;
const skipRun = skipPackage || (playwright && playwright._electron ? false : 'playwright-core has no _electron');

// The mock account: a password that cannot be mistaken for anything else in a log (the default demo/demo would match everything).
const USER = 'pkg-user-41';
const PASS = 'Pk7-unmistakable-secret';
const SHAPES = [
  ['a /type/user/password/ path', /\/(?:live|movie|series|timeshift|playlist|streaming)\/[^/\s"'?]+\/(?!\*\*\*)[^/\s"'?]+\//i],
  ['a password, pass, pwd or token query value', /[?&](?:password|pass|pwd|token)=(?!\*\*\*)[^&#\s"']+/i],
  ['user:password@host', /\/\/[^/\s:@"']+:(?!\*\*\*)[^/\s@"']+@/]
];
const BRIDGE = ['httpRequest', 'abortRequest', 'setUserAgent', 'log', 'registerSecret', 'getLogs', 'clearLogs', 'openLogFile', 'toggleDevTools', 'saveCatalog', 'loadCatalog', 'onLog'];
// What node_modules may contribute to the package: the two playback libraries index.html loads (see build.files in package.json).
const PACKAGED_MODULES = ['hls.js', 'mpegts.js'];
const TOP_LEVEL = ['icon.ico', 'index.html', 'js', 'main.js', 'node_modules', 'package.json', 'preload.js', 'styles'];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const posix = (p) => p.split(path.sep).join('/');

/** Every file below `dir` as a posix path relative to `base`. */
function filesUnder(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full, base) : [posix(path.relative(base, full))];
  });
}

/** A minimal asar reader (a pickled JSON header, then the file bodies), so the package is read as it is, not through Electron. */
function openAsar(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const headerSize = head.readUInt32LE(4);
  const json = Buffer.alloc(head.readUInt32LE(12));
  fs.readSync(fd, json, 0, json.length, 16);
  const files = new Map();
  (function walk(node, prefix) {
    for (const [name, child] of Object.entries(node.files || {})) {
      const full = prefix ? `${prefix}/${name}` : name;
      if (child.files) walk(child, full);
      else files.set(full, child);
    }
  }(JSON.parse(json.toString('utf8')), ''));
  return {
    files,
    read(name) {
      const entry = files.get(name);
      const body = Buffer.alloc(entry.size);
      fs.readSync(fd, body, 0, entry.size, 8 + headerSize + Number(entry.offset));
      return body;
    },
    close: () => fs.closeSync(fd)
  };
}

/** The 256 px icon the executable carries as a resource (what Explorer, the taskbar and the installer show), as PNG bytes. */
async function executableIcon() {
  const command = [
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class IconProbe { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, uint[] ids, uint count, uint flags); [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon); }\'',
    '$h = New-Object IntPtr[] 1; $ids = New-Object uint32[] 1',
    '[void][IconProbe]::PrivateExtractIcons($env:SL_PACKAGED_EXE, 0, 256, 256, $h, $ids, 1, 0)',
    '$ms = New-Object System.IO.MemoryStream',
    '[System.Drawing.Icon]::FromHandle($h[0]).ToBitmap().Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
    '[void][IconProbe]::DestroyIcon($h[0])',
    '[Convert]::ToBase64String($ms.ToArray())'
  ].join('; ');
  return Buffer.from(await powershell(command), 'base64');
}

/** Mean absolute difference (0 to 255) of two images of the same size, over the pixels that are visible in either. */
function meanDifference(a, b) {
  let total = 0;
  let counted = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (a.rgba[i + 3] < 16 && b.rgba[i + 3] < 16) continue;
    for (let c = 0; c < 4; c++) total += Math.abs(a.rgba[i + c] - b.rgba[i + c]);
    counted += 4;
  }
  return counted ? total / counted : Infinity;
}

/** Runs a PowerShell command (the package's path is in $env:SL_PACKAGED_EXE) and returns its output. */
async function powershell(command) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: { ...process.env, SL_PACKAGED_EXE: EXE },
    windowsHide: true,
    timeout: 60000
  });
  return stdout.trim();
}

/** The ids of every running process of this package: the main process and its Chromium children (a path is exact, a name would also match other copies). */
async function packagedPids() {
  const out = await powershell('ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "Name=\'Streamline.exe\'" | Where-Object { $_.ExecutablePath -eq $env:SL_PACKAGED_EXE } | ForEach-Object { [int]$_.ProcessId })');
  const parsed = JSON.parse(out || '[]');
  return (Array.isArray(parsed) ? parsed : [parsed]).map(Number);
}

/** What leaks, as readable lines. `shapes: false` looks for the password itself only (a catalog is not a log: its URLs are not credential shapes). */
function leaksIn(where, text, { shapes = true } = {}) {
  const found = [];
  if (text.includes(PASS)) found.push(`the provider password appears in ${where}`);
  for (const [what, re] of shapes ? SHAPES : []) {
    const m = re.exec(text);
    if (m) found.push(`${what} appears in ${where}: ${m[0].split(PASS).join('<password>').slice(0, 80)}`);
  }
  return found;
}

describe('the package (static)', { skip: skipPackage }, () => {
  test('app.asar holds the files the app loads, identical to the source, and nothing that is only for development', (t) => {
    const asar = openAsar(ASAR);
    try {
      assert.ok(!fs.existsSync(path.join(RESOURCES, 'app.asar.unpacked')), 'nothing is unpacked next to app.asar (the Capacitor plugin folders used to be: thousands of files, paths over MAX_PATH)');
      assert.ok([...asar.files.values()].every((entry) => !entry.unpacked), 'every file is inside the archive');
      const names = [...asar.files.keys()];
      const stale = 'the package is stale or incomplete: run npm.cmd run dist again';

      const source = ['main.js', 'preload.js', 'index.html', 'icon.ico', ...filesUnder(path.join(ROOT, 'js'), ROOT), ...filesUnder(path.join(ROOT, 'styles'), ROOT)];
      const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
      const libs = Object.values(JSON.parse(/<script id="playback-libs"[^>]*>([^<]*)<\/script>/.exec(index)[1]));
      assert.equal(libs.length, 2, 'index.html names the two playback libraries');
      for (const file of [...source, ...libs]) {
        assert.ok(asar.files.has(file), `${file} is not in app.asar (${stale})`);
        assert.equal(sha256(asar.read(file)), sha256(fs.readFileSync(path.join(ROOT, file))), `${file} differs from the source (${stale})`);
      }

      // Everything the packaged index.html and the main process pull in by path exists in the archive.
      const html = asar.read('index.html').toString('utf8');
      const referenced = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"#?]+)"/g)].map((m) => m[1]).filter((ref) => !/^[a-z]+:/i.test(ref));
      assert.ok(referenced.includes('js/app.js') && referenced.includes('styles/app.css'), `index.html references its scripts and styles (${referenced.length} found)`);
      for (const ref of referenced) assert.ok(asar.files.has(ref), `index.html loads ${ref}, which is not in app.asar`);
      for (const file of ['main.js', 'preload.js']) {
        for (const [, target] of asar.read(file).toString('utf8').matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
          const wanted = posix(path.posix.normalize(target));
          assert.ok(asar.files.has(wanted) || asar.files.has(`${wanted}.js`), `${file} requires ${target}, which is not in app.asar`);
        }
      }

      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      const packaged = JSON.parse(asar.read('package.json').toString('utf8'));
      assert.deepEqual([packaged.name, packaged.productName, packaged.version, packaged.main], [pkg.name, pkg.productName, pkg.version, 'main.js'], stale);

      // Nothing else rides along: no tests, docs, Android project, server, brand sources, and from node_modules only the playback libraries.
      const top = [...new Set(names.map((n) => n.split('/')[0]))].sort();
      assert.deepEqual(top, TOP_LEVEL, 'app.asar has exactly the app files at its top level');
      const modules = [...new Set(names.filter((n) => n.startsWith('node_modules/')).map((n) => n.split('/')[1]))].sort();
      assert.deepEqual(modules, PACKAGED_MODULES, 'only the playback libraries come from node_modules (build.files in package.json drops the rest)');
      assert.deepEqual(names.filter((n) => /\.map$/.test(n)), [], 'no source maps');
      assert.ok(fs.statSync(ASAR).size < 4 * 1024 * 1024, `app.asar is ${fs.statSync(ASAR).size} bytes: something big was packaged`);
      t.diagnostic(`app.asar: ${fs.statSync(ASAR).size} bytes, ${names.length} files, ${modules.join(' and ')} from node_modules`);
    } finally {
      asar.close();
    }
  });

  test('the executable is Streamline at the package version and carries the brand icon, whole at every size', async (t) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const info = JSON.parse(await powershell('$v = (Get-Item -LiteralPath $env:SL_PACKAGED_EXE).VersionInfo; ConvertTo-Json -Compress @{ product = $v.ProductName; product_version = $v.ProductVersion; file_version = $v.FileVersion }'));
    assert.equal(info.product, 'Streamline');
    assert.ok(info.product_version.startsWith(pkg.version) && info.file_version.startsWith(pkg.version), `the executable says ${info.product_version} / ${info.file_version}, package.json says ${pkg.version}`);

    const asar = openAsar(ASAR);
    let icon;
    try { icon = asar.read('icon.ico'); } finally { asar.close(); }
    assert.deepEqual(iconProblems(icon), [], 'the icon file in the package shows the mark at every size');
    // The resource inside the executable is what Explorer, the taskbar and the installer show: it must be that icon, not Electron's own
    const difference = meanDifference(decodePng(await executableIcon()), decodePng(readIco(icon).find((frame) => frame.size === 256).png));
    t.diagnostic(`the 256 px icon of the executable differs from icon.ico by ${difference.toFixed(2)} of 255 on average`);
    assert.ok(difference < 8, `the executable carries another icon than icon.ico (mean difference ${difference.toFixed(1)} of 255)`);
  });
});

describe('the packaged Windows app', { skip: skipRun }, () => {
  let stack;
  let userData;
  let counts;
  const started = [];
  const beforeStart = new Set();

  const logFile = () => path.join(userData, 'logs', 'streamline.log');
  const cacheFile = () => path.join(userData, 'catalog-cache.json');
  const readLog = () => (fs.existsSync(logFile()) ? fs.readFileSync(logFile(), 'utf8') : '');
  const ownPids = async () => (await packagedPids()).filter((pid) => !beforeStart.has(pid));

  /** Launches the packaged exe on the throw-away profile and watches its window: `errors` (uncaught errors, console errors, app files that failed to load) must stay empty, `external` lists requests to hosts other than the provider. */
  async function launchApp() {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // Playwright's launcher now and then yields a first document without the preload API (a native launch never does, and
    // any later navigation has it): reload once, and only then launch again
    for (let attempt = 1; ; attempt++) {
      const electronApp = await playwright._electron.launch({ executablePath: EXE, args: [`--user-data-dir=${userData}`, '--mute-audio'], cwd: PACKAGE_DIR, env, timeout: 90000 });
      const app = { electronApp, win: null, errors: [], external: [], console: [] };
      started.push(app);
      try {
        const win = await electronApp.firstWindow();
        app.win = win;
        const mock = new URL(stack.mockUrl);
        win.on('pageerror', (err) => app.errors.push(`uncaught: ${err.message}`));
        win.on('crash', () => app.errors.push('the page crashed'));
        win.on('console', (msg) => {
          app.console.push(msg.text());
          if (msg.type() !== 'error') return;
          const where = msg.location().url || '';
          if (/Failed to load resource/i.test(msg.text()) && where.startsWith(stack.mockUrl)) return; // a poster the mock serves slowly, never or not at all
          app.errors.push(`console.error: ${msg.text()} ${where}`);
        });
        win.on('requestfailed', (req) => { if (req.url().startsWith('file:')) app.errors.push(`could not load ${req.url()}`); });
        win.on('request', (req) => {
          let url;
          try { url = new URL(req.url()); } catch { return; }
          if (/^https?:$|^wss?:$/.test(url.protocol) && url.host !== mock.host) app.external.push(req.url().split('?')[0]);
        });
        const hasApi = (timeout) => win.waitForFunction(() => Boolean(window.streamline), null, { timeout, polling: 100 });
        await hasApi(15000).catch(async () => {
          await win.reload();
          await hasApi(20000);
        });
        return app;
      } catch (err) {
        await electronApp.close().catch(() => {});
        if (attempt >= 3) throw err;
      }
    }
  }

  const counters = (win) => win.evaluate(() => ({ vod: catalog.vod.length, series: catalog.series.length, live: catalog.live.length }));

  /** Waits for the catalog on screen: no loading screen, no boot-failure card, cards in the list and all three sections filled (as `expected`, when given). */
  async function waitForCatalog(win, expected, timeout = 40000) {
    let last;
    try {
      await waitUntil(async () => {
        last = await win.evaluate(() => ({
          loading: !document.getElementById('appLoadingScreen').hidden,
          fatal: Boolean(document.querySelector('.sl-fatal')),
          dialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.id),
          cards: document.querySelectorAll('#list .ch').length,
          vod: catalog.vod.length,
          series: catalog.series.length,
          live: catalog.live.length
        }));
        const filled = last.vod > 0 && last.series > 0 && last.live > 0 && last.cards > 0;
        return !last.loading && !last.fatal && filled && (!expected || (last.vod === expected.vod && last.series === expected.series && last.live === expected.live));
      }, { timeout, interval: 200, message: 'the catalog on screen' });
    } catch (err) {
      throw new Error(`${err.message}; last state ${JSON.stringify(last)}; expected ${JSON.stringify(expected || 'any full catalog')}`);
    }
    return last;
  }

  /** Closes the app and waits until no process of the package is left (anything still running is stopped, by id, and reported). */
  async function closeAndSweep(app, { viaWindow = false } = {}) {
    const before = await ownPids();
    assert.ok(before.length > 0, 'the package has running processes to close');
    const exited = app.electronApp.waitForEvent('close', { timeout: 30000 }).catch(() => null);
    if (viaWindow) await app.electronApp.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.close(); }).catch(() => {});
    else await withTimeout(app.electronApp.close(), 30000, 'closing the app').catch(() => {});
    await exited;
    let left = [];
    try {
      await waitUntil(async () => { left = await ownPids(); return left.length === 0; }, { timeout: 20000, interval: 400, message: 'every process of the app to exit' });
    } catch (err) {
      for (const pid of left) { try { process.kill(pid); } catch { /* gone meanwhile */ } }
      throw new Error(`${err.message}: still running ${left.join(', ')} (stopped now)`);
    }
    return before;
  }

  /** Launches the app, runs `fn` on it and closes it, which must leave no process behind; a failure in `fn` still closes the app first. */
  async function withApp(fn) {
    const app = await launchApp();
    try {
      await fn(app);
    } catch (err) {
      await closeAndSweep(app).catch(() => {});
      throw err;
    }
    await closeAndSweep(app);
  }

  before(async () => {
    stack = await startStack({ mock: { credentials: { username: USER, password: PASS } } });
    userData = path.resolve(__dirname, '..', '.cache', `electron-packaged-${process.pid}`);
    fs.rmSync(userData, { recursive: true, force: true });
    fs.mkdirSync(userData, { recursive: true });
    for (const pid of await packagedPids()) beforeStart.add(pid); // someone may be using this very package by hand: not ours to judge or stop
  });

  after(async () => {
    for (const app of started) await app.electronApp.close().catch(() => {});
    for (const pid of await ownPids().catch(() => [])) { try { process.kill(pid); } catch { /* gone meanwhile */ } }
    if (stack) await stack.stop();
    if (userData) fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  let first;

  test('the window opens from app.asar with the preload bridge, no Node in the page and no renderer error', { timeout: 180000 }, async (t) => {
    const launched = Date.now();
    first = await launchApp();
    t.diagnostic(`first launch of the package: window with the bridge after ${Date.now() - launched} ms`);
    const { electronApp, win } = first;
    const info = await electronApp.evaluate(({ app, BrowserWindow, nativeImage }) => {
      const windows = BrowserWindow.getAllWindows();
      const icon = nativeImage.createFromPath(`${app.getAppPath()}/icon.ico`);
      return { packaged: app.isPackaged, appPath: app.getAppPath(), name: app.getName(), version: app.getVersion(), userData: app.getPath('userData'), windows: windows.length, visible: windows[0].isVisible(), icon: { empty: icon.isEmpty(), ...icon.getSize() } };
    });
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(info.packaged, true);
    assert.equal(path.resolve(info.appPath).toLowerCase(), path.resolve(ASAR).toLowerCase(), 'the app runs from the asar of this package');
    assert.match(decodeURIComponent(win.url()), /app\.asar\/index\.html$/);
    assert.deepEqual([info.name, info.version], [pkg.productName, pkg.version]);
    assert.equal(path.resolve(info.userData).toLowerCase(), userData.toLowerCase(), 'the throw-away profile is in use');
    assert.deepEqual([info.windows, info.visible], [1, true], 'one visible window');
    assert.ok(!info.icon.empty && info.icon.width >= 128, `the window icon decodes from inside the asar (${JSON.stringify(info.icon)})`);
    t.diagnostic(`window icon decodes to ${info.icon.width}x${info.icon.height}; Electron ${await electronApp.evaluate(() => process.versions.electron)}`);

    const page = await win.evaluate((names) => ({
      bridge: names.filter((name) => typeof window.streamline[name] !== 'function'),
      node: [typeof require, typeof process, typeof module],
      fatal: Boolean(document.querySelector('.sl-fatal')),
      unstyled: [...document.querySelectorAll('link[rel="stylesheet"]')].filter((link) => !link.sheet).map((link) => link.getAttribute('href')),
      safety: SafetyNet.recent().filter((e) => e.level === 'ERROR').map((e) => e.message)
    }), BRIDGE);
    assert.deepEqual(page.bridge, [], 'every function of the preload bridge is there');
    assert.deepEqual(page.node, ['undefined', 'undefined', 'undefined'], 'the page has no Node.js');
    assert.equal(page.fatal, false, 'no boot-failure card');
    assert.deepEqual(page.unstyled, [], 'every stylesheet loaded');
    assert.deepEqual(page.safety, [], 'the safety net recorded nothing');
    assert.deepEqual(first.errors, []);
  });

  test('hls.js and mpegts.js load lazily from inside the asar', async () => {
    assert.ok(first, 'the app is running');
    const libs = await first.win.evaluate(async () => {
      const before = [LibraryLoader.status('hls'), LibraryLoader.status('mpegts')];
      const [hls, mpegts] = await Promise.all([LibraryLoader.load('hls'), LibraryLoader.load('mpegts')]);
      return { before, hls: Boolean(hls) && hls.isSupported(), mpegts: Boolean(mpegts) && mpegts.isSupported(), after: [LibraryLoader.status('hls'), LibraryLoader.status('mpegts')], urls: [...document.scripts].map((s) => s.src).filter((src) => /node_modules/.test(src)) };
    });
    assert.deepEqual(libs.before, ['idle', 'idle'], 'nothing is loaded before an engine needs it');
    assert.deepEqual([libs.hls, libs.mpegts], [true, true], 'both libraries load and report support');
    assert.deepEqual(libs.after, ['ready', 'ready']);
    assert.equal(libs.urls.length, 2);
    for (const url of libs.urls) assert.match(decodeURIComponent(url), /app\.asar\/node_modules\//, 'loaded from inside the archive');
    assert.deepEqual(first.errors, []);
  });

  test('first run: the login form works through the main process, the catalog loads and the lists render', { timeout: 120000 }, async () => {
    assert.ok(first, 'the app is running');
    const { win } = first;
    await win.waitForSelector('#dlg[open]', { timeout: 20000 }); // a fresh profile asks for a provider
    assert.equal(stack.stats().log.length, 0, 'nothing is requested before the viewer presses Load');
    await win.evaluate((login) => {
      for (const [selector, value] of [['#xs', login.server], ['#xu', login.user], ['#xp', login.pass]]) {
        const field = document.querySelector(selector);
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('#load').click();
    }, { server: stack.mockUrl, user: USER, pass: PASS });
    await waitForCatalog(win);
    await win.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 15000 });
    counts = await counters(win);
    assert.ok(counts.vod > 0 && counts.series > 0 && counts.live > 0, JSON.stringify(counts));

    const asked = stack.stats().log.filter((e) => e.p.startsWith('/player_api.php'));
    for (const action of ['get_vod_streams', 'get_series', 'get_live_streams']) assert.ok(asked.some((e) => e.p.includes(`action=${action}`) && e.s === 200), `the provider was asked for ${action} and answered`);
    assert.ok(asked.every((e) => e.ua === 'IPTVSmartersPlayer'), 'every provider request carries the IPTV player user agent set by the main process');
    assert.deepEqual(first.errors, []);
  });

  test('the catalog is cached on disk as soon as it is loaded: complete, readable, the login encrypted', { timeout: 60000 }, async () => {
    assert.ok(first && counts, 'the first run loaded a catalog');
    let saved;
    await waitUntil(() => {
      try {
        saved = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
        return saved.vod.length === counts.vod && saved.series.length === counts.series && saved.live.length === counts.live && saved.partial.length === 0;
      } catch { return false; }
    }, { timeout: 15000, interval: 200, message: `the whole catalog in ${cacheFile()}` });
    assert.deepEqual([saved.version, saved.source], [2, 'xtream']);
    assert.deepEqual([saved.xtSession.base, saved.xtSession.user], [stack.mockUrl, USER]);
    assert.equal(saved.xtSession.encMode, 'dpapi', 'the password is protected by the operating system, not just encoded');
    assert.ok(saved.xtSession.passEnc && !fs.readFileSync(cacheFile(), 'utf8').includes(PASS), 'the file does not hold the password');
    assert.ok(!(await first.win.evaluate(() => window.streamline.getLogs())).entries.some((e) => /Failed to save catalog cache/.test(e.message)), 'the two saves of a first load (movies, then everything) did not collide');
  });

  test('search finds a title', async () => {
    assert.ok(first, 'the app is running');
    const title = stack.known.vod[0].name;
    const { win } = first;
    await win.evaluate(() => document.querySelector('#sections .sec[data-sec="vod"]').click());
    await win.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod', null, { timeout: 10000 });
    await win.evaluate((text) => {
      const box = document.querySelector('#q');
      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }, title);
    await win.waitForFunction((text) => [...document.querySelectorAll('#list .ch b')].some((b) => b.textContent.includes(text)), title, { timeout: 15000 });
    assert.ok(await win.locator('#list .ch').filter({ has: win.locator('b', { hasText: title }) }).count() > 0, `a card for "${title}"`);
  });

  test('a movie plays: the stream is fetched through the main process headers and video.currentTime advances', { timeout: 120000 }, async () => {
    assert.ok(first, 'the app is running');
    const title = stack.known.vod[0].name;
    const { win } = first;
    await stack.resetStats();
    await win.locator('#list .ch').filter({ has: win.locator('b', { hasText: title }) }).first().click();
    await win.waitForFunction(() => {
      const v = document.querySelector('#v');
      return Boolean(v) && !v.paused && v.currentTime >= 1 && v.readyState >= 2;
    }, null, { timeout: 40000, polling: 100 });
    const at = () => win.evaluate(() => { const v = document.querySelector('#v'); return { t: v.currentTime, w: v.videoWidth, error: v.error ? v.error.code : 0 }; });
    const start = await at();
    await waitUntil(async () => (await at()).t > start.t + 1, { timeout: 15000, interval: 250, message: 'video.currentTime to keep advancing' });
    const now = await at();
    assert.ok(now.w > 0 && now.error === 0, `decoded frames and no media error (${JSON.stringify(now)})`);
    const streams = stack.stats().log.filter((e) => e.p.startsWith('/movie/'));
    assert.ok(streams.some((e) => e.s === 206) && streams.every((e) => e.ua === 'IPTVSmartersPlayer'), `the provider served the stream to the IPTV player user agent: ${JSON.stringify(streams.map((e) => [e.s, e.ua]))}`);
    await win.evaluate(() => document.querySelector('#closePlayerBtn').click());
    await win.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
    assert.deepEqual(first.errors, []);
  });

  test('nothing the app logged holds the login, and nothing but the provider was contacted', async () => {
    assert.ok(first && counts, 'the first run loaded a catalog');
    const { win } = first;
    const logs = await win.evaluate(() => window.streamline.getLogs());
    const texts = {
      'the main process log': logs.entries.map((e) => `${e.message} ${e.details}`).join('\n'),
      'the log file': readLog(),
      "the page's log buffer": JSON.stringify(await win.evaluate(() => uiLogs)),
      "the safety net's buffer": JSON.stringify(await win.evaluate(() => SafetyNet.recent())),
      'the page console': first.console.join('\n')
    };
    assert.deepEqual(Object.entries(texts).flatMap(([where, text]) => leaksIn(where, text)), []);
    assert.deepEqual(leaksIn('the catalog cache on disk', fs.readFileSync(cacheFile(), 'utf8'), { shapes: false }), []);
    assert.equal(logs.logFilePath.toLowerCase(), logFile().toLowerCase(), 'the log file is in the throw-away profile');
    assert.ok(texts['the log file'].includes('Streamline started') && /Playing "/.test(texts['the log file']), 'the log file has this session in it');
    const bad = logs.entries.filter((e) => e.level === 'ERROR' || (e.level === 'WARN' && /catalog cache|process gone|failed to load/i.test(e.message)));
    assert.deepEqual(bad.map((e) => `${e.level} ${e.message}`), [], 'a healthy session logs no error');
    const hosts = new Set([...texts['the log file'].matchAll(/\bGET (https?:\/\/[^/\s]+)/g)].map((m) => m[1]));
    assert.deepEqual([...hosts], [stack.mockUrl], 'the main process only talked to the provider');
    assert.deepEqual(first.external, [], 'the page only talked to the provider');
  });

  test('closing the window ends every process of the app', { timeout: 90000 }, async (t) => {
    const closing = Date.now();
    const pids = await closeAndSweep(first, { viaWindow: true });
    t.diagnostic(`${pids.length} processes of the package, all gone ${Date.now() - closing} ms after the window was closed`);
    assert.ok(pids.length >= 3, `the main process and its Chromium children were running (${pids.length})`);
  });

  test('a relaunch with the provider blocked starts with the saved catalog and the same lists', { timeout: 180000 }, async () => {
    assert.ok(counts, 'the first run loaded no catalog: there is nothing to relaunch with');
    await stack.resetStats();
    stack.setFaults({ target: '*', kind: 'reset' });
    await withApp(async (app) => {
      await waitForCatalog(app.win, counts);
      assert.deepEqual(await app.win.evaluate(() => SafetyNet.recent().filter((e) => e.level === 'ERROR').map((e) => e.message)), []);
      assert.deepEqual(app.errors, []);
      assert.deepEqual(await app.win.evaluate(() => [...document.querySelectorAll('dialog[open]')].map((d) => d.id)), [], 'no login dialog: the saved login and catalog were found');
      assert.deepEqual(stack.stats().log.filter((e) => e.p.startsWith('/player_api.php') && !e.fault), [], 'the provider answered nothing');
    });
  });

  test('without the browser storage of the profile the catalog on disk restores the lists and the login', { timeout: 180000 }, async () => {
    assert.ok(counts, 'the first run loaded no catalog: there is nothing to restore');
    fs.rmSync(path.join(userData, 'IndexedDB'), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    assert.ok(!fs.existsSync(path.join(userData, 'IndexedDB')), 'IndexedDB is gone');
    await withApp(async (app) => {
      // The fast-start snapshot in localStorage holds movies only: series and channels can only have come from catalog-cache.json
      await waitForCatalog(app.win, counts);
      const session = await app.win.evaluate(() => window.streamline.loadCatalog().then((c) => c && c.xtSession));
      assert.ok(session && session.base === stack.mockUrl && session.user === USER, 'the saved login came back');
      assert.ok(session.pass === PASS, 'the password survived the encryption round trip');
      assert.deepEqual(app.errors, []);
    });
  });

  test('the log file of all three runs holds no login, and no process is left behind', async () => {
    assert.deepEqual(leaksIn('the log file', readLog()), []);
    assert.deepEqual(leaksIn('the catalog cache on disk', fs.readFileSync(cacheFile(), 'utf8'), { shapes: false }), []);
    assert.deepEqual(await ownPids(), []);
    stack.resetFaults();
  });
});

test('the detector itself: it finds an unmasked password and credential shapes, and accepts masked ones', () => {
  const leaking = `GET http://h/movie/${USER}/${PASS}/1.mp4 | http://h/player_api.php?username=${USER}&password=${PASS} | http://${USER}:${PASS}@h/x`;
  const found = leaksIn('a log', leaking);
  assert.ok(found.some((f) => /provider password/.test(f)));
  assert.ok(found.some((f) => /\/type\/user\/password\//.test(f)));
  assert.ok(found.some((f) => /query value/.test(f)));
  assert.ok(found.some((f) => /user:password@host/.test(f)));
  assert.ok(found.every((f) => !f.includes(PASS) || /provider password/.test(f)), 'a finding never prints the password');
  assert.deepEqual(leaksIn('a log', `GET http://h/movie/${USER}/***/1.mp4 -> 206 | http://h/player_api.php?username=***&password=*** | http://***:***@h/x`), []);
});
