'use strict';
/* A cached catalog older than four hours is refreshed in the background. When exactly one of the provider's calls fails
 * (HTTP 5xx, an HTML page with status 200, malformed JSON) the refresh must keep what the cache had for that part and
 * must not overwrite the cache with the damaged result: a hiccup of the provider may not cost the viewer a whole
 * section (or the category names) until the next successful refresh. Known bug until the core fix lands (todo). */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');

const FAULTS = {
  'HTTP 500': { kind: 'status', status: 500 },
  'an HTML page with status 200': { kind: 'body', body: '<html><body><h1>Down for maintenance</h1></body></html>' },
  'malformed JSON': { kind: 'malformed' }
};
const ACTIONS = [
  ['get_vod_streams', 'vod', 'list'], ['get_live_streams', 'live', 'list'], ['get_series', 'series', 'list'],
  ['get_vod_categories', 'vod', 'categories'], ['get_live_categories', 'live', 'categories'], ['get_series_categories', 'series', 'categories']
];
const SECTIONS = ['vod', 'live', 'series'];
const WHY = process.env.SL_NO_TODO ? false : 'js/app.js refreshCatalogInBackground/loadViaXtream: a refresh in which one call failed replaces the cached catalog with the partial result (the section, or its category names, are lost) and persistCatalog overwrites the cache with it; the failed part should be kept from the cache';

/** What the IndexedDB catalog cache holds: item counts, distinct groups and when it was saved. */
const cacheOf = (app) => app.page.evaluate(async () => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open('streamline_cache_db'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  try {
    const cat = await new Promise((resolve, reject) => { const g = db.transaction('kv').objectStore('kv').get('catalogV3'); g.onsuccess = () => resolve(g.result); g.onerror = () => reject(g.error); });
    if (!cat) return null;
    const groups = (list) => new Set((list || []).map((x) => x.group)).size;
    return { vod: cat.vod.length, live: cat.live.length, series: cat.series.length, groups: { vod: groups(cat.vod), live: groups(cat.live), series: groups(cat.series) }, savedAt: cat.savedAt };
  } finally { db.close(); }
});

/** Pretends the cache was saved `hours` ago, so the next start refreshes it. */
const ageCache = (app, hours) => app.page.evaluate(async (ms) => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open('streamline_cache_db'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const tx = db.transaction('kv', 'readwrite');
  const store = tx.objectStore('kv');
  const cat = await new Promise((resolve) => { const g = store.get('catalogV3'); g.onsuccess = () => resolve(g.result); });
  cat.savedAt = Date.now() - ms;
  store.put(cat, 'catalogV3');
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  db.close();
}, hours * 3600 * 1000);

/** The category chips of every section, by name. */
async function allChips(app) {
  const out = {};
  for (const s of SECTIONS) {
    await app.section(s);
    await app.page.waitForFunction((x) => document.querySelector('#sections .sec.on')?.dataset.sec === x, s, { timeout: 5000 });
    out[s] = (await app.chips()).map((c) => c.name);
  }
  await app.section('vod');
  return out;
}

suite('stale-cache', { size: 'small', profiles: ['mobile'] }, ({ t }) => {
  for (const [action, section, kind] of ACTIONS) {
    for (const [fault, rule] of Object.entries(FAULTS)) {
      t(`a stale cache, then ${action} fails (${fault}): the ${kind === 'list' ? `${section} list` : `${section} categories`} and the cache are kept`, { test: { todo: WHY } }, async (app, ctx) => {
        await app.waitNoDialogs();
        await app.waitPersisted();
        const before = { view: await app.view(), cache: await cacheOf(app), chips: await allChips(app) };
        assert.ok(before.cache && before.cache[section] > 10, `precondition: the cache holds the ${section} list`);
        await ageCache(app, 5);
        ctx.stack.setFaults([{ target: action, ...rule }]);
        await ctx.stack.resetStats();
        await app.reload({ ready: false });
        await R.outcome(app, { timeout: 10000 });
        const view = await R.finished(app, { timeout: 40000 });
        assert.ok(R.apiCalls(ctx.stack).total > 0, 'the stale cache should have triggered a refresh');
        await R.assertRecoverable(app, view);

        for (const s of SECTIONS) assert.equal(R.count(view, s), R.count(before.view, s), `${s} count changed after the refresh (${action}: ${fault}): ${JSON.stringify(before.view.counts)} -> ${JSON.stringify(view.counts)}`);
        assert.deepEqual(await allChips(app), before.chips, 'the category chips changed after the refresh');
        const after = await cacheOf(app);
        assert.ok(after, 'the cache disappeared');
        for (const s of SECTIONS) assert.equal(after[s], before.cache[s], `the cache lost ${s} items (${before.cache[s]} -> ${after[s]})`);
        assert.deepEqual(after.groups, before.cache.groups, `the cache lost category names: ${JSON.stringify(before.cache.groups)} -> ${JSON.stringify(after.groups)}`);
      });
    }
  }

  t('control: a stale cache and a healthy provider refresh everything and stamp the cache as fresh', async (app, ctx) => {
    await app.waitNoDialogs();
    await app.waitPersisted();
    const before = await cacheOf(app);
    await ageCache(app, 5);
    const aged = await cacheOf(app);
    assert.ok(Date.now() - aged.savedAt > 4.5 * 3600 * 1000, 'the cache should look old');
    await ctx.stack.resetStats();
    await app.reload({ ready: false });
    await R.finished(app, { timeout: 40000 });
    await app.waitPersisted();
    await app.page.waitForFunction(async () => {
      const db = await new Promise((resolve) => { const r = indexedDB.open('streamline_cache_db'); r.onsuccess = () => resolve(r.result); });
      const cat = await new Promise((resolve) => { const g = db.transaction('kv').objectStore('kv').get('catalogV3'); g.onsuccess = () => resolve(g.result); });
      db.close();
      return Date.now() - cat.savedAt < 60000;
    }, null, { timeout: 15000, polling: 250 });
    const after = await cacheOf(app);
    assert.deepEqual({ vod: after.vod, live: after.live, series: after.series }, { vod: before.vod, live: before.live, series: before.series });
    assert.ok(R.apiCalls(ctx.stack).byAction.get_vod_streams >= 1, 'the refresh asked for the movie list');
  });
});
