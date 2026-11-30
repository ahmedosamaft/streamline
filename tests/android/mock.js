'use strict';
/* Points the app on the device at the local mock Xtream provider (tests/mock/xtream-server.js, account demo/demo) and
 * waits for its catalog, so the checks run against a catalog without any real service or credentials.
 *
 *   node tests/mock/xtream-server.js --port 9333 --size default      (on this machine; "huge" for stress runs)
 *   mock.expose();                                  // adb reverse: the device's localhost:9333 reaches this machine
 *   await mock.seed(page);                          // sets the playlist, reloads, waits until the catalog is cached
 *   await mock.ensureSeeded(page);                  // the same, unless the app already holds this mock's whole catalog
 *   await mock.faults({ kind: 'reset', target: 'img' });   // the mock cuts every poster request ({ reset: true } clears)
 */
const dev = require('./device');

const MOCK = { port: 9333, user: 'demo', pass: 'demo' };
const server = (port = MOCK.port) => `http://localhost:${port}`;

const expose = (port = MOCK.port) => dev.adb(['reverse', `tcp:${port}`, `tcp:${port}`]);
const unexpose = (port = MOCK.port) => dev.adb(['reverse', '--remove', `tcp:${port}`], { check: false });

/** Fault rules for the mock running on this machine (tests/mock/faults.js), for example { kind: 'reset', target: 'img' }
 *  (every poster request is cut); `{ reset: true }` clears them. Returns the active rules with their `fired` counters. */
const faults = async (rules, port = MOCK.port) => {
  const response = await fetch(`http://127.0.0.1:${port}/__mock/faults`, { method: 'POST', body: JSON.stringify(rules) });
  return (await response.json()).rules;
};

/** The server address of the playlist the app holds: '' when there is none, once the page has loaded the app (a page that
 *  is still about:blank or booting is waited for). Never log it: it may be a real provider's. */
async function savedServer(page, { timeoutMs = 15000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const found = await page
      .eval("(() => { if (location.hostname !== 'localhost' || !document.body) return null; try { return String(JSON.parse(localStorage.getItem('xtMeta')).s || ''); } catch { return ''; } })()")
      .catch(() => null);
    if (found !== null) return found;
    if (Date.now() > until) return '';
    await dev.sleep(250);
  }
}

/** A scenario that plays titles must never drive a real account: refuse any playlist that is not a loopback address. */
async function assertMock(page) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(await savedServer(page))) {
    throw new Error('the app is not pointed at the mock provider (mock.seed(page) points it there; nothing was played)');
  }
}

/** Items the app currently holds (live + movies + series), 0 before the catalog is loaded. */
const catalogSize = (page) => page.eval("typeof catalog === 'undefined' ? 0 : catalog.live.length + catalog.vod.length + catalog.series.length");

async function waitForCatalog(page, { timeoutMs = 120000, min = 1 } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if ((await catalogSize(page)) >= min) return;
    } catch {
      // the page is reloading
    }
    await dev.sleep(250);
  }
  throw new Error('the catalog did not load');
}

/** Forgets the cached catalog (IndexedDB, fast-boot snapshot, localStorage copy) so the next load comes from the provider. */
async function clearCatalogCache(page) {
  await page.eval(`(async () => {
    ['fastBootV1', 'cacheV2', 'cache', 'watchHistory', 'watchProg', 'seriesLast', 'lastSec', 'last'].forEach((key) => localStorage.removeItem(key));
    await new Promise((resolve) => { const request = indexedDB.deleteDatabase('streamline_cache_db'); request.onsuccess = request.onerror = request.onblocked = resolve; });
    return true;
  })()`);
}

/** What the mock on this machine holds (live + movies + series), so a seed can wait for all of it. */
async function expectedItems(port = MOCK.port) {
  const info = await (await fetch(`http://127.0.0.1:${port}/__mock/info`)).json();
  return info.counts.vod + info.counts.series + info.counts.live;
}

/** Sets the mock as the playlist, reloads the page and waits until the whole catalog is loaded and cached (IndexedDB +
 *  the fast-boot snapshot), so later cold starts boot from the cache like a returning user. `fresh` drops the old cache
 *  first (switching between mock sizes). Returns the number of items. */
async function seed(page, { port = MOCK.port, timeoutMs = 120000, fresh = false } = {}) {
  const expected = await expectedItems(port);
  if (fresh) await clearCatalogCache(page);
  await page.eval(`localStorage.setItem('xtMeta', JSON.stringify({ s: ${JSON.stringify(server(port))}, u: ${JSON.stringify(MOCK.user)}, p: ${JSON.stringify(MOCK.pass)} })); true`);
  await page.send('Page.reload', { ignoreCache: false });
  await dev.sleep(500);
  await waitForCatalog(page, { timeoutMs, min: expected });
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const cached = await page.eval("Boolean(localStorage.getItem('fastBootV1'))");
    if (cached) break;
    await dev.sleep(250);
  }
  await dev.sleep(1500); // the IndexedDB write follows the snapshot
  return catalogSize(page);
}

/** `seed` unless the app already holds this mock's whole catalog: a scenario never runs on whatever playlist the device
 *  happens to have saved (a real account's, for one). The old catalog is dropped when the playlist is switched. */
async function ensureSeeded(page, { port = MOCK.port, ...options } = {}) {
  if ((await savedServer(page)) === server(port)) {
    try {
      await waitForCatalog(page, { min: await expectedItems(port), timeoutMs: 20000 }); // a page that is still booting from its cache
      return catalogSize(page);
    } catch {
      // incomplete: load it again
    }
  }
  return seed(page, { port, fresh: true, ...options });
}

module.exports = { MOCK, server, expose, unexpose, faults, savedServer, assertMock, catalogSize, waitForCatalog, clearCatalogCache, seed, ensureSeeded };
