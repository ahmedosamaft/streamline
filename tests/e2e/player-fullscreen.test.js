'use strict';
/* Fullscreen is a state with two kinds of callers: viewers (key, tap, button: debounced against a double press) and
 * other modules that state an intent (the phone turning sideways or back sends player:set-fullscreen). Intents are never
 * swallowed, and a burst of them ends in the state of the last one, both in the app (stage-fs) and in the browser. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

async function watch(app) {
  await app.search('Midnight Harbor');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime: 1 });
  await app.clearSearch();
}
const state = (app) => app.evaluate(() => ({ fs: document.body.classList.contains('stage-fs'), el: Boolean(document.fullscreenElement), open: Boolean(cur) }));
/** Waits for the app to be in the wished state, then checks it stays there (no late flip). The browser must never be left
 *  in fullscreen once the app is out of it; when the app is in, the browser may have refused (it wants a user gesture). */
async function settlesAs(app, fs) {
  await app.page.waitForFunction((want) => document.body.classList.contains('stage-fs') === want && (want || !document.fullscreenElement), fs, { timeout: 6000 });
  await app.sleep(700);
  const s = await state(app);
  assert.equal(s.fs, fs, `stage-fs stays ${fs}`);
  if (!fs) assert.equal(s.el, false, 'the browser is out of fullscreen too');
  assert.equal(s.open, true, 'still watching');
}

suite('player-fullscreen', { profiles: ['mobile', 'tv', 'desktop'] }, ({ t }) => {
  t('an explicit off right after an explicit on is applied, not swallowed by the toggle debounce', async (app) => {
    await watch(app);
    await app.evaluate(() => { Events.emit('player:set-fullscreen', { on: true }); Events.emit('player:set-fullscreen', { on: false }); });
    await settlesAs(app, false);
    await app.evaluate(() => { Events.emit('player:set-fullscreen', { on: true }); });
    await settlesAs(app, true);
    await app.evaluate(() => { Events.emit('player:set-fullscreen', { on: false }); Events.emit('player:set-fullscreen', { on: true }); Events.emit('player:set-fullscreen', { on: false }); });
    await settlesAs(app, false);
  });

  t('a double press of the fullscreen toggle still counts once', async (app) => {
    await watch(app);
    const was = (await state(app)).fs; // opening a title already goes fullscreen on a TV
    await app.evaluate(() => { toggleFullscreen(); toggleFullscreen(); toggleFullscreen(); });
    await settlesAs(app, !was);
    await app.sleep(400);
    await app.evaluate(() => { toggleFullscreen(); toggleFullscreen(); });
    await settlesAs(app, was);
  });

  t('turning the phone back straight away leaves fullscreen', { profiles: ['mobile'] }, async (app) => {
    await watch(app);
    await app.rotate('landscape');
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs'), null, { timeout: 6000 });
    await app.rotate('portrait');
    await settlesAs(app, false);
  });

  for (const [label, turns, gap] of [['back to back', 10, 0], ['every 60 ms', 10, 60], ['every 250 ms', 10, 250]]) {
    for (const finish of ['portrait', 'landscape']) {
      t(`rotating ${turns} times ${label} ends ${finish === 'landscape' ? 'fullscreen' : 'out of fullscreen'}`, { profiles: ['mobile'] }, async (app) => {
        await watch(app);
        const total = finish === 'portrait' ? turns : turns + 1; // the phone starts upright: an even count ends upright
        for (let i = 0; i < total; i++) {
          await app.rotate(i % 2 === 0 ? 'landscape' : 'portrait');
          if (gap) await app.sleep(gap);
        }
        await settlesAs(app, finish === 'landscape');
        const sideways = await app.evaluate(() => innerWidth > innerHeight);
        assert.equal(sideways, finish === 'landscape');
      });
    }
  }
});
