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

  for (const profile of h.profiles()) {
    describe(`[${profile}] memory pressure`, () => {
      const memLines = (app) => app.evaluate(() => uiLogs.filter((l) => /^Low memory/.test(l.message)).map((l) => `${l.level} ${l.message}${l.details ? ` | ${l.details}` : ''}`));
      const MB = 1048576;

      test(`[${profile}] memory:low gives caches back in stages; the list, favourites, history and progress stay; search and series still work`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          const visible = () => app.evaluate(() => ({
            ids: [...document.querySelectorAll('#list [data-item-id]')].map((e) => e.dataset.itemId),
            chips: [...document.querySelectorAll('#groups .g')].map((b) => b.textContent),
            fav: [...fav], hist: historyList.map((x) => x.id), prog: JSON.stringify(watchProg), last: JSON.stringify(seriesLast),
            counts: [catalog.live.length, catalog.vod.length, catalog.series.length]
          }));
          const stats = () => app.evaluate(() => ({ ...Core.Search.stats(), lru: seriesEpisodeCache.size, mem: idbCache.mem.size }));

          // What the user owns and sees: a few favourites and progress entries, the movies list as it is shown.
          await app.evaluate(() => {
            catalog.vod.slice(0, 6).forEach((m) => toggleFav(m));
            watchProg[catalog.vod[7].id] = { pos: 300, dur: 3600, pct: 8, completed: false };
            seriesLast[catalog.series[3].id] = { epId: 'e1', name: 'S01E01', pos: 30, pct: 3 };
            sec = 'vod'; render();
          });
          const listBefore = await visible();
          const group0 = await app.evaluate(() => groupBySec.vod);
          assert.ok(listBefore.ids.length > 0 && listBefore.fav.length === 6);

          // State worth dropping: indexes + remembered results + word lists, episode lists, IndexedDB lookups in memory, and a big
          // catalog (what pressure is about: the small mock's indexes are too small to see in the heap).
          await app.search('Midnight Harbor');
          await app.search('midnigt harbr');
          await app.clearSearch();
          await app.evaluate(async () => {
            for (let i = 0; i < 20; i++) await openSeries(catalog.series[i]);
            activeSeries = null; sec = 'vod'; render();
            const w = ['Midnight', 'Harbor', 'Golden', 'Empire', 'Silent', 'River', 'Crimson', 'Storm', 'Dark', 'Knight'];
            window.__big = Array.from({ length: 200000 }, (_, i) => ({ id: `big:${i}`, kind: 'vod', group: `G${i % 40}`, name: `${w[i % 10]} ${w[(i * 7) % 10]} ${i}` }));
            Core.Search.search(window.__big, 'storm river');
            Core.Search.search(window.__big, 'crimsn emire');
          });
          await app.evaluate(async () => { sec = 'series'; await openSeries(catalog.series[20]); }); // the series on screen: pinned
          const episodeIds = () => app.evaluate(() => [...document.querySelectorAll('#list .ch.ep')].map((e) => e.dataset.itemId));
          const onScreen = await episodeIds();
          assert.ok(onScreen.length > 0, 'a series page with episodes is open');
          const s0 = await stats();
          assert.ok(s0.indexes >= 4 && s0.vocabularies >= 1 && s0.memo >= 3 && s0.lru >= 20 && s0.mem >= 1, `state to drop: ${JSON.stringify(s0)}`);
          const heap0 = (await app.metrics({ gc: true })).heapUsed;

          // ---- moderate ----
          await app.evaluate(() => Events.emit('memory:low', { level: 'moderate', background: false, trim: 5 }));
          const s1 = await stats();
          assert.deepEqual([s1.vocabularies, s1.memo], [0, 0], 'word lists and remembered results are gone');
          assert.ok(s1.indexes >= 4 && s1.drops === 0, `the index stays at this level: ${JSON.stringify(s1)}`);
          assert.ok(s1.lru <= Math.ceil(s0.lru / 2) + 1, `half of the episode lists went: ${s0.lru} -> ${s1.lru}`);
          assert.equal(s1.mem, s0.mem, 'in-memory copies stay at this level');
          assert.deepEqual(await episodeIds(), onScreen, 'the series page on screen is untouched');

          // ---- low ----
          await app.evaluate(() => Events.emit('memory:low', { level: 'low', background: true, trim: 80 }));
          const s2 = await stats();
          assert.deepEqual([s2.indexes, s2.drops, s2.mem], [0, 1, 0], 'the search index and the in-memory copies are gone');
          const heap1 = (await app.metrics({ gc: true })).heapUsed;
          const freed = heap0 - heap1;
          console.log(`      [${profile}] heap ${(heap0 / MB).toFixed(1)} -> ${(heap1 / MB).toFixed(1)} MB after low (${(freed / MB).toFixed(1)} MB freed)`);
          assert.ok(freed > 4 * MB, `the heap went down by ${(freed / MB).toFixed(1)} MB (a 200k-title index is ~11 MB)`);

          // The first search afterwards rebuilds what it needs and answers as before.
          await app.evaluate(() => { activeSeries = null; sec = 'vod'; render(); });
          const { ms } = await app.time('first search after a drop', () => app.search('Midnight Harbor'));
          assert.ok((await app.cardTitles()).filter((t) => t.includes('Midnight Harbor')).length >= 2, 'search works');
          assert.ok(ms < 3000, `first search after the drop took ${Math.round(ms)} ms`);
          await app.clearSearch();
          assert.ok((await stats()).builds > s0.builds, 'the index was built again, lazily');

          // ---- critical ----
          await app.evaluate(async () => { sec = 'series'; await openSeries(catalog.series[20]); }); // the series on screen again: pinned
          assert.deepEqual(await episodeIds(), onScreen, 'the same episodes are listed');
          await app.evaluate(() => Events.emit('memory:low', { level: 'critical', background: true, trim: 15 }));
          const s3 = await stats();
          assert.ok(s3.lru <= 1, `only the series on screen is kept: ${s3.lru}`);
          assert.deepEqual(await episodeIds(), onScreen, 'its episodes are still listed');
          assert.equal(await app.evaluate(() => Array.isArray(activeSeries.episodes) && activeSeries.episodes.length > 0), true);
          await app.evaluate(() => render());
          assert.deepEqual(await episodeIds(), onScreen, 'and render() still draws them');
          await app.evaluate((g) => { groupBySec.vod = g; activeSeries = null; sec = 'vod'; render(); }, group0); // searching had reset the category chip: a UI choice, not data
          const listAfter = await visible();
          for (const key of Object.keys(listBefore)) {
            const a = listBefore[key], b = listAfter[key];
            if (Array.isArray(a)) assert.deepEqual({ same: JSON.stringify(a) === JSON.stringify(b), missing: a.filter((x) => !b.includes(x)).slice(0, 5), extra: b.filter((x) => !a.includes(x)).slice(0, 5), before: a.length, after: b.length }, { same: true, missing: [], extra: [], before: a.length, after: a.length }, `${key} after the drops`);
            else assert.deepEqual(b, a, `${key} after the drops`);
          }

          // A dropped series loads again.
          const reloaded = await app.evaluate(async () => { const s = catalog.series[0]; await openSeries(s); const n = Array.isArray(s.episodes) ? s.episodes.length : -1; activeSeries = null; render(); return n; });
          assert.equal(reloaded, 24, 'its episodes came back from IndexedDB / the provider');

          // One line per drop, in the app log.
          const lines = await memLines(app);
          const names = lines.map((l) => l.replace(/^INFO Low memory \(([^)]*)\): dropped ([^|]*?)( \|.*)?$/, '$1 / $2'));
          assert.deepEqual(names.filter((n) => /^moderate /.test(n)), [
            'moderate / the typo word lists', 'moderate / the remembered search results', 'moderate / half of the cached series episode lists'
          ]);
          assert.ok(names.includes('low, app in background / the search index'), names.join('\n'));
          assert.ok(names.includes('low, app in background / the in-memory copies of cached lookups'), names.join('\n'));
          assert.ok(names.includes('critical, app in background / the rest of the cached series episode lists'), names.join('\n'));
          assert.ok(lines.every((l) => l.startsWith('INFO ')));
          assert.equal(new Set(lines).size, lines.length, 'no line twice');
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] memory:low events the data layer does not know are ignored, and a catalog change under pressure does not warm indexes`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await app.search('Midnight Harbor');
          await app.clearSearch();
          const counters = () => app.evaluate(() => { const s = Core.Search.stats(); return [s.builds, s.drops, s.memo, s.vocabularies]; });
          const before = await counters();
          await app.evaluate(() => {
            Events.emit('memory:low', { level: null, background: true, trim: 20 });
            Events.emit('memory:low', undefined);
            Events.emit('memory:low', { level: 'urgent' });
          });
          assert.deepEqual(await counters(), before, 'nothing happened');
          assert.deepEqual(await memLines(app), []);

          // Normal: a new catalog warms its indexes in the background.
          const tiny = () => ({ live: [{ id: 'l1', kind: 'live', name: 'Chan', url: 'http://x/l1.m3u8', group: 'G' }], vod: [{ id: 'm1', kind: 'vod', isVod: true, name: 'Tmp Movie', url: 'http://x/m1.mp4', group: 'G' }], series: [] });
          const builds0 = before[0];
          await app.evaluate((cat) => setCatalog(cat, null, true), tiny());
          await app.waitFor((b0) => Core.Search.stats().builds >= b0 + 3, builds0, { timeout: 10000 }).catch(() => {});
          const warmed = (await counters())[0];
          assert.ok(warmed >= builds0 + 3, `the idle warm-up built the three indexes (${builds0} -> ${warmed})`);

          // Under pressure: it does not.
          await app.evaluate(() => Events.emit('memory:low', { level: 'low', background: false, trim: 10 }));
          assert.equal(await app.evaluate(() => memoryGovernor.underPressure()), true);
          const builds1 = (await app.evaluate(() => Core.Search.stats())).builds;
          await app.evaluate((cat) => setCatalog(cat, null, true), tiny());
          await app.sleep(600);
          assert.equal((await app.evaluate(() => Core.Search.stats())).builds, builds1, 'no warm-up while the OS wants memory back');
          await app.search('Tmp Movie');
          assert.ok((await app.cardTitles()).some((t) => t.includes('Tmp Movie')), 'the first search still builds what it needs');
          app.assertNoErrors({ allow: [/Failed to load/i] });
        } finally {
          await app.close();
        }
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
