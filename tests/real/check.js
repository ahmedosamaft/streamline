'use strict';
/* Manual smoke test against a REAL IPTV provider (never part of CI or any runner: nothing under tests/e2e, robust or unit
 * globs this file). It logs in through the real login form, loads the real catalog, switches tabs, searches, opens a series,
 * moves with the D-pad and plays ONE movie for a few seconds, under the profile and CPU throttle you ask for.
 *
 *   $env:SL_REAL_PW = '<password>'                       # required; typed into the form, never printed, never written to disk
 *   $env:SL_REAL_SERVER = 'http://host:port'             # optional: otherwise the form's own prefilled server is used
 *   $env:SL_REAL_USER = '<user>'                         # optional: otherwise the form's prefilled user is used
 *   node tests/real/check.js [--profile tv|mobile|desktop] [--cpu 6] [--play 0|1] [--next 0|1] [--reconnect 0|1] [--label NAME] [--root DIR] [--ipk FILE]
 *
 * --next 1 also plays two episodes of a real series one after the other, the second through the Next episode button.
 * --reconnect 1 plays a real movie, breaks the stream (the media element's error event) and checks that the app asks for it again and carries on where it stopped.
 *
 * --ipk runs the packaged LG bundle from file:// (the way the TV loads it): the .ipk is extracted with pure Node and opened with
 * a Web0S user agent and the flags that mimic the webOS web view. Without it the app is served by server.js on a free port.
 * ONE stream at a time: an IPTV account usually allows a single connection, so do not run this while anyone is watching.
 * Screenshots go to tests/reports/real/<label>/ (git-ignored). Every printed line passes through mask(). */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');
const { PROFILES } = require('../helpers/profiles');
const { startAppServer, REPO } = require('../helpers/stack');
const { extractIpk } = require('../helpers/package-tv');

const PW = process.env.SL_REAL_PW || '';
if (!PW) {
  console.error('Set SL_REAL_PW (the account password) first. See the header of tests/real/check.js.');
  process.exit(2);
}

function parseArgs(argv) {
  const out = { profile: 'tv', cpu: 1, play: 1, next: 0, reconnect: 0, label: 'real', root: REPO, ipk: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    out[key] = ['cpu', 'play', 'next', 'reconnect'].includes(key) ? Number(argv[++i]) : argv[++i];
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const profile = PROFILES[args.profile];
if (!profile) { console.error(`Unknown profile "${args.profile}"`); process.exit(2); }

const OUT = path.join(REPO, 'tests', 'reports', 'real', args.label);
fs.mkdirSync(OUT, { recursive: true });

const mask = (s) => String(s)
  .split(PW).join('***')
  .replace(/\/(movie|series|live|timeshift|streaming)\/[^/\s"']+\/[^/\s"']+\//g, '/$1/***/***/')
  .replace(/([?&](?:username|password|pass|token|url)=)[^&\s"']+/gi, '$1***');
const log = (obj) => console.log(mask(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

async function main() {
  let server = null;
  let appUrl;
  const chromeArgs = ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--enable-precise-memory-info', '--disable-extensions'];
  if (args.ipk) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-real-ipk-'));
    extractIpk(path.resolve(args.ipk), dir);
    const index = path.join(dir, 'usr', 'palm', 'applications', 'com.streamline.iptv', 'index.html');
    appUrl = `file:///${index.replace(/\\/g, '/')}`;
    chromeArgs.push('--allow-file-access-from-files', '--disable-web-security');
  } else {
    server = await startAppServer(path.resolve(args.root));
    appUrl = `${server.url}/`;
  }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: chromeArgs });
  const errors = [];
  try {
    const context = await browser.newContext({
      viewport: profile.viewport, deviceScaleFactor: profile.deviceScaleFactor, isMobile: profile.isMobile, hasTouch: profile.hasTouch,
      userAgent: profile.userAgent(browser.version()), locale: 'en-US', serviceWorkers: 'block'
    });
    if (Object.keys(profile.seed).length) {
      await context.addInitScript((seed) => { for (const [k, v] of Object.entries(seed)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(v)); }, profile.seed);
    }
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
    const out = { profile: args.profile, cpu: args.cpu, app: args.ipk ? 'packaged ipk (file://)' : 'server.js' };
    const shot = (name) => page.screenshot({ path: path.join(OUT, `${args.profile}-${name}.png`) }).catch(() => {});
    const counts = () => page.evaluate(() => ({ vod: document.querySelector('#cnt-vod')?.textContent, series: document.querySelector('#cnt-series')?.textContent, live: document.querySelector('#cnt-live')?.textContent }));
    const ready = (timeout = 150000) => page.waitForFunction(() => {
      const n = (id) => +((document.querySelector(`#cnt-${id}`)?.textContent || '').replace(/[^0-9]/g, '') || 0);
      const loader = document.querySelector('#appLoadingScreen');
      return n('vod') > 0 && n('series') > 0 && n('live') > 0 && (!loader || loader.hidden) && document.querySelector('#list .ch');
    }, null, { timeout, polling: 100 });
    const click = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);

    // ---- first run: the real login form ----
    await page.goto(appUrl + profile.query, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#dlg[open]', { timeout: 20000 });
    if (process.env.SL_REAL_SERVER) await page.fill('#xs', process.env.SL_REAL_SERVER);
    if (process.env.SL_REAL_USER) await page.fill('#xu', process.env.SL_REAL_USER);
    out.formPrefilled = await page.evaluate(() => ({ server: Boolean(document.querySelector('#xs').value), user: Boolean(document.querySelector('#xu').value) }));
    await page.fill('#xp', PW);
    let t = Date.now();
    await click('#load');
    await ready();
    out.firstLoadMs = Date.now() - t;
    out.counts = await counts();
    await shot('01-after-login');
    await sleep(6000); // let the catalog reach the cache

    // ---- warm boot with the real catalog, under the throttle ----
    if (args.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: args.cpu });
    const warm = [];
    for (let i = 0; i < 2; i++) {
      t = Date.now();
      await page.goto(appUrl + profile.query, { waitUntil: 'domcontentloaded' });
      await ready();
      warm.push(Date.now() - t);
    }
    out.warmReadyMs = warm;
    out.heapMB = await page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1048576));
    out.domNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
    await shot('02-home-warm');

    // ---- tabs ----
    const timeSwitch = async (sec) => {
      const a = Date.now();
      await click(`#sections .sec[data-sec="${sec}"]`);
      await page.waitForFunction((s) => document.querySelector('#sections .sec.on')?.dataset.sec === s && document.querySelector('#list .ch, #list .state, #list .row-sec'), sec, { timeout: 30000, polling: 50 }).catch(() => {});
      await page.evaluate(raf2);
      return Date.now() - a;
    };
    const tabs = {};
    for (const sec of ['series', 'live', 'vod', 'history', 'vod', 'series', 'live']) {
      tabs[sec] = Math.max(tabs[sec] || 0, await timeSwitch(sec));
      await sleep(400);
    }
    out.tabSwitchMs = tabs;
    await timeSwitch('series');
    out.seriesDefaultChip = await page.evaluate(() => document.querySelector('#groups .g.on')?.textContent.replace(/\d+$/, '').trim());
    await shot('03-series');
    await timeSwitch('live');
    await shot('04-live');

    // ---- search: the page sees value + input events, like the harness and like the TV's own keyboard ----
    const setQ = (value) => page.evaluate((v) => { const q = document.querySelector('#q'); q.value = v; q.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    await timeSwitch('vod');
    out.search = {};
    for (const q of ['man', 'love', 'midnigt']) {
      await setQ('');
      await sleep(500);
      const a = Date.now();
      for (let i = 1; i <= q.length; i++) { await setQ(q.slice(0, i)); await sleep(90); }
      await page.waitForFunction(() => /Results for|No /.test(document.querySelector('#list')?.textContent || ''), null, { timeout: 30000, polling: 50 }).catch(() => {});
      await sleep(300);
      out.search[q] = { ms: Date.now() - a, cards: await page.evaluate(() => document.querySelectorAll('#list .ch').length) };
      if (q === 'man') await shot('05-search');
    }
    await setQ('');
    await sleep(600);

    // ---- a series: the first one that has episodes (a slow or empty one is skipped and reported) ----
    await timeSwitch('series');
    out.seriesTries = [];
    for (let i = 0; i < 6; i++) {
      t = Date.now();
      const opened = await page.evaluate((n) => { const c = document.querySelectorAll('#list .ch')[n]; if (!c) return false; c.click(); return true; }, i);
      if (!opened) break;
      await page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0 || /Couldn|No episodes|Reconnect/i.test(document.querySelector('#list')?.textContent || ''), null, { timeout: 45000, polling: 100 }).catch(() => {});
      await sleep(400);
      const rec = await page.evaluate(() => ({ rows: document.querySelectorAll('#list .ch').length, seasons: document.querySelectorAll('#groups .g').length, state: (document.querySelector('#list .state')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) }));
      out.seriesTries.push({ ms: Date.now() - t, ...rec });
      if (rec.rows > 0) await shot('06-series-detail');
      await click('#backSeries');
      await sleep(600);
      if (rec.rows > 0) break;
    }

    // ---- D-pad (TV): key to painted frame ----
    if (args.profile === 'tv') {
      await timeSwitch('vod');
      await sleep(800);
      const lat = [];
      for (let i = 0; i < 15; i++) {
        const a = Date.now();
        await page.keyboard.press('ArrowDown');
        await page.evaluate(raf2);
        lat.push(Date.now() - a);
      }
      out.dpadMs = { median: median(lat), max: Math.max(...lat) };
      await shot('07-dpad');
    }

    // ---- one real movie, a few seconds ----
    if (args.play) {
      if (args.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); // measure the stream, not the throttle
      await timeSwitch('vod');
      const title = await page.evaluate(() => (document.querySelector('#list .ch b')?.textContent || '').trim());
      t = Date.now();
      await click('#list .row-strip .ch, #list .ch');
      const played = await page.waitForFunction(() => { const v = document.querySelector('#v'); return v && v.currentTime > 2.5 && !v.paused; }, null, { timeout: 60000, polling: 200 }).then(() => true).catch(() => false);
      out.movie = {
        title: title.slice(0, 40), played, startMs: Date.now() - t,
        video: await page.evaluate(() => { const v = document.querySelector('#v'); return v ? { t: +v.currentTime.toFixed(1), w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.code : 0 } : null; })
      };
      await sleep(1500);
      await shot('08-playing');
      await click('#closePlayerBtn');
      await sleep(1200);
      out.streamClosed = await page.evaluate(() => { const v = document.querySelector('#v'); return !v || v.paused; });
      await timeSwitch('history');
      await sleep(600);
      out.historyRowCentres = await page.evaluate(() => [...document.querySelectorAll('#list .ch')].slice(0, 3).map((row) => {
        const c = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return Math.round(b.top + b.height / 2); };
        return { row: c(row), tx: c(row.querySelector('.tx')), star: c(row.querySelector('.star')), del: c(row.querySelector('.del-h')) };
      }));
      await shot('09-history');
    }

    // ---- the Next episode button on a real series: two episodes, one stream at a time ----
    if (args.next) {
      if (args.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); // measure the stream, not the throttle
      await timeSwitch('series');
      out.nextEpisode = { opened: false };
      const playing = (min) => page.waitForFunction((m) => { const v = document.querySelector('#v'); return v && v.currentTime > m && !v.paused; }, min, { timeout: 60000, polling: 200 }).then(() => true).catch(() => false);
      const title = () => page.evaluate(() => (document.querySelector('#title')?.textContent || '').trim());
      for (let i = 0; i < 6 && !out.nextEpisode.opened; i++) {
        const opened = await page.evaluate((n) => { const c = document.querySelectorAll('#list .ch')[n]; if (!c) return false; c.click(); return true; }, i);
        if (!opened) break;
        await page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 1 || /Couldn|No episodes|Reconnect/i.test(document.querySelector('#list')?.textContent || ''), null, { timeout: 45000, polling: 100 }).catch(() => {});
        if (await page.evaluate(() => document.querySelectorAll('#list .ch').length) < 2) { await click('#backSeries'); await sleep(600); continue; }
        out.nextEpisode.opened = true;
        t = Date.now();
        await click('#list .ch');
        out.nextEpisode.firstPlayed = await playing(2.5);
        out.nextEpisode.first = (await title()).slice(0, 60);
        await page.waitForFunction(() => !document.querySelector('#nextEpBtn').hidden, null, { timeout: 15000 }).catch(() => {});
        out.nextEpisode.offered = await page.evaluate(() => ({ actions: !document.querySelector('#nextEpBtn').hidden, bar: !document.querySelector('#fsNextBtn').hidden }));
        await shot('10-next-offered');
        const before = out.nextEpisode.first;
        await click('#nextEpBtn');
        await page.waitForFunction((was) => (document.querySelector('#title')?.textContent || '').trim() !== was, before, { timeout: 15000 }).catch(() => {});
        out.nextEpisode.secondPlayed = await playing(2.5);
        out.nextEpisode.second = (await title()).slice(0, 60);
        await shot('11-next-playing');
        await click('#closePlayerBtn');
        await sleep(1200);
        out.nextEpisode.streamClosed = await page.evaluate(() => { const v = document.querySelector('#v'); return !v || v.paused; });
        await click('#backSeries').catch(() => {});
      }
    }

    // ---- a stream that breaks while it plays is asked for again and carries on where it stopped (the connection drop is the media element's error event) ----
    if (args.reconnect) {
      if (args.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await timeSwitch('vod');
      const movie = await page.evaluate(() => (document.querySelector('#list .ch b')?.textContent || '').trim());
      await click('#list .row-strip .ch, #list .ch');
      const started = await page.waitForFunction(() => { const v = document.querySelector('#v'); return v && v.currentTime > 4 && !v.paused; }, null, { timeout: 60000, polling: 200 }).then(() => true).catch(() => false);
      const stoppedAt = await page.evaluate(() => document.querySelector('#v').currentTime);
      await page.evaluate(() => {
        window.__plays = [];
        const real = play;
        play = function (c, o) { window.__plays.push({ reconnect: Boolean(o && o.reconnect), resumeAt: o && o.resumeAt ? Math.round(o.resumeAt * 10) / 10 : null }); return real.apply(this, arguments); };
        document.querySelector('#v').dispatchEvent(new Event('error'));
      });
      const t1 = Date.now();
      const said = await page.waitForFunction(() => /Reconnecting/.test(document.querySelector('#msg').textContent), null, { timeout: 5000, polling: 25 }).then(() => true).catch(() => false);
      await shot('12-reconnecting');
      const resumed = await page.waitForFunction((s) => { const v = document.querySelector('#v'); return v && !v.paused && v.currentTime >= s - 1 && document.querySelector('#msg').dataset.state === 'ready'; }, stoppedAt, { timeout: 90000, polling: 200 }).then(() => true).catch(() => false);
      out.reconnect = {
        movie: movie.slice(0, 40), started, stoppedAt: +stoppedAt.toFixed(1), said, resumed, backAfterMs: Date.now() - t1,
        plays: await page.evaluate(() => window.__plays),
        video: await page.evaluate(() => { const v = document.querySelector('#v'); return v ? { t: +v.currentTime.toFixed(1), w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.code : 0 } : null; })
      };
      await shot('13-reconnected');
      await click('#closePlayerBtn');
      await sleep(1200);
      out.reconnect.streamClosed = await page.evaluate(() => { const v = document.querySelector('#v'); return !v || v.paused; });
    }

    out.pageErrors = errors.map(mask);
    out.screenshots = OUT;
    log(out);
    if (errors.length) process.exitCode = 1;
  } finally {
    await browser.close();
    if (server) await server.stop();
  }
}

main().catch((e) => { console.error(mask(e.stack || e.message).slice(0, 800)); process.exit(1); });
