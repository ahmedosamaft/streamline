'use strict';
/* Teardown: opening and closing the player 60 times must not accumulate heap, DOM nodes, listeners, blob URLs or timers,
 * for a movie (native element) and for a live channel (hls.js -> mpegts.js -> native fallback chain). */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

const CYCLES = 60;

describe('teardown after repeated open/close', () => {
  let stack;
  let browser;
  let app;

  before(async () => {
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser();
    app = await h.openApp({ profile: 'desktop', stack, browser });
    // Count MediaSource object URLs (hls.js and mpegts.js attach through them) that were created but never revoked.
    await app.evaluate(() => {
      window.__blobs = { made: 0, revoked: 0, live: new Set() };
      const make = URL.createObjectURL.bind(URL);
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (obj) => {
        const url = make(obj);
        if (typeof MediaSource !== 'undefined' && obj instanceof MediaSource) { window.__blobs.made++; window.__blobs.live.add(url); }
        return url;
      };
      URL.revokeObjectURL = (url) => {
        if (window.__blobs.live.delete(url)) window.__blobs.revoked++;
        return revoke(url);
      };
    });
  });
  after(async () => {
    if (app) await app.close();
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });

  const cycle = async (kind, i) => {
    await app.evaluate(({ k, n }) => { const list = catalog[k]; play(list[n % list.length]); }, { k: kind, n: i });
    await app.waitPlaying({ minTime: 0.1, timeout: 25000 });
    await app.evaluate(() => closePlayer());
    await app.waitFor(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
  };

  for (const kind of ['vod', 'live']) {
    test(`${CYCLES} ${kind === 'vod' ? 'movie' : 'live channel'} open/close cycles plateau`, async () => {
      for (let i = 0; i < 4; i++) await cycle(kind, i); // warm-up: lazy libraries, caches, JIT
      const sample = async () => {
        const m = await app.metrics({ gc: true });
        return { heapMB: m.heapUsed / 1048576, nodes: m.nodes, listeners: m.listeners };
      };
      const samples = [await sample()];
      for (let n = 1; n <= CYCLES; n++) {
        await cycle(kind, n + 4);
        if (n % 20 === 0) samples.push(await sample());
      }
      const first = samples[0];
      const last = samples[samples.length - 1];
      const slope = last.heapMB - samples[samples.length - 2].heapMB;
      assert.ok(last.heapMB - first.heapMB < 1.5, `heap grew ${(last.heapMB - first.heapMB).toFixed(2)} MB over ${CYCLES} cycles: ${samples.map((s) => s.heapMB.toFixed(2))}`);
      assert.ok(slope < 0.4, `heap still climbing at the end (+${slope.toFixed(2)} MB over the last 20 cycles)`);
      assert.ok(last.nodes - first.nodes <= 30, `DOM nodes grew by ${last.nodes - first.nodes}`);
      assert.ok(last.listeners - first.listeners <= 5, `event listeners grew by ${last.listeners - first.listeners}`);

      const idle = await app.evaluate(() => {
        const v = document.getElementById('v');
        return {
          engines: [Boolean(hls), Boolean(mp)],
          released: !v.hasAttribute('src') && v.networkState === 0 && v.readyState === 0,
          timers: [startTimer, stallTimer, watchSaveTimer],
          liveBlobs: window.__blobs.live.size,
          made: window.__blobs.made,
          revoked: window.__blobs.revoked,
          cur: cur ? cur.id : null,
          subTicker: Boolean(subTickTimer)
        };
      });
      assert.deepEqual(idle.engines, [false, false], 'no engine instance survives close');
      assert.equal(idle.released, true, 'video element emptied');
      assert.deepEqual(idle.timers, [0, 0, 0], 'supervisor and progress timers are cleared');
      assert.equal(idle.liveBlobs, 0, `MediaSource blob URLs not revoked (${idle.made} made, ${idle.revoked} revoked)`);
      assert.equal(idle.cur, null);
      assert.equal(idle.subTicker, false);
      app.assertNoErrors({ allow: [/TransmuxingController|Unsupported media|MEDIA_ERR|Hls|mpegts/i] });
    });
  }

  test('switching titles back and forth releases the previous engine each time', async () => {
    const before = await app.metrics({ gc: true });
    for (let i = 0; i < 30; i++) {
      await app.evaluate((n) => { const list = n % 2 ? catalog.live : catalog.vod; play(list[n % 7]); }, i);
      await app.waitPlaying({ minTime: 0.05, timeout: 25000 });
    }
    await app.evaluate(() => closePlayer());
    const after = await app.metrics({ gc: true });
    assert.ok(after.heapUsed - before.heapUsed < 1.5 * 1048576, `heap grew ${((after.heapUsed - before.heapUsed) / 1048576).toFixed(2)} MB`);
    assert.ok(after.nodes - before.nodes <= 30);
    assert.equal(await app.evaluate(() => window.__blobs.live.size), 0);
  });
});
