'use strict';
/* Favorites (heart): from the hero, the player, list rows, the remote's Red key; the Favorites chip; persistence. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const favs = (app) => app.evaluate(() => JSON.parse(localStorage.getItem('fav') || '[]'));
const heroTitle = (app) => app.evaluate(() => document.querySelector('#heroBanner .hero-title').textContent.trim());
const favChip = async (app) => (await app.chips()).find((c) => c.name === 'Favorites');
/** The hero heart's state however it is drawn: a label, an aria-label or a filled heart. */
const heroFavOn = (app) => app.evaluate(() => {
  const b = document.querySelector('#heroBanner [data-hero="fav"]');
  return /remove from favorites|in favorites/i.test(`${b.getAttribute('aria-label') || ''} ${b.textContent}`) || Boolean(b.querySelector('.heart.on'));
});

suite('favorites', {}, ({ t, profile }) => {
  t('the hero heart adds the pick to Favorites and a second tap removes it', async (app) => {
    const title = await heroTitle(app);
    await app.tap('#heroBanner [data-hero="fav"]');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').length === 1);
    assert.equal((await favs(app)).length, 1);
    assert.equal(await heroFavOn(app), true, 'the hero heart shows it is a favorite');

    await app.tap(app.chip('Favorites'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'Favorites');
    assert.equal((await favChip(app)).count, 1, 'the Favorites chip counts it');
    assert.equal((await app.cardTitles()).length, 1);
    assert.equal(await app.page.locator('#list .ch .card-fav').count(), 1, 'the card carries the heart badge');
    assert.ok(title.length > 0);

    // Remove it again from the hero of the Favorites view.
    await app.tap('#heroBanner [data-hero="fav"]');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').length === 0);
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'All');
    assert.equal((await favChip(app)).count, 0);
  });

  t('the Favorites chip follows a hero heart straight away', async (app) => {
    await app.tap('#heroBanner [data-hero="fav"]');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').length === 1);
    await app.page.waitForFunction(() => /Favorites\s*1/.test(document.querySelector('#groups').textContent), null, { timeout: 2000 });
  });

  t('the My Favorites row and the hearts on the cards follow a hero heart straight away', async (app) => {
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'All' && document.querySelectorAll('#list .row-sec').length > 1);
    const rowTitles = () => app.page.$$eval('#list .row-sec .row-title', (els) => els.map((e) => e.textContent.trim()));
    assert.equal((await rowTitles()).includes('My Favorites'), false, 'no favorites yet, no row');
    await app.tap('#heroBanner [data-hero="fav"]');
    await app.page.waitForFunction(() => [...document.querySelectorAll('#list .row-sec .row-title')].some((e) => e.textContent.trim() === 'My Favorites'), null, { timeout: 2000 });
    const mine = await app.page.$$eval('#list .row-sec', (rows) => rows.filter((r) => r.querySelector('.row-title').textContent.trim() === 'My Favorites').map((r) => r.querySelectorAll('.ch').length));
    assert.deepEqual(mine, [1], 'the row holds the new favorite');
    assert.ok((await app.page.locator('#list .ch .card-fav').count()) >= 1, 'its card carries the heart badge');
    await app.tap('#heroBanner [data-hero="fav"]'); // and a second tap takes it away again
    await app.page.waitForFunction(() => ![...document.querySelectorAll('#list .row-sec .row-title')].some((e) => e.textContent.trim() === 'My Favorites'), null, { timeout: 2000 });
    assert.equal(await app.page.locator('#list .ch .card-fav').count(), 0);
  });

  t('favorites survive a reload', async (app) => {
    await app.tap('#heroBanner [data-hero="fav"]');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').length === 1);
    const saved = await favs(app);
    await app.waitPersisted();
    await app.reload();
    assert.deepEqual(await favs(app), saved);
    assert.equal((await favChip(app)).count, 1);
    await app.tap(app.chip('Favorites'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'Favorites');
    assert.equal(await app.cardCount(), 1);
  });

  t('the player heart favorites what is playing', async (app) => {
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
    if (profile === 'mobile') await app.tap('.mp [data-act="favorite"]').catch(async () => {
      // controls auto-hide: bring them back with a tap on the picture, then press the heart
      await app.tap('#stage');
      await app.tap('.mp [data-act="favorite"]');
    });
    else if (profile === 'tv') await app.press('Red');
    else await app.tap('#favCur');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').includes('vod:10000'), null, { timeout: 8000 });
    assert.ok((await favs(app)).includes('vod:10000'));
    assert.equal(await app.evaluate(() => document.querySelector('#favCur').classList.contains('pri')), true, 'the player button shows the state');
  });

  t('a row heart (list shown next to the player) toggles that row, not the one playing', async (app) => {
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
    const star = app.page.locator('#list .ch[data-item-id="vod:10008"] .star');
    await star.waitFor({ state: 'attached' });
    await app.page.evaluate(() => document.querySelector('#list .ch[data-item-id="vod:10008"] .star').click());
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').includes('vod:10008'));
    const stored = await favs(app);
    assert.ok(stored.includes('vod:10008') && !stored.includes('vod:10000'), `only the clicked row: ${stored}`);
    assert.equal(await app.page.locator('#list .ch[data-item-id="vod:10008"] .star .heart.on').count(), 1, 'its heart is filled');
    await app.page.evaluate(() => document.querySelector('#list .ch[data-item-id="vod:10008"] .star').click());
    await app.page.waitForFunction(() => !JSON.parse(localStorage.getItem('fav') || '[]').includes('vod:10008'));
  });

  t('the red button favorites the focused card and says so', { profiles: ['tv'] }, async (app) => {
    const first = await app.evaluate(() => document.querySelector('.tv-focus')?.dataset.itemId || '');
    assert.ok(first, 'a card has the d-pad focus at start');
    await app.press('Red');
    await app.page.waitForFunction((id) => JSON.parse(localStorage.getItem('fav') || '[]').includes(id), first);
    assert.match(await app.evaluate(() => document.querySelector('#seekHud').textContent), /added to favorites/i);
    await app.press('Red');
    await app.page.waitForFunction((id) => !JSON.parse(localStorage.getItem('fav') || '[]').includes(id), first);
    assert.match(await app.evaluate(() => document.querySelector('#seekHud').textContent), /removed from favorites/i);
  });

  t('Favorites shows only the favorites of the current section', async (app) => {
    const live = app.stack.itemOf('live', 500003);
    const vod = app.stack.itemOf('vod', 10001);
    await app.evaluate(({ a, b }) => localStorage.setItem('fav', JSON.stringify([a, b])), { a: 'live:500003', b: 'vod:10001' });
    await app.reload();
    assert.equal((await favChip(app)).count, 1, 'movies: one favorite');
    await app.tap('#sections .sec[data-sec="live"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    assert.equal((await favChip(app)).count, 1, 'channels: one favorite');
    await app.tap(app.chip('Favorites'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'Favorites');
    assert.deepEqual(await app.cardTitles(), [live.name]);
    assert.ok(vod.name);
  });

  t('"All" shows a My Favorites row once there are favorites', async (app) => {
    await app.evaluate(() => localStorage.setItem('fav', JSON.stringify(['vod:10000', 'vod:10001', 'vod:10002'])));
    await app.reload();
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .row-sec').length > 1);
    const rows = await app.page.$$eval('#list .row-sec', (s) => s.map((x) => ({ title: x.querySelector('.row-title').textContent.trim(), cards: x.querySelectorAll('.ch').length })));
    const mine = rows.find((r) => r.title === 'My Favorites');
    assert.ok(mine, `rows: ${rows.map((r) => r.title).join(' | ')}`);
    assert.equal(mine.cards, 3);
  });

  t('many favorites stay usable: the row is capped, the Favorites list shows them all', async (app) => {
    const ids = Array.from({ length: 30 }, (_, i) => `vod:${10000 + i}`);
    await app.evaluate((list) => localStorage.setItem('fav', JSON.stringify(list)), ids);
    await app.reload();
    assert.equal((await favChip(app)).count, 30);
    await app.tap(app.chip('Favorites'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'Favorites');
    assert.equal(await app.cardCount(), 30);
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .row-sec').length > 1);
    const mine = await app.page.$$eval('#list .row-sec', (s) => s.filter((x) => x.querySelector('.row-title').textContent.trim() === 'My Favorites').map((x) => x.querySelectorAll('.ch').length));
    assert.deepEqual(mine, [20], 'the row holds the first 20');
  });
});
