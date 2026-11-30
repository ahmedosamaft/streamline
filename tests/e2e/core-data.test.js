'use strict';
/* Data layer, end to end against the synthetic provider: indexed search (ranking, Arabic variants, debounce), series
 * episode caching, favourites/history persistence, cache hydration, playlist switching, storage failures. */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');
const { createMockServer, CREDENTIALS } = require('../mock/xtream-server');

describe('core data layer', () => {
  let stack;
  let browser;

  before(async () => {
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser();
  });
  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });

  for (const profile of h.profiles()) {
    describe(`[${profile}]`, () => {
      let app;
      before(async () => { app = await h.openApp({ profile, stack, browser }); });
      after(async () => { if (app) await app.close(); });

      test(`[${profile}] search: duplicates, years, Arabic letter variants, emoji and zero-width titles`, async () => {
        await app.search('Midnight Harbor');
        const titles = await app.cardTitles();
        assert.ok(titles.filter((t) => t.includes('Midnight Harbor')).length >= 2, `both Midnight Harbor entries are listed: ${titles.slice(0, 6).join(' | ')}`);

        await app.search('2019');
        const byYear = await app.cardTitles();
        assert.ok(byYear.some((t) => t.includes('Midnight Harbor')), 'the year metadata is searchable although titles hide it');
        assert.ok(byYear.some((t) => t.includes('Quiet Mountain')), 'a year inside the title matches too');

        await app.search('ليل القاهره'); // heh instead of taa marbuta
        assert.ok((await app.cardTitles()).some((t) => t.includes('ليل القاهرة')), 'taa marbuta / heh are interchangeable');
        await app.search('ZeroWidth Title');
        assert.ok((await app.cardTitles()).some((t) => t.includes('Zero')), 'zero-width and bidi marks do not break matching');
        await app.search('fire run');
        assert.ok((await app.cardTitles()).some((t) => t.includes('Fire Run')), 'emoji in the title are ignored');
        await app.search('zzzzqqqq');
        assert.equal(await app.cardCount(), 0, 'no card for a query that matches nothing');
        await app.clearSearch();
        assert.ok((await app.cardCount()) > 0, 'clearing the search restores the list');
        app.assertNoErrors();
      });

      test(`[${profile}] search is debounced to ~140 ms and the latest keystroke wins`, async () => {
        const { ms } = await app.time('search', () => app.search('Midnight Harbor'));
        assert.ok(ms < 700, `search -> list update took ${Math.round(ms)} ms (was ~1000 ms + render before)`);
        await app.clearSearch();
        await app.evaluate(() => {
          window.__renders = 0;
          new MutationObserver(() => { window.__renders++; }).observe(document.querySelector('#list'), { childList: true });
        });
        await app.evaluate(async () => {
          const q = document.querySelector('#q');
          for (const v of ['m', 'mi', 'mid', 'midn', 'midni']) {
            q.value = v;
            q.dispatchEvent(new Event('input', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 25));
          }
        });
        await app.sleep(600);
        const renders = await app.evaluate(() => window.__renders);
        assert.ok(renders >= 1 && renders <= 2, `five quick keystrokes re-rendered the list ${renders} time(s)`);
        assert.ok((await app.cardTitles()).some((t) => t.includes('Midnight')), 'the final query is what is shown');
        await app.clearSearch();
      });

      test(`[${profile}] series episodes load once, come back from the cache, and the retained lists stay bounded`, async () => {
        const requests = [];
        const onRequest = (r) => { if (r.url().includes('get_series_info')) requests.push(r.url()); };
        app.page.on('request', onRequest);
        try {
          const first = await app.evaluate(async () => {
            const s = catalog.series.find((x) => x.name === 'Nile Detectives');
            await openSeries(s);
            return { episodes: s.episodes.length, tracked: seriesEpisodeCache.size, seasons: new Set(s.episodes.map((e) => e.season)).size };
          });
          assert.equal(first.episodes, 24, '3 seasons x 8 episodes');
          assert.equal(first.seasons, 3);
          assert.equal(requests.length, 1);

          const bounded = await app.evaluate(async () => {
            for (let i = 0; i < 48; i++) await openSeries(catalog.series[i]);
            const retained = catalog.series.filter((s) => Array.isArray(s.episodes) && s.seriesId).length;
            return { retained, tracked: seriesEpisodeCache.size, firstDropped: !Array.isArray(catalog.series[0].episodes) };
          });
          assert.ok(bounded.tracked <= 41, `tracked series: ${bounded.tracked}`);
          assert.ok(bounded.retained <= 41, `series still holding episode lists: ${bounded.retained}`);
          assert.equal(bounded.firstDropped, true, 'the least recently opened series let go of its episodes');

          const before = requests.length;
          await app.evaluate(async () => { await openSeries(catalog.series[47]); });
          assert.equal(requests.length, before, 'a retained series reopens from memory without a request');
          const again = await app.evaluate(async () => {
            const s = catalog.series[0];
            await openSeries(s);
            return Array.isArray(s.episodes) ? s.episodes.length : -1;
          });
          assert.equal(again, 24, 'the dropped series is reloaded (IndexedDB copy first, then revalidated)');
          assert.equal(requests.length, before + 1, 'a dropped series costs one revalidation request');
        } finally {
          app.page.off('request', onRequest);
        }
        await app.evaluate(() => { activeSeries = null; render(); });
        app.assertNoErrors();
      });

      test(`[${profile}] a played title is remembered: favourites and history survive a reload`, async () => {
        await app.search('Midnight Harbor');
        await app.tap(app.card('Midnight Harbor'));
        await app.waitPlaying({ minTime: 1 });
        await app.evaluate(() => document.querySelector('#favCur').click());
        const saved = await app.evaluate(() => ({ fav: JSON.parse(localStorage.getItem('fav') || '[]'), hist: JSON.parse(localStorage.getItem('watchHistory') || '[]').map((x) => x.name) }));
        assert.equal(saved.fav.length, 1);
        assert.deepEqual(saved.hist, ['Midnight Harbor']);
        await app.closePlayerUi();
        await app.reload();
        const after = await app.evaluate(() => ({ fav: [...fav], hist: historyList.map((x) => x.name), isFav: isFav(catalog.vod.find((m) => m.id === [...fav][0])) }));
        assert.deepEqual(after.fav, saved.fav);
        assert.deepEqual(after.hist, ['Midnight Harbor']);
        assert.equal(after.isFav, true);
        app.assertNoErrors();
      });

      test(`[${profile}] the catalog is hydrated from the local caches when the provider is unreachable`, async () => {
        await app.sleep(500); // persistCatalog runs right after the first sync
        const persisted = await app.evaluate(async () => ({ idb: Boolean(await idbCache.get('catalogV3')), fastBoot: Boolean(localStorage.getItem('fastBootV1')), inMemory: idbCache.mem.has('catalogV3'), cacheV2: localStorage.getItem('cacheV2') !== null }));
        assert.equal(persisted.idb, true, 'full catalog in IndexedDB');
        assert.equal(persisted.fastBoot, true, 'fast-boot snapshot in localStorage');
        assert.equal(persisted.inMemory, false, 'the raw payload is not kept in memory next to the hydrated catalog');
        assert.equal(persisted.cacheV2, false, 'no redundant localStorage copy when IndexedDB has the catalog');

        await app.blockApi(true);
        try {
          await app.reload();
          const snap = await app.snapshot();
          assert.deepEqual([snap.counts.vod, snap.counts.series, snap.counts.live], [String(stack.counts.vod), String(stack.counts.series), String(stack.counts.live)]);
          await app.search('Midnight Harbor');
          assert.ok((await app.cardTitles()).some((t) => t.includes('Midnight Harbor')), 'search works from the cache');
          await app.clearSearch();
        } finally {
          await app.blockApi(false);
        }
        app.assertNoErrors();
      });

      test(`[${profile}] switching playlists replaces the catalog and drops the old episode cache`, async () => {
        const other = createMockServer({ size: 'tiny' });
        const { url } = await other.listen(0);
        try {
          await app.evaluate(() => openDialogModal(document.querySelector('#dlg')));
          await app.loginViaUi({ server: url, user: CREDENTIALS.username, pass: CREDENTIALS.password });
          await app.waitFor(() => document.querySelector('#cnt-vod').textContent.trim() === '40', null, { timeout: 30000 });
          const snap = await app.snapshot();
          assert.deepEqual([snap.counts.vod, snap.counts.series, snap.counts.live], ['40', '12', '24']);
          assert.equal(await app.evaluate(() => seriesEpisodeCache.size + (activeSeries ? 1 : 0)), 0);
          await app.search('Midnight Harbor');
          assert.ok((await app.cardTitles()).some((t) => t.includes('Midnight Harbor')));
          await app.clearSearch();
        } finally {
          await other.close();
        }
        app.assertNoErrors({ allow: [/Failed to load/i] });
      });
    });
  }

  for (const profile of h.profiles(['desktop'])) {
    describe(`[${profile}] storage trouble`, () => {
      test(`[${profile}] corrupt saved state does not stop the app from starting`, async () => {
        const app = await h.openApp({ profile, stack, browser, storage: { fav: { not: 'a list' }, watchHistory: 42, watchProg: [1, 2], seriesLast: 'x', theme: 7 } });
        try {
          const snap = await app.snapshot();
          assert.ok(snap.cards > 0, 'cards are rendered');
          assert.deepEqual(await app.evaluate(() => [fav.size, historyList.length, Object.keys(watchProg).length]), [0, 0, 0]);
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] a full localStorage never breaks the app`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await app.context.addInitScript(() => {
            Storage.prototype.setItem = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
          });
          await app.page.goto(`${app.appUrl}/${app.profileDef.query}`, { waitUntil: 'domcontentloaded' });
          await app.waitReady();
          await app.search('Midnight Harbor');
          assert.ok((await app.cardTitles()).some((t) => t.includes('Midnight Harbor')));
          assert.equal(await app.evaluate(() => { toggleFav(catalog.vod[0]); return isFav(catalog.vod[0]); }), true, 'favourites still toggle for the session');
          const lines = await app.evaluate(() => uiLogs.map((l) => `${l.level} ${l.message}`));
          assert.ok(lines.some((l) => /WARN .*(Storage is full|Could not save)/.test(l)), `a failed save is visible in the log: ${lines.slice(-5).join(' | ')}`);
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });

      const logLines = (app) => app.evaluate(() => uiLogs.map((l) => ({ level: l.level, message: l.message, details: l.details || '' })));
      const reopen = (app) => app.page.goto(`${app.appUrl}/${app.profileDef.query}`, { waitUntil: 'domcontentloaded' }).then(() => app.waitReady());

      test(`[${profile}] damaged saved settings are logged (never echoed) and the retired keys are cleaned up and stay gone`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await app.context.addInitScript(() => {
            localStorage.setItem('fav', '{"password":"hunter2"');
            localStorage.setItem('watchProg', '[1,2]');
            localStorage.setItem('watchHistory', JSON.stringify([{ id: 'ok', name: 'Kept' }, null, 'junk']));
            for (const k of ['lastSec', 'last', 'src']) localStorage.setItem(k, '"stale"');
          });
          await reopen(app);
          const lines = await logLines(app);
          const warn = (re) => lines.some((l) => l.level === 'WARN' && re.test(l.message));
          assert.ok(warn(/The saved setting "fav" is damaged/), 'broken JSON is reported');
          assert.ok(warn(/The saved setting "watchProg" has an unexpected shape/), 'a wrong shape is reported');
          assert.ok(warn(/Dropped 2 unusable entries from the saved "watchHistory"/), 'junk entries are counted');
          assert.ok(!JSON.stringify(lines).includes('hunter2'), 'saved values never reach the log');
          assert.deepEqual(await app.evaluate(() => [fav.size, historyList.map((x) => x.id)]), [0, ['ok']], 'the usable part is kept');
          const stale = () => app.evaluate(() => ['lastSec', 'last', 'src'].map((k) => localStorage.getItem(k)));
          assert.deepEqual(await stale(), [null, null, null], 'leftovers of retired keys are removed at start');
          await app.section('series');
          await app.section('vod');
          await app.search('Midnight Harbor');
          await app.tap(app.card('Midnight Harbor'));
          await app.waitPlaying({ minTime: 1 });
          await app.closePlayerUi();
          assert.deepEqual(await stale(), [null, null, null], 'switching sections and playing no longer writes them');
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] a damaged fast-start snapshot is logged and dropped, and the full cache still serves the catalog`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await app.waitPersisted();
          await app.context.addInitScript(() => { localStorage.setItem('fastBootV1', JSON.stringify({ vod: [null, 7], xtSession: {} })); });
          await reopen(app);
          const failed = (await logLines(app)).find((l) => l.level === 'ERROR' && /Startup step "fast-boot" failed/.test(l.message));
          assert.ok(failed, 'the start-up guard logged it');
          assert.match(failed.details, /damaged/i);
          assert.equal(await app.evaluate(() => localStorage.getItem('fastBootV1')), null, 'the damaged snapshot is removed');
          assert.equal((await app.snapshot()).counts.vod, String(stack.counts.vod), 'the IndexedDB catalog filled the list');
          assert.ok((await app.snapshot()).cards > 0);
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] a damaged cached catalog is logged, dropped, and loaded again from the provider`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await app.waitPersisted();
          await app.evaluate(async () => {
            await idbCache.set('catalogV3', { live: 'broken', vod: [null, 5], series: true, savedAt: Date.now() });
            localStorage.removeItem('fastBootV1');
          });
          await app.reload();
          const failed = (await logLines(app)).find((l) => l.level === 'ERROR' && /Startup step "catalog-cache" failed/.test(l.message));
          assert.ok(failed, 'the start-up guard logged it');
          assert.match(failed.details, /damaged/i);
          assert.equal((await app.snapshot()).counts.vod, String(stack.counts.vod), 'the catalog came back from the provider');
          await app.page.waitForFunction(async () => { const c = await idbCache.get('catalogV3'); return Boolean(c && Array.isArray(c.vod) && c.vod.length > 10); }, null, { timeout: 30000 });
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] a partly damaged cached catalog keeps its good entries and says what it skipped`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await app.waitPersisted();
          await app.evaluate(async () => {
            const c = await idbCache.get('catalogV3');
            c.vod.push(null, 5, 'junk');
            c.series.push(undefined);
            await idbCache.set('catalogV3', c);
            localStorage.removeItem('fastBootV1');
          });
          await app.reload();
          const lines = await logLines(app);
          const skipped = lines.find((l) => l.level === 'WARN' && /entries were unusable and skipped/.test(l.message));
          assert.ok(skipped, `a warning names the damage: ${JSON.stringify(lines.slice(-4))}`);
          assert.equal(skipped.details, '3 movies, 1 series');
          assert.equal((await app.snapshot()).counts.vod, String(stack.counts.vod), 'every good movie is listed');
          assert.ok(!lines.some((l) => l.level === 'ERROR'), 'a partial loss is not a start-up failure');
        } finally {
          await app.close();
        }
      });
    });
  }
});
