'use strict';
/* Phone-only behaviour: bottom navigation, hero swipe, hiding top bar, watch page, player controls, the in-app mini
 * player (drag down to dock, tap or swipe up to expand, close), swiping the picture into fullscreen and out, the Back chain, landscape.
 * Mobile profile only. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const bodyHas = (app, cls) => app.evaluate((c) => document.body.classList.contains(c), cls);
const box = (app, selector) => app.page.locator(selector).first().boundingBox();
const heroTitle = (app) => app.evaluate(() => document.querySelector('#heroBanner .hero-title').textContent.trim());
const time = async (app) => (await app.video()).currentTime;
const waitBody = (app, cls, on = true, timeout = 5000) => app.page.waitForFunction(([c, want]) => document.body.classList.contains(c) === want, [cls, on], { timeout });
/** A drag ends with a click that the app swallows for 350 ms, so a person cannot tap that soon either. */
const afterDrag = (app) => app.sleep(450);
/** Brings the player controls up (a tap on the picture toggles them, so only tap when they are hidden). */
async function showControls(app) {
  if (await app.evaluate(() => document.querySelector('.mp').classList.contains('show'))) return;
  await app.tap('#stage');
  await app.page.waitForFunction(() => document.querySelector('.mp').classList.contains('show'), null, { timeout: 4000 });
}
/** Drags the picture down far and fast enough to dock it, and waits for the move to finish. */
async function dock(app) {
  const stage = await box(app, '#stage');
  await app.swipe({ from: { x: 206, y: stage.y + stage.height / 2 }, to: { x: 206, y: stage.y + stage.height / 2 + 420 }, ms: 380, steps: 16 });
  await waitBody(app, 'mini', true);
  await app.page.waitForFunction(() => !document.body.classList.contains('mini-anim'), null, { timeout: 4000 });
  await afterDrag(app);
}

/** Search for the anchor movie and tap it: the watch page opens with the picture on top. */
async function watch(app, seconds = 1) {
  await app.search('Midnight Harbor');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime: seconds });
  await app.clearSearch();
}

suite('mobile', { profiles: ['mobile'] }, ({ t }) => {
  t('the bottom navigation spans the screen, stays put, and switches sections', async (app) => {
    const vp = app.profileDef.viewport;
    const nav = await box(app, '#rail');
    assert.ok(Math.abs(nav.y + nav.height - vp.height) <= 1, `nav bottom ${nav.y + nav.height} vs viewport ${vp.height}`);
    assert.ok(nav.width >= vp.width - 1, 'full width');
    const names = await app.page.$$eval('#rail .sec', (els) => els.map((e) => e.dataset.sec));
    assert.deepEqual(names, ['history', 'vod', 'series', 'live']);
    for (const sec of ['series', 'live', 'history', 'vod']) {
      await app.tap(`#rail .sec[data-sec="${sec}"]`);
      await app.page.waitForFunction((s) => document.querySelector('#sections .sec.on')?.dataset.sec === s, sec);
      const now = await box(app, '#rail');
      assert.equal(Math.round(now.y), Math.round(nav.y), `the bar did not move in ${sec}`);
    }
  });

  t('tap targets are big enough for a thumb', async (app) => {
    const measure = (selector, min) => app.page.$$eval(selector, (els, limit) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < limit || r.width < limit); }).map((e) => `${e.className || e.id || e.tagName}:${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`), min);
    assert.deepEqual(await measure('#rail .sec, header button', 40), [], 'navigation and top bar buttons are at least 40 px');
    assert.deepEqual(await measure('#groups .g', 28), [], 'category chips are at least 28 px (WCAG 2.2 asks for 24)');
  });

  t('nothing scrolls sideways in any section', async (app) => {
    for (const sec of ['vod', 'series', 'live', 'history']) {
      await app.tap(`#rail .sec[data-sec="${sec}"]`);
      await app.page.waitForFunction((s) => document.querySelector('#sections .sec.on')?.dataset.sec === s, sec);
      const over = await app.evaluate(() => ({ doc: document.documentElement.scrollWidth - innerWidth, body: document.body.scrollWidth - innerWidth }));
      assert.ok(over.doc <= 1 && over.body <= 1, `${sec} overflows by ${JSON.stringify(over)}`);
    }
  });

  t('swiping the hero changes the pick, left and right', async (app) => {
    const hero = await box(app, '#heroBanner');
    const y = hero.y + hero.height / 2;
    const first = await heroTitle(app);
    await app.swipe({ from: { x: hero.x + hero.width * 0.8, y }, to: { x: hero.x + hero.width * 0.2, y }, ms: 220, steps: 10 });
    await app.page.waitForFunction((was) => document.querySelector('#heroBanner .hero-title').textContent.trim() !== was, first, { timeout: 5000 });
    const second = await heroTitle(app);
    await app.swipe({ from: { x: hero.x + hero.width * 0.2, y }, to: { x: hero.x + hero.width * 0.8, y }, ms: 220, steps: 10 });
    await app.page.waitForFunction((was) => document.querySelector('#heroBanner .hero-title').textContent.trim() !== was, second, { timeout: 5000 });
    assert.equal(await heroTitle(app), first, 'swiping back returns to the first pick');
  });

  t('the top bar hides when the feed scrolls down and returns when it scrolls up', async (app) => {
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .row-sec').length > 3);
    await app.scrollBy('#list', 700);
    await waitBody(app, 'm-bar-hidden', true, 4000);
    await app.scrollBy('#list', -500);
    await waitBody(app, 'm-bar-hidden', false, 4000);
  });

  t('a flick scrolls the feed and the list keeps its position', async (app) => {
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .row-sec').length > 3);
    await app.fling({ from: { x: 206, y: 700 }, to: { x: 206, y: 250 } });
    await app.page.waitForFunction(() => document.querySelector('#list').scrollTop > 100, null, { timeout: 4000 });
  });

  t('landscape shows six poster columns, portrait two', async (app) => {
    await app.tap(app.chip('All'));
    await app.tap(app.chip('Favorites'));
    await app.tap(app.chip('EN | Action'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .card-grid .ch').length > 6);
    const columns = () => app.page.$$eval('#list .card-grid .ch', (els) => { const top = els[0].getBoundingClientRect().top; return els.filter((e) => Math.abs(e.getBoundingClientRect().top - top) < 4).length; });
    assert.equal(await columns(), 2, 'portrait');
    await app.rotate('landscape');
    await app.page.waitForFunction(() => innerWidth > innerHeight);
    await app.page.waitForFunction(() => { const els = [...document.querySelectorAll('#list .card-grid .ch')]; const top = els[0].getBoundingClientRect().top; return els.filter((e) => Math.abs(e.getBoundingClientRect().top - top) < 4).length >= 5; }, null, { timeout: 5000 });
    assert.ok((await columns()) >= 5, 'landscape');
    await app.rotate('portrait');
  });

  t('tapping a title opens the watch page: picture on top, controls, the list below, navigation visible', async (app) => {
    await watch(app, 1.5);
    const stage = await box(app, '#stage');
    const vp = app.profileDef.viewport;
    assert.ok(stage.y <= 1 && Math.abs(stage.width - vp.width) <= 1, `picture spans the width (${Math.round(stage.width)}px)`);
    assert.ok(Math.abs(stage.height - (stage.width * 9) / 16) < 6, `16:9 picture (${Math.round(stage.height)}px high)`);
    assert.equal(await bodyHas(app, 'mini'), false);
    assert.equal(await app.page.locator('#rail').isVisible(), true);
    assert.ok((await app.cardCount()) > 0, 'the list is below the picture');
    assert.equal(await app.evaluate(() => document.querySelector('.mp-title').textContent.trim()), 'Midnight Harbor');
  });

  t('the controls toggle play, skip and scrub', async (app) => {
    await watch(app, 1.5);
    await showControls(app);
    await app.tap('.mp [data-act="toggle"]');
    await app.page.waitForFunction(() => document.querySelector('#v').paused, null, { timeout: 4000 });
    await app.tap('.mp [data-act="toggle"]');
    await app.page.waitForFunction(() => !document.querySelector('#v').paused, null, { timeout: 4000 });
    await showControls(app);
    const before = await time(app);
    await app.tap('.mp [data-act="forward"]');
    await app.page.waitForFunction((t0) => document.querySelector('#v').currentTime >= t0 + 8, before, { timeout: 5000 });
    await showControls(app);
    await app.tap('.mp [data-act="rewind"]');
    // scrub to ~70% of the bar
    await showControls(app);
    const bar = await box(app, '.mp-seek');
    await app.swipe({ from: { x: bar.x + bar.width * 0.1, y: bar.y + bar.height / 2 }, to: { x: bar.x + bar.width * 0.7, y: bar.y + bar.height / 2 }, ms: 500, steps: 14, hold: 120 });
    await app.page.waitForFunction(() => { const v = document.querySelector('#v'); return v.currentTime / v.duration > 0.55; }, null, { timeout: 6000 });
  });

  t('dragging the picture down docks it as a mini player that keeps playing', async (app) => {
    await watch(app, 1.5);
    await dock(app);
    const bar = await box(app, '.mini-bar');
    const nav = await box(app, '#rail');
    assert.ok(bar.height >= 50 && bar.y + bar.height <= nav.y + 1, `the bar sits above the navigation (bar bottom ${Math.round(bar.y + bar.height)}, nav top ${Math.round(nav.y)})`);
    assert.match(await app.evaluate(() => document.querySelector('.mini-title').textContent), /Midnight Harbor/);
    const t0 = await time(app);
    await app.page.waitForFunction((from) => document.querySelector('#v').currentTime > from + 0.5, t0, { timeout: 5000 });
    assert.equal((await app.video()).paused, false, 'still playing');
  });

  t('a short slow drag springs back instead of docking', async (app) => {
    await watch(app, 1.5);
    const stage = await box(app, '#stage');
    await app.swipe({ from: { x: 206, y: stage.y + stage.height / 2 }, to: { x: 206, y: stage.y + stage.height / 2 + 28 }, ms: 700, steps: 12, hold: 250 });
    await app.sleep(500);
    assert.equal(await bodyHas(app, 'mini'), false);
    const after = await box(app, '#stage');
    assert.ok(Math.abs(after.y - stage.y) < 2 && Math.abs(after.height - stage.height) < 2, 'the picture is back where it was');
  });

  t('swiping the picture up goes fullscreen, swiping down leaves it, and the next swipe down docks it; playback never stops', async (app) => {
    await watch(app, 1.5);
    const middle = async () => { const b = await box(app, '#stage'); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const swipe = async (dy, ms = 300) => { const from = await middle(); await app.swipe({ from, to: { x: from.x, y: from.y + dy }, ms, steps: 12 }); };
    const inlineBox = await box(app, '#stage');
    await swipe(-100);
    await waitBody(app, 'stage-fs', true);
    assert.equal(await app.evaluate(() => document.querySelector('#stage').style.transform), '', 'nothing of the drag is left on the picture');
    await afterDrag(app);
    await swipe(-150);
    await app.sleep(300);
    assert.equal(await bodyHas(app, 'stage-fs'), true, 'up again changes nothing');
    await swipe(160);
    await waitBody(app, 'stage-fs', false);
    await afterDrag(app);
    const back = await box(app, '#stage');
    assert.ok(Math.abs(back.height - inlineBox.height) < 2 && Math.abs(back.y - inlineBox.y) < 2, 'the picture is back in the page');
    assert.equal(await bodyHas(app, 'mini'), false, 'one swipe peels one layer');
    assert.equal((await app.video()).paused, false);
    await dock(app);
    assert.equal((await app.video()).paused, false);
  });

  t('a short slow swipe up, a sideways one or one from the top edge of fullscreen does nothing', async (app) => {
    await watch(app, 1.5);
    const b = await box(app, '#stage');
    const y = b.y + b.height / 2;
    await app.swipe({ from: { x: 206, y }, to: { x: 206, y: y - 28 }, ms: 700, steps: 12, hold: 250 });
    await app.sleep(500);
    await app.swipe({ from: { x: 120, y }, to: { x: 320, y: y - 40 }, ms: 300, steps: 12 });
    await app.sleep(400);
    assert.equal(await bodyHas(app, 'stage-fs'), false);
    const after = await box(app, '#stage');
    assert.ok(Math.abs(after.y - b.y) < 2 && Math.abs(after.height - b.height) < 2, 'the picture is back where it was');
    await app.evaluate(() => Events.emit('player:set-fullscreen', { on: true }));
    await waitBody(app, 'stage-fs', true);
    await app.swipe({ from: { x: 206, y: 8 }, to: { x: 206, y: 300 }, ms: 300, steps: 12 });
    await app.sleep(400);
    assert.equal(await bodyHas(app, 'stage-fs'), true, 'that swipe opens the status bar');
  });

  t('the mini player expands with a tap on the bar, a swipe up, or the chevron round trip', async (app) => {
    await watch(app, 1.5);
    await dock(app);
    const text = await box(app, '.mini-text');
    await app.tap({ x: text.x + text.width / 2, y: text.y + text.height / 2 });
    await waitBody(app, 'mini', false);
    await app.page.waitForFunction(() => !document.body.classList.contains('mini-anim'), null, { timeout: 4000 });
    await afterDrag(app);

    await dock(app);
    const bar = await box(app, '.mini-bar');
    await app.swipe({ from: { x: 160, y: bar.y + bar.height / 2 }, to: { x: 160, y: bar.y + bar.height / 2 - 160 }, ms: 250, steps: 10 });
    await waitBody(app, 'mini', false);
    await app.page.waitForFunction(() => !document.body.classList.contains('mini-anim'), null, { timeout: 4000 });
    await afterDrag(app);

    await showControls(app);
    await app.tap('.mp [data-act="dismiss"]');
    await waitBody(app, 'mini', true);
  });

  t('the mini player closes with its cross and playback stops', async (app) => {
    await watch(app, 1.5);
    await dock(app);
    await app.tap('.mini-btn[data-act="close"]');
    await waitBody(app, 'no-media', true);
    assert.equal(await bodyHas(app, 'mini'), false);
    assert.equal((await app.video()).paused, true);
  });

  t('Back peels the layers: expanded player, then the mini bar, then closed, then nothing is left', async (app) => {
    await watch(app, 1.5);
    await app.back();
    await waitBody(app, 'mini', true);
    assert.equal(await bodyHas(app, 'no-media'), false, 'the video is still there');
    assert.equal((await app.video()).paused, false, 'and it keeps playing in the bar');
    await app.page.waitForFunction(() => !document.body.classList.contains('mini-anim'), null, { timeout: 4000 });
    await app.sleep(350);
    await app.back();
    await waitBody(app, 'no-media', true);
    assert.equal(await bodyHas(app, 'mini'), false);
    assert.equal(await app.evaluate(() => BackNavigator.dispatch()), false, 'nothing is left to peel: the next Back belongs to the platform (exit)');
  });

  t('turning the phone sideways while watching goes fullscreen, and back leaves it', async (app) => {
    await watch(app, 1.5);
    await app.rotate('landscape');
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs') && Boolean(document.fullscreenElement), null, { timeout: 6000 });
    const stage = await box(app, '#stage');
    const vp = app.profileDef.viewport;
    assert.ok(stage.width >= vp.height - 2 && stage.height >= vp.width * 0.9 - 2, `fills the sideways screen (${Math.round(stage.width)}x${Math.round(stage.height)})`);
    await app.sleep(450); // a viewer takes a moment before turning the phone back; the next test does it at once
    await app.rotate('portrait');
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs') && !document.fullscreenElement, null, { timeout: 6000 });
    assert.equal(await app.isPlayerOpen(), true, 'still watching');
  });

  t('turning the phone back straight away still leaves fullscreen', async (app) => {
    await watch(app, 1.5);
    await app.rotate('landscape');
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs') && Boolean(document.fullscreenElement), null, { timeout: 6000 });
    await app.rotate('portrait');
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs') && !document.fullscreenElement, null, { timeout: 4000 });
  });

  t('rotating while the mini player is docked leaves it a bar', async (app) => {
    await watch(app, 1.5);
    await dock(app);
    await app.rotate('landscape');
    await app.sleep(600);
    assert.equal(await bodyHas(app, 'mini'), true);
    assert.equal(await bodyHas(app, 'stage-fs'), false);
    await app.rotate('portrait');
  });

  t('picking another title while docked brings the player back', async (app) => {
    await watch(app, 1.5);
    await dock(app);
    await app.tap('#list .ch:nth-of-type(2)');
    await waitBody(app, 'mini', false);
    await app.waitPlaying({ minTime: 0.5 });
  });
});
