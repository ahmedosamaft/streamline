'use strict';
/* Leaks: open and close the player 60 times (and the series page, and a player closed before it started) and check that
 * JS heap, DOM nodes and event listeners plateau after a warm-up instead of growing with every cycle. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { sleep } = require('../helpers/util');

const CYCLES = Number(process.env.SL_LEAK_CYCLES) || 60;
const WARMUP = 8;
const MB = 1024 * 1024;
const GROWTH = 0.10;

/** Heap, nodes and listeners after garbage collection. */
const snap = async (app) => {
  await sleep(300);
  const m = await app.metrics({ gc: true });
  return { heap: m.heapUsed, nodes: m.nodes, listeners: m.listeners, docs: m.documents };
};

/** Fails if `after` grew more than 10% over `base` (plus a small absolute allowance for noise). The "documents" counter
 *  (inert template documents wait for a GC of their own) is reported by the tests but not asserted. */
function assertPlateau(base, after, what) {
  const problems = [];
  const check = (name, a, b, slack) => { if (b > a * (1 + GROWTH) + slack) problems.push(`${name} ${a} -> ${b} (+${Math.round(((b - a) / a) * 100)}%)`); };
  check('JS heap bytes', base.heap, after.heap, 0.75 * MB);
  check('DOM nodes', base.nodes, after.nodes, 60);
  check('event listeners', base.listeners, after.listeners, 25);
  assert.equal(problems.length, 0, `${what}: ${problems.join('; ')}`);
}

suite('leaks', { size: 'small' }, ({ t, profile }) => {
  const OPEN = { open: { isolate: true } };
  const T = { test: { timeout: 600000 } };

  const playCycle = async (app, title, { minTime = 0.3 } = {}) => {
    await app.tap(app.card(title));
    await app.waitPlaying({ minTime, timeout: 30000 });
    await app.closePlayerUi();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
  };

  t(`player opened and closed ${CYCLES} times: heap, DOM nodes and listeners plateau`, { ...OPEN, ...T }, async (app, ctx, nodeTest) => {
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    await app.search('Midnight Harbor');
    for (let i = 0; i < WARMUP; i++) await playCycle(app, 'Midnight Harbor');
    const base = await snap(app);
    const mid = [];
    for (let i = 0; i < CYCLES; i++) {
      await playCycle(app, 'Midnight Harbor');
      if ((i + 1) % 20 === 0) mid.push(await snap(app));
    }
    const after = await snap(app);
    nodeTest.diagnostic(`heap ${(base.heap / MB).toFixed(2)} -> ${(after.heap / MB).toFixed(2)} MB, nodes ${base.nodes} -> ${after.nodes}, listeners ${base.listeners} -> ${after.listeners} (checkpoints ${mid.map((m) => `${(m.heap / MB).toFixed(1)}MB/${m.nodes}`).join(', ')})`);
    assertPlateau(base, after, `after ${CYCLES} open/close cycles`);
    assert.equal(await app.page.evaluate(() => document.querySelectorAll('video').length), 1, 'more than one <video> element');
    assert.deepEqual(await app.page.evaluate(() => ({ hls: Boolean(typeof hls !== 'undefined' && hls), mp: Boolean(typeof mp !== 'undefined' && mp) })), { hls: false, mp: false }, 'a playback engine is still alive with the player closed');
  });

  t('a player closed before it has started, 40 times in a row, leaves nothing behind', { ...OPEN, ...T }, async (app, ctx, nodeTest) => {
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    await app.search('Midnight Harbor');
    const quick = async () => {
      await app.tap(app.card('Midnight Harbor'));
      await sleep(60);
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
    };
    for (let i = 0; i < WARMUP; i++) await quick();
    const base = await snap(app);
    for (let i = 0; i < 40; i++) await quick();
    const after = await snap(app);
    nodeTest.diagnostic(`heap ${(base.heap / MB).toFixed(2)} -> ${(after.heap / MB).toFixed(2)} MB, nodes ${base.nodes} -> ${after.nodes}, listeners ${base.listeners} -> ${after.listeners}`);
    assertPlateau(base, after, 'after 40 aborted starts');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 0.5, timeout: 30000 });
  });

  t('the detector itself: a deliberate leak per cycle (DOM nodes, listeners, memory) is caught', {
    profiles: ['mobile'],
    open: {
      isolate: true,
      initScripts: [{
        fn: () => {
          const play = HTMLMediaElement.prototype.play;
          window.__leak = [];
          HTMLMediaElement.prototype.play = function leakyPlay(...args) {
            for (let i = 0; i < 40; i++) {
              const d = document.createElement('div');
              d.addEventListener('click', () => d);
              document.body.appendChild(d);
              window.__leak.push(new Array(2000).fill(i));
            }
            return play.apply(this, args);
          };
        }
      }]
    },
    ...T
  }, async (app) => {
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    await app.search('Midnight Harbor');
    for (let i = 0; i < 3; i++) await playCycle(app, 'Midnight Harbor');
    const base = await snap(app);
    for (let i = 0; i < 12; i++) await playCycle(app, 'Midnight Harbor');
    const after = await snap(app);
    assert.throws(() => assertPlateau(base, after, 'with a leak injected'), /DOM nodes|event listeners|JS heap/, `the leak went unnoticed: ${JSON.stringify({ base, after })}`);
  });

  t('a series opened and left 30 times (episodes loaded each time) does not accumulate', { ...OPEN, ...T }, async (app, ctx, nodeTest) => {
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.search('Nile Detectives');
    const leave = () => (profile === 'desktop' ? app.tap('#backSeries') : app.back());
    const cycle = async () => {
      await app.tap(app.card('Nile Detectives'));
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24 && !document.querySelector('#list .sk'), null, { timeout: 20000 });
      await sleep(350); // the app ignores a Back within 250 ms of the previous one
      await leave();
      await app.page.waitForFunction(() => { const n = document.querySelector('#seriesNav'); return !n || n.hidden; }, null, { timeout: 10000 });
      await sleep(profile === 'tv' ? 320 : 100);
    };
    for (let i = 0; i < 5; i++) await cycle();
    const base = await snap(app);
    for (let i = 0; i < 30; i++) await cycle();
    const after = await snap(app);
    nodeTest.diagnostic(`heap ${(base.heap / MB).toFixed(2)} -> ${(after.heap / MB).toFixed(2)} MB, nodes ${base.nodes} -> ${after.nodes}, listeners ${base.listeners} -> ${after.listeners}`);
    assertPlateau(base, after, 'after 30 series open/leave cycles');
  });

  t('switching sections, categories and searches 200 times does not accumulate', { ...OPEN, ...T }, async (app, ctx, nodeTest) => {
    const sections = ['live', 'series', 'vod', 'history'];
    const spin = async (n) => {
      for (let i = 0; i < n; i++) {
        await app.page.evaluate((s) => document.querySelector(`#sections .sec[data-sec="${s}"]`).click(), sections[i % sections.length]);
        if (i % 3 === 0) await app.page.evaluate(() => { const g = document.querySelectorAll('#groups .g'); if (g.length) g[Math.floor(Math.random() * g.length)].click(); });
        if (i % 7 === 0) { await app.search(i % 2 ? 'Harbor' : '', { wait: false }); await sleep(30); }
        await sleep(15);
      }
    };
    // What is on screen decides the node count, so both snapshots look at the same simple view: History (empty), no search.
    // A render that finishes late for another section would show up here as cards in the empty History view.
    const strays = [];
    const normalize = async (label) => {
      await app.clearSearch().catch(() => {});
      await app.section('history');
      await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'history');
      await sleep(1500);
      const state = await app.page.evaluate(() => ({ cards: document.querySelectorAll('#list .ch').length, empty: Boolean(document.querySelector('#list .empty')), html: document.querySelector('#list').innerHTML.slice(0, 160) }));
      if (state.cards || !state.empty) strays.push(`${label}: ${state.cards} cards in the empty History view (${state.html})`);
    };
    await spin(40);
    await normalize('after the warm-up');
    const base = await snap(app);
    await spin(200);
    await normalize('after 200 steps');
    const after = await snap(app);
    nodeTest.diagnostic(`heap ${(base.heap / MB).toFixed(2)} -> ${(after.heap / MB).toFixed(2)} MB, nodes ${base.nodes} -> ${after.nodes}, listeners ${base.listeners} -> ${after.listeners}, documents ${base.docs} -> ${after.docs}`);
    assert.deepEqual(strays, [], 'a late render wrote into the wrong view');
    assertPlateau(base, after, 'after 200 navigation steps');
  });
});
