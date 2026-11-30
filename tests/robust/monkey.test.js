'use strict';
/* Seeded monkey: a minute of random remote keys (TV), touches and swipes (mobile) or clicks and shortcuts (desktop) at
 * human speed, checking after every step that the page has not thrown, is still answering, shows no loading screen or
 * player spinner for ever and (TV) keeps the focus ring on exactly one visible element. After the abuse the app must
 * still work without a reload. A failure prints the seed and the last actions; replay with SL_SEED=<seed>.
 * SL_MONKEY_SECONDS (default 60) sets the length per profile. */

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { REPORTS } = require('../helpers/stack');
const R = require('../helpers/robust');
const { createRng } = require('../helpers/rng');
const { sleep, withTimeout } = require('../helpers/util');

const SECONDS = Number(process.env.SL_MONKEY_SECONDS) || 60;
const SEED = Number(process.env.SL_SEED) || 1789;
const SHORT_SUPERVISOR = { startMs: 8000, stallMs: 6000 };
const STUCK_LOADER_MS = 14000;
const STUCK_PLAYER_MS = SHORT_SUPERVISOR.startMs + 10000;

// window.close() is what the TV "Exit" button calls: record it instead of closing the page under test.
const noClose = { fn: () => { window.close = () => { window.__closeCalls = (window.__closeCalls || 0) + 1; }; } };

const TV_KEYS = [['Up', 10], ['Down', 10], ['Left', 8], ['Right', 8], ['Enter', 7], ['Back', 3], ['Red', 1], ['Green', 1], ['Yellow', 0.5], ['Blue', 1], ['Play', 0.5], ['Pause', 0.5], ['FastForward', 0.7], ['Rewind', 0.7], ['Stop', 0.3], ['ChUp', 1], ['ChDown', 1], ['Escape', 0.3], ['Backspace', 0.3], ['a', 0.6], ['Space', 0.3]];
const DESKTOP_KEYS = ['f', 'm', 'Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 'Enter', '/', 'Tab', 'Home', 'End', 'PageDown', 'PageUp', 'k', 'j', 'l', 'c', 'Backspace', 'a', '1', '0'];
const WORDS = ['Harbor', 'ليل', 'Nile', 'The', '2019', 'مسلسل', 'Cairo', 'xx', '🔥', ''];

/** What the page looks like right now, cheap enough to read after every step. */
const probe = (app) => app.page.evaluate(() => {
  const vis = (el) => {
    if (!el.isConnected || el.closest('[hidden]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden';
  };
  const focus = [...document.getElementsByClassName('tv-focus')];
  const loader = document.querySelector('#appLoadingScreen');
  const msg = document.querySelector('#msg');
  const tag = document.activeElement ? document.activeElement.tagName : '';
  return {
    loader: Boolean(loader) && !loader.hidden,
    msgState: msg ? msg.dataset.state : '',
    playerOpen: !document.body.classList.contains('no-media'),
    focusCount: focus.length,
    focusVisible: focus.filter(vis).length,
    focusWhat: focus.slice(0, 2).map((e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.className).split(' ').slice(0, 2).join('.')}`),
    // The known stranded-focus bug: the ring is left on a button of a dialog that has closed (see the todo in e2e/tv-navigation.test.js).
    strandedInDialog: focus.some((e) => { const d = e.closest('dialog'); return Boolean(d) && !d.open; }),
    dialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.id),
    typing: /INPUT|TEXTAREA|SELECT/.test(tag),
    intact: Boolean(document.querySelector('#list')) && document.body.children.length > 3,
    url: location.pathname + location.search
  };
});

/** Visible things worth poking at, as viewport points. */
const targets = (app) => app.page.evaluate(() => {
  const sel = '#list .ch, #list .star, #list .pill, #list [data-hero], #groups .g, #sections .sec, header button, header input, #mobileNav button, #stage, #closePlayerBtn, #favCur, #fsCtrlBar button, dialog[open] button, dialog[open] input, .hero-banner, .back';
  const out = [];
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
    out.push({ x: Math.max(1, Math.min(innerWidth - 1, r.left + r.width / 2)), y: Math.max(1, Math.min(innerHeight - 1, r.top + r.height / 2)), what: el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}` });
    if (out.length >= 150) break;
  }
  return { points: out, width: innerWidth, height: innerHeight };
});

/** The Android Back button: what the Capacitor listener does (history.back() would leave the page at the root). */
const hardwareBack = (app) => app.page.evaluate(() => { if (!handleTvBack()) NativeBridge.exitApp(); });

function actionsFor(app, profile, rng) {
  const sleepBetween = () => sleep(rng.range(30, 220));
  const viewport = () => app.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const randomPoint = async () => { const v = await viewport(); return { x: rng.range(2, v.width - 2), y: rng.range(2, v.height - 2) }; };
  const poke = async (what) => {
    const { points } = await targets(app);
    if (points.length && rng.chance(0.85)) {
      const p = rng.pick(points);
      return { ...p, what: `${what} ${p.what}` };
    }
    return { ...(await randomPoint()), what: `${what} random point` };
  };

  if (profile === 'tv') {
    return async () => {
      const key = rng.weighted(TV_KEYS);
      await app.press(key);
      await sleepBetween();
      return `key ${key}`;
    };
  }

  if (profile === 'mobile') {
    return async () => {
      const kind = rng.weighted([['tap', 10], ['scroll', 6], ['hswipe', 2], ['back', 4], ['long', 1], ['rotate', 1], ['drag', 2], ['type', 2], ['stage', 2]]);
      switch (kind) {
        case 'tap': { const p = await poke('tap'); await app.tap({ x: p.x, y: p.y }); await sleepBetween(); return p.what; }
        case 'scroll': { const v = await viewport(); const x = rng.range(20, v.width - 20); const up = rng.chance(0.6); await app.swipe({ from: { x, y: v.height * (up ? 0.75 : 0.3) }, to: { x, y: v.height * (up ? 0.3 : 0.75) }, ms: rng.range(120, 500), steps: 8 }); return `scroll ${up ? 'down' : 'up'}`; }
        case 'hswipe': { const v = await viewport(); const y = rng.range(120, v.height - 120); const left = rng.chance(0.5); await app.swipe({ from: { x: v.width * (left ? 0.8 : 0.2), y }, to: { x: v.width * (left ? 0.2 : 0.8), y }, ms: rng.range(120, 400), steps: 8 }); return `swipe ${left ? 'left' : 'right'} at ${Math.round(y)}`; }
        case 'back': await hardwareBack(app); await sleep(rng.range(280, 500)); return 'Back (hardware)';
        case 'long': { const p = await poke('long press'); await app.longPress({ x: p.x, y: p.y }, 600); return p.what; }
        case 'rotate': { const landscape = rng.chance(0.5); await app.rotate(landscape ? 'landscape' : 'portrait'); await sleep(300); return `rotate ${landscape ? 'landscape' : 'portrait'}`; }
        case 'drag': { const v = await viewport(); const to = { x: rng.range(10, v.width - 10), y: rng.range(10, v.height - 10) }; await app.swipe({ from: { x: v.width / 2, y: v.height * 0.9 }, to, ms: rng.range(150, 600), steps: 10 }); return `drag from the bottom to ${Math.round(to.x)},${Math.round(to.y)}`; }
        case 'type': { await app.page.evaluate((w) => { const q = document.querySelector('#q'); if (q) { q.value = w; q.dispatchEvent(new Event('input', { bubbles: true })); } }, rng.pick(WORDS)); await sleep(rng.range(100, 600)); return 'type in search'; }
        default: { const v = await viewport(); await app.tap({ x: v.width / 2, y: v.height * 0.2 }); return 'tap near the top (video area)'; }
      }
    };
  }

  return async () => {
    const kind = rng.weighted([['click', 10], ['key', 8], ['wheel', 4], ['type', 2], ['resize', 1], ['dbl', 1], ['right', 1]]);
    switch (kind) {
      case 'click': { const p = await poke('click'); await app.page.mouse.click(p.x, p.y); await sleepBetween(); return p.what; }
      case 'key': { const k = rng.pick(DESKTOP_KEYS); await app.press(k); await sleepBetween(); return `key ${k}`; }
      case 'wheel': { const p = await poke('wheel'); await app.page.mouse.move(p.x, p.y); await app.page.mouse.wheel(0, rng.range(-900, 900)); await sleepBetween(); return p.what; }
      case 'type': { await app.page.evaluate((w) => { const q = document.querySelector('#q'); if (q) { q.value = w; q.dispatchEvent(new Event('input', { bubbles: true })); } }, rng.pick(WORDS)); await sleep(rng.range(100, 600)); return 'type in search'; }
      case 'resize': { const w = rng.range(700, 1500); const h = rng.range(500, 900); await app.resize(w, h); await sleep(200); return `resize ${w}x${h}`; }
      case 'dbl': { const p = await poke('double click'); await app.page.mouse.dblclick(p.x, p.y); await sleepBetween(); return p.what; }
      default: { const p = await poke('right click'); await app.page.mouse.click(p.x, p.y, { button: 'right' }); await sleepBetween(); return p.what; }
    }
  };
}

async function monkey(app, profile, { seed, seconds, label = '' }) {
  const rng = createRng(seed);
  const act = actionsFor(app, profile, rng);
  const trail = [];
  const started = Date.now();
  let step = 0;
  let loaderSince = 0;
  let spinnerSince = 0;
  let noFocusRun = 0;
  let softNoFocus = 0;
  let stranded = 0;
  let strandedRun = 0;
  const stop = (why, state) => {
    const file = path.join(REPORTS, `monkey-${profile}-${seed}${label ? `-${label}` : ''}.log`);
    try { fs.mkdirSync(REPORTS, { recursive: true }); fs.writeFileSync(file, `${why}\nstate ${JSON.stringify(state || {})}\n${trail.join('\n')}\n`); } catch { /* the message below carries the essentials */ }
    throw new Error(`${why}\n  seed=${seed} profile=${profile} step=${step} after ${((Date.now() - started) / 1000).toFixed(1)} s state=${JSON.stringify(state || {})}\n  last actions: ${trail.slice(-10).join(' | ')}\n  full trail: ${path.relative(process.cwd(), file)}`);
  };
  await app.evaluate((s) => { SUPERVISOR.startMs = s.startMs; SUPERVISOR.stallMs = s.stallMs; }, SHORT_SUPERVISOR);

  while (Date.now() - started < seconds * 1000) {
    step++;
    let what = '?';
    try {
      what = await withTimeout(act(), 15000, `step ${step}`);
    } catch (err) {
      if (/timed out/.test(err.message)) { trail.push(`${what} (hung)`); stop(`the page stopped answering: ${err.message}`); }
      if (/closed|destroyed|Target/i.test(err.message)) stop(`the page went away: ${err.message}`);
      what = `${what} (action failed: ${err.message.split('\n')[0].slice(0, 80)})`;
    }
    trail.push(`${((Date.now() - started) / 1000).toFixed(1)}s ${what}`);
    if (trail.length > 30) trail.shift();

    const errors = app.takeErrors().filter((e) => e.type !== 'console' || !R.PLAYER_NOISE.some((re) => re.test(e.text))); // the playback libraries log their own failures to the console
    if (errors.length) stop(`the page threw: ${errors.map((e) => `[${e.type}] ${e.text.split('\n')[0]}`).join(' | ')}`);

    let state;
    try { state = await withTimeout(probe(app), 8000, 'probe'); } catch (err) { stop(`the page stopped answering: ${err.message}`); }
    if (!state.intact) stop('the page lost its layout (no #list / body emptied)', state);
    if (!state.url.startsWith('/')) stop(`the page navigated away: ${state.url}`, state);
    const now = Date.now();
    loaderSince = state.loader ? loaderSince || now : 0;
    if (loaderSince && now - loaderSince > STUCK_LOADER_MS) stop(`the loading screen has been up for ${Math.round((now - loaderSince) / 1000)} s`, state);
    spinnerSince = state.playerOpen && state.msgState === 'loading' ? spinnerSince || now : 0;
    if (spinnerSince && now - spinnerSince > STUCK_PLAYER_MS) stop(`the player has said "loading" for ${Math.round((now - spinnerSince) / 1000)} s`, state);

    if (profile === 'tv') {
      if (state.focusCount > 1) stop(`${state.focusCount} elements carry the focus ring: ${state.focusWhat.join(', ')}`, state);
      if (state.focusCount === 1 && state.focusVisible !== 1) {
        if (!state.strandedInDialog) stop(`the focus ring is on an element nobody can see: ${state.focusWhat.join(', ')}`, state);
        stranded++;
        strandedRun++;
        if (strandedRun > 25) stop(`the focus ring has been stranded on a closed dialog's button for ${strandedRun} steps`, state);
      } else strandedRun = 0;
      if (state.focusCount === 0 && !state.playerOpen && !state.typing) { noFocusRun++; softNoFocus++; } else noFocusRun = 0;
      if (noFocusRun >= 8) stop('eight steps in a row without a focus ring on screen: the remote has nothing to move', state);
    }
    if (step % 25 === 0 && !(await app.alive())) stop('the page is not alive');
  }
  return { steps: step, softNoFocus, stranded, closeCalls: await app.evaluate(() => window.__closeCalls || 0) };
}

/** Back to a usable screen the way a viewer would (no reload): close what is open, then use the app normally. */
async function recover(app, profile) {
  for (let i = 0; i < 8; i++) {
    const s = await probe(app);
    if (!s.playerOpen && !s.dialogs.length) break;
    if (profile === 'desktop') await app.press('Escape'); else if (profile === 'tv') await app.press('Back'); else await hardwareBack(app);
    await sleep(profile === 'tv' ? 320 : 420);
  }
  if (profile === 'mobile') await app.rotate('portrait');
  if (profile === 'desktop') await app.resize(1366, 768);
}

suite('monkey', { size: 'small' }, ({ t, profile }) => {
  t(`${SECONDS} s of random input (seed ${SEED}); then the app still works without a reload`, {
    open: { isolate: true, lag: true, initScripts: [noClose] },
    allow: R.PLAYER_NOISE,
    test: { timeout: (SECONDS + 150) * 1000 }
  }, async (app, ctx, nodeTest) => {
    const result = await monkey(app, profile, { seed: SEED, seconds: SECONDS });
    nodeTest.diagnostic(`${profile}: ${result.steps} steps, ${result.softNoFocus} moments without a focus ring, ${result.stranded} with the ring stranded on a closed dialog (known bug), ${result.closeCalls} exit requests`);
    app.assertNoErrors({ allow: R.PLAYER_NOISE });

    await recover(app, profile);
    assert.ok(await app.alive());
    const after = await probe(app);
    assert.equal(after.loader, false, 'the loading screen is up after the monkey');
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod', null, { timeout: 8000 });
    await app.search('Midnight Harbor', { timeout: 15000 });
    assert.ok((await app.cardTitles()).some((x) => /Harbor/.test(x)), 'search no longer finds Midnight Harbor after the monkey');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1, timeout: 40000 });
    await app.closePlayerUi();
    const lag = await app.lag();
    nodeTest.diagnostic(`worst event-loop stall ${Math.round(lag.max)} ms, ${lag.over500} stalls over 500 ms`);
  });

  // The monkey is only worth its minute if it notices trouble: break the app on purpose and expect it to say so.
  t('the monkey itself: an uncaught error thrown by the app is reported with the seed and the last actions', {
    profiles: ['mobile'],
    open: { isolate: true, lag: true, initScripts: [{ fn: () => { window.addEventListener('load', () => setTimeout(() => { throw new Error('injected failure'); }, 2500)); } }] },
    allow: [/injected failure/],
    test: { timeout: 60000 }
  }, async (app) => {
    await assert.rejects(monkey(app, 'mobile', { seed: 3, seconds: 12, label: 'selfcheck-error' }), (err) => /the page threw: .*injected failure/.test(err.message) && /seed=3 profile=mobile/.test(err.message) && /last actions:/.test(err.message));
  });

  t('the monkey itself: a loading screen that never goes away is reported', {
    profiles: ['mobile'],
    open: {
      isolate: true,
      lag: true,
      ready: 'none', // the screen never clears, so the harness' own wait for a ready catalog would never end
      // overscroll-behavior: with a full-screen overlay nothing scrolls sideways, and Chrome would turn the monkey's swipes into history navigation.
      initScripts: [{ fn: () => { window.addEventListener('load', () => { const s = document.createElement('style'); s.textContent = 'html,body{overscroll-behavior:none}'; document.head.appendChild(s); setInterval(() => { const l = document.getElementById('appLoadingScreen'); if (l) l.hidden = false; }, 100); }); } }]
    },
    test: { timeout: 90000 }
  }, async (app) => {
    await assert.rejects(monkey(app, 'mobile', { seed: 3, seconds: 40, label: 'selfcheck-loader' }), /the loading screen has been up for/);
  });

  t('the monkey itself: a player that says "loading" for ever is reported', {
    profiles: ['mobile'],
    open: { isolate: true, lag: true },
    test: { timeout: 90000 }
  }, async (app) => {
    await app.page.evaluate(() => { setInterval(() => { document.body.classList.remove('no-media'); const m = document.querySelector('#msg'); if (m) m.dataset.state = 'loading'; }, 100); });
    await assert.rejects(monkey(app, 'mobile', { seed: 3, seconds: 40, label: 'selfcheck-spinner' }), /the player has said "loading" for/);
  });
});
