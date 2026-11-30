'use strict';
/* Desktop browser: keyboard shortcuts while watching, fullscreen toggle, search shortcut, dialogs, responsive layout,
 * keyboard focus. Desktop profile only. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const video = (app) => app.video();
const hud = (app) => app.evaluate(() => document.querySelector('#seekHud').textContent);
const isFs = (app) => app.evaluate(() => document.body.classList.contains('stage-fs'));

async function watch(app, seconds = 2) {
  await app.search('Midnight Harbor');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime: seconds });
  await app.clearSearch();
  await app.page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
}

suite('desktop', { profiles: ['desktop'] }, ({ t }) => {
  t('Space pauses and resumes', async (app) => {
    await watch(app);
    await app.press('Space');
    await app.page.waitForFunction(() => document.querySelector('#v').paused, null, { timeout: 4000 });
    await app.press('Space');
    await app.page.waitForFunction(() => !document.querySelector('#v').paused, null, { timeout: 4000 });
  });

  t('the arrow keys seek ten seconds and change the volume five percent, with a message', async (app) => {
    await watch(app, 2.5);
    const t0 = (await video(app)).currentTime;
    await app.press('Right');
    await app.page.waitForFunction((from) => document.querySelector('#v').currentTime >= from + 8, t0, { timeout: 5000 });
    assert.match(await hud(app), /\+10s/);
    const t1 = (await video(app)).currentTime;
    await app.press('Left');
    await app.page.waitForFunction((from) => document.querySelector('#v').currentTime <= from - 8, t1, { timeout: 5000 });

    await app.evaluate(() => { document.querySelector('#v').volume = 0.5; });
    await app.press('Up');
    await app.page.waitForFunction(() => Math.abs(document.querySelector('#v').volume - 0.55) < 0.011);
    assert.match(await hud(app), /Volume: 55%/);
    await app.press('Down');
    await app.press('Down');
    await app.page.waitForFunction(() => Math.abs(document.querySelector('#v').volume - 0.45) < 0.011);
    assert.equal(await app.evaluate(() => JSON.parse(localStorage.getItem('vol'))), 0.45, 'the volume is remembered');
  });

  t('M mutes and unmutes', async (app) => {
    await watch(app);
    await app.press('m');
    await app.page.waitForFunction(() => document.querySelector('#v').muted);
    assert.match(await hud(app), /muted/i);
    await app.press('m');
    await app.page.waitForFunction(() => !document.querySelector('#v').muted);
  });

  t('F enters and leaves fullscreen, the button follows, and Escape also leaves', async (app) => {
    await watch(app);
    await app.press('f');
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs') && Boolean(document.fullscreenElement), null, { timeout: 5000 });
    assert.equal(await app.evaluate(() => document.querySelector('#fs').textContent), 'Exit Fullscreen');
    await app.sleep(350); // the app ignores a second toggle within 300 ms
    await app.press('f');
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs') && !document.fullscreenElement, null, { timeout: 5000 });
    assert.equal(await app.evaluate(() => document.querySelector('#fs').textContent), 'Fullscreen');
    await app.sleep(350);
    await app.press('f');
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs'), null, { timeout: 5000 });
    await app.sleep(350);
    await app.press('Escape');
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs') && !document.fullscreenElement, null, { timeout: 5000 });
    assert.equal(await app.isPlayerOpen(), true, 'Escape left fullscreen but not the player');
  });

  t('the Fullscreen button toggles too', async (app) => {
    await watch(app);
    await app.tap('#fs');
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs'), null, { timeout: 5000 });
    await app.sleep(350);
    await app.tap('#stage .fs-btns #fsExitBtn, #fsExitBtn');
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs'), null, { timeout: 5000 });
  });

  t('slash jumps to the search box', async (app) => {
    await app.press('/');
    assert.equal(await app.evaluate(() => document.activeElement.id), 'q');
  });

  t('C opens the subtitles dialog and Escape closes it', async (app) => {
    await watch(app);
    await app.press('c');
    await app.page.waitForSelector('#subDlg[open]', { timeout: 5000 });
    await app.press('Escape');
    await app.page.waitForFunction(() => !document.getElementById('subDlg').open);
    assert.equal(await app.isPlayerOpen(), true);
  });

  t('shortcuts stay out of the way while typing in the search box', async (app) => {
    await watch(app);
    await app.tap('#q');
    await app.type('mf c/ ');
    assert.equal((await video(app)).muted, false, 'm did not mute');
    assert.equal(await isFs(app), false, 'f did not toggle fullscreen');
    assert.equal(await app.evaluate(() => document.getElementById('subDlg').open), false, 'c did not open subtitles');
    assert.equal((await video(app)).paused, false, 'space did not pause');
    assert.equal(await app.evaluate(() => document.querySelector('#q').value), 'mf c/ ');
  });

  t('shortcuts are ignored while a dialog is open', async (app) => {
    await watch(app);
    await app.tap('#settingsBtn');
    await app.page.waitForSelector('#settingsDlg[open]');
    await app.press('m');
    await app.press('f');
    assert.equal((await video(app)).muted, false);
    assert.equal(await isFs(app), false);
    await app.press('Escape');
    await app.page.waitForFunction(() => !document.getElementById('settingsDlg').open);
  });

  t('the player buttons work and the native controls are shown', async (app) => {
    await watch(app, 2.5);
    assert.equal(await app.evaluate(() => document.querySelector('#v').controls), true, 'desktop uses the browser video controls');
    await app.tap('#playPauseBtn');
    await app.page.waitForFunction(() => document.querySelector('#v').paused);
    assert.equal(await app.evaluate(() => document.querySelector('#playPauseBtn').textContent.trim()), 'Play');
    await app.tap('#playPauseBtn');
    await app.page.waitForFunction(() => !document.querySelector('#v').paused);
    const t0 = (await video(app)).currentTime;
    await app.tap('#seekFwdBtn');
    await app.page.waitForFunction((from) => document.querySelector('#v').currentTime >= from + 8, t0);
    await app.tap('#favCur');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').includes('vod:10000'));
    await app.tap('#closePlayerBtn');
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
  });

  t('the layout holds from a small laptop to a big monitor', async (app) => {
    for (const [width, height] of [[1024, 600], [1366, 768], [1920, 1080], [2560, 1440]]) {
      await app.resize(width, height);
      await app.page.waitForFunction(([w]) => innerWidth === w, [width]);
      const overflow = await app.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, `${width}x${height}: page overflows sideways by ${overflow}px`);
      const rail = await app.page.locator('#rail').boundingBox();
      assert.ok(rail && rail.x <= 1 && rail.y + rail.height >= height - 2 && rail.height >= height * 0.5, `${width}x${height}: the navigation rail runs down the left edge (${JSON.stringify(rail)})`);
      const cards = await app.page.locator('#list .ch').first().boundingBox();
      assert.ok(cards && cards.x + cards.width <= width, `${width}x${height}: cards stay on screen`);
    }
  });

  t('Tab moves through the controls and shows where the keyboard focus is', async (app) => {
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      await app.press('Tab');
      const info = await app.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const ring = (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none' || el.matches(':focus-visible') && Boolean(style.outlineWidth);
        return { id: el.id || el.className || el.tagName, ring };
      });
      if (info) {
        seen.add(info.id);
        assert.ok(info.ring, `focus ring on ${info.id}`);
      }
    }
    assert.ok(seen.size >= 5, `Tab reached ${seen.size} different controls`);
  });
});
