'use strict';
/* Data layer, end to end against the synthetic provider: indexed search (ranking, Arabic variants, debounce), series
 * episode caching, favourites/history persistence, cache hydration, playlist switching, storage failures. */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Storage = require('../../js/core/storage.js');
const h = require('../helpers/harness');
const R = require('../helpers/robust');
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

  /** Polls the page until `fn` (it may be async) answers something truthy. Playwright's waitForFunction does not poll an async predicate: it returns after the first answer. */
  async function until(app, fn, arg, { timeout = 30000 } = {}) {
    const start = Date.now();
    for (;;) {
      const value = await app.evaluate(fn, arg);
      if (value) return value;
      if (Date.now() - start > timeout) throw new Error(`Timed out after ${timeout} ms waiting for: ${String(fn).slice(0, 200)}`);
      await h.sleep(100);
    }
  }
  const fullCatalogSaved = (app) => until(app, async () => { const c = await idbCache.get('catalogV3'); return Boolean(c && c.live.length && c.vod.length && c.series.length && !c.partial); });

  /**
   * Runs inside the page. Seeds favourites (by id and, like old saves, by url), resume positions and last-watched series, then
   * renders every section x category x query and compares what render() produced with the old scan-based logic re-implemented
   * here verbatim (the code render() had before it used Core.Library.sectionView). Returns the mismatches.
   */
  function renderDifferential({ queries }) {
    const mismatches = [];
    const sections = ['vod', 'series', 'live'];
    for (const s of sections) {
      const pool = catalog[s];
      for (let i = 0; i < Math.min(40, pool.length); i += 1) fav.add(i % 3 === 0 && pool[i * 7 % pool.length].url ? pool[i * 7 % pool.length].url : pool[i * 7 % pool.length].id);
    }
    catalog.vod.forEach((m, i) => { if (i % 9 === 0) watchProg[m.id] = { pos: i % 18 === 0 ? 3 : 200 + i, dur: 6000, pct: 4, completed: i % 27 === 0 }; });
    catalog.vod.forEach((m, i) => { if (i % 41 === 5 && m.url) watchProg[m.url] = { pos: 90, dur: 6000, pct: 2, completed: false }; });
    catalog.series.forEach((x, i) => { if (i % 4 === 1) seriesLast[x.id] = { epId: `e${i}`, name: 'S01E01', pos: 30, pct: 2 }; });

    const legacy = (s, effGrp, matched) => {
      const poolAll = catalog[s] || [];
      const isContinue = (it) => {
        if (s === 'vod') { const p = getProg(it); return Boolean(p && !p.completed && p.pos >= 5); }
        return s === 'series' && Boolean(seriesLast[it.id]);
      };
      const continueCount = s === 'vod' ? poolAll.filter((m) => { const p = getProg(m); return p && !p.completed && p.pos >= 5; }).length
        : (s === 'series' ? poolAll.filter((x) => Boolean(seriesLast[x.id])).length : 0);
      const filtered = matched.filter((it) => {
        if (effGrp === 'All') return true;
        if (effGrp === 'Favorites') return isFav(it);
        if (effGrp === 'Continue') return isContinue(it);
        return it.group === effGrp;
      });
      return { continueCount, favCount: poolAll.filter(isFav).length, filtered, inProgress: poolAll.filter(isContinue), favs: poolAll.filter(isFav) };
    };
    const text = (el) => (el ? el.textContent.trim() : null);
    const rowCount = (title) => {
      const row = [...document.querySelectorAll('#list .row-sec')].find((r) => text(r.querySelector('.row-title')) === title);
      return row ? text(row.querySelector('.row-count')) : null;
    };
    let cases = 0, capped = 0;
    for (const s of sections) {
      const groups = ['All', 'Favorites', 'Continue', ...(catalogGroupIndex[s].pinned || []).map((x) => x[0]), ...(catalogGroupIndex[s].sorted || []).slice(0, 4).map((x) => x[0])];
      for (const q of queries) {
        for (const g of groups) {
          sec = s; groupBySec[s] = g; $('#q').value = q; render();
          listTail.flush(Infinity); // a long list is written in idle chunks: this reads the whole of it
          cases++;
          const eff = groupBySec[s], qp = parseQuery(q), hasQ = qp.tokens.length > 0;
          const matched = hasQ ? filterAndRankItems(catalog[s], qp, s === 'series') : catalog[s];
          const L = legacy(s, eff, matched);
          const tag = `${s}/${eff}/${JSON.stringify(q)}`;
          const bad = (what, got, want) => mismatches.push({ tag, what, got, want });
          const chips = Object.fromEntries([...document.querySelectorAll('#groups .g')].map((b) => [b.dataset.g, text(b.querySelector('span'))]));
          if (!hasQ) {
            if (chips.All !== String(catalog[s].length)) bad('All chip', chips.All, String(catalog[s].length));
            if (chips.Favorites !== String(L.favCount)) bad('Favorites chip', chips.Favorites, String(L.favCount));
            if (L.continueCount > 0 ? chips.Continue !== String(L.continueCount) : 'Continue' in chips) bad('Continue chip', chips.Continue, L.continueCount);
          }
          if (eff !== 'All' || hasQ) { // grid: the first cap cards of the filtered list (the platform's grid or search cap), in the same order
            const cap = hasQ ? Platform.profile.searchCap : Platform.profile.gridCap;
            if (L.filtered.length > cap) capped++;
            const grid = [...document.querySelectorAll('#list .card-grid .ch')].map((e) => e.dataset.itemId);
            const want = L.filtered.slice(0, cap).map((x) => x.id);
            if (grid.length !== want.length || grid.some((id, i) => id !== want[i])) bad('grid', { n: grid.length, first: grid.slice(0, 3) }, { n: want.length, first: want.slice(0, 3) });
            const total = text(document.querySelector('#list .card-grid')?.previousElementSibling?.querySelector('.row-count'));
            if (L.filtered.length && total !== L.filtered.length.toLocaleString()) bad('grid count', total, L.filtered.length.toLocaleString());
            if (L.filtered.length > cap && !new RegExp(`Showing first ${cap} of`).test(text(document.querySelector('#list .morenote')) || '')) bad('cap note', text(document.querySelector('#list .morenote')), `of ${L.filtered.length}`);
          } else { // rows: the Continue Watching and My Favorites rows count the whole section
            const wantCont = L.inProgress.length ? L.inProgress.length.toLocaleString() : null, wantFav = L.favs.length ? L.favs.length.toLocaleString() : null;
            if (rowCount('Continue Watching') !== wantCont) bad('Continue Watching row', rowCount('Continue Watching'), wantCont);
            if (rowCount('My Favorites') !== wantFav) bad('My Favorites row', rowCount('My Favorites'), wantFav);
          }
        }
      }
    }
    return { cases, capped, mismatches: mismatches.slice(0, 10), mismatchCount: mismatches.length };
  }

  for (const profile of h.profiles()) {
    describe(`[${profile}] render() equals the scan-based logic it replaced`, () => {
      test(`[${profile}] chips, lists, counts and the 500 cap match for every section, category and query`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          const result = await app.evaluate(renderDifferential, { queries: ['', 'a', 'harbor', 'zzzzqqqq'] });
          assert.ok(result.cases >= 3 * 4 * 5, `${result.cases} cases`);
          assert.deepEqual(result.mismatches, [], `${result.mismatchCount} of ${result.cases} cases differ`);
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });
    });
  }

  for (const profile of h.profiles(['desktop'])) {
    test(`[${profile}] render() equals the scan-based logic on a 3,000-title catalog, including lists beyond the 500 cap`, async () => {
      const big = await h.startStack({ size: 'default' });
      try {
        const app = await h.openApp({ profile, stack: big, browser });
        try {
          const result = await app.evaluate(renderDifferential, { queries: ['', 'a', 'the', 'harbor'] });
          assert.ok(result.cases >= 3 * 4 * 5, `${result.cases} cases`);
          assert.ok(result.capped >= 3, `${result.capped} cases listed more than 500 titles`);
          assert.deepEqual(result.mismatches, [], `${result.mismatchCount} of ${result.cases} cases differ`);
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      } finally {
        await big.stop();
      }
    });
  }

  for (const profile of h.profiles()) {
    test(`[${profile}] the "matches in other tabs" jump opens that tab on All categories, so its matches are listed`, async () => {
      const app = await h.openApp({ profile, stack, browser });
      try {
        // Precondition: the series tab starts on a category (the Egyptian-series default), which has no "Nile" in it.
        assert.notEqual(await app.evaluate(() => groupBySec.series), 'All');
        await app.search('Nile');
        assert.equal(await app.cardCount(), 0, 'no movie has Nile in it: the empty state offers the other tabs');
        await app.tap('#list [data-jump="series"]');
        await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
        assert.ok((await app.cardTitles()).includes('Nile Detectives'), 'the series match is listed, not an empty list under the old category');
        assert.equal(await app.evaluate(() => groupBySec.series), 'All');
        assert.equal(await app.evaluate(() => document.querySelector('#groups .g.on')?.dataset.g), 'All', 'and the All chip says so');
        await app.section('vod');
        assert.ok(await app.evaluate(() => document.querySelector('#groups .g.on')?.dataset.g), 'the other tabs keep their own chip');
        app.assertNoErrors();
      } finally {
        await app.close();
      }
    });
  }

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

      test(`[${profile}] search waits 140 ms for the first key, longer while keys keep coming, and the latest keystroke wins`, async () => {
        const { ms } = await app.time('search', () => app.search('Midnight Harbor'));
        assert.ok(ms < 700, `search -> list update took ${Math.round(ms)} ms (was ~1000 ms + render before)`);
        await app.clearSearch();
        await app.listSettled(); // the chunks of the list that came back are not re-renders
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
        await app.sleep(900); // the wait grows to 450 ms inside a burst
        const renders = await app.evaluate(() => window.__renders);
        assert.ok(renders >= 1 && renders <= 2, `five quick keystrokes re-rendered the list ${renders} time(s)`);
        assert.ok((await app.cardTitles()).some((t) => t.includes('Midnight')), 'the final query is what is shown');
        await app.clearSearch();
      });

      test(`[${profile}] a typing burst at a viewer's pace (a key every 140 ms) is one or two renders, not one per letter`, async () => {
        await app.listSettled();
        await app.sleep(500); // a pause: the next key is the first of a burst
        await app.evaluate(() => {
          window.__burst = [];
          const t0 = performance.now();
          new MutationObserver(() => { window.__burst.push(Math.round(performance.now() - t0)); }).observe(document.querySelector('#list'), { childList: true });
        });
        for (const v of ['h', 'ha', 'har', 'harb', 'harbo']) {
          await app.evaluate((value) => { const q = document.querySelector('#q'); q.value = value; q.dispatchEvent(new Event('input', { bubbles: true })); }, v);
          await app.sleep(140);
        }
        await app.sleep(1200);
        const renders = await app.evaluate(() => window.__burst);
        assert.ok(renders.length >= 1 && renders.length <= 2, `five keys 140 ms apart re-rendered the list ${renders.length} time(s), at ${renders.join(', ')} ms`);
        assert.ok((await app.cardTitles()).some((t) => /harbo/i.test(t)), 'the final query is what is shown');
        await app.clearSearch();
      });

      test(`[${profile}] a lone key is answered after 140 ms, however slow the last render was`, async () => {
        await app.listSettled();
        await app.evaluate(() => { typingPace.rendered(900); }); // the last search render was very slow ...
        await app.sleep(1500); // ... and a while ago: the next key starts a new burst
        const waited = await app.evaluate(async () => {
          const q = document.querySelector('#q');
          const list = document.querySelector('#list');
          const t0 = performance.now();
          let at = 0;
          new MutationObserver(() => { at = at || performance.now(); }).observe(list, { childList: true });
          q.value = 'harbor';
          q.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((resolve) => { const poll = () => (at ? resolve() : setTimeout(poll, 10)); poll(); });
          return at - t0;
        });
        assert.ok(waited >= 120 && waited < 400, `a lone key took ${Math.round(waited)} ms to reach the list`);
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

  // ---- a provider list that fails must not replace the cached catalog ----
  for (const profile of h.profiles(['desktop'])) {
    describe(`[${profile}] a provider list that fails does not replace the cached catalog`, () => {
      const logs = (app) => app.evaluate(() => uiLogs.map((l) => ({ level: l.level, message: l.message, details: l.details || '' })));
      const saved = (app) => app.evaluate(async () => {
        const c = await idbCache.get('catalogV3');
        return c ? { live: c.live.length, vod: c.vod.length, series: c.series.length, savedAt: c.savedAt, partial: c.partial || null, source: c.source, liveGroups: c.live.slice(0, 15).map((x) => x.group) } : null;
      });
      const failures = (app) => app.evaluate(() => JSON.parse(localStorage.getItem('refreshFailedAt') || '{}'));
      const lastEvent = (app) => app.evaluate(() => new Promise((resolve) => { Events.on('catalog:refresh-failed', resolve, { replay: true }); setTimeout(() => resolve(null), 3000); }));
      const fastBootVod = (app) => app.evaluate(() => { const f = JSON.parse(localStorage.getItem('fastBootV1') || 'null'); return f && f.vod ? f.vod.length : 0; });
      const HOURS = 3600 * 1000;
      const waitLog = (app, re) => app.waitFor((src) => uiLogs.some((l) => new RegExp(src).test(l.message)), re.source, { timeout: 30000 });
      const ageCache = (app, hours) => app.evaluate(async (ms) => {
        const c = await idbCache.get('catalogV3');
        c.savedAt = Date.now() - ms;
        await idbCache.set('catalogV3', c);
      }, hours * HOURS);
      // Moves every remembered failure into the past, as if the viewer came back later.
      const ageFailures = (app, ms) => app.evaluate((age) => {
        const record = JSON.parse(localStorage.getItem('refreshFailedAt') || '{}');
        for (const key of Object.keys(record)) record[key] -= age;
        localStorage.setItem('refreshFailedAt', JSON.stringify(record));
      }, ms);
      // Everything that identifies the saved catalog: where it came from, its age, what is missing and every item id.
      const fingerprint = (app) => app.evaluate(async () => {
        const c = await idbCache.get('catalogV3');
        return c && { source: c.source, savedAt: c.savedAt, partial: c.partial || null, base: c.xtSession && c.xtSession.base, ids: ['live', 'vod', 'series'].map((s) => c[s].map((x) => x.id).join(',')) };
      });

      /**
       * A cache that is 5 h old and shorter than the provider's lists (so a refresh that works shows), then a reload with the given
       * faults on the provider. Resolves when the other lists have arrived and been saved.
       */
      async function refreshWith(app, rules) {
        await fullCatalogSaved(app);
        const cached = await app.evaluate(async () => {
          const c = await idbCache.get('catalogV3');
          c.savedAt = Date.now() - 5 * 3600 * 1000;
          c.live = c.live.slice(0, 15); c.vod = c.vod.slice(0, 10); c.series = c.series.slice(0, 5);
          await idbCache.set('catalogV3', c);
          return { savedAt: c.savedAt, live: c.live.map((x) => x.id), liveGroups: c.live.map((x) => x.group) };
        });
        stack.setFaults(rules);
        await app.reload();
        await app.page.waitForFunction((n) => catalog.vod.length === n, stack.counts.vod, { timeout: 30000 });
        await until(app, async (n) => { const c = await idbCache.get('catalogV3'); return Boolean(c && c.vod.length === n); }, stack.counts.vod);
        return cached;
      }

      const BROKEN = [
        ['HTTP 503', { kind: 'status', status: 503 }],
        ['an HTML page with status 200', { kind: 'body', body: '<html><body><h1>Access blocked by firewall</h1></body></html>' }],
        ['malformed JSON', { kind: 'malformed' }],
        ['a bare false', { kind: 'body', contentType: 'application/json', body: 'false' }]
      ];
      for (const [label, rule] of BROKEN) {
        test(`[${profile}] get_live_streams answers ${label}: the saved channels stay, the other lists update, nothing wrong is saved as fresh`, async () => {
          const app = await h.openApp({ profile, stack, browser });
          try {
            const cached = await refreshWith(app, [{ target: 'get_live_streams', ...rule }]);
            const now = await app.evaluate(() => ({ live: catalog.live.map((x) => x.id), vod: catalog.vod.length, series: catalog.series.length, tab: document.querySelector('#cnt-live').textContent.trim() }));
            assert.deepEqual(now.live, cached.live, 'the saved channels are still listed');
            assert.equal(now.tab, String(cached.live.length));
            assert.deepEqual([now.vod, now.series], [stack.counts.vod, stack.counts.series], 'the lists that worked were updated');

            const s = await saved(app);
            assert.deepEqual([s.live, s.vod, s.series], [cached.live.length, stack.counts.vod, stack.counts.series], 'the cache has the saved channels, not an empty list');
            assert.deepEqual(s.partial, ['live'], 'and says what it lacks');
            assert.equal(s.source, 'xtream');
            assert.ok(Date.now() - s.savedAt < 60 * 1000, 'what did arrive is stamped now: only the missing section is asked for again');
            assert.deepEqual(Object.keys(await failures(app)), ['live'], 'the failure is remembered for that section only');
            assert.ok(await fastBootVod(app) > 0, 'the fast-start snapshot still has movies');

            const warn = (await logs(app)).find((l) => l.level === 'WARN' && /Could not refresh Live TV/.test(l.message));
            assert.ok(warn, 'one WARN names the section');
            assert.match(warn.message, /saved Live TV stays as it was/);
            assert.match(warn.details, /get_live_streams: /);
            assert.equal((await logs(app)).filter((l) => /Could not refresh/.test(l.message)).length, 1, 'only one line');
            const event = await lastEvent(app);
            assert.deepEqual([event.sections, event.kept, event.source], [['live'], ['live'], 'xtream'], 'the UI can hear about it');
            assert.equal(await app.evaluate(() => document.querySelectorAll('.sl-toast').length), 0, 'a saved list that stays on screen needs no announcement');
            app.assertNoErrors();
          } finally {
            stack.resetFaults();
            await app.close();
          }
        });
      }

      test(`[${profile}] a failed list is left alone for 10 minutes across starts; then only that list is asked for again and the cache is complete and fresh`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          const cached = await refreshWith(app, [{ target: 'get_live_streams', kind: 'status', status: 503 }]);
          assert.deepEqual((await saved(app)).partial, ['live']);
          stack.resetFaults();

          await stack.resetStats();
          await app.reload();
          await waitLog(app, /Not asking the provider again yet: Live TV failed a moment ago/);
          assert.equal(R.apiCalls(stack).total, 0, 'a start soon after the failure leaves the provider alone');
          assert.deepEqual(await app.evaluate(() => catalog.live.map((x) => x.id)), cached.live, 'the saved channels are listed meanwhile');
          assert.deepEqual((await saved(app)).partial, ['live']);

          await ageFailures(app, 11 * 60 * 1000);
          await stack.resetStats();
          await app.reload();
          await app.page.waitForFunction((n) => catalog.live.length === n, stack.counts.live, { timeout: 30000 });
          await fullCatalogSaved(app);
          assert.deepEqual(Object.keys(R.apiCalls(stack).byAction).sort(), ['auth', 'get_live_categories', 'get_live_streams'], 'only what is missing is asked for: not the movies, not the series');
          const s = await saved(app);
          assert.deepEqual([s.live, s.vod, s.series, s.partial], [stack.counts.live, stack.counts.vod, stack.counts.series, null]);
          assert.ok(Date.now() - s.savedAt < 60 * 1000, `the complete catalog is stamped now (${Math.round((Date.now() - s.savedAt) / HOURS)} h old)`);
          assert.deepEqual(await failures(app), {}, 'the failure is forgotten once the list arrived');
          assert.ok((await logs(app)).some((l) => /lacks Live TV from the last refresh/.test(l.message)), 'the start-up said why it refreshed');
          assert.ok(cached.live.length < stack.counts.live);
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] a healthy provider with no channels is believed: the list becomes empty and the cache is complete`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await refreshWith(app, [{ target: 'get_live_streams', kind: 'empty' }]);
          assert.equal(await app.evaluate(() => catalog.live.length), 0);
          const s = await saved(app);
          assert.deepEqual([s.live, s.partial], [0, null]);
          assert.ok(Date.now() - s.savedAt < 60 * 1000, 'saved as fresh');
          assert.ok(!(await logs(app)).some((l) => /Could not refresh/.test(l.message)));
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] get_live_categories fails: the new channels arrive, the saved ones keep their group, the cache stays complete`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          const cached = await refreshWith(app, [{ target: 'get_live_categories', kind: 'status', status: 500 }]);
          await app.page.waitForFunction((n) => catalog.live.length === n, stack.counts.live, { timeout: 30000 });
          const groups = await app.evaluate((ids) => ids.map((id) => (catalog.live.find((x) => x.id === id) || {}).group), cached.live);
          assert.deepEqual(groups, cached.liveGroups, 'groups of the saved channels survive');
          assert.ok(new Set(cached.liveGroups).size > 1, 'precondition: the cache had real groups');
          const s = await saved(app);
          assert.equal(s.live, stack.counts.live);
          assert.equal(s.partial, null);
          assert.ok(Date.now() - s.savedAt < 60 * 1000);
          assert.ok((await logs(app)).some((l) => l.level === 'WARN' && /group names of Live TV could not be read/.test(l.message)));
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] a manual sync while the channel list fails keeps the channels too, and the next sync completes the cache`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          const before = await app.evaluate(() => catalog.live.map((x) => x.id));
          stack.setFaults([{ target: 'get_live_streams', kind: 'status', status: 500 }]);
          await app.evaluate(async () => { tab = 'xt'; await loadPlaylist(); });
          assert.deepEqual(await app.evaluate(() => catalog.live.map((x) => x.id)), before, 'the channels are still there after the sync');
          const s = await saved(app);
          assert.deepEqual([s.live, s.partial], [before.length, ['live']]);
          assert.ok(await app.evaluate(() => document.querySelector('#dlg').open === false), 'the dialog closed as usual');
          stack.resetFaults();
          await app.evaluate(async () => { tab = 'xt'; await loadPlaylist(); });
          await fullCatalogSaved(app);
          assert.ok(Date.now() - (await saved(app)).savedAt < 60 * 1000);
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] rows that are null, numbers or strings are skipped and counted; the good rows are listed`, async () => {
        const real = await (await fetch(`${stack.mockUrl}/player_api.php?username=${CREDENTIALS.username}&password=${CREDENTIALS.password}&action=get_vod_streams`)).json();
        stack.setFaults([{ target: 'get_vod_streams', kind: 'body', contentType: 'application/json', body: JSON.stringify([real[0], null, 5, 'x', real[1], {}, { stream_id: null }]) }]);
        const app = await h.openApp({ profile, stack, browser, ready: 'none' });
        try {
          const view = await R.finished(app);
          await R.assertRecoverable(app, view);
          assert.equal(R.count(view, 'vod'), 2);
          assert.ok(R.count(view, 'live') > 0 && R.count(view, 'series') > 0, 'the other lists were not lost');
          const warn = (await logs(app)).find((l) => /get_vod_streams: 5 unusable rows skipped/.test(l.message));
          assert.ok(warn, 'the log counts the skipped rows');
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] first run without a cache: a failed list stays empty but is not remembered as fresh, and it is asked for again after the back-off`, async () => {
        stack.setFaults([{ target: 'get_live_streams', kind: 'status', status: 500 }]);
        const app = await h.openApp({ profile, stack, browser, ready: 'none' });
        try {
          const view = await R.finished(app);
          assert.ok(R.count(view, 'vod') > 0 && R.count(view, 'live') === 0, JSON.stringify(view.counts));
          await until(app, async () => { const c = await idbCache.get('catalogV3'); return Boolean(c && c.vod.length > 0 && c.partial); });
          const s = await saved(app);
          assert.deepEqual([s.live, s.partial, s.source], [0, ['live'], 'xtream'], 'incomplete, and it says so');
          assert.deepEqual(Object.keys(await failures(app)), ['live']);
          stack.resetFaults();
          await stack.resetStats();
          await app.reload({ ready: false });
          await waitLog(app, /Not asking the provider again yet: Live TV failed a moment ago/);
          assert.equal(R.apiCalls(stack).total, 0, 'the provider is not asked again at once');
          assert.equal(await app.evaluate(() => catalog.live.length), 0);

          await ageFailures(app, 11 * 60 * 1000);
          await app.reload({ ready: false });
          await app.page.waitForFunction((n) => catalog.live.length === n, stack.counts.live, { timeout: 30000 });
          await fullCatalogSaved(app);
          assert.ok(Date.now() - (await saved(app)).savedAt < 60 * 1000);
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] every provider call answers 503 on a stale saved catalog: it stays as it was, /get.php is never asked for, favourites still match`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          const favs = await app.evaluate(() => { catalog.vod.slice(3, 6).forEach(toggleFav); return [...fav]; });
          assert.equal(favs.length, 3);
          await ageCache(app, 5);
          const before = await fingerprint(app);
          assert.equal(before.source, 'xtream');
          assert.ok(Date.now() - before.savedAt > 4.5 * HOURS);

          stack.setFaults([{ target: 'api', kind: 'status', status: 503 }]);
          await stack.resetStats();
          await app.reload();
          await waitLog(app, /Could not refresh, showing saved list/);
          const calls = R.apiCalls(stack);
          assert.ok(calls.total > 0, 'the stale catalog was refreshed: the provider was asked');
          assert.equal(calls.byAction['get.php'], undefined, `the playlist download is for the first load only: ${JSON.stringify(calls.byAction)}`);
          assert.deepEqual(await fingerprint(app), before, 'the saved catalog is untouched: same source, age, base and every item id');

          const screen = await app.evaluate(() => ({ counts: [catalog.live.length, catalog.vod.length, catalog.series.length], favs: catalog.vod.filter(isFav).map((m) => m.id), tab: document.querySelector('#cnt-vod').textContent.trim() }));
          assert.deepEqual(screen.favs.sort(), favs.slice().sort(), 'the favourites still match their titles');
          assert.deepEqual(screen.counts, [stack.counts.live, stack.counts.vod, stack.counts.series]);

          const lines = (await logs(app)).filter((l) => /Could not refresh/.test(l.message));
          assert.deepEqual(lines.map((l) => [l.level, l.message]), [['WARN', 'Could not refresh, showing saved list']], 'one quiet line');
          assert.match(lines[0].details, /503|unavailable|busy|HTTP/i, 'the reason is in its details');
          assert.ok(!(await logs(app)).some((l) => /Falling back to \/get\.php/.test(l.message)));
          const event = await lastEvent(app);
          assert.deepEqual([event.sections, event.kept, event.source], [['live', 'vod', 'series'], ['live', 'vod', 'series'], 'xtream'], 'the UI can hear about it');
          assert.ok(event.reason);
          assert.deepEqual(Object.keys(await failures(app)).sort(), ['live', 'series', 'vod'], 'and the back-off is armed for every section');
          assert.equal(await app.evaluate(() => document.querySelectorAll('.sl-toast').length), 0, 'nothing intrusive');
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      const API_DOWN = [
        ['an HTML page with status 200', [{ target: 'api', kind: 'body', body: '<html><body><h1>Access blocked by firewall</h1></body></html>' }]],
        ['malformed JSON', [{ target: 'api', kind: 'malformed' }]],
        ['HTTP 403', [{ target: 'api', kind: 'status', status: 403 }]],
        ['empty lists (an account that looks lapsed)', [{ target: ['get_live_streams', 'get_vod_streams', 'get_series'], kind: 'empty' }]]
      ];
      for (const [label, rules] of API_DOWN) {
        test(`[${profile}] the provider answers ${label} on a stale saved catalog: it stays, and /get.php is never asked for`, async () => {
          const app = await h.openApp({ profile, stack, browser });
          try {
            await fullCatalogSaved(app);
            await ageCache(app, 5);
            const before = await fingerprint(app);
            stack.setFaults(rules);
            await stack.resetStats();
            await app.reload();
            await waitLog(app, /Could not refresh, showing saved list/);
            const calls = R.apiCalls(stack);
            assert.ok(calls.total > 0 && calls.byAction['get.php'] === undefined, JSON.stringify(calls.byAction));
            assert.deepEqual(await fingerprint(app), before, 'the saved catalog is untouched');
            assert.deepEqual(await app.evaluate(() => [catalog.live.length, catalog.vod.length, catalog.series.length]), [stack.counts.live, stack.counts.vod, stack.counts.series]);
            assert.equal((await logs(app)).filter((l) => /Could not refresh/.test(l.message)).length, 1);
            app.assertNoErrors();
          } finally {
            stack.resetFaults();
            await app.close();
          }
        });
      }

      test(`[${profile}] a catalog saved by the previous version (no source recorded) is recognised by its session and protected the same way`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          await app.evaluate(async (ms) => {
            const c = await idbCache.get('catalogV3');
            delete c.source;
            c.savedAt = Date.now() - ms;
            await idbCache.set('catalogV3', c);
            const f = JSON.parse(localStorage.getItem('fastBootV1'));
            delete f.source;
            localStorage.setItem('fastBootV1', JSON.stringify(f));
          }, 5 * HOURS);
          const before = await fingerprint(app);
          assert.equal(before.source, undefined);
          stack.setFaults([{ target: 'api', kind: 'status', status: 503 }]);
          await stack.resetStats();
          await app.reload();
          await waitLog(app, /Could not refresh, showing saved list/);
          assert.equal(R.apiCalls(stack).byAction['get.php'], undefined);
          assert.deepEqual(await fingerprint(app), before);
          assert.equal((await lastEvent(app)).source, 'xtream');
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] a provider that keeps failing is asked once per 10 minutes across starts, and Load does not wait for that`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          await ageCache(app, 5);
          const before = await fingerprint(app);
          stack.setFaults([{ target: 'api', kind: 'status', status: 503 }]);

          await stack.resetStats();
          await app.reload();
          await waitLog(app, /Could not refresh, showing saved list/);
          assert.ok(R.apiCalls(stack).total > 0, 'the first start asks');
          const first = await failures(app);

          await stack.resetStats();
          await app.reload();
          await waitLog(app, /Not asking the provider again yet: Live TV, Movies and Series failed a moment ago \(next try in (9|10) minutes\)/);
          assert.equal(R.apiCalls(stack).total, 0, 'a start a moment later leaves the provider alone');
          assert.deepEqual(await failures(app), first, 'the 10 minutes run from the failure, not from each start');
          assert.equal((await logs(app)).filter((l) => l.level === 'WARN').length, 0, 'and says nothing alarming');

          await ageFailures(app, 11 * 60 * 1000);
          await stack.resetStats();
          await app.reload();
          await waitLog(app, /Could not refresh, showing saved list/);
          assert.ok(R.apiCalls(stack).total > 0, 'after the back-off the provider is asked again');
          assert.ok(Object.values(await failures(app)).every((at) => Date.now() - at < 60 * 1000), 'and the clock starts again');
          assert.deepEqual(await fingerprint(app), before, 'the saved catalog is still untouched');

          stack.resetFaults();
          await stack.resetStats();
          await app.evaluate(async () => { tab = 'xt'; await loadPlaylist(); });
          assert.ok(R.apiCalls(stack).byAction.get_vod_streams >= 1, 'Load asks at once: it is the viewer asking');
          const s = await saved(app);
          assert.deepEqual([s.live, s.vod, s.series, s.source, s.partial], [stack.counts.live, stack.counts.vod, stack.counts.series, 'xtream', null]);
          assert.ok(Date.now() - s.savedAt < 60 * 1000);
          assert.deepEqual(await failures(app), {}, 'a success clears the back-off');
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] pressing Load is the viewer's choice: with the player_api down it falls back to /get.php and replaces the saved catalog`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          const before = await fingerprint(app);
          stack.setFaults([{ target: 'api', kind: 'status', status: 503 }]);
          await stack.resetStats();
          await app.evaluate(async () => { tab = 'xt'; await loadPlaylist(); });
          assert.ok(R.apiCalls(stack).byAction['get.php'] >= 1, 'the playlist was downloaded');
          await until(app, async () => { const c = await idbCache.get('catalogV3'); return Boolean(c && c.source === 'm3u'); });
          const after = await fingerprint(app);
          assert.equal(after.source, 'm3u');
          assert.ok(!after.base, 'it has no Xtream session');
          assert.notDeepEqual(after.ids, before.ids, 'it replaced the saved catalog, as the viewer asked');
          assert.ok(Date.now() - after.savedAt < 60 * 1000);
          assert.ok((await logs(app)).some((l) => /Falling back to \/get\.php/.test(l.message)));
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] first run with the player_api down: the /get.php playlist is the way in; a saved playlist is never refreshed from the Xtream lists`, async () => {
        stack.setFaults([{ target: 'api', kind: 'status', status: 503 }]);
        const app = await h.openApp({ profile, stack, browser, ready: 'none' });
        try {
          const view = await R.finished(app, { timeout: 60000 });
          await R.assertRecoverable(app, view);
          assert.ok(view.cards > 0, JSON.stringify(view.counts));
          assert.ok(R.apiCalls(stack).byAction['get.php'] >= 1, 'with nothing saved the playlist is downloaded');
          await until(app, async () => { const c = await idbCache.get('catalogV3'); return Boolean(c && c.source === 'm3u'); });
          const first = await fingerprint(app);
          assert.equal(first.partial, null);
          assert.deepEqual(await failures(app), {}, 'the player_api failure of a first load is not a back-off');

          stack.resetFaults();
          await ageCache(app, 5);
          await stack.resetStats();
          await app.reload({ ready: false });
          await waitLog(app, /comes from an M3U playlist, so it is not refreshed in the background/);
          assert.equal(R.apiCalls(stack).total, 0, 'even a healthy provider is not asked: its lists would swap the playlist for another source');
          assert.deepEqual((await fingerprint(app)).ids, first.ids);
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });

      test(`[${profile}] only the fast-start snapshot is left and the provider is down: no /get.php, the snapshot stays, and the next try after the back-off completes the catalog`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          await app.evaluate(async () => { await idbCache.set('catalogV3', null); });
          stack.setFaults([{ target: 'api', kind: 'status', status: 503 }]);
          await stack.resetStats();
          await app.reload({ ready: false });
          await waitLog(app, /Could not refresh, showing saved list/);
          assert.equal(R.apiCalls(stack).byAction['get.php'], undefined);
          const snapshot = await app.evaluate(async () => ({ vod: catalog.vod.length, idb: Boolean(await idbCache.get('catalogV3')) }));
          assert.ok(snapshot.vod > 0, 'the snapshot is on screen');
          assert.equal(snapshot.idb, false, 'and nothing was saved over it');

          stack.resetFaults();
          await ageFailures(app, 11 * 60 * 1000);
          await app.reload({ ready: false });
          await until(app, async (n) => { const c = await idbCache.get('catalogV3'); return Boolean(c && c.live.length === n && !c.partial); }, stack.counts.live);
          const s = await saved(app);
          assert.deepEqual([s.live, s.vod, s.series, s.source], [stack.counts.live, stack.counts.vod, stack.counts.series, 'xtream']);
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
          await app.close();
        }
      });
    });
  }

  // ---- the NEW badge reads the provider's added time: it has to get from the lists to the cards ----
  for (const profile of h.profiles(['desktop'])) {
    describe(`[${profile}] the NEW badge`, () => {
      test(`[${profile}] movies use added, series use added or last_modified, and they survive the caches`, async () => {
        const list = async (action) => (await fetch(`${stack.mockUrl}/player_api.php?username=${CREDENTIALS.username}&password=${CREDENTIALS.password}&action=${action}`)).json();
        const vodRows = await list('get_vod_streams');
        const seriesRows = await list('get_series');
        const now = Math.floor(Date.now() / 1000), DAY = 86400;
        // movies: a few days old (text, as the provider sends it), 40 days old (a number), no time at all
        vodRows[0].added = String(now - 3 * DAY);
        vodRows[1].added = now - 40 * DAY;
        delete vodRows[2].added;
        // series: only last_modified (recent), only last_modified (old), both (added is recent, last_modified old)
        seriesRows[0].last_modified = String(now - 5 * DAY);
        delete seriesRows[0].added;
        seriesRows[1].last_modified = String(now - 90 * DAY);
        delete seriesRows[1].added;
        seriesRows[2].last_modified = String(now - 90 * DAY);
        seriesRows[2].added = String(now - DAY);
        stack.setFaults([
          { target: 'get_vod_streams', kind: 'body', contentType: 'application/json', body: JSON.stringify(vodRows) },
          { target: 'get_series', kind: 'body', contentType: 'application/json', body: JSON.stringify(seriesRows) }
        ]);
        const ids = { vod: vodRows.slice(0, 3).map((r) => `vod:${r.stream_id}`), series: seriesRows.slice(0, 3).map((r) => `series:${r.series_id}`) };
        const expected = {
          vod: [{ added: now - 3 * DAY, badge: true }, { added: now - 40 * DAY, badge: false }, { added: 0, badge: false }],
          series: [{ added: now - 5 * DAY, badge: true }, { added: now - 90 * DAY, badge: false }, { added: now - DAY, badge: true }]
        };
        const app = await h.openApp({ profile, stack, browser });
        try {
          // what the cards are built from: the item's added time and the markup buildCard makes of it
          const cards = () => app.evaluate((want) => {
            const was = sec, out = {};
            for (const kind of ['vod', 'series']) {
              sec = kind;
              out[kind] = want[kind].map((id) => { const it = catalog[kind].find((x) => x.id === id); return { added: it.added || 0, badge: /class="bdg new"/.test(buildCard(it, 0)) }; });
            }
            sec = was;
            return out;
          }, ids);
          assert.deepEqual(await cards(), expected, 'from the provider');
          await fullCatalogSaved(app);
          const saved = await app.evaluate(async (want) => {
            const c = await idbCache.get('catalogV3');
            const fast = JSON.parse(localStorage.getItem('fastBootV1')).vod;
            return { vod: want.vod.map((id) => c.vod.find((x) => x.id === id).added), series: want.series.map((id) => c.series.find((x) => x.id === id).added), fast: fast.length > 0 && fast.every((m) => m.added === undefined || m.added > 1e9) && fast.some((m) => m.added > 1e9) };
          }, ids);
          assert.deepEqual(saved, { vod: [now - 3 * DAY, now - 40 * DAY, undefined], series: [now - 5 * DAY, now - 90 * DAY, now - DAY], fast: true }, 'IndexedDB and the fast-start snapshot keep it, and only where there is one');

          // the same from the caches alone, and on the real cards
          await app.blockApi(true);
          try {
            await app.reload();
            assert.deepEqual(await cards(), expected, 'from the caches');
            const onScreen = async (title, id) => {
              await app.search(title);
              return app.evaluate((x) => { const c = document.querySelector(`#list .ch[data-item-id="${x}"]`); return c ? c.querySelector('.bdg.new') !== null : null; }, id);
            };
            assert.equal(await onScreen(vodRows[0].name, ids.vod[0]), true, 'the recent movie shows NEW');
            assert.equal(await onScreen(vodRows[1].name, ids.vod[1]), false, 'the old one does not');
            await app.clearSearch();
          } finally {
            await app.blockApi(false);
          }
          app.assertNoErrors();
        } finally {
          stack.resetFaults();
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
          await fullCatalogSaved(app);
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
          await fullCatalogSaved(app);
          await app.evaluate(async () => {
            await idbCache.set('catalogV3', { live: 'broken', vod: [null, 5], series: true, savedAt: Date.now() });
            localStorage.removeItem('fastBootV1');
          });
          await app.reload();
          const failed = (await logLines(app)).find((l) => l.level === 'ERROR' && /Startup step "catalog-cache" failed/.test(l.message));
          assert.ok(failed, 'the start-up guard logged it');
          assert.match(failed.details, /damaged/i);
          assert.equal((await app.snapshot()).counts.vod, String(stack.counts.vod), 'the catalog came back from the provider');
          await until(app, async () => { const c = await idbCache.get('catalogV3'); return Boolean(c && Array.isArray(c.vod) && c.vod.length > 10); });
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] a partly damaged cached catalog keeps its good entries and says what it skipped`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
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

      test(`[${profile}] a list saved by a very old version is shown, then replaced by the provider's catalog (it has no source to protect)`, async () => {
        const app = await h.openApp({ profile, stack, browser, ready: 'none', storage: { cache: [{ name: 'Old Channel', url: 'http://old.invalid/live/u/p/1.ts', group: 'Old', logo: '' }] } });
        try {
          await app.waitFor((n) => catalog.vod.length === n, stack.counts.vod, { timeout: 30000 });
          await fullCatalogSaved(app);
          assert.equal(await app.evaluate(() => localStorage.getItem('cache')), null, 'the old list is removed once the catalog is saved');
          assert.equal(await app.evaluate(() => catalog.live.some((x) => x.name === 'Old Channel')), false);
          assert.equal(await app.evaluate(async () => (await idbCache.get('catalogV3')).source), 'xtream');
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });

      // Start-up decides whether to download again from what the cache held, not from the raw payload (which is released once hydrated).
      // The mock keeps only its last 500 requests, so every test starts from a cleared log.
      const providerCalls = () => stack.stats().log.filter((e) => e.p.includes('player_api.php')).length;
      const waitForCalls = async (app, ms = 15000) => {
        const deadline = Date.now() + ms;
        while (providerCalls() === 0 && Date.now() < deadline) await app.sleep(100);
        return providerCalls();
      };

      test(`[${profile}] start-up from a fresh cached catalog does not download it again`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          await stack.resetStats();
          await app.reload();
          await app.sleep(2000); // long enough for a wrongly forced refresh to start
          assert.equal(providerCalls(), 0, 'no request to the provider');
          assert.ok((await app.snapshot()).cards > 0);
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] start-up from a stale cached catalog shows it at once and refreshes it in the background`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          await app.evaluate(async () => {
            const c = await idbCache.get('catalogV3');
            c.savedAt = Date.now() - 5 * 3600 * 1000;
            await idbCache.set('catalogV3', c);
          });
          await stack.resetStats();
          await app.reload();
          assert.equal((await app.snapshot()).counts.vod, String(stack.counts.vod), 'the cached catalog is listed');
          assert.ok(await waitForCalls(app) > 0, 'a background refresh asked the provider');
        } finally {
          await app.close();
        }
      });

      test(`[${profile}] start-up with only the fast-start snapshot downloads the full catalog`, async () => {
        const app = await h.openApp({ profile, stack, browser });
        try {
          await fullCatalogSaved(app);
          await app.evaluate(async () => { await idbCache.set('catalogV3', null); });
          await stack.resetStats();
          await app.page.goto(`${app.appUrl}/${app.profileDef.query}`, { waitUntil: 'domcontentloaded' });
          assert.ok(await waitForCalls(app) > 0, 'the full catalog is requested');
          await app.waitReady();
          assert.equal((await app.snapshot()).counts.vod, String(stack.counts.vod));
        } finally {
          await app.close();
        }
      });
    });
  }

  for (const profile of h.profiles(['desktop'])) {
    describe(`[${profile}] credentials never reach the log`, () => {
      const USER = 'USERNAME777';
      const PASS = 'PASSWORD888';
      const TOKEN = 'TOKEN999zz';
      const logLines = (app) => app.evaluate(() => uiLogs.map((l) => `[${l.level}] ${l.message}${l.details ? ` | ${l.details}` : ''}`));
      const leaks = (lines, words) => lines.filter((l) => words.some((w) => l.includes(w)));

      /** An M3U provider that is not Xtream: links shaped /USER/PASS/ID, and a 404 page that echoes the path, like many panels do. */
      async function startPlainProvider() {
        const server = http.createServer((req, res) => {
          const base = `http://127.0.0.1:${server.address().port}`;
          res.setHeader('Access-Control-Allow-Origin', '*');
          if (req.url.startsWith('/get.php')) {
            res.setHeader('Content-Type', 'audio/x-mpegurl');
            res.end(['#EXTM3U',
              '#EXTINF:-1 tvg-id="a" group-title="News",Chan One', `${base}/${USER}/${PASS}/4242.ts`,
              '#EXTINF:-1 group-title="News",Chan Two', `${base}/live/${USER}/${PASS}/4243.m3u8?token=${TOKEN}`, ''].join('\n'));
            return;
          }
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain');
          res.end(`Cannot GET ${req.url}`);
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        return {
          base: `http://127.0.0.1:${server.address().port}`,
          close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); })
        };
      }

      test(`[${profile}] a pasted playlist link and the /USER/PASS/ID stream links of its channels are logged without the login`, async () => {
        const provider = await startPlainProvider();
        const app = await h.openApp({ profile, stack, browser, login: 'none', ready: 'none' });
        try {
          await app.evaluate(async (link) => {
            switchDlgTab('url');
            document.querySelector('#url').value = link;
            await loadPlaylist();
          }, `${provider.base}/get.php?username=${USER}&password=${PASS}&type=m3u_plus&output=ts`);
          assert.equal(await app.evaluate(() => catalog.live.length), 2, 'the playlist was loaded');
          for (const name of ['Chan One', 'Chan Two']) {
            await app.evaluate((n) => { play(catalog.live.find((c) => c.name === n)); }, name);
            await app.waitFor((n) => uiLogs.some((l) => l.message === `Could not play "${n}"`), name, { timeout: 40000 });
          }
          const lines = await logLines(app);
          assert.deepEqual(leaks(lines, [USER, PASS, TOKEN]), [], 'no part of the login is in the log');
          const log = lines.join('\n');
          assert.match(log, /Fetching M3U playlist link \| http:\/\/127\.0\.0\.1:\d+\/get\.php\?username=\*\*\*&password=\*\*\*&type=m3u_plus&output=ts/, 'the link stays readable around the masks');
          assert.match(log, /Playing "Chan One" \| mode=\w+, url=http:\/\/127\.0\.0\.1:\d+\/\*\*\*\/\*\*\*\/4242\.ts/, 'host, port, id and extension stay');
          assert.match(log, /Playing "Chan Two" \| mode=\w+, url=http:\/\/127\.0\.0\.1:\d+\/live\/\*\*\*\/\*\*\*\/4243\.m3u8\?token=\*\*\*/);
          // What the Logs dialog shows is what the Copy button copies: check the rendered box as well.
          const shown = await app.evaluate(async () => { await openLogs(); return document.querySelector('#logBox').innerText; });
          assert.ok(!shown.includes(USER) && !shown.includes(PASS) && !shown.includes(TOKEN), 'the Logs dialog does not show it either');
          assert.ok(shown.includes('get.php'), 'and it is not empty');
        } finally {
          await app.close();
          await provider.close();
        }
      });

      test(`[${profile}] an Xtream login, its API calls and its stream links are logged without the login`, async () => {
        const app = await h.openApp({ profile, stack, browser, login: 'ui' });
        try {
          await app.search('Midnight Harbor');
          await app.tap(app.card('Midnight Harbor'));
          await app.waitPlaying({ minTime: 1 });
          await app.closePlayerUi();
          const lines = await logLines(app);
          const log = lines.join('\n');
          assert.doesNotMatch(log, /(?:username|password)=demo\b/i, 'the Xtream API calls are masked');
          assert.doesNotMatch(log, /\/demo\/demo\//, 'so are the stream links');
          assert.match(log, /Authenticating with Xtream Player API \| http:\/\/127\.0\.0\.1:\d+\/player_api\.php\?username=\*\*\*&password=\*\*\*/);
          assert.match(log, /Playing "Midnight Harbor[^"]*" \| mode=\w+, url=http:\/\/127\.0\.0\.1:\d+\/movie\/\*\*\*\/\*\*\*\/\d+\.\w+/);
          app.assertNoErrors();
        } finally {
          await app.close();
        }
      });
    });
  }

  // Every saved setting the start-up reads, damaged in every way a foreign or corrupted value can be. The first version of
  // this bug: a non-string subColor made applySubAppearance() throw before the app could say it was ready.
  const SETTINGS = Object.keys(Storage.KEYS).filter((key) => Storage.KEYS[key].setting);
  const damage = (raw) => Object.fromEntries(SETTINGS.map((key) => [key, raw]));
  const KINDS = [
    ['a number', damage('-1')],
    ['a boolean', damage('true')],
    ['an array', damage('[1,2,3,"x",null]')],
    ['an object', damage('{"a":{"b":[null]},"toString":1}')],
    ['a string that is no valid value', damage('"not-a-valid-value"')],
    ['30,000 levels of nesting', damage(`${'['.repeat(30000)}${']'.repeat(30000)}`)],
    ['values out of range or malicious', {
      vol: '7', subSize: '1000000000', subBgAlpha: '-3', subColor: '"red;}body{display:none"', subBgColor: '"#12"', proxyUrl: '"javascript:alert(1)"',
      tvMode: '"yes"', hideFooter: '1', theme: '"nope"', fx: '"turbo"', style: '"nope"', glassSlow: '"yes"', uaChoice: '"\\u0000"', workingUA: '5', subLang: '[]', subLangPref: '{}'
    }]
  ];

  for (const profile of h.profiles()) {
    describe(`[${profile}] saved settings of the wrong type or range`, () => {
      for (const [label, entries] of KINDS) {
        test(`[${profile}] every saved setting holding ${label}: the app starts with the defaults and says what it ignored`, async () => {
          assert.deepEqual(Object.keys(entries).sort(), [...SETTINGS].sort(), 'every setting of the registry is damaged');
          const app = await h.openApp({ profile, stack, browser, initScripts: [{ fn: R.INIT.lsRaw, arg: { entries } }] });
          try {
            const state = await app.evaluate(() => ({
              fatal: Boolean(document.querySelector('.sl-fatal')),
              cards: document.querySelectorAll('#list .ch').length,
              sub: { color: subState.color, bg: subState.bgColor, size: subState.size, alpha: subState.bgAlpha },
              fg: document.documentElement.style.getPropertyValue('--sub-fg'),
              cueStyle: (document.getElementById('subCueStyle') || {}).textContent || '',
              volume: document.querySelector('#v').volume,
              theme: document.documentElement.dataset.theme,
              glass: document.documentElement.dataset.glass,
              themes: Theme.list.map((t) => t.key),
              proxied: buildProxyUrl('http://h/x'),
              login: [document.querySelector('#xs').value, document.querySelector('#xu').value, document.querySelector('#xp').value]
            }));
            assert.equal(state.fatal, false, 'no boot-failure card');
            assert.ok(state.cards > 0, 'the catalog is listed');
            assert.deepEqual(state.sub, { color: '#ffffff', bg: '#000000', size: 24, alpha: 0.75 }, 'subtitle appearance falls back to the defaults');
            assert.equal(state.fg, '#ffffff');
            assert.ok(!/display:\s*none|body\s*\{/.test(state.cueStyle), `no CSS from a saved value reaches the cue style: ${state.cueStyle}`);
            assert.equal(state.glass, undefined, 'the classic style');
            assert.equal(state.volume, 1, 'volume falls back to full');
            assert.ok(state.themes.includes(state.theme), `a known theme is applied (${state.theme})`);
            assert.ok(!/javascript:/i.test(state.proxied), 'a saved proxy that is no URL is not used');
            assert.deepEqual(state.login[2], stack.creds.password, 'the saved login is untouched');
            const lines = await R.appLogs(app);
            for (const key of ['subColor', 'subBgColor', 'subSize', 'subBgAlpha', 'vol']) {
              assert.ok(lines.some((l) => l.level === 'WARN' && l.message.includes(`The saved setting "${key}"`) && /ignored/.test(l.message)), `the log says "${key}" was ignored`);
            }
            app.assertNoErrors();
          } finally {
            await app.close();
          }
        });
      }
    });
  }

  for (const profile of h.profiles(['desktop'])) {
    describe(`[${profile}] the boot-failure card: Reset settings`, () => {
      test(`[${profile}] arrows cycle the three buttons; Reset settings clears the preferences and keeps the login, favourites and history`, async () => {
        const seed = { subColor: '#112233', subSize: 40, vol: 0.3, theme: 'noir', hideFooter: true, fav: ['vod:1'], watchHistory: [{ id: 'vod:1', name: 'Keep me', kind: 'vod' }] };
        const app = await h.openApp({ profile, stack, browser, storage: seed });
        try {
          await app.page.route('**/js/app.js', (route) => route.fulfill({ contentType: 'application/javascript', body: 'throw new Error("boot failure");' }));
          await app.page.reload({ waitUntil: 'domcontentloaded' });
          await app.waitFor(() => document.querySelector('.sl-fatal'), null, { timeout: 10000 });
          const focused = () => app.evaluate(() => document.activeElement.textContent);
          assert.deepEqual(await app.evaluate(() => [...document.querySelectorAll('.sl-fatal button')].map((b) => b.textContent)), ['Reload', 'Clear cached catalog', 'Reset settings']);
          assert.equal(await focused(), 'Reload');
          await app.press('Right');
          assert.equal(await focused(), 'Clear cached catalog');
          await app.press('Right');
          assert.equal(await focused(), 'Reset settings');
          await app.press('Right');
          assert.equal(await focused(), 'Reload', 'the focus wraps around');
          await app.press('Left');
          assert.equal(await focused(), 'Reset settings', 'and goes back');
          await app.page.unroute('**/js/app.js');
          await app.page.evaluate(() => document.querySelector('.sl-fatal button:last-child').click());
          await app.page.waitForLoadState('domcontentloaded');
          await app.waitReady();
          const stored = await app.evaluate(() => Object.fromEntries(['subColor', 'subSize', 'vol', 'theme', 'hideFooter', 'xtMeta', 'fav', 'watchHistory'].map((k) => [k, localStorage.getItem(k)])));
          assert.notEqual(stored.subColor, '"#112233"', 'the saved subtitle colour is gone (the default is saved again at start-up)');
          assert.notEqual(stored.subSize, '40');
          assert.notEqual(stored.vol, '0.3');
          assert.notEqual(stored.theme, '"noir"');
          assert.notEqual(stored.hideFooter, 'true');
          assert.ok(JSON.parse(stored.xtMeta).s, 'the login stays');
          assert.deepEqual(JSON.parse(stored.fav), ['vod:1'], 'favourites stay');
          assert.ok(JSON.parse(stored.watchHistory).some((x) => x.name === 'Keep me'), 'history stays');
          assert.equal(await app.evaluate(() => subState.color), '#ffffff', 'the app runs with the defaults');
          assert.ok((await app.cardCount()) > 0, 'and shows the catalog');
        } finally {
          await app.close();
        }
      });
    });
  }
});
