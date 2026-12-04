'use strict';
/* Sections (history / movies / series / channels), category chips, the hero card and the rows layout. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const MOVIE_DEFAULT = '2026 Arabic | عربي';
const SERIES_DEFAULT = 'EG | مسلسلات مصرية';
const total = (chips) => chips.filter((c) => !['All', 'Favorites', 'Continue'].includes(c.name)).reduce((n, c) => n + c.count, 0);

suite('browse', {}, ({ t, profile }) => {
  t('lands on Movies in the pinned 2026 Arabic group, with pinned groups first', async (app) => {
    assert.equal(await app.activeSection(), 'vod');
    const chips = await app.chips();
    assert.equal(chips.find((c) => c.on).name, MOVIE_DEFAULT);
    assert.deepEqual(chips.slice(0, 2).map((c) => c.name), [MOVIE_DEFAULT, 'Top 100 IMDB | افضل 100 فيلم'], 'pinned groups lead');
    assert.deepEqual(chips.slice(2, 4).map((c) => c.name), ['All', 'Favorites']);
    const known = chips.find((c) => c.name === MOVIE_DEFAULT).count;
    assert.equal(await app.cardCount(), known, 'the grid shows every movie of the group');
    assert.ok(await app.page.locator('#heroBanner').count(), 'a hero card is shown');
  });

  t('chip counts add up to the section total', async (app) => {
    const chips = await app.chips();
    assert.equal(total(chips), app.stack.counts.vod);
    assert.equal(chips.find((c) => c.name === 'All').count, app.stack.counts.vod);
    assert.ok(chips.some((c) => c.name === 'Movies'), 'items with an unknown category fall into "Movies"');
  });

  t('choosing a category shows exactly its movies', async (app) => {
    const chips = await app.chips();
    const action = chips.find((c) => c.name === 'EN | Action');
    await app.tap(app.chip('EN | Action'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'EN | Action');
    assert.equal(await app.cardCount(), action.count);
    const heading = await app.evaluate(() => document.querySelector('#list .row-title').textContent.trim());
    assert.equal(heading, 'EN | Action');
    const ids = await app.page.$$eval('#list .ch', (els) => els.map((e) => e.dataset.itemId));
    assert.ok(ids.length > 0);
    assert.deepEqual([...new Set(ids.map((id) => app.stack.categoryOf('vod', id)))], ['EN | Action'], 'every card belongs to the chosen category');
  });

  t('All shows one row per category, pinned groups first', async (app) => {
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .row-sec').length > 1);
    const rows = await app.page.$$eval('#list .row-sec', (secs) => secs.map((s) => ({ title: s.querySelector('.row-title').textContent.trim(), cards: s.querySelectorAll('.ch').length })));
    assert.equal(rows[0].title, MOVIE_DEFAULT);
    assert.ok(rows.length <= 14, `at most 14 rows (${rows.length})`);
    assert.ok(rows.every((r) => r.cards >= 1 && r.cards <= 20), 'rows hold up to 20 cards');
    const chips = await app.chips();
    assert.equal(rows[0].cards, Math.min(20, chips.find((c) => c.name === MOVIE_DEFAULT).count));
  });

  t('Favorites with nothing favorited says so', async (app) => {
    await app.tap(app.chip('Favorites'));
    await app.page.waitForFunction(() => document.querySelector('#list .empty'));
    assert.match(await app.evaluate(() => document.querySelector('#list .empty').textContent), /No movies to show|No favorites yet/i);
    assert.equal(await app.cardCount(), 0);
  });

  t('Series opens in the Egyptian series group', async (app) => {
    await app.tap('#sections .sec[data-sec="series"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    const chips = await app.chips();
    assert.equal(chips.find((c) => c.on).name, SERIES_DEFAULT);
    assert.equal(chips[0].name, SERIES_DEFAULT, 'pinned first');
    assert.equal(total(chips), app.stack.counts.series);
    assert.equal(await app.cardCount(), chips[0].count);
    // The "foreign" and Turkish groups are never pinned as the default.
    assert.ok(!/اجنب|foreign|تركي/i.test(chips.find((c) => c.on).name));
  });

  t('Channels lists live channels as wide cards with no hero', async (app) => {
    await app.tap('#sections .sec[data-sec="live"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    const chips = await app.chips();
    assert.equal(chips.find((c) => c.on).name, 'All');
    assert.equal(total(chips), app.stack.counts.live);
    assert.equal(await app.page.locator('#heroBanner').count(), 0, 'no hero for channels');
    assert.ok(await app.page.locator('#list .ch.wide').count() > 0, 'channel cards are the wide kind');
  });

  t('History starts empty with an explanation', async (app) => {
    await app.tap('#sections .sec[data-sec="history"]');
    await app.page.waitForFunction(() => document.querySelector('#list .empty'));
    assert.match(await app.evaluate(() => document.querySelector('#list .empty').textContent), /watch history is empty/i);
    assert.equal((await app.chips()).map((c) => c.name).join(), 'All,In Progress,Channels,Movies,Series');
  });

  t('section buttons show the catalog sizes', async (app) => {
    const snap = await app.snapshot();
    assert.deepEqual([snap.counts.history, snap.counts.vod, snap.counts.series, snap.counts.live], ['0', String(app.stack.counts.vod), String(app.stack.counts.series), String(app.stack.counts.live)]);
  });

  t('the hero card shows the pick, steps through picks and plays it', async (app) => {
    const title = () => app.evaluate(() => document.querySelector('#heroBanner .hero-title').textContent.trim());
    const first = await title();
    assert.ok(first.length > 0);
    assert.equal(await app.page.locator('#heroBanner .hero-seg').count(), 5, 'five picks');
    if (profile === 'desktop') { // previous/next buttons are for the mouse; touch swipes and the d-pad have their own tests
      await app.tap('#heroBanner [data-hero-nav="1"]');
      await app.page.waitForFunction((was) => document.querySelector('#heroBanner .hero-title').textContent.trim() !== was, first);
      assert.notEqual(await title(), first);
    }
    await app.tap('#heroBanner [data-hero="play"]');
    await app.waitPlaying({ minTime: 1 });
    assert.equal(await app.isPlayerOpen(), true);
  });

  t('the hero backdrop is painted from the poster once the page is idle (the flat TV profile has none)', async (app) => {
    // Posters come from another origin, so the canvas is tainted and its pixels unreadable: the filter paint() sets is the sign it ran.
    const painted = () => {
      const cv = document.querySelector('#heroBanner canvas.hero-bg');
      return cv ? cv.getContext('2d').filter === 'saturate(1.4)' : null;
    };
    if (profile === 'tv') { assert.equal(await app.evaluate(painted), null, 'no backdrop canvas on the TV'); return; }
    await app.page.waitForFunction(painted, null, { timeout: 8000 });
  });

  // getContext on the backdrop canvas is where paint() starts: the init script notes when that first happens (asking from the test would create the context itself).
  const noteBackdropPaint = () => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if (this.classList.contains('hero-bg') && window.__heroPaintAt === undefined) window.__heroPaintAt = performance.now();
      return getContext.apply(this, args);
    };
  };
  t('the hero backdrop is not painted while the start-up is still being answered, and is painted once it has settled', {
    profiles: ['mobile', 'desktop'],
    faults: [{ target: 'get_series', kind: 'latency', ms: 1200 }],
    open: { ready: 'none', initScripts: [noteBackdropPaint] }
  }, async (app) => {
    // the movies arrive first and the hero is drawn with its poster; the series list is still on its way for another second
    await app.waitFor(() => {
      const poster = document.querySelector('#heroBanner .hero-poster');
      return Boolean(poster && poster.complete && poster.naturalWidth && document.querySelector('#heroBanner canvas.hero-bg'));
    }, null, { timeout: 15000 });
    assert.equal(await app.evaluate(() => window.__sl.marks.catalogReady === undefined), true, 'the start-up is still in flight');
    await app.sleep(400); // an idle slot would have come by now
    assert.equal(await app.evaluate(() => window.__heroPaintAt), undefined, 'the backdrop waits for the first screen to be complete');
    await app.waitReady();
    await app.waitFor(() => window.__heroPaintAt !== undefined, null, { timeout: 8000 });
    const seen = await app.evaluate(() => ({ at: window.__heroPaintAt, ready: window.__sl.marks.catalogReady, filter: document.querySelector('#heroBanner canvas.hero-bg').getContext('2d').filter }));
    assert.ok(seen.at >= seen.ready, `painted after the catalog was ready (${Math.round(seen.at)} ms, ready at ${Math.round(seen.ready)} ms)`);
    assert.equal(seen.filter, 'saturate(1.4)', 'the wash was drawn');
  });

  t('titles hide the release year', async (app) => {
    await app.search('Quiet Mountain');
    const titles = await app.cardTitles();
    assert.ok(titles.includes('The Quiet Mountain'), `year dropped from "The Quiet Mountain (2019)": ${titles.join(' | ')}`);
    await app.search('Desert Storm');
    assert.ok((await app.cardTitles()).includes('Desert Storm'), '"Desert Storm 2021" shows without the trailing year');
  });
});
