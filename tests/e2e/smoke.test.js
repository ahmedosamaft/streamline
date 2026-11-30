'use strict';
/* One smoke test per profile: the app boots against the mock provider, renders the catalog, finds a known title by
 * search, plays a movie (the video clock advances) and closes the player. */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

describe('smoke', () => {
  let stack;
  let browser;

  before(async () => {
    stack = await h.startStack();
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

      test(`[${profile}] boots and renders the catalog`, async () => {
        const snap = await app.snapshot();
        const body = snap.body.split(/\s+/);
        assert.equal(body.includes('mobile'), profile === 'mobile', `body.mobile for ${profile}: "${snap.body}"`);
        assert.equal(body.includes('tv-mode'), profile === 'tv', `body.tv-mode for ${profile}: "${snap.body}"`);
        assert.ok(snap.cards > 0, 'cards are rendered');
        assert.equal(snap.loading, false, 'loading screen is gone');
        assert.deepEqual(snap.openDialogs, [], 'no dialog is open');
        assert.ok(snap.chips.length > 1, `category chips are rendered (${snap.chips.length})`);
        assert.deepEqual([snap.counts.vod, snap.counts.series, snap.counts.live], [String(stack.counts.vod), String(stack.counts.series), String(stack.counts.live)], 'section counters match the provider');
        app.assertNoErrors();
      });

      test(`[${profile}] search finds a known title`, async () => {
        await app.search('Midnight Harbor');
        const titles = await app.cardTitles();
        assert.ok(titles.some((t) => t.includes('Midnight Harbor')), `results include the title: ${titles.slice(0, 5).join(' | ')}`);
        await app.search('ليل القاهرة');
        assert.ok((await app.cardTitles()).some((t) => t.includes('ليل القاهرة')), 'Arabic query finds the Arabic title');
        await app.clearSearch();
      });

      test(`[${profile}] a movie plays and the player closes`, async () => {
        await app.search('Midnight Harbor');
        await app.tap(app.card('Midnight Harbor'));
        await app.waitPlaying({ minTime: 1.5 });
        const v = await app.video();
        assert.ok(v.currentTime >= 1.5 && !v.paused, `video clock advanced (t=${v.currentTime.toFixed(2)})`);
        assert.ok(v.duration > 10, `video has a duration (${v.duration})`);
        assert.equal(await app.isPlayerOpen(), true);
        await app.closePlayerUi();
        await app.waitFor(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
        assert.equal(await app.isPlayerOpen(), false);
        app.assertNoErrors();
      });
    });
  }
});
