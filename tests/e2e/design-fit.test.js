'use strict';
/* Layout fit of the player's control bars and of the buttons of the list rows.
 *
 * Bars. The real LG panel draws text wider than desktop Chrome (webOS system fonts, Arabic and Latin fallbacks), so every bar is also
 * measured under a stress that makes text wider (a wide font stack, extra tracking and a text size factor of 1, 1.15 and 1.3, see
 * tests/helpers/fit.js), with every control shown, a very long Arabic title, a long subtitle name and a long time, in fullscreen and
 * in the inline layout, at 1920x1080 and 1280x720 (the TV can run either) and on a desktop window. Each control must stay inside its
 * container, inside the 5 % overscan-safe area of a TV window and inside every clipping ancestor; its label must not spill out of it,
 * no box may scroll sideways, and the focus ring must not be clipped. A bar that does not fit wraps onto a second row instead of
 * leaving its box.
 *
 * Rows. The heart and the remove button of a list row sit on the vertical centre of the row, which is also the centre of the
 * thumbnail and of the text block (title and meta line), for one-line, two-line, Arabic and very long titles, on every profile; they
 * are circles of one size, the same distance from the right edge in every row (an Arabic title does not move them), and on a phone
 * at least 44 px wide. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { stress, unstress, fit, fitRows } = require('../helpers/fit');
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
  for (const id of ['fsRestartBtn', 'fsNextBtn', 'restartBtn', 'openSeriesCurBtn', 'nextEpBtn', 'subBtn', 'playPauseBtn', 'seekBackBtn', 'seekFwdBtn', 'closePlayerBtn']) document.getElementById(id).hidden = false;
  document.getElementById('title').textContent = title;
  document.getElementById('fsTitle').textContent = title;
  document.getElementById('fsTime').textContent = '02:13:45 / 02:45:00';
}, LONG_AR);

/** Two animation frames: whatever the last change did to the layout has been drawn. */
const settle = (app) => app.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function layout(app, which) {
  if (which === 'fullscreen') {
    await app.evaluate(() => { if (!isFullscreen()) setFullscreen(true); });
    await app.press('Up'); // shows the bar on every profile; the video is paused, so it stays
    await app.page.waitForFunction(() => document.getElementById('fsCtrlBar').classList.contains('show'), null, { timeout: 5000 });
  } else {
    await app.evaluate(() => { if (isFullscreen()) exitFullscreenMode(); });
    await app.page.waitForFunction(() => !isFullscreen(), null, { timeout: 5000 });
  }
  await settle(app);
}

// What the app itself stores after watching these: a one-line title, a long Arabic one (finished, a favourite), a channel with an
// Arabic part, and a very long English title that wraps; the first has a progress badge.
const HISTORY = [
  { id: 'vod:10000', kind: 'vod', isVod: true, sId: 10000, name: 'Midnight Harbor', group: 'EN | Action', ext: 'mp4', logo: '', url: '', altUrl: '' },
  { id: 'vod:10002', kind: 'vod', isVod: true, sId: 10002, name: 'ليالي القاهرة الطويلة جدا والتي لا تنتهي أبدا في عنوان واحد', group: 'AR | أفلام عربية', ext: 'mp4', logo: '', url: '', altUrl: '' },
  { id: 'live:500044', kind: 'live', name: 'AR: Crescent Drama | الدلتا FHD', group: 'AR | قنوات عامة', ext: 'ts', logo: '', url: '', altUrl: '' },
  { id: 'vod:10055', kind: 'vod', isVod: true, sId: 10055, name: 'Return to Marrakesh with a very very long English title that should wrap onto two lines at least', group: 'EN | Drama', ext: 'mp4', logo: '', url: '', altUrl: '' }
];

async function seedHistory(app) {
  await app.evaluate((list) => {
    const now = Date.now();
    localStorage.setItem('watchHistory', JSON.stringify(list.map((x, i) => ({ ...x, watchedAt: now - i * 3600e3 }))));
    localStorage.setItem('watchProg', JSON.stringify({ 'vod:10000': { pos: 9, dur: 20, pct: 45, completed: false, updatedAt: now }, 'vod:10002': { pos: 0, dur: 20, pct: 100, completed: true, updatedAt: now } }));
    localStorage.setItem('fav', JSON.stringify(['vod:10002']));
  }, HISTORY);
  await app.reload();
}

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b} (tolerance ${tol} px)`);

/** The heart (and the remove button) on the centre of the row, the thumbnail and the text block; circles of one size; the same
 *  distance from the right edge in every row, which is the row's own padding (a phone: the page gutter); clear of the text. */
function assertCentred(rows, { del, profile, min = 3 }) {
  assert.ok(rows.length >= min, `${rows.length} rows to measure`);
  rows.forEach((r, i) => {
    const at = `row ${i} (${r.cls}${r.dir === 'rtl' ? ', rtl' : ''})`;
    for (const part of ['thumb', 'tx', 'star', ...(del ? ['del'] : [])]) near(r[part].cy, r.row.cy, 1.5, `${at}: ${part} against the row`);
    const last = del ? r.del : r.star;
    for (const b of [r.star, ...(del ? [r.del] : [])]) {
      near(b.w, b.h, 0.5, `${at}: a circle`);
      near(b.w, r.star.w, 0.5, `${at}: the buttons are one size`);
      if (profile === 'mobile') assert.ok(b.w >= 44, `${at}: ${b.w} px is under the 44 px touch target`);
    }
    near(r.row.r - last.r, r.pad, 1, `${at}: the distance from the right edge is the row padding`);
    if (profile === 'mobile') near(r.pad, 16, 0.5, `${at}: the page gutter`);
    assert.ok(r.tx.r <= r.star.l + 0.5, `${at}: the text runs under the heart`);
    near(r.star.r, rows[0].star.r, 0.5, `${at}: the heart does not move with the title direction`);
    if (del) near(r.del.r, rows[0].del.r, 0.5, `${at}: the remove button does not move with the title direction`);
  });
}

suite('design-fit', {}, ({ t, profile }) => {
  const safe = profile === 'tv' ? 0.05 : 0; // a desktop window has no overscan
  for (const kind of ['vod', 'live', 'episode']) {
    t(`the player controls fit their box under wider text: ${kind}`, { profiles: ['tv', 'desktop'], allow: PLAYER_NOISE }, async (app) => { // the mock serves webm for a live channel: mpegts.js logs its refusal
      await play(app, kind);
      const problems = [];
      for (const [w, h] of WINDOWS[profile]) {
        await layout(app, 'inline');
        await app.resize(w, h);
        await settle(app);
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

  t('the fullscreen bar and the seek HUD draw no text glyphs that a TV font may lack (they are emoji squares or tofu there)', { profiles: ['tv', 'desktop'] }, async (app) => {
    await play(app, 'vod');
    await app.evaluate(() => { if (!isFullscreen()) setFullscreen(true); });
    await app.press('Up');
    await app.page.waitForFunction(() => document.getElementById('fsCtrlBar').classList.contains('show'), null, { timeout: 5000 });
    const GLYPHS = /[\u2190-\u21FF\u23E9-\u23FA\u25A0-\u25FF\u2600-\u27BF\uFE0F]|II\b/;
    const barText = await app.evaluate(() => document.getElementById('fsCtrlBar').textContent.replace(/\s+/g, ' '));
    assert.doesNotMatch(barText, GLYPHS, `the bar's text: ${barText}`);
    const labels = await app.evaluate(() => [...document.querySelectorAll('.fs-btns button:not([hidden])')].map((b) => b.textContent.trim()));
    assert.deepEqual(labels, ['Play', '-10s', '+10s', 'Arabic (Saudi Arabia) - forced captions', 'Start over', 'Minimize']); // paused, with a subtitle on; no Next episode for a movie
    // every button carries its icon as a CSS-masked inline SVG
    const icons = await app.evaluate(() => [...document.querySelectorAll('.fs-btns button:not([hidden])')].map((b) => /url\(/.test(getComputedStyle(b, '::before').webkitMaskImage || getComputedStyle(b, '::before').maskImage || '')));
    assert.deepEqual(icons, [true, true, true, true, true, true]);
    // so does Next episode, which only an episode with one after it shows
    const next = await app.evaluate(() => { const b = document.getElementById('fsNextBtn'); b.hidden = false; const m = getComputedStyle(b, '::before'); const out = { icon: /url\(/.test(m.webkitMaskImage || m.maskImage || ''), text: b.textContent.trim() }; b.hidden = true; return out; });
    assert.deepEqual(next, { icon: true, text: 'Next episode' });
    assert.doesNotMatch(next.text, GLYPHS);
    const hud = async (key) => {
      await app.press(key);
      return app.evaluate(() => document.getElementById('seekHud').textContent);
    };
    for (const text of [await hud('Right'), await hud('Left'), await hud('Pause'), await hud('Play')]) assert.doesNotMatch(text, GLYPHS, `HUD: ${text}`);
  });

  t('History: the heart and the remove button sit on the centre of the row, the thumbnail and the text block', async (app) => {
    await seedHistory(app);
    await app.section('history');
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length >= 4);
    if (SHOTS) await app.screenshot('rows-history');
    const rows = await fitRows(app);
    assert.deepEqual(rows.map((r) => r.dir), ['ltr', 'rtl', 'ltr', 'ltr'], 'one-line, Arabic, channel and very long English titles');
    assertCentred(rows, { del: true, profile });
    const text = await app.evaluate(() => document.getElementById('list').textContent);
    assert.doesNotMatch(text, /[\u25B6\u25C0]/, 'the progress badge draws an SVG icon, not a triangle character (an emoji square or tofu on a TV)');
    assert.ok(await app.evaluate(() => document.querySelectorAll('#list .res-tag svg').length) >= 1, 'the badge of the title in progress has its icon');
  });

  t('History: a text size 1.3 times wider keeps the buttons centred, the same size and clear of the text', async (app) => {
    await seedHistory(app);
    await app.section('history');
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length >= 4);
    await stress(app, { factor: 1.3, roots: ['#list'] });
    await settle(app);
    if (SHOTS) await app.screenshot('rows-history-wide');
    assertCentred(await fitRows(app), { del: true, profile });
  });

  t('series episode rows: the heart is centred on the row too', async (app) => {
    await app.section('series');
    await app.search('Nile Detectives');
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForSelector('#list .ch.ep', { timeout: 20000 });
    if (SHOTS) await app.screenshot('rows-episodes');
    assertCentred(await fitRows(app, { selector: '#list .ch.ep', limit: 8 }), { del: false, profile });
  });

  t('the list beside the player (a section, Favorites): the heart is centred on the row too', { allow: PLAYER_NOISE }, async (app) => {
    await play(app, 'vod');
    await app.clearSearch();
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 4);
    if (SHOTS) await app.screenshot('rows-beside-player');
    assertCentred(await fitRows(app), { del: false, profile });
    await app.evaluate(() => { groupBySec.vod = 'Favorites'; render(); });
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length >= 1);
    assertCentred(await fitRows(app), { del: false, profile, min: 1 });
  });
});
