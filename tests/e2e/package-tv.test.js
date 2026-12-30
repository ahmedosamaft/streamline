'use strict';
/* The package the TV really runs. `node build-lg-tv.js` makes the .ipk with LG's ares-package CLI when it is installed
 * (it minifies every .js with terser, vendor libraries included) and with a built-in pure-Node packager otherwise
 * (CI has no ares). This file builds the .ipk with each packager into tests/.cache, unpacks it with pure Node, and
 * runs the unpacked app from file:// in system Chrome with the webOS user agent and the flags that mimic the webOS web
 * view (--allow-file-access-from-files, --disable-web-security so the mock provider on http://127.0.0.1 is reachable).
 *
 *   node tests/e2e/run.js --file package-tv                 both packagers (ares is skipped when it is not installed)
 *   node --test tests/e2e/package-tv.test.js                the same, without the runner
 *   STREAMLINE_PACKAGER=ares|builtin node build-lg-tv.js    what the builds do (auto = ares-package if installed)
 *
 * Sizes of the .ipk and of the biggest files per packager are printed and written to tests/reports/package-tv-sizes.json.
 * Helper: tests/helpers/package-tv.js (buildPackage, extractIpk with an ar + tar reader). */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const h = require('../helpers/harness');
const pkg = require('../helpers/package-tv');

const ROOT = h.config().root;
const WORK = path.join(h.REPO, 'tests', '.cache', `package-tv-${process.pid}`);
const NO_BUILD = fs.existsSync(path.join(ROOT, 'build-lg-tv.js')) ? false : 'the checkout under test has no build-lg-tv.js';
const ARES = NO_BUILD ? false : pkg.aresAvailable();
const PACKAGERS = [
  { name: 'builtin', skip: NO_BUILD },
  { name: 'ares', skip: NO_BUILD || (ARES ? false : 'the LG ares-package CLI is not installed here (the real TV build uses it; CI does not)') }
];
const BROWSER_ARGS = ['--allow-file-access-from-files', '--disable-web-security'];
const EXPECTED_ENGINE_NOISE = [/TransmuxingController|Unsupported media|MEDIA_ERR|Hls|mpegts/i]; // the mock serves webm for .m3u8/.ts: hls.js and mpegts.js refuse it
const sizes = {};

/** <script src> and <link rel=stylesheet href> of an index.html, in document order. */
function assets(html) {
  return {
    scripts: [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]),
    styles: [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1])
  };
}
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).replace(/\\/g, '/')]));

for (const { name, skip } of PACKAGERS) {
  describe(`LG webOS package built by ${name === 'ares' ? 'ares-package (minifies JS)' : 'the built-in packager'}`, { skip }, () => {
    let built;
    let unpacked;
    let appRoot;
    let html;
    let stack;
    let browser;
    let app;
    let helperServer;
    let manifestUrl;
    const source = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'appinfo.json'), 'utf8'));
    const rel = (file) => path.join(appRoot, file);
    // The harness opens stack.appUrl + "/" + the profile's query. Behind a "#" the "?tv=1" of the TV profile becomes part of the
    // fragment, so the page gets no query string at all and must recognise the TV from its user agent alone, like on the set.
    const fileStack = () => Object.assign(Object.create(stack), { appUrl: `${pathToFileURL(rel('index.html')).href}#` });
    const reset = async () => {
      if (await app.isPlayerOpen()) await app.closePlayerUi();
      if (await app.evaluate(() => document.querySelector('#q').value)) await app.clearSearch();
    };

    before(async () => {
      const dir = path.join(WORK, name);
      fs.rmSync(dir, { recursive: true, force: true });
      built = pkg.buildPackage({ packager: name, outDir: dir });
      assert.equal(built.method, name === 'ares' ? 'ares-package' : 'built-in', 'the requested packager did the work');
      unpacked = pkg.extractIpk(built.ipk, path.join(dir, 'unpacked'));
      appRoot = unpacked.appRoot;
      html = fs.readFileSync(rel('index.html'), 'utf8');

      const top = [...unpacked.files].filter(([f]) => /\.(js|css)$/.test(f)).sort((a, b) => b[1] - a[1]).slice(0, 8);
      sizes[name] = {
        method: built.method,
        ipkBytes: fs.statSync(built.ipk).size,
        unpackedBytes: [...unpacked.files.values()].reduce((n, b) => n + b, 0),
        files: unpacked.files.size,
        biggest: Object.fromEntries(top.map(([f, b]) => [f.replace(/^usr\/palm\/applications\/[^/]+\//, ''), b]))
      };
      console.log(`[package-tv] ${name}: .ipk ${sizes[name].ipkBytes} bytes, ${sizes[name].files} files, js/app.js ${fs.statSync(rel('js/app.js')).size} bytes`);

      helperServer = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4,\nsegment0.ts\n#EXT-X-ENDLIST\n');
      });
      await new Promise((resolve) => helperServer.listen(0, '127.0.0.1', resolve));
      manifestUrl = `http://127.0.0.1:${helperServer.address().port}/live.m3u8`;

      stack = await h.startStack({ size: 'small' });
      browser = await h.launchBrowser({ args: BROWSER_ARGS });
      app = await h.openApp({ profile: 'tv', stack: fileStack(), browser });
    });

    after(async () => {
      if (app) await app.close();
      if (browser) await browser.close().catch(() => {});
      if (stack) await stack.stop();
      if (helperServer) await new Promise((resolve) => helperServer.close(resolve));
      fs.mkdirSync(h.REPORTS, { recursive: true });
      fs.writeFileSync(path.join(h.REPORTS, 'package-tv-sizes.json'), JSON.stringify(sizes, null, 2));
      fs.rmSync(WORK, { recursive: true, force: true });
    });

    test('the .ipk is an ar archive of debian-binary, control.tar.gz and data.tar.gz that unpacks cleanly', () => {
      assert.deepEqual(unpacked.members, ['debian-binary', 'control.tar.gz', 'data.tar.gz']);
      assert.equal(unpacked.debianBinary, '2.0\n');
      assert.equal(unpacked.control.Package, info.id);
      assert.equal(unpacked.control.Version, info.version);
      assert.equal(unpacked.appId, info.id);
      assert.ok(unpacked.files.size > 25, `${unpacked.files.size} files`);
    });

    test('the app sits under usr/palm/applications/<id> with its appinfo, icons and entry page', () => {
      assert.deepEqual(JSON.parse(fs.readFileSync(rel('appinfo.json'), 'utf8')), info, 'appinfo.json is shipped as it is');
      for (const file of [info.main, info.icon, info.largeIcon, 'icon.ico']) assert.ok(fs.existsSync(rel(file)), `${file} is in the package`);
    });

    test('index.html loads only files that are in the package, in the order the app needs', () => {
      const { scripts, styles } = assets(html);
      assert.deepEqual(scripts, assets(source).scripts.filter((s) => s !== 'js/glass.js'), 'staging keeps the script list and order of index.html, without the Glass style (phones and desktops only)');
      assert.deepEqual([...scripts, ...styles].filter((f) => /glass/.test(f)), []);
      for (const file of [...scripts, ...styles]) assert.ok(fs.existsSync(rel(file)), `${file} is missing from the package`);
      const before = (a, b) => assert.ok(scripts.indexOf(a) >= 0 && scripts.indexOf(a) < scripts.indexOf(b), `${a} must load before ${b}`);
      before('js/safety-net.js', 'js/lib-loader.js');
      before('js/lib-loader.js', 'js/platform.js');
      before('js/safety-net.js', 'js/app.js');
      before('js/platform.js', 'js/app.js');
      before('js/events.js', 'js/app.js');
      for (const core of scripts.filter((s) => s.startsWith('js/core/'))) before(core, 'js/app.js');
      before('js/core/text.js', 'js/core/search.js');
      before('js/core/storage.js', 'js/core/catalog.js');
      before('js/app.js', 'js/mobile.js');
      before('js/app.js', 'js/mobile-player.js');
      const libs = JSON.parse(/<script id="playback-libs" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1]);
      assert.deepEqual(libs, { hls: 'vendor/hls.min.js', mpegts: 'vendor/mpegts.js' });
      for (const file of Object.values(libs)) assert.ok(fs.existsSync(rel(file)), `${file} is missing from the package`);
      assert.doesNotMatch(html, /node_modules\//, 'no path into node_modules survives staging');
    });

    test('every packaged script is valid JavaScript after packaging (minified or not)', () => {
      const files = walk(appRoot).filter((f) => f.endsWith('.js'));
      assert.ok(files.length >= 20, `${files.length} scripts`);
      for (const file of files) assert.doesNotThrow(() => new vm.Script(fs.readFileSync(rel(file), 'utf8'), { filename: file }), file);
    });

    test('the package is small enough for a TV, and ares really minified when it was used', () => {
      assert.ok(sizes[name].ipkBytes < 1.2 * 1024 * 1024, `the .ipk is ${sizes[name].ipkBytes} bytes`);
      const packaged = fs.statSync(rel('js/app.js')).size;
      const original = fs.statSync(path.join(ROOT, 'js', 'app.js')).size;
      if (name === 'ares') assert.ok(packaged < original * 0.85, `app.js ${original} -> ${packaged} bytes`);
      else assert.equal(packaged, original, 'the built-in packager ships the sources untouched');
    });

    test('boots from file:// as a TV (user agent only): seeded login, catalog on screen, remote keys move the focus, no page errors', async () => {
      assert.equal(app.loginPath, 'seed', 'the seeded login produced the catalog');
      const state = await app.evaluate(() => ({
        protocol: location.protocol,
        search: location.search,
        profile: Platform.profile.id,
        smartTv: Platform.isSmartTv,
        bodyTv: document.body.classList.contains('tv-mode'),
        fatal: Boolean(document.querySelector('.sl-fatal')),
        missing: Object.entries({ SafetyNet: typeof SafetyNet, LibraryLoader: typeof LibraryLoader, Core: typeof Core, UI: typeof UI, Theme: typeof Theme, Events: typeof Events, NativeBridge: typeof NativeBridge, DialogManager: typeof DialogManager, BackNavigator: typeof BackNavigator }).filter(([, type]) => type === 'undefined').map(([g]) => g),
        counts: ['vod', 'series', 'live'].map((n) => Number(document.getElementById(`cnt-${n}`).textContent.trim()))
      }));
      assert.equal(state.protocol, 'file:');
      assert.equal(state.search, '', 'no ?tv=1: the user agent alone selects the TV profile');
      assert.deepEqual([state.profile, state.smartTv, state.bodyTv, state.fatal], ['tv', true, true, false]);
      assert.deepEqual(state.missing, [], 'every script ran and published its global');
      assert.ok(state.counts.every((n) => n > 0), `section counts ${state.counts}`);
      // the subtitle module (regexes, typed arrays, Arabic text) survives minification
      const sub = await app.evaluate(() => { const cues = Core.Subtitles.parse('\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\n<i>Hi</i> مرحبا\r\n'); return { cues: cues.map((c) => [c.start, c.end, c.text]), shown: Core.Subtitles.activeAt(cues, 1.5), lang: Core.Subtitles.langName('ar') }; });
      assert.deepEqual(sub, { cues: [[1, 2, 'Hi مرحبا']], shown: ['Hi مرحبا'], lang: 'Arabic' });
      assert.ok((await app.cardCount()) > 0, 'cards are on screen');
      await app.press('Down');
      await app.press('Right');
      assert.equal(await app.evaluate(() => document.querySelectorAll('.tv-focus').length), 1, 'the D-pad moved a focus ring');
      app.assertNoErrors({ allow: EXPECTED_ENGINE_NOISE });
    });

    test('search finds a title, and a movie plays', async () => {
      await app.search('Midnight Harbor');
      assert.ok((await app.cardTitles()).some((t) => /Midnight Harbor/.test(t)), 'the title is found');
      await app.tap(app.card('Midnight Harbor'));
      await app.waitPlaying({ minTime: 1 });
      assert.equal(await app.isPlayerOpen(), true);
      await reset();
      assert.equal(await app.isPlayerOpen(), false, 'closed again');
    });

    test('a live channel plays: hls.js and mpegts.js are fetched lazily from vendor/ under file://', async () => {
      assert.deepEqual(await app.evaluate(() => [typeof Hls, typeof mpegts]), ['undefined', 'undefined'], 'neither library at boot');
      await app.section('live');
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0, null, { timeout: 15000 });
      await app.tap(app.page.locator('#list .ch').first());
      await app.waitPlaying({ minTime: 0.5, timeout: 40000 });
      // file:// requests leave no Resource Timing entries, but the loader's <script> elements stay in the page
      const loaded = await app.evaluate(() => ({ hls: typeof Hls, mpegts: typeof mpegts, srcs: [...document.scripts].map((s) => s.src).filter((s) => /\/vendor\//.test(s)) }));
      assert.deepEqual([loaded.hls, loaded.mpegts], ['function', 'object']);
      assert.ok(loaded.srcs.some((s) => s.startsWith('file:') && s.endsWith('/vendor/hls.min.js')), `hls.js came from vendor/ (${loaded.srcs})`);
      assert.ok(loaded.srcs.some((s) => s.startsWith('file:') && s.endsWith('/vendor/mpegts.js')), `mpegts.js came from vendor/ (${loaded.srcs})`);
      await reset();
      await app.section('vod');
    });

    test('both libraries work after loading from vendor/ (re-minified by ares-package when it was used)', async () => {
      const result = await app.evaluate(async (url) => {
        const hls = await LibraryLoader.load('hls');
        const mp = await LibraryLoader.load('mpegts');
        const out = { hls: Boolean(hls) && Hls.isSupported(), mpegts: Boolean(mp) && mpegts.isSupported(), mse: Boolean(mp) && Boolean(mpegts.getFeatureList().mseLivePlayback) };
        // hls.js has to parse a real playlist: that exercises its loader, parser and event emitter
        out.manifest = await new Promise((resolve) => {
          const player = new Hls({ enableWorker: false });
          const timer = setTimeout(() => { player.destroy(); resolve('timeout'); }, 10000);
          player.on(Hls.Events.MANIFEST_PARSED, (_e, data) => { clearTimeout(timer); player.destroy(); resolve(`levels:${data.levels.length}`); });
          player.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal && /manifest/i.test(data.details)) { clearTimeout(timer); player.destroy(); resolve(data.details); } });
          player.loadSource(url);
        });
        return out;
      }, manifestUrl);
      assert.deepEqual(result, { hls: true, mpegts: true, mse: true, manifest: 'levels:1' });
    });

    test('the Xtream login form works in the package too, and the whole session raised no uncaught error', async () => {
      const second = await h.openApp({ profile: 'tv', stack: fileStack(), browser, login: 'ui' });
      try {
        assert.equal(second.loginPath, 'ui');
        assert.ok((await second.cardCount()) > 0, 'the catalog loaded through the form');
        second.assertNoErrors({ allow: EXPECTED_ENGINE_NOISE });
      } finally {
        await second.close();
      }
      app.assertNoErrors({ allow: EXPECTED_ENGINE_NOISE });
    });
  });
}
