'use strict';
/* Test harness for the Streamline app: starts the synthetic provider and the app server, drives the app in system
 * Chrome with a faithful mobile / TV / desktop profile, and exposes input, throttling, metrics and error capture.
 *
 *   const h = require('../helpers/harness');
 *   const stack = await h.startStack({ size: 'small' });
 *   const app = await h.openApp({ profile: 'tv', stack });   // logged in to the demo account, catalog ready
 *   await app.press('Down'); await app.screenshot('after-down');
 *   await app.close(); await stack.stop();
 *
 * openApp() without a stack starts (and later stops) its own. Share one browser per test file with
 * `browser = await h.launchBrowser()` and pass { browser } to openApp.  Point the suite at another checkout with
 * { root } or the runners' --root flag (SL_ROOT). */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { PROFILES, PROFILE_NAMES, KEYS, profiles } = require('./profiles');
const { startStack, config, REPO, REPORTS } = require('./stack');
const { createInput } = require('./input');
const { sleep, waitUntil, withTimeout, median, percentile } = require('./util');

const SEL = {
  loader: '#appLoadingScreen',
  list: '#list',
  card: '#list .ch',
  cardTitle: '#list .ch b',
  hero: '#heroBanner',
  groups: '#groups',
  chip: '#groups .g',
  chipOn: '#groups .g.on',
  sections: '#sections .sec',
  section: (name) => `#sections .sec[data-sec="${name}"]`,
  count: (name) => `#cnt-${name}`,
  search: '#q',
  video: '#v',
  title: '#title',
  closePlayer: '#closePlayerBtn',
  favCurrent: '#favCur',
  loginDialog: '#dlg',
  loginServer: '#xs',
  loginUser: '#xu',
  loginPass: '#xp',
  loginSubmit: '#load',
  loginError: '#err',
  settingsButton: '#settingsBtn'
};
// Playwright can only send plain data into the page.
const PAGE_SEL = Object.fromEntries(Object.entries(SEL).filter(([, v]) => typeof v === 'string'));

const NETWORK_PRESETS = {
  slow3g: { latency: 400, down: (500 * 1024) / 8, up: (500 * 1024) / 8 },
  fast3g: { latency: 150, down: (1.6 * 1024 * 1024) / 8, up: (750 * 1024) / 8 },
  '4g': { latency: 40, down: (9 * 1024 * 1024) / 8, up: (9 * 1024 * 1024) / 8 }
};

const BROWSER_ARGS = [
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  '--disable-extensions',
  '--disable-background-networking',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=Translate,MediaRouter',
  '--force-color-profile=srgb',
  '--enable-precise-memory-info'
];

const READY_TIMEOUT = { tiny: 30000, small: 30000, default: 60000, huge: 180000 };

/** Runs inside every page before any app script: seeds storage once per tab, seeds Math.random, records perf signals. */
function pageInstrumentation({ seed, seedRandom, flag }) {
  try {
    if (!sessionStorage.getItem(flag)) {
      sessionStorage.setItem(flag, '1');
      for (const [key, value] of Object.entries(seed)) {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));
      }
    }
  } catch { /* opaque origin */ }
  if (seedRandom) {
    let a = 0x2f6e2b1;
    Math.random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const sl = (window.__sl = { longTasks: [], fcp: 0, lcp: 0, cls: 0, rejections: [], frames: null, marks: {} });
  const observe = (type, onEntries) => {
    try { new PerformanceObserver((list) => onEntries(list.getEntries())).observe({ type, buffered: true }); } catch { /* unsupported */ }
  };
  observe('longtask', (entries) => entries.forEach((e) => sl.longTasks.push({ start: e.startTime, duration: e.duration })));
  observe('paint', (entries) => entries.forEach((e) => { if (e.name === 'first-contentful-paint') sl.fcp = e.startTime; }));
  observe('largest-contentful-paint', (entries) => entries.forEach((e) => { sl.lcp = e.startTime; }));
  observe('layout-shift', (entries) => entries.forEach((e) => { if (!e.hadRecentInput) sl.cls += e.value; }));
  window.addEventListener('unhandledrejection', (e) => sl.rejections.push(String((e.reason && (e.reason.stack || e.reason.message)) || e.reason)));
  // Registered before any app script, so it runs before the app's own capturing key handlers.
  window.addEventListener('keydown', (e) => { sl.lastKey = e.timeStamp; }, true);

  // Boot marks (ms since navigation start): first catalog cards on screen, and the whole catalog loaded.
  const watchBoot = () => {
    const filled = (name) => { const el = document.getElementById(`cnt-${name}`); const t = el ? el.textContent.trim() : ''; return t !== '' && t !== '0'; };
    const check = () => {
      const now = performance.now();
      if (!sl.marks.firstCards && document.querySelector('#list .ch')) sl.marks.firstCards = now;
      const loader = document.getElementById('appLoadingScreen');
      if (!sl.marks.catalogReady && sl.marks.firstCards && !(loader && !loader.hidden) && filled('vod') && filled('series') && filled('live')) sl.marks.catalogReady = now;
      if (sl.marks.catalogReady) observer.disconnect();
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  };
  watchBoot();
}

/** Event-loop lag: a 50 ms timer whose lateness is recorded (opt-in with { lag: true }; read it with app.lag()). */
function lagSampler() {
  const lag = { max: 0, over100: 0, over500: 0, samples: 0 };
  window.__slLag = lag;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - 50;
    last = now;
    lag.samples++;
    if (late > lag.max) lag.max = late;
    if (late > 100) lag.over100++;
    if (late > 500) lag.over500++;
  }, 50);
}

async function launchBrowser({ headed = config().headed, args = [] } = {}) {
  return chromium.launch({ channel: 'chrome', headless: !headed, args: [...BROWSER_ARGS, ...args] });
}

const IGNORED_ERRORS = [/Failed to load resource/i, /net::ERR_/i];

async function openApp(opts = {}) {
  const cfg = config();
  const profile = PROFILES[opts.profile || 'desktop'];
  if (!profile) throw new Error(`Unknown profile "${opts.profile}" (use ${PROFILE_NAMES.join(', ')})`);
  const login = opts.login || 'auto';
  const stack = opts.stack || (await startStack({ size: opts.size, root: opts.root, faults: opts.faults }));
  const ownsStack = !opts.stack;
  const ownsBrowser = !opts.browser;
  let browser = opts.browser;
  let context;
  let closed = false;

  const cleanup = async () => {
    if (context) await withTimeout(context.close(), 8000, 'context.close').catch(() => {});
    if (ownsBrowser && browser) await withTimeout(browser.close(), 10000, 'browser.close').catch(() => {});
    if (ownsStack) await stack.stop();
  };

  try {
    if (!browser) browser = await launchBrowser({ headed: opts.headed });
    const seed = { ...profile.seed, ...(opts.storage || {}) };
    if (login !== 'ui' && login !== 'none') seed.xtMeta = { s: stack.mockUrl, u: stack.creds.username, p: stack.creds.password };
    context = await browser.newContext({
      viewport: opts.viewport || profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor,
      isMobile: profile.isMobile,
      hasTouch: profile.hasTouch,
      userAgent: profile.userAgent(browser.version()),
      locale: opts.locale || 'en-US',
      colorScheme: opts.colorScheme || 'dark',
      timezoneId: opts.timezone || 'UTC',
      reducedMotion: opts.reducedMotion,
      serviceWorkers: 'block'
    });
    await context.addInitScript(pageInstrumentation, { seed, seedRandom: opts.seedRandom !== false, flag: '__sl_seeded' });
    if (opts.lag) await context.addInitScript(lagSampler);
    // Extra page-side setup that must run before any app script (break a browser API, fill storage...): fn or { fn, arg }.
    for (const script of [].concat(opts.initScripts || [])) await (typeof script === 'function' ? context.addInitScript(script) : context.addInitScript(script.fn, script.arg));
    // Anything else that must be in place before the first navigation (request rewriting for experiments...).
    if (opts.setup) await opts.setup(context);
    // Keeps fuzzing away from the real internet (subtitle lookups, update checks): only this machine is reachable.
    if (opts.isolate) await context.route((url) => /^https?:$/.test(url.protocol) && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname), (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await cdp.send('Network.enable');

    // ---- error + console capture ----
    const errors = [];
    const consoleLog = [];
    const dialogs = [];
    page.on('pageerror', (e) => errors.push({ type: 'pageerror', text: `${e.message}${e.stack ? `\n${e.stack}` : ''}`, at: Date.now() }));
    page.on('console', (m) => {
      consoleLog.push({ type: m.type(), text: m.text() });
      if (consoleLog.length > 500) consoleLog.shift();
      if (m.type() === 'error') errors.push({ type: 'console', text: m.text(), at: Date.now() });
    });
    page.on('crash', () => errors.push({ type: 'crash', text: 'page crashed', at: Date.now() }));
    page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });

    // ---- network accounting (encoded bytes by resource type) ----
    const net = { byType: {}, total: { count: 0, bytes: 0 } };
    const types = new Map();
    cdp.on('Network.responseReceived', (e) => types.set(e.requestId, e.type));
    cdp.on('Network.loadingFinished', (e) => {
      const type = types.get(e.requestId) || 'Other';
      types.delete(e.requestId);
      const slot = (net.byType[type] = net.byType[type] || { count: 0, bytes: 0 });
      slot.count++;
      slot.bytes += e.encodedDataLength;
      net.total.count++;
      net.total.bytes += e.encodedDataLength;
    });

    const input = createInput({ page, cdp, profile });
    const actions = [];
    const state = { cpu: 1, network: 'none' };
    const rootUrl = () => `${opts.startUrl || `${stack.appUrl}/${opts.basePath || ''}`}${profile.query}`; // basePath: a copy of the app served from a subfolder; startUrl: any other page (file://) for experiments
    const urlWith = (query) => (query ? `${rootUrl()}${profile.query ? '&' : '?'}${query}` : rootUrl());

    // ---- app-level helpers ----
    const video = () => page.evaluate((sel) => {
      const v = document.querySelector(sel);
      if (!v) return null;
      return {
        paused: v.paused, ended: v.ended, currentTime: v.currentTime, duration: v.duration, readyState: v.readyState,
        networkState: v.networkState, src: v.currentSrc || v.src || '', error: v.error ? `${v.error.code}:${v.error.message}` : '',
        width: v.videoWidth, height: v.videoHeight, muted: v.muted, volume: v.volume
      };
    }, SEL.video);

    const snapshot = () => page.evaluate((s) => {
      const text = (sel) => (document.querySelector(sel) ? document.querySelector(sel).textContent.trim() : '');
      const loader = document.querySelector(s.loader);
      const on = document.querySelector('#sections .sec.on');
      return {
        section: on ? on.dataset.sec : '',
        cards: document.querySelectorAll(s.card).length,
        chips: [...document.querySelectorAll(s.chip)].map((c) => c.textContent.trim()),
        activeChip: text(s.chipOn),
        query: document.querySelector(s.search) ? document.querySelector(s.search).value : '',
        title: text(s.title),
        counts: { history: text('#cnt-history'), vod: text('#cnt-vod'), series: text('#cnt-series'), live: text('#cnt-live') },
        loading: Boolean(loader && !loader.hidden),
        noMedia: document.body.classList.contains('no-media'),
        openDialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.id),
        body: document.body.className,
        theme: document.documentElement.dataset.theme || ''
      };
    }, PAGE_SEL);

    const waitFor = (fn, arg, { timeout = 15000, polling = 'raf' } = {}) => page.waitForFunction(fn, arg, { timeout, polling });

    /** The app asks for a failed stream again (RECONNECT: 5 times, 3 s apart) before it shows the error card. Tests of failures want the card at
     *  once, so every page the harness loads starts with that policy off; a test that wants it sets RECONNECT.attempts itself (see player-reconnect). */
    const quietReconnect = () => page.evaluate(() => { if (typeof RECONNECT !== 'undefined') RECONNECT.attempts = 0; }).catch(() => {});

    async function waitReady({ timeout = READY_TIMEOUT[stack.size] || 60000 } = {}) {
      await page.waitForFunction((s) => {
        const loader = document.querySelector(s.loader);
        if (loader && !loader.hidden) return false;
        const filled = (name) => { const t = ((document.querySelector(`#cnt-${name}`) || {}).textContent || '').trim(); return t !== '' && t !== '0'; };
        return filled('vod') && filled('series') && filled('live') && Boolean(document.querySelector(s.card));
      }, PAGE_SEL, { timeout, polling: 100 });
    }

    /** Sets the Xtream login fields without submitting (server / user / pass; omitted ones are left alone). */
    async function fillLogin({ server, user, pass } = {}) {
      const values = {};
      if (server !== undefined) values[SEL.loginServer] = server;
      if (user !== undefined) values[SEL.loginUser] = user;
      if (pass !== undefined) values[SEL.loginPass] = pass;
      await page.evaluate((v) => {
        for (const [sel, value] of Object.entries(v)) {
          const el = document.querySelector(sel);
          el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, values);
    }

    async function loginViaUi({ server = stack.mockUrl, user = stack.creds.username, pass = stack.creds.password } = {}) {
      await page.waitForSelector(`${SEL.loginDialog}[open]`, { timeout: 15000 });
      await fillLogin({ server, user, pass });
      await page.evaluate((sel) => document.querySelector(sel).click(), SEL.loginSubmit);
    }

    async function boot({ query } = {}) {
      await page.goto(urlWith(query), { waitUntil: 'domcontentloaded' });
      await quietReconnect();
      if (opts.ready === 'none' || login === 'none') return 'none';
      const timeout = opts.readyTimeout || READY_TIMEOUT[stack.size] || 60000;
      if (login === 'ui') {
        await loginViaUi();
        await waitReady({ timeout });
        await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 15000, polling: 50 });
        return 'ui';
      }
      try {
        await waitReady({ timeout: login === 'auto' ? Math.min(timeout, 20000) : timeout });
        return 'seed';
      } catch (err) {
        if (login !== 'auto') throw err;
      }
      // The seeded boot did not produce a catalog (storage format changed?): fall back to the real login form.
      await loginViaUi();
      await waitReady({ timeout });
      await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 15000, polling: 50 });
      return 'ui-fallback';
    }

    const api = {
      profile: profile.id,
      profileDef: profile,
      stack,
      browser,
      context,
      page,
      cdp,
      errors,
      consoleLog,
      dialogs,
      actions,
      SEL,
      loginPath: '',
      appUrl: stack.appUrl,
      mockUrl: stack.mockUrl,
      ...input,
      video,
      snapshot,
      waitFor,
      waitReady,
      /** Resolves when no <dialog> is open (the login dialog closes a little after the catalog first shows). */
      waitNoDialogs: ({ timeout = 15000 } = {}) => page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout, polling: 50 }),
      /** True when the page still answers within `timeout` (not crashed, not locked up) and has a document body. */
      async alive({ timeout = 4000 } = {}) {
        try { return await withTimeout(page.evaluate(() => Boolean(document.body) && document.readyState !== 'loading'), timeout, 'page.evaluate'); } catch { return false; }
      },
      /** Event-loop lag of the page (open with { lag: true }): { max, over100, over500, samples }; { reset: true } starts a new window. */
      lag: ({ reset = false } = {}) => page.evaluate((r) => {
        const l = window.__slLag;
        if (!l) return null;
        const out = { ...l };
        if (r) Object.assign(l, { max: 0, over100: 0, over500: 0, samples: 0 });
        return out;
      }, reset),
      /** What the viewer is left with: loader, cards, counts, open dialogs, toasts, the boot-failure card, ways forward. */
      view: async () => {
        await api.listSettled();
        return page.evaluate((s) => {
          const visible = (el) => Boolean(el) && !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
          const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
          const loader = document.querySelector(s.loader);
          const on = document.querySelector('#sections .sec.on');
          const dialogs = [...document.querySelectorAll('dialog[open]')].map((d) => d.id);
          const actions = [...document.querySelectorAll('#list .empty button, #list [data-open-xt]')].filter(visible).map(text);
          return {
            loader: Boolean(loader) && !loader.hidden,
            loaderText: loader && !loader.hidden ? text(loader) : '',
            cards: document.querySelectorAll(s.card).length,
            section: on ? on.dataset.sec : '',
            counts: Object.fromEntries(['history', 'vod', 'series', 'live'].map((n) => [n, text(document.querySelector(`#cnt-${n}`))])),
            dialogs,
            loginError: text(document.querySelector(s.loginError)),
            toasts: [...document.querySelectorAll('.sl-toast')].map(text),
            fatal: Boolean(document.querySelector('.sl-fatal')),
            offlineBanner: visible(document.querySelector('.sl-offline')),
            emptyState: text(document.querySelector('#list .empty .state-title')) || text(document.querySelector('#list .empty')),
            actions,
            skeleton: Boolean(document.querySelector('#list .sk')),
            noMedia: document.body.classList.contains('no-media')
          };
        }, PAGE_SEL);
      },
      fillLogin,
      loginViaUi,
      evaluate: (fn, arg) => page.evaluate(fn, arg),
      sleep,

      async reload({ ready = true } = {}) {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await quietReconnect();
        if (ready) await waitReady();
      },
      async goto(query = '', { ready = true } = {}) {
        await page.goto(urlWith(query), { waitUntil: 'domcontentloaded' });
        await quietReconnect();
        if (ready) await waitReady();
      },

      /** Wall-clock timing of an action, recorded in app.actions and returned. */
      async time(label, fn) {
        const start = performance.now();
        const result = await fn();
        const ms = performance.now() - start;
        actions.push({ label, ms });
        return { ms, result };
      },
      actionSummary() {
        const by = {};
        for (const a of actions) (by[a.label] = by[a.label] || []).push(a.ms);
        return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { n: v.length, median: median(v), p95: percentile(v, 95), max: Math.max(...v) }]));
      },

      // ---- profile-aware conveniences (selectors live in SEL) ----
      section: (name) => page.evaluate((sel) => document.querySelector(sel).click(), SEL.section(name)),
      /** Types a query the way the page sees it (value + input event) and waits for the debounced search to run (the list changes, or the search ran and
       *  found the list as it was: an identical write is skipped, so clearing an empty query or a query that normalises to the last one changes nothing). */
      async search(text, { wait = true, timeout = 15000 } = {}) {
        await api.listSettled(); // a chunk of the earlier list that is still being appended must not count as the re-render
        await page.evaluate(({ s, value }) => {
          const list = document.querySelector(s.list);
          window.__slListChanged = false;
          if (window.__slListObserver) window.__slListObserver.disconnect();
          window.__slListObserver = new MutationObserver(() => { window.__slListChanged = true; });
          window.__slListObserver.observe(list, { childList: true });
          const q = document.querySelector(s.search);
          q.value = value;
          q.dispatchEvent(new Event('input', { bubbles: true }));
        }, { s: PAGE_SEL, value: text });
        // qTimer is the app's pending search (null once it has run); an app without one (an old export) is waited for by the list alone
        if (wait) await page.waitForFunction(() => window.__slListChanged || (typeof qTimer !== 'undefined' && qTimer === null), null, { timeout, polling: 50 });
      },
      clearSearch: () => api.search(''),
      /** Completes the list: the app paints a long list's first cards at once and the rest in idle chunks, up to a few screens, then on demand
       *  (js/list-chunks.js). Counting readers call this first, as scrolling to the end would; an app without chunks (an old export) is complete already. */
      listSettled: () => page.evaluate(() => { if (typeof listTail !== 'undefined') listTail.flush(Infinity); }).catch(() => {}),
      async cardTitles() {
        await api.listSettled();
        return page.$$eval(SEL.cardTitle, (els) => els.map((e) => e.firstChild && e.firstChild.nodeType === 3 ? e.firstChild.textContent.trim() : e.textContent.trim()));
      },
      /** Category chips (or season chips inside a series): [{ name, count, on }]. */
      chips: () => page.$$eval(SEL.chip, (els) => els.filter((e) => e.dataset.g !== undefined || e.dataset.sn !== undefined).map((e) => {
        const span = e.querySelector('span');
        return { name: e.dataset.g !== undefined ? e.dataset.g : e.dataset.sn, count: span ? Number(span.textContent.replace(/[^\d]/g, '')) : null, on: e.classList.contains('on') };
      })),
      activeSection: () => page.evaluate(() => { const on = document.querySelector('#sections .sec.on'); return on ? on.dataset.sec : ''; }),
      chip: (name) => page.locator(`${SEL.chip}[data-g="${name.replace(/"/g, '\\"')}"]`).first(),
      async cardCount() {
        await api.listSettled();
        return page.locator(SEL.card).count();
      },
      card: (title) => page.locator(SEL.card).filter({ has: page.locator('b', { hasText: title }) }).first(),
      async waitPlaying({ minTime = 1, timeout = 30000 } = {}) {
        await page.waitForFunction(({ sel, minTime: min }) => {
          const v = document.querySelector(sel);
          return Boolean(v) && !v.paused && v.currentTime >= min && v.readyState >= 2;
        }, { sel: SEL.video, minTime }, { timeout, polling: 100 });
      },
      back() {
        if (profile.id === 'tv') return input.press('Back');
        if (profile.id === 'desktop') return input.press('Escape');
        return page.evaluate(() => history.back());
      },
      isPlayerOpen: () => page.evaluate(() => !document.body.classList.contains('no-media')),
      /** Closes the player the way a user of this profile does: desktop has a Close button, TV and mobile press Back. */
      async closePlayerUi() {
        if (profile.id === 'desktop') {
          await page.click(SEL.closePlayer);
          return;
        }
        for (let i = 0; i < 5 && (await api.isPlayerOpen()); i++) {
          await api.back();
          // The app ignores a second Back within 250 ms, so give each press room to take effect.
          await page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 450 }).catch(() => {});
        }
      },

      // ---- environment control ----
      async throttle({ cpu = 1, network = 'none' } = {}) {
        state.cpu = cpu;
        state.network = network;
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: Math.max(1, cpu) });
        const preset = typeof network === 'string' ? NETWORK_PRESETS[network] : network;
        if (network === 'offline') await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        else if (!preset) await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        else await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: preset.latency, downloadThroughput: preset.down, uploadThroughput: preset.up });
      },
      setOffline: (offline) => api.throttle({ cpu: state.cpu, network: offline ? 'offline' : 'none' }),
      /** Aborts every request that goes to the provider (through the app's /proxy or directly) while static files still load. */
      async blockApi(on = true) {
        await context.unroute('**/*').catch(() => {});
        if (!on) return;
        await context.route('**/*', (route) => {
          const url = route.request().url();
          if (url.includes('/proxy?') || url.startsWith(stack.mockUrl)) return route.abort('connectionrefused');
          return route.continue();
        });
      },
      async rotate(orientation) {
        const landscape = orientation === 'landscape';
        const { width, height } = profile.viewport;
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: landscape ? height : width,
          height: landscape ? width : height,
          deviceScaleFactor: profile.deviceScaleFactor,
          mobile: profile.isMobile,
          screenOrientation: { type: landscape ? 'landscapePrimary' : 'portraitPrimary', angle: landscape ? 90 : 0 }
        });
      },
      resize: (width, height) => page.setViewportSize({ width, height }),
      /** Fakes the page-visibility API (headless pages are always visible) and fires visibilitychange. */
      setVisibility: (visibility) => page.evaluate((v) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => v === 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event(v === 'hidden' ? 'blur' : 'focus'));
      }, visibility),

      // ---- measurement ----
      /** Heap, DOM nodes, listeners, layout counts, long tasks and paint timings. gc: collect garbage first. */
      async metrics({ gc = false } = {}) {
        if (gc) { await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage'); }
        const { metrics } = await cdp.send('Performance.getMetrics');
        const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
        const sl = await page.evaluate(() => ({ longTasks: window.__sl.longTasks, fcp: window.__sl.fcp, lcp: window.__sl.lcp, cls: window.__sl.cls, rejections: window.__sl.rejections.length })).catch(() => ({ longTasks: [], fcp: 0, lcp: 0, cls: 0, rejections: 0 }));
        const total = sl.longTasks.reduce((n, t) => n + t.duration, 0);
        return {
          heapUsed: m.JSHeapUsedSize,
          heapTotal: m.JSHeapTotalSize,
          nodes: m.Nodes,
          listeners: m.JSEventListeners,
          documents: m.Documents,
          layoutCount: m.LayoutCount,
          styleRecalcCount: m.RecalcStyleCount,
          layoutMs: m.LayoutDuration * 1000,
          styleMs: m.RecalcStyleDuration * 1000,
          scriptMs: m.ScriptDuration * 1000,
          taskMs: m.TaskDuration * 1000,
          longTasks: { count: sl.longTasks.length, totalMs: total, blockingMs: sl.longTasks.reduce((n, t) => n + Math.max(0, t.duration - 50), 0), maxMs: sl.longTasks.reduce((n, t) => Math.max(n, t.duration), 0) },
          fcp: sl.fcp,
          lcp: sl.lcp,
          cls: sl.cls,
          rejections: sl.rejections
        };
      },
      network: () => ({ total: { ...net.total }, byType: JSON.parse(JSON.stringify(net.byType)) }),
      resetNetwork() { net.total = { count: 0, bytes: 0 }; for (const k of Object.keys(net.byType)) delete net.byType[k]; },
      /** Boot marks recorded in the page, in ms since navigation start: fcp, lcp, firstCards, catalogReady. */
      bootMarks: () => page.evaluate(() => ({ fcp: window.__sl.fcp, lcp: window.__sl.lcp, ...window.__sl.marks })),
      /** Decoded sizes of the same-origin resources the page loaded, grouped by kind. */
      resources: () => page.evaluate(() => {
        const out = { scriptBytes: 0, styleBytes: 0, appScriptBytes: 0, vendorScriptBytes: 0, scripts: 0, styles: 0, requests: 0 };
        for (const r of performance.getEntriesByType('resource')) {
          out.requests++;
          if (r.initiatorType === 'script' || /\.js(\?|$)/.test(r.name)) {
            out.scripts++;
            out.scriptBytes += r.decodedBodySize;
            if (/\/node_modules\/|\/vendor\//.test(r.name)) out.vendorScriptBytes += r.decodedBodySize;
            else out.appScriptBytes += r.decodedBodySize;
          } else if (/\.css(\?|$)/.test(r.name)) {
            out.styles++;
            out.styleBytes += r.decodedBodySize;
          }
        }
        return out;
      }),
      /** Resolves once the full catalog has been written to the app's IndexedDB cache (so a reload is a warm boot). */
      async waitPersisted({ timeout = 30000 } = {}) {
        await page.waitForFunction(async () => {
          if (!indexedDB.databases) return true;
          const dbs = await indexedDB.databases();
          if (!dbs.some((d) => d.name === 'streamline_cache_db')) return false;
          return new Promise((resolve) => {
            const req = indexedDB.open('streamline_cache_db');
            req.onerror = () => resolve(false);
            req.onsuccess = () => {
              const db = req.result;
              try {
                if (!db.objectStoreNames.contains('kv')) { db.close(); return resolve(false); }
                const get = db.transaction('kv').objectStore('kv').get('catalogV3');
                get.onsuccess = () => { db.close(); resolve(Boolean(get.result)); };
                get.onerror = () => { db.close(); resolve(false); };
              } catch { db.close(); resolve(false); }
            };
          });
        }, null, { timeout, polling: 250 });
      },
      /** Runs `fn` while sampling requestAnimationFrame; returns frame stats (jank = frames over 50 ms). */
      async measureFrames(fn) {
        await page.evaluate(() => {
          const f = (window.__sl.frames = { running: true, last: 0, deltas: [] });
          const tick = (ts) => { if (!f.running) return; if (f.last) f.deltas.push(ts - f.last); f.last = ts; requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        });
        let result;
        try { result = await fn(); } finally { /* stats are collected below either way */ }
        const deltas = await page.evaluate(() => { window.__sl.frames.running = false; return window.__sl.frames.deltas; });
        const total = deltas.reduce((n, d) => n + d, 0);
        return {
          result,
          frames: deltas.length,
          over50: deltas.filter((d) => d > 50).length,
          over100: deltas.filter((d) => d > 100).length,
          maxMs: deltas.length ? Math.max(...deltas) : 0,
          p95Ms: percentile(deltas, 95),
          fps: total ? (deltas.length / total) * 1000 : 0
        };
      },

      // ---- artifacts ----
      async screenshot(name, { selector, fullPage = false, settle = true } = {}) {
        if (settle) {
          // Let the images in view finish loading so the picture looks like the real thing.
          await page.waitForFunction(() => [...document.images].every((i) => {
            const r = i.getBoundingClientRect();
            return i.complete || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth;
          }), null, { timeout: 3000 }).catch(() => {});
        }
        const dir = path.join(REPORTS, 'shots', cfg.label || 'adhoc');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${profile.id}-${String(name).replace(/[^\w.-]+/g, '_')}.png`);
        if (selector) await page.locator(selector).first().screenshot({ path: file });
        else await page.screenshot({ path: file, fullPage });
        return file;
      },

      // ---- errors ----
      /** Uncaught page errors and console errors (resource-load failures excluded unless asked for). */
      takeErrors({ includeResources = false } = {}) {
        const out = errors.splice(0).filter((e) => includeResources || !IGNORED_ERRORS.some((re) => re.test(e.text)));
        return out;
      },
      /** Throws if the page raised an uncaught error or logged console.error since the last check. */
      assertNoErrors({ allow = [] } = {}) {
        const bad = api.takeErrors().filter((e) => !allow.some((re) => re.test(e.text)));
        if (bad.length) throw new Error(`Page errors (${bad.length}):\n${bad.map((e) => `[${e.type}] ${e.text}`).join('\n')}`);
      },

      async close() {
        if (closed) return;
        closed = true;
        await cleanup();
      }
    };

    if (opts.throttle) await api.throttle(opts.throttle);
    api.loginPath = await boot({ query: opts.query });
    return api;
  } catch (err) {
    closed = true;
    await cleanup();
    throw err;
  }
}

module.exports = { startStack, openApp, launchBrowser, profiles, config, SEL, KEYS, PROFILES, NETWORK_PRESETS, REPO, REPORTS, sleep, waitUntil, withTimeout, median, percentile };
