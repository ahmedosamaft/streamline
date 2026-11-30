'use strict';
/* Search: English, Arabic, mixed, year, emoji, odd characters, no results, jumps to other tabs, clearing, rapid typing. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const ids = (app) => app.page.$$eval('#list .ch', (els) => els.map((e) => e.dataset.itemId));
const vodItems = (app) => Array.from({ length: app.stack.counts.vod }, (_, i) => app.stack.itemOf('vod', 10000 + i));
const emptyText = (app) => app.evaluate(() => (document.querySelector('#list .empty') || {}).textContent || '');

suite('search', {}, ({ t, profile }) => {
  t('finds an English title, both copies of a duplicated name, best match first', async (app) => {
    await app.search('Midnight Harbor');
    const titles = await app.cardTitles();
    assert.deepEqual(titles.slice(0, 2), ['Midnight Harbor', 'Midnight Harbor'], 'the duplicate is listed twice');
    const found = await ids(app);
    assert.ok(found.includes('vod:10000') && found.includes('vod:10008'), 'both copies by id');
    const everyTitleMatches = (await app.cardTitles()).every((x) => /midnight|harbor/i.test(x));
    assert.ok(everyTitleMatches, 'nothing unrelated is listed');
  });

  t('is case-insensitive, order-independent and ignores punctuation', async (app) => {
    for (const q of ['MIDNIGHT harbor', 'harbor midnight', 'midnight-harbor', '  midnight   harbor  ']) {
      await app.search(q);
      assert.ok((await ids(app)).includes('vod:10000'), `"${q}" finds Midnight Harbor`);
    }
  });

  t('finds Arabic titles, including a mixed Arabic / English one', async (app) => {
    await app.search('ليل القاهرة');
    const first = await ids(app);
    assert.equal(first[0], 'vod:10001', 'the exact Arabic title comes first');
    await app.search('القاهرة');
    const found = await ids(app);
    assert.ok(found.includes('vod:10001') && found.includes('vod:10002'), 'Arabic and the mixed title both match');
    await app.search('Cairo');
    assert.ok((await ids(app)).includes('vod:10002'), 'the English half of the mixed title is searchable');
  });

  t('Arabic alef variants find each other', async (app) => {
    const wanted = vodItems(app).find((it) => /[إأ]/.test(it.name));
    if (!wanted) return; // the small catalog has no title with a hamza alef
    const plain = wanted.name.replace(/[إأ]/g, 'ا');
    const word = plain.split(/\s+/).find((w) => w.includes('ا') && w !== wanted.name) || plain;
    await app.search(word);
    assert.ok((await ids(app)).includes(`vod:${wanted.stream_id}`), `"${word}" finds "${wanted.name}"`);
  });

  t('matches the release year, even though titles hide it', async (app) => {
    await app.search('2019');
    const found = await ids(app);
    assert.ok(found.includes('vod:10000'), 'Midnight Harbor has year 2019');
    assert.ok(found.includes('vod:10003'), 'The Quiet Mountain (2019) has it in the name');
    assert.ok((await app.cardTitles()).every((x) => !/2019/.test(x)), 'and the cards still show titles without it');
  });

  t('finds titles with emoji and shows the emoji', async (app) => {
    await app.search('fire run');
    assert.deepEqual(await app.cardTitles(), ['🔥 Fire Run ⭐']);
  });

  t('finds a title with zero-width and bidi marks by its visible words', async (app) => {
    await app.search('width title');
    assert.ok((await ids(app)).includes('vod:10007'));
  });

  t('a name with hidden characters is found by its words run together', { test: { todo: 'search should ignore zero-width / bidi control characters in names' } }, async (app) => {
    await app.search('zerowidth');
    assert.ok((await ids(app)).includes('vod:10007'));
  });

  t('a one-letter typo still finds the title', { test: { todo: 'search is substring-only: "midnigt harbor" returns nothing' } }, async (app) => {
    await app.search('midnigt harbor');
    assert.ok((await ids(app)).includes('vod:10000'));
  });

  t('Arabic spelling variants (taa marbuta / haa) find each other', { test: { todo: 'search does not fold ة/ه or ى/ي' } }, async (app) => {
    await app.search('القاهره');
    assert.ok((await ids(app)).includes('vod:10001'));
  });

  t('a 500-character title is findable and its card stays a normal size', async (app) => {
    await app.search('Extraordinarily Long');
    const found = await ids(app);
    assert.ok(found.includes('vod:10006'));
    const box = await app.page.locator('#list .ch[data-item-id="vod:10006"]').boundingBox();
    const viewport = app.profileDef.viewport;
    assert.ok(box.height < viewport.height * 0.8, `card height ${Math.round(box.height)}px is contained`);
    assert.ok(box.width <= viewport.width, 'and not wider than the screen');
  });

  t('no results: says so, quotes the query and offers the other tabs that do match', async (app) => {
    await app.search('zzzzqqq');
    assert.equal(await app.cardCount(), 0);
    assert.match(await emptyText(app), /no movies to show|nothing found|no results/i);
    await app.search('Nile');
    assert.equal(await app.cardCount(), 0, 'no movie has Nile in it');
    const jumps = await app.page.$$eval('#list [data-jump]', (els) => els.map((e) => e.dataset.jump));
    assert.deepEqual(jumps.sort(), ['live', 'series'], 'series and channels match');
    await app.tap('#list [data-jump="series"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    assert.equal(await app.evaluate(() => document.querySelector('#q').value), 'Nile', 'the query stays');
  });

  t('the "matches in other tabs" jump lands on those matches', { test: { todo: 'js/app.js: the jump keeps the other tab\'s category filter, so "Series (1)" opens an empty list' } }, async (app) => {
    await app.search('Nile');
    await app.tap('#list [data-jump="series"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    assert.ok((await app.cardTitles()).includes('Nile Detectives'));
  });

  t('section counters show how many matches each tab has', async (app) => {
    await app.search('Nile');
    const counts = (await app.snapshot()).counts;
    assert.equal(counts.vod, '0');
    assert.ok(Number(counts.series) >= 1 && Number(counts.live) >= 1, `series ${counts.series}, live ${counts.live}`);
  });

  t('clearing the search brings back the unfiltered view and the full counters', async (app) => {
    const before = await app.snapshot();
    await app.search('Midnight');
    assert.ok((await app.cardCount()) < 5);
    await app.clearSearch();
    const after = await app.snapshot();
    assert.equal(after.query, '');
    assert.ok(after.cards >= before.cards, `the list is no longer limited to matches (${after.cards} cards)`);
    assert.deepEqual(after.counts, before.counts, 'section counters are the totals again');
    assert.ok(await app.page.locator('#heroBanner').count(), 'the hero is back');
  });

  t('while typing quickly only the final query is shown', async (app) => {
    await app.search('mid', { wait: false });
    await app.search('Midnight Harbor');
    await app.sleep(1500);
    assert.deepEqual((await app.cardTitles()).slice(0, 2), ['Midnight Harbor', 'Midnight Harbor']);
    assert.equal(await app.evaluate(() => document.querySelector('#q').value), 'Midnight Harbor');
  });

  t('searching from the history tab leaves it for the movies', async (app) => {
    await app.tap('#sections .sec[data-sec="history"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'history');
    await app.search('Midnight');
    assert.equal(await app.activeSection(), 'vod');
    assert.ok((await ids(app)).includes('vod:10000'));
  });

  t('search results play', async (app) => {
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
    assert.equal(await app.evaluate(() => document.querySelector('#title').textContent.trim()), 'Midnight Harbor');
  });

  t('the search box takes input from a real keyboard (desktop) or the page (touch)', { profiles: ['mobile', 'desktop'] }, async (app) => {
    await app.tap('#q');
    await app.type('Midnight');
    await app.page.waitForFunction(() => document.querySelector('#list .row-title')?.textContent.includes('Results for'), null, { timeout: 10000 });
    assert.ok((await ids(app)).includes('vod:10000'));
  });
});
