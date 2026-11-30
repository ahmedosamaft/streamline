'use strict';
/* Layout fit of the player's control bars. The real LG panel draws text wider than desktop Chrome (webOS system fonts, Arabic and
 * Latin fallbacks), so every bar is also measured under a stress that makes text wider (a wide font stack, extra tracking and a text
 * size factor of 1, 1.15 and 1.3, see tests/helpers/fit.js), with every control shown, a very long Arabic title, a long subtitle name
 * and a long time, in fullscreen and in the inline layout, at 1920x1080 and 1280x720 (the TV can run either) and on a desktop window.
 * Each control must stay inside its container, inside the 5 % overscan-safe area of a TV window and inside every clipping ancestor;
 * its label must not spill out of it, no box may scroll sideways, and the focus ring must not be clipped. A bar that does not fit
 * wraps onto a second row instead of leaving its box. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { stress, unstress, fit } = require('../helpers/fit');
const { PLAYER_NOISE } = require('../helpers/robust');

const LONG_AR = 'ليالي القاهرة الطويلة جدا والتي لا تنتهي أبدا في عنوان واحد طويل للغاية يتجاوز عرض الشاشة بكثير';
const WINDOWS = { tv: [[1920, 1080], [1280, 720]], desktop: [[1366, 768], [1280, 720]] };
const FACTORS = [1, 1.15, 1.3];
const SHOTS = Boolean(process.env.SL_SHOTS);

const FULLSCREEN = { container: '.fs-ctrl', boxes: ['.fs-ctrl', '.fs-top', '.fs-btns'], controls: ['.fs-btns button'], texts: ['#fsTitle', '#fsTime', '#fsTimelineHint', '#fsProgWrap'] };
const INLINE = { container: 'main>.info', boxes: ['main>.info', '.acts', '.act-grp'], controls: ['.acts button'] };

/** Starts a title of the kind, pauses it (the fullscreen bar stays up while paused) and returns once the picture is there. */
async function play(app, kind) {
  if (kind === 'live') {
    await app.section('live');
    await app.tap(app.page.locator('#list .ch').first());
  } else if (kind === 'episode') {
    await app.section('series');
    await app.search('Nile Detectives');
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForSelector('#list .ch.ep', { timeout: 20000 });
    await app.tap(app.page.locator('#list .ch.ep').first());
  } else {
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
  }
  await app.waitPlaying({ minTime: 1 });
  await app.evaluate(() => {
    document.getElementById('v').pause();
    if (!isFav(cur)) toggleFav(cur);
    subState.cues = [{ start: 0, end: 1, text: 'x' }];
    subState.enabled = true;
    subState.label = 'Arabic (Saudi Arabia) - forced captions';
    updateSubBtnLabel();
    render();
  });
}

/** The worst case for the width of every bar: every button shown, a very long title, a long time. */
const worstCase = (app) => app.evaluate((title) => {
  for (const id of ['fsRestartBtn', 'restartBtn', 'openSeriesCurBtn', 'subBtn', 'playPauseBtn', 'seekBackBtn', 'seekFwdBtn', 'closePlayerBtn']) document.getElementById(id).hidden = false;
  document.getElementById('title').textContent = title;
  document.getElementById('fsTitle').textContent = title;
  document.getElementById('fsTime').textContent = '02:13:45 / 02:45:00';
}, LONG_AR);

async function layout(app, which) {
  if (which === 'fullscreen') {
    await app.evaluate(() => { if (!isFullscreen()) setFullscreen(true); });
    await app.sleep(150);
    await app.press('Up'); // shows the bar on every profile; the video is paused, so it stays
    await app.page.waitForFunction(() => document.getElementById('fsCtrlBar').classList.contains('show'), null, { timeout: 5000 });
  } else {
    await app.evaluate(() => { if (isFullscreen()) exitFullscreenMode(); });
    await app.page.waitForFunction(() => !isFullscreen(), null, { timeout: 5000 });
    await app.sleep(250);
  }
}

suite('design-fit', { profiles: ['tv', 'desktop'] }, ({ t, profile }) => {
  const safe = profile === 'tv' ? 0.05 : 0; // a desktop window has no overscan
  for (const kind of ['vod', 'live', 'episode']) {
    t(`the player controls fit their box under wider text: ${kind}`, { allow: PLAYER_NOISE }, async (app) => { // the mock serves webm for a live channel: mpegts.js logs its refusal
      await play(app, kind);
      const problems = [];
      for (const [w, h] of WINDOWS[profile]) {
        await layout(app, 'inline');
        await app.resize(w, h);
        await app.sleep(200);
        for (const factor of FACTORS) {
          for (const which of ['fullscreen', 'inline']) {
            await layout(app, which);
            await worstCase(app);
            await unstress(app);
            await stress(app, { factor });
            const found = await fit(app, { ...(which === 'fullscreen' ? FULLSCREEN : INLINE), safe });
            problems.push(...found.map((p) => `${w}x${h} x${factor} ${which}: ${p}`));
            if (SHOTS && kind === 'vod') await app.screenshot(`fit-${which}-${w}-x${factor}`);
          }
        }
      }
      assert.deepEqual(problems, [], `${problems.length} control(s) do not fit:\n  ${problems.join('\n  ')}`);
    });
  }

  t('the fullscreen bar and the seek HUD draw no text glyphs that a TV font may lack (they are emoji squares or tofu there)', async (app) => {
    await play(app, 'vod');
    await app.evaluate(() => { if (!isFullscreen()) setFullscreen(true); });
    await app.press('Up');
    await app.page.waitForFunction(() => document.getElementById('fsCtrlBar').classList.contains('show'), null, { timeout: 5000 });
    const GLYPHS = /[\u2190-\u21FF\u23E9-\u23FA\u25A0-\u25FF\u2600-\u27BF\uFE0F]|II\b/;
    const barText = await app.evaluate(() => document.getElementById('fsCtrlBar').textContent.replace(/\s+/g, ' '));
    assert.doesNotMatch(barText, GLYPHS, `the bar's text: ${barText}`);
    const labels = await app.evaluate(() => [...document.querySelectorAll('.fs-btns button')].map((b) => b.textContent.trim()));
    assert.deepEqual(labels, ['Play', '-10s', '+10s', 'Arabic (Saudi Arabia) - forced captions', 'Start over', 'Minimize']); // paused, with a subtitle on
    // every button carries its icon as a CSS-masked inline SVG
    const icons = await app.evaluate(() => [...document.querySelectorAll('.fs-btns button')].map((b) => /url\(/.test(getComputedStyle(b, '::before').webkitMaskImage || getComputedStyle(b, '::before').maskImage || '')));
    assert.deepEqual(icons, [true, true, true, true, true, true]);
    const hud = async (key) => {
      await app.press(key);
      return app.evaluate(() => document.getElementById('seekHud').textContent);
    };
    for (const text of [await hud('Right'), await hud('Left'), await hud('Pause'), await hud('Play')]) assert.doesNotMatch(text, GLYPHS, `HUD: ${text}`);
  });
});
