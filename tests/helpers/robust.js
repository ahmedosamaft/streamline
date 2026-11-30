'use strict';
/* Shared pieces of the robustness suite: the contract every failure is held to (the page is alive, nothing spins for
 * ever, the viewer can do something, the failure is explained), and ways of breaking the world around the app
 * (storage, IndexedDB, connectivity) as init scripts that run before any app script. */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { sleep } = require('./util');

const FAILURE_WORDS = /fail|could not|couldn.t|can.t|cannot|error|unavailable|timed out|refus|offline|denied|blocked|invalid|interrupted|too long|not json|unusable/i;

/** Console errors the playback libraries (mpegts.js, hls.js) print themselves when a stream request fails: expected whenever a test breaks streams. */
const PLAYER_NOISE = [/\[(IOController|TransmuxingController|MSEController|MPEG-TS|FLVDemuxer)\]/i, /Loader error/i, /HttpStatusCode/i, /hls\.js/i, /MediaError|media element error/i, /Unsupported media type|Non MPEG-TS/i];

/** The app's own log: [{ level, message, details }]. */
const appLogs = (app) => app.evaluate(() => uiLogs.map((e) => ({ level: e.level, message: e.message, details: e.details || '' })));

/** The number shown next to a tab (0 when empty or unreadable): "200", "2,000" or an abbreviation such as "32k". */
const count = (view, section) => {
  const m = /([\d.,]+)\s*([km])?/i.exec(String(view.counts[section] || ''));
  if (!m) return 0;
  const n = Number(m[1].replace(/,/g, '')) || 0;
  return Math.round(n * ({ k: 1e3, m: 1e6 }[(m[2] || '').toLowerCase()] || 1));
};

/**
 * Waits until the app has settled into something: the loading screen is gone and there is a catalog, an open dialog,
 * an empty state with a button, or the boot-failure card. Returns the view (plus `ms`); throws with the view if not.
 */
async function outcome(app, { timeout = 30000, minCards = 0 } = {}) {
  const start = Date.now();
  let view;
  for (;;) {
    view = await app.view();
    if (!view.loader && (view.cards > minCards || view.dialogs.length || view.actions.length || view.fatal)) return { ...view, ms: Date.now() - start };
    if (Date.now() - start > timeout) throw new Error(`The app did not settle within ${timeout} ms: ${JSON.stringify(view)}`);
    await sleep(100);
  }
}

/** The contract for every failure: alive, no spinner, no boot-failure card, and a way forward for the viewer. */
async function assertRecoverable(app, view) {
  assert.ok(await app.alive(), 'the page stopped answering');
  assert.equal(view.fatal, false, 'the boot-failure card appeared ("Streamline hit a problem while starting"): the app script died');
  assert.equal(view.loader, false, `the loading screen is still up (${view.loaderText})`);
  const forward = view.cards > 0 || view.dialogs.length > 0 || view.actions.length > 0;
  assert.ok(forward, `nothing the viewer can act on: ${JSON.stringify(view)}`);
}

/** With nothing to show, the failure must be explained somewhere: a toast, the login error, the empty state or the log. */
async function assertExplained(app, view) {
  if (view.cards > 0) return;
  const logs = await appLogs(app);
  const logged = logs.some((l) => /WARN|ERROR/.test(l.level) && FAILURE_WORDS.test(`${l.message} ${l.details}`));
  const shown = view.toasts.length > 0 || Boolean(view.loginError) || Boolean(view.emptyState);
  assert.ok(logged, `nothing was logged about the failure: ${JSON.stringify(logs.slice(-6))}`);
  assert.ok(shown, `nothing on screen explains the failure: ${JSON.stringify(view)}`);
}

/** Runs `fn` while sampling the event loop (open the app with { lag: true }); fails if the page froze for longer than `maxMs`. */
async function stayResponsive(app, fn, { maxMs = 400 } = {}) {
  await app.lag({ reset: true });
  const result = await fn();
  const lag = await app.lag();
  assert.ok(lag && lag.max <= maxMs, `the page froze for ${lag ? Math.round(lag.max) : '?'} ms (limit ${maxMs} ms, ${lag ? lag.over100 : '?'} stalls over 100 ms)`);
  return result;
}

/**
 * Waits until the startup refresh is over: the loading screen is gone, the provider has been asked for something and is
 * not being waited on any more, and nothing new has been asked for `calm` ms. Returns the final view.
 */
async function finished(app, { timeout = 60000, calm = 700 } = {}) {
  const start = Date.now();
  let calmSince = 0;
  for (;;) {
    const view = await app.view();
    const busy = view.loader || app.stack.pending() > 0 || app.stack.stats().total === 0;
    if (busy) calmSince = 0;
    else {
      if (!calmSince) calmSince = Date.now();
      if (Date.now() - calmSince >= calm) return view;
    }
    if (Date.now() - start > timeout) throw new Error(`The app is still busy after ${timeout} ms (pending ${app.stack.pending()}): ${JSON.stringify(view)}`);
    await sleep(100);
  }
}

/** Movies tab, search for the title, tap the first matching card (the default group does not list every title). */
async function pickMovie(app, title = 'Midnight Harbor') {
  await app.section('vod');
  await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod', null, { timeout: 10000 });
  await app.search(title);
  await app.tap(app.card(title));
}

/** What the app asked the provider for: { total, byAction: { get_vod_streams: 1, ... , 'get.php': 1 } } (images and streams excluded). */
function apiCalls(stack) {
  const byAction = {};
  let total = 0;
  for (const e of stack.stats().log) {
    let key = null;
    if (e.p.startsWith('/player_api.php')) key = /action=([^&]+)/.exec(e.p)?.[1] || 'auth';
    else if (e.p.startsWith('/get.php')) key = 'get.php';
    if (!key) continue;
    total++;
    byAction[key] = (byAction[key] || 0) + 1;
  }
  return { total, byAction };
}

/**
 * Page-side init scripts: pass them to openApp({ initScripts: [{ fn: INIT.lsFull }] }). They run before any app script,
 * after the harness has seeded the saved login. Arrow functions only: Playwright serialises them as source text.
 */
const INIT = {
  /** localStorage is filled to the brim with the browser's own quota logic: every further write fails. */
  lsFull: () => {
    let total = 0;
    let n = 0;
    for (let size = 1 << 20; size >= 8;) {
      try { localStorage.setItem(`__filler${n}`, 'x'.repeat(size)); n++; total += size; } catch { size >>= 1; }
    }
    window.__fillerChars = total;
  },
  /** Every localStorage write throws QuotaExceededError (reads keep working). */
  lsQuota: () => {
    Storage.prototype.setItem = function setItem() { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
  },
  /** Reading window.localStorage / sessionStorage throws, like a browser with site data blocked. */
  lsBlocked: () => {
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } });
    }
  },
  /** Writes raw strings (not JSON-encoded) into localStorage: arg { entries: { key: rawText } }. A write the quota refuses is skipped. */
  lsRaw: ({ entries }) => {
    for (const [key, raw] of Object.entries(entries)) {
      try { localStorage.setItem(key, raw); } catch { /* full */ }
    }
  },
  idbMissing: () => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
  },
  idbThrows: () => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, get() { throw new DOMException('Access is denied.', 'SecurityError'); } });
  },
  /** open() reports an error (a corrupt or locked profile). */
  idbOpenError: () => {
    const fake = {
      open: () => {
        const req = { result: undefined, error: new DOMException('Internal error opening backing store', 'UnknownError') };
        setTimeout(() => { if (req.onerror) req.onerror({ target: req }); }, 5);
        return req;
      },
      databases: () => Promise.resolve([]),
      deleteDatabase: () => ({})
    };
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: fake });
  },
  /** open() never answers (the WebKit-style hang). */
  idbOpenHangs: () => {
    const fake = { open: () => ({}), databases: () => new Promise(() => {}), deleteDatabase: () => ({}) };
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: fake });
  },
  /** The database opens; every write aborts with QuotaExceededError (a full disk). */
  idbQuota: () => {
    const realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function put(value, key) {
      const tx = this.transaction;
      Object.defineProperty(tx, 'error', { configurable: true, get: () => new DOMException('The quota has been exceeded.', 'QuotaExceededError') });
      setTimeout(() => { try { tx.abort(); } catch { /* already finished */ } }, 0);
      return realPut.call(this, value, key);
    };
  },
  /** navigator.onLine is controlled by the page (it survives reloads of the tab): window.__slSetOnline(false|true) flips it and fires online/offline. arg { initial } */
  onlineControl: ({ initial }) => {
    const saved = sessionStorage.getItem('__slOnline');
    let online = saved === null ? initial : saved === '1';
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => online });
    window.__slSetOnline = (value) => {
      online = value;
      sessionStorage.setItem('__slOnline', value ? '1' : '0');
      window.dispatchEvent(new Event(value ? 'online' : 'offline'));
    };
  }
};

/** Garbage for a saved setting: [label, raw localStorage text]. */
const GARBAGE = [
  ['invalid JSON', '{not json'],
  ['truncated JSON', '{"a":[1,2,'],
  ['JSON null', 'null'],
  ['a number', '42'],
  ['a string', '"just a string"'],
  ['a boolean', 'true'],
  ['an array', '[1,2,3,"x",null,{"id":1}]'],
  ['an object', '{"x":{"y":[null,{}]},"vod":"nope","live":5}'],
  ['an empty string', ''],
  ['a 150 kB string', `"${'x'.repeat(150 * 1024)}"`],
  ['deep nesting', `${'['.repeat(4000)}${']'.repeat(4000)}`],
  ['control and surrogate escapes', '"\\ud800\\udc00\\u0000\\u202e\\udfff"']
];

/** Keys the app reads or writes in localStorage, found by scanning the scripts of the checkout under test. */
function storageKeys(root) {
  const keys = new Set();
  for (const dir of [path.join(root, 'js'), path.join(root, 'js', 'core')]) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.js')) continue;
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      for (const m of text.matchAll(/\bstore\.(?:get|set|remove|has)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) keys.add(m[1]);
      for (const m of text.matchAll(/\blocalStorage\.(?:getItem|setItem|removeItem)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) keys.add(m[1]);
    }
  }
  return [...keys].sort();
}

module.exports = { FAILURE_WORDS, PLAYER_NOISE, appLogs, count, outcome, finished, pickMovie, apiCalls, assertRecoverable, assertExplained, stayResponsive, INIT, GARBAGE, storageKeys, sleep };
