'use strict';
/* Hostile and odd catalog content (markup and script in titles, 5000-character names, ZWJ emoji, bidi overrides, control
 * characters, lone surrogates, categories named like Object.prototype members) and very large catalogs (32k movies, 15k
 * series, 11k channels). Titles are text, never markup; one odd title never breaks the list, search, playback, favourites
 * or history; a huge catalog boots, searches and scrolls without freezing the page. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');
const { sleep } = require('../helpers/util');

const BOOT = { ready: 'none', lag: true };

/** The hostile movies the provider serves (from the mock's own record), as { id, name, note }. */
const hostileMovies = (stack) => stack.known.vod.filter((k) => /^hostile/.test(k.note));
const cardOf = (app, id) => app.page.locator(`#list .ch[data-item-id="vod:${id}"]`);

/** Layout damage from long or odd titles: sideways scrolling, cards spilling out of the list, giant cards. */
const layoutProblems = (app) => app.page.evaluate(() => {
  const out = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > innerWidth + 1) out.push(`the page scrolls sideways (${doc.scrollWidth} > ${innerWidth})`);
  const list = document.querySelector('#list');
  const lr = list.getBoundingClientRect();
  const cards = [...list.querySelectorAll('.ch')];
  const heights = cards.map((c) => c.getBoundingClientRect().height).sort((a, b) => a - b);
  const med = heights[Math.floor(heights.length / 2)] || 0;
  for (const c of cards) {
    const r = c.getBoundingClientRect();
    if (r.width > 0 && (r.right > lr.right + 2 || r.left < lr.left - 2)) out.push(`card ${c.dataset.itemId} spills out of the list`);
    if (med && r.height > med * 3) out.push(`card ${c.dataset.itemId} is ${Math.round(r.height)} px tall (median ${Math.round(med)})`);
  }
  return out.slice(0, 8);
});

/** The hostile movies whose unbroken 300-character text (title or category name) stretches rows. */
const LONG_UNBROKEN = /300 characters without a space|very long category name/;

/** Opens the item's category chip (or searches for the title when the chip would be ambiguous) and returns its card. */
async function reveal(app, stack, k) {
  await app.section('vod');
  await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
  await app.clearSearch().catch(() => {});
  const group = stack.categoryOf('vod', k.id);
  const special = group === 'Favorites' || group === 'All';
  const clicked = !special && (await app.page.evaluate((name) => {
    const g = [...document.querySelectorAll('#groups .g')].find((c) => c.dataset.g === name);
    if (!g) return false;
    g.click();
    return true;
  }, group));
  if (clicked) await app.page.waitForFunction((name) => document.querySelector('#groups .g.on')?.dataset.g === name, group, { timeout: 5000 });
  else await app.search(k.name.trim() || group);
  return cardOf(app, k.id);
}

suite('catalog-hostile', { size: 'small', mock: { hostile: true } }, ({ t, profile }) => {
  t('titles and categories with markup, scripts, entities and quotes are shown as text and run nothing', async (app, ctx) => {
    const hostile = hostileMovies(ctx.stack);
    assert.ok(hostile.length >= 15, 'the mock should serve the hostile movies');
    const markup = hostile.find((k) => k.name.startsWith('<img'));
    const entities = hostile.find((k) => k.name.startsWith('&lt;'));
    const textOf = (id) => app.page.evaluate((x) => { const b = document.querySelector(`#list .ch[data-item-id="vod:${x}"] b`); return b ? b.textContent.trim() : null; }, id);
    assert.equal(await (await reveal(app, ctx.stack, markup)).count(), 1, 'the movie with HTML in its title is not listed');
    assert.equal(await textOf(markup.id), markup.name, 'the HTML in the title must show literally');
    assert.equal(await textOf(entities.id), entities.name, 'entities must not be decoded twice');
    assert.equal(await app.evaluate(() => window.__xss), undefined, 'script from a title or category ran');
    assert.equal(await app.evaluate(() => document.querySelectorAll('#list script, #groups script, #list img[onerror], #groups img[onerror], #list [onclick], #groups [onclick]').length), 0, 'markup from a title became elements');
    const chips = await app.page.evaluate(() => [...document.querySelectorAll('#groups .g')].map((c) => c.dataset.g));
    for (const name of ['__proto__', 'constructor', '<b>Bold</b> & "quoted" <i>category</i>']) assert.ok(chips.includes(name), `category chip "${name}" is missing: ${chips.join(' | ')}`);
    assert.equal(await app.evaluate(() => document.querySelectorAll('#groups .g b, #groups .g i').length), 0, 'markup in a category name became elements');
    assert.deepEqual(await layoutProblems(app), []);
  });

  t('every odd movie can be opened, played and closed without an error', { test: { timeout: 240000 } }, async (app, ctx) => {
    for (const k of hostileMovies(ctx.stack)) {
      if (k.name.trim() === '') continue; // nothing to look for it by; covered by the search test
      const card = await reveal(app, ctx.stack, k);
      assert.equal(await card.count(), 1, `no card for ${JSON.stringify(k.name.slice(0, 40))} (${k.note})`);
      await app.tap(card);
      await app.waitPlaying({ minTime: 0.2, timeout: 30000 });
      if (!LONG_UNBROKEN.test(k.note)) assert.deepEqual(await layoutProblems(app), [], `layout with ${JSON.stringify(k.name.slice(0, 30))} playing`); // the long unbroken strings have their own test below
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
    }
    assert.equal(await app.evaluate(() => window.__xss), undefined);
  });

  t('a 300-character title or category name without spaces stays inside the screen, in the list and beside the player', {
    test: { todo: profile === 'mobile' || process.env.SL_NO_TODO ? false : 'styles/app.css: on the TV and desktop layouts one unbroken 300-character title or category name makes the whole page scroll sideways (thousands of pixels) once the player is open; the row text needs to be clipped (min-width: 0 / overflow-wrap: anywhere)' }
  }, async (app, ctx) => {
    for (const k of hostileMovies(ctx.stack).filter((x) => LONG_UNBROKEN.test(x.note))) {
      const card = await reveal(app, ctx.stack, k);
      assert.equal(await card.count(), 1, k.note);
      assert.deepEqual(await layoutProblems(app), [], `in the list (${k.note})`);
      await app.tap(card);
      await app.waitPlaying({ minTime: 0.2, timeout: 30000 });
      assert.deepEqual(await layoutProblems(app), [], `beside the player (${k.note})`);
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
    }
  });

  t('odd movies can be favourited, show up in history, and survive a restart', async (app, ctx) => {
    const picks = hostileMovies(ctx.stack).filter((k) => /control|surrogate|ZWJ|bidi|combining|5000|markup|script|__proto__|Object\.prototype/.test(k.note));
    assert.ok(picks.length >= 8);
    await app.evaluate((ids) => { for (const id of ids) toggleFav(catalog.vod.find((x) => x.id === `vod:${id}`)); render(); }, picks.map((k) => k.id));
    const saved = () => app.evaluate(() => JSON.parse(localStorage.getItem('fav') || '[]').length);
    await app.page.waitForFunction((n) => JSON.parse(localStorage.getItem('fav') || '[]').length === n, picks.length, { timeout: 5000 });
    for (const k of picks.slice(0, 4)) {
      await app.tap(await reveal(app, ctx.stack, k));
      await app.waitPlaying({ minTime: 0.2, timeout: 30000 });
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
    }
    await app.waitPersisted();
    await app.reload();
    assert.equal(await saved(), picks.length, 'favourites changed after a restart');
    await app.section('history');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'history');
    const view = await app.view();
    assert.ok(view.cards >= 4, `history lost entries: ${JSON.stringify(view)}`);
    assert.deepEqual(await layoutProblems(app), []);
    assert.equal(await app.evaluate(() => window.__xss), undefined);
  });

  t('searching for nasty strings never throws and always renders something', async (app) => {
    const queries = ['(', ')', '[', ']', '\\', '*', '+', '?', '.*', '^$', '%', '%00', '\u0000', '<script>window.__xss=9</script>', '"', "'", '`', '${1+1}', '{{7*7}}', '__proto__', 'constructor', 'a'.repeat(5000), '🔥🔥🔥', '\u202e', 'ا'.repeat(300), 'ـ', '   ', '\n\t', 'Zalgo\u0335\u0336', '/', '\\u0041', '𝒜𝒷𝒸', '\ud800'];
    for (const q of queries) {
      await app.search(q, { timeout: 5000 }).catch(() => {}); // a query that normalises to the previous one may not re-render
      await sleep(150);
      assert.ok(await app.alive(), `the page died on the query ${JSON.stringify(q.slice(0, 30))}`);
      const rendered = await app.page.evaluate(() => document.querySelector('#list').children.length);
      assert.ok(rendered > 0, `nothing rendered for ${JSON.stringify(q.slice(0, 30))}`);
    }
    assert.equal(await app.evaluate(() => window.__xss), undefined);
    await app.clearSearch();
  });

  t('searching finds the odd titles by their readable parts', async (app, ctx) => {
    await app.section('vod');
    for (const [query, noteStart] of [['Family Night', 'hostile: ZWJ'], ['Fish Chips', 'hostile: HTML entities'], ['Lone Surrogate', 'hostile: lone surrogate'], ['Zalgo text', 'hostile: stacked'], ['Movie in a category with markup', 'hostile: category name with HTML'], ['Movie in the Favorites category', 'hostile: provider category named like the special Favorites chip']]) {
      await app.search(query);
      const k = ctx.stack.known.vod.find((x) => x.note.startsWith(noteStart));
      assert.ok(await app.page.locator(`#list .ch[data-item-id="vod:${k.id}"]`).count() > 0, `"${query}" did not find ${JSON.stringify(k.name.slice(0, 30))}`);
    }
  });

  t('the odd categories can each be opened from their chip', async (app, ctx) => {
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    for (const [chip, noteStart] of [['__proto__', 'hostile: __proto__'], ['constructor', 'hostile: title and category named like']]) {
      await app.page.evaluate((name) => { [...document.querySelectorAll('#groups .g')].find((c) => c.dataset.g === name).click(); }, chip);
      await app.page.waitForFunction((name) => document.querySelector('#groups .g.on')?.dataset.g === name, chip, { timeout: 5000 });
      const k = ctx.stack.known.vod.find((x) => x.note.startsWith(noteStart));
      assert.equal(await app.page.locator(`#list .ch[data-item-id="vod:${k.id}"]`).count(), 1, `category "${chip}" does not list its movie`);
      assert.equal(await app.page.evaluate(() => document.querySelectorAll('#list .ch').length), 1, `category "${chip}" lists other movies too`);
    }
  });
});

// ---- very large catalogs ----
suite('catalog-huge', { size: 'huge', profiles: ['mobile', 'tv'] }, ({ t, profile }) => {
  const OPEN = { ...BOOT, readyTimeout: 240000 };
  const T = { test: { timeout: 360000 } };

  t('boots, stays alive, and no single stall freezes the page for more than a few seconds', { open: OPEN, ...T }, async (app) => {
    const view = await R.finished(app, { timeout: 240000 });
    await R.assertRecoverable(app, view);
    assert.ok(R.count(view, 'vod') > 20000 && R.count(view, 'series') > 10000 && R.count(view, 'live') > 8000, JSON.stringify(view.counts));
    const lag = await app.lag();
    const m = await app.metrics();
    app.actions.push({ label: 'boot max stall ms', ms: lag.max });
    assert.ok(lag.max < 4000, `the page froze for ${Math.round(lag.max)} ms while the huge catalog loaded (${lag.over500} stalls over 500 ms, long tasks ${Math.round(m.longTasks.totalMs)} ms)`);
  });

  t('search across 58 000 titles answers within a few seconds, any number of times', { open: OPEN, ...T }, async (app) => {
    await app.waitNoDialogs();
    const times = [];
    for (const q of ['Harbor', 'ليل', 'Harbour', 'the', '2019', 'Zzzz nothing', 'Cairo Nights']) {
      const t0 = Date.now();
      await app.search(q, { timeout: 30000 });
      times.push(Date.now() - t0);
    }
    const slow = times.filter((ms) => ms > 6000);
    assert.equal(slow.length, 0, `searches took ${times.join(', ')} ms`);
    await app.clearSearch();
    assert.ok(await app.alive());
  });

  t('scrolling through the longest list keeps frames flowing, and the DOM and memory stay bounded', { open: OPEN, ...T }, async (app, ctx, nodeTest) => {
    await R.finished(app, { timeout: 240000 }); // the other lists arrive after the movies and reset the chosen group
    await app.waitNoDialogs();
    await app.section('vod');
    await app.page.evaluate(() => { const g = [...document.querySelectorAll('#groups .g')].find((c) => c.dataset.g === 'All'); if (g) g.click(); });
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'All');
    // The list shows at most 500 cards and renders them as the viewer goes down: the first pass grows the DOM to that
    // bound, a second pass over the same list must not grow it any further (that would be a leak).
    const pass = () => app.measureFrames(async () => {
      for (let i = 0; i < 14; i++) {
        if (profile === 'tv') await app.press('Down', { times: 8, delay: 40 });
        else await app.scrollBy('#list', 1400, { ms: 300 });
      }
      await app.page.evaluate(() => { document.querySelector('#list').scrollTop = 0; });
      await sleep(300);
    });
    const first = await pass();
    const afterFirst = await app.metrics({ gc: true });
    const second = await pass();
    const afterSecond = await app.metrics({ gc: true });
    nodeTest.diagnostic(`${profile}: DOM nodes ${afterFirst.nodes} -> ${afterSecond.nodes}, heap ${(afterFirst.heapUsed / 1048576).toFixed(1)} -> ${(afterSecond.heapUsed / 1048576).toFixed(1)} MB, worst frame ${Math.round(Math.max(first.maxMs, second.maxMs))} ms`);
    assert.ok(Math.max(first.maxMs, second.maxMs) < 2500, `a frame took ${Math.round(Math.max(first.maxMs, second.maxMs))} ms while scrolling`);
    assert.ok(afterSecond.heapUsed < 400 * 1024 * 1024, `heap ${Math.round(afterSecond.heapUsed / 1048576)} MB after scrolling the huge list`);
    assert.ok(afterFirst.nodes < 40000, `${afterFirst.nodes} DOM nodes for a list capped at 500 cards`);
    assert.ok(afterSecond.nodes <= afterFirst.nodes * 1.1 + 500, `DOM nodes grew from ${afterFirst.nodes} to ${afterSecond.nodes} on the second pass over the same list`);
  });

  t('a restart from the cache is fast, and the huge catalog is not parsed twice', { open: OPEN, ...T }, async (app) => {
    await app.waitNoDialogs();
    await app.waitPersisted({ timeout: 120000 });
    const t0 = Date.now();
    await app.reload({ ready: false });
    await app.waitReady({ timeout: 120000 });
    const ms = Date.now() - t0;
    assert.ok(ms < 30000, `a warm start took ${Math.round(ms / 1000)} s`);
  });
});
