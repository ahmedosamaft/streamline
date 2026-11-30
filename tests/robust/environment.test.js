'use strict';
/* The device around the app changes under it: phones rotate (again and again), desktop windows are dragged to odd sizes,
 * TVs switch resolution, the page is hidden and shown (app switcher, locked screen, background tab). The layout must
 * recover, playback must stay controllable, and nothing may throw or hang. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');
const { createRng } = require('../helpers/rng');
const { sleep } = require('../helpers/util');

const OPEN = { isolate: true, lag: true };
const SEED = Number(process.env.SL_SEED) || 2468;

/** Sideways scrolling, a list that no longer fits, a player outside the viewport. */
const layoutProblems = (app) => app.page.evaluate(() => {
  const out = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > innerWidth + 1) out.push(`the page scrolls sideways (${doc.scrollWidth} > ${innerWidth})`);
  const list = document.querySelector('#list');
  if (list) {
    const r = list.getBoundingClientRect();
    if (r.width < 100 || r.height < 60) out.push(`the list is ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (r.right > innerWidth + 2) out.push('the list runs off the right edge');
  }
  const stage = document.querySelector('#stage');
  if (stage && !document.body.classList.contains('no-media')) {
    const r = stage.getBoundingClientRect();
    if (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) out.push('the player is outside the viewport');
  }
  return out;
});

const videoState = (app) => app.page.evaluate(() => { const v = document.querySelector('#v'); return { paused: v.paused, t: v.currentTime, ready: v.readyState, error: v.error ? v.error.code : 0, msg: document.querySelector('#msg').dataset.state }; });

suite('environment', { size: 'small' }, ({ t, profile }) => {
  if (profile === 'mobile') {
    t('rotating 40 times at random speeds: layout recovers, playback keeps going, nothing throws', { open: OPEN, test: { timeout: 180000 } }, async (app) => {
      const rng = createRng(SEED);
      await app.section('vod');
      await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
      for (let i = 0; i < 12; i++) { await app.rotate(i % 2 ? 'portrait' : 'landscape'); await sleep(rng.range(30, 250)); }
      await app.rotate('portrait');
      await sleep(400);
      assert.deepEqual(await layoutProblems(app), [], 'layout after rotating the list view');

      await R.pickMovie(app);
      await app.waitPlaying({ minTime: 1 });
      for (let i = 0; i < 28; i++) { await app.rotate(i % 2 ? 'portrait' : 'landscape'); await sleep(rng.range(30, 400)); }
      await app.rotate('portrait');
      await sleep(600);
      assert.deepEqual(await layoutProblems(app), [], 'layout after rotating with the player open');
      const before = await videoState(app);
      await sleep(1500);
      const after = await videoState(app);
      assert.ok(after.t > before.t || after.paused, `the video froze after the rotations: ${JSON.stringify({ before, after })}`);
      assert.ok(await app.alive());
      assert.ok((await app.lag()).max < 2000, 'the page stalled for more than 2 s while rotating');
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
      assert.deepEqual(await layoutProblems(app), []);
    });

    t('rotating while a series page is loading and while the keyboard is open does not break the screens', { open: OPEN, test: { timeout: 120000 } }, async (app) => {
      await app.section('series');
      await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
      await app.search('Nile Detectives');
      await app.tap(app.card('Nile Detectives'));
      for (let i = 0; i < 6; i++) { await app.rotate(i % 2 ? 'portrait' : 'landscape'); await sleep(60); }
      await app.rotate('portrait');
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24, null, { timeout: 20000 });
      assert.deepEqual(await layoutProblems(app), []);
      await app.back();
      await app.page.waitForFunction(() => { const n = document.querySelector('#seriesNav'); return !n || n.hidden; });
      await app.page.focus('#q');
      for (let i = 0; i < 6; i++) { await app.rotate(i % 2 ? 'portrait' : 'landscape'); await sleep(80); }
      await app.rotate('portrait');
      await sleep(300);
      assert.deepEqual(await layoutProblems(app), []);
    });
  }

  if (profile === 'desktop') {
    t('dragging the window to 40 random sizes (with the player open): layout recovers, playback continues', { open: OPEN, test: { timeout: 180000 } }, async (app) => {
      const rng = createRng(SEED);
      await R.pickMovie(app);
      await app.waitPlaying({ minTime: 1 });
      for (let i = 0; i < 40; i++) { await app.resize(rng.range(520, 1700), rng.range(420, 1000)); await sleep(rng.range(20, 200)); }
      await app.resize(1366, 768);
      await sleep(500);
      assert.deepEqual(await layoutProblems(app), []);
      const before = await videoState(app);
      await sleep(1500);
      const after = await videoState(app);
      assert.ok(after.t > before.t || after.paused, `the video froze after resizing: ${JSON.stringify({ before, after })}`);
      assert.ok(await app.alive());
    });

    t('a window as small as 320 px wide and as tall as 4K still shows a usable app', { open: OPEN }, async (app) => {
      for (const [w, h] of [[320, 480], [360, 640], [3840, 2160], [1280, 720], [2560, 600]]) {
        await app.resize(w, h);
        await sleep(300);
        assert.deepEqual(await layoutProblems(app), [], `layout at ${w}x${h}`);
        assert.ok((await app.view()).cards > 0, `no cards at ${w}x${h}`);
      }
    });
  }

  if (profile === 'tv') {
    t('switching between 720p, 1080p and 4K layouts while navigating keeps the focus on screen', { open: OPEN, test: { timeout: 120000 } }, async (app) => {
      for (const [w, h] of [[1280, 720], [1920, 1080], [3840, 2160], [1920, 1080]]) {
        await app.resize(w, h);
        await sleep(300);
        await app.press('Down', { times: 3, delay: 150 });
        const focus = await app.page.evaluate(() => { const f = [...document.getElementsByClassName('tv-focus')]; const r = f[0] && f[0].getBoundingClientRect(); return { n: f.length, ok: Boolean(r) && r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth }; });
        assert.deepEqual(focus, { n: 1, ok: true }, `focus at ${w}x${h}`);
        assert.deepEqual(await layoutProblems(app), [], `layout at ${w}x${h}`);
      }
    });
  }

  // ---- visibility ----
  t('hiding and showing the page 20 times with the player open leaves the player controllable', { open: OPEN, test: { timeout: 120000 } }, async (app) => {
    await R.pickMovie(app);
    await app.waitPlaying({ minTime: 1 });
    for (let i = 0; i < 20; i++) {
      await app.setVisibility('hidden');
      await sleep(80 + (i % 3) * 120);
      await app.setVisibility('visible');
      await sleep(60);
    }
    await sleep(800);
    const s = await videoState(app);
    assert.equal(s.error, 0, `the video errored: ${JSON.stringify(s)}`);
    assert.notEqual(s.msg, 'loading', 'the player is stuck loading after the visibility changes');
    // Whatever state it settled in, play/pause still works.
    await app.page.evaluate(() => document.querySelector('#v').play().catch(() => {}));
    await app.page.waitForFunction(() => { const v = document.querySelector('#v'); return !v.paused && v.readyState >= 2; }, null, { timeout: 10000 });
    assert.ok(await app.alive());
  });

  t('hiding the page right after picking a movie does not strand the player', { open: OPEN, test: { timeout: 90000 } }, async (app) => {
    await app.page.evaluate(() => { SUPERVISOR.startMs = 8000; });
    await R.pickMovie(app);
    await app.setVisibility('hidden');
    await sleep(1500);
    await app.setVisibility('visible');
    await app.page.waitForFunction(() => { const s = document.querySelector('#msg').dataset.state; return s === 'ready' || s === 'error'; }, null, { timeout: 20000 });
    await R.stayResponsive(app, async () => { await app.closePlayerUi(); }, { maxMs: 800 });
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
  });

  t('hidden for a long time (30 s) with the list open: nothing piles up, and it comes back live', { profiles: ['mobile'], open: OPEN, test: { timeout: 90000 } }, async (app) => {
    const before = await app.metrics({ gc: true });
    await app.setVisibility('hidden');
    await sleep(30000);
    await app.setVisibility('visible');
    await sleep(500);
    const after = await app.metrics({ gc: true });
    assert.ok(after.heapUsed < before.heapUsed * 1.5 + 2 * 1048576, `heap ${before.heapUsed} -> ${after.heapUsed}`);
    await app.search('Harbor');
    assert.ok((await app.cardTitles()).length > 0);
  });
});
