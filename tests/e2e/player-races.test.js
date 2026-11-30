'use strict';
/* Playback races and failure handling against the mock provider: zapping, closing mid-load, retry, engine fallback,
 * library loading, and "every failure ends in the error card, never an endless spinner". */
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

const STATE = () => {
  const v = document.getElementById('v');
  return {
    cur: cur ? cur.id : null,
    title: document.getElementById('title').textContent,
    playing: !v.paused && v.currentTime > 0 && v.readyState >= 2,
    // currentSrc keeps its last value after removeAttribute('src') + load(); an emptied element has no src attribute and NETWORK_EMPTY.
    released: !v.hasAttribute('src') && v.networkState === 0 && v.readyState === 0,
    hls: Boolean(hls),
    mp: Boolean(mp),
    msg: document.getElementById('msg').dataset.state,
    msgText: document.getElementById('msg').textContent,
    idle: document.body.classList.contains('no-media')
  };
};

for (const profile of h.profiles(['desktop', 'tv'])) {
  describe(`[${profile}] play races`, () => {
    let stack;
    let browser;
    let app;
    const state = () => app.evaluate(STATE);

    before(async () => {
      stack = await h.startStack({ size: 'small' });
      browser = await h.launchBrowser();
      app = await h.openApp({ profile, stack, browser });
    });
    after(async () => {
      if (app) await app.close();
      if (browser) await browser.close().catch(() => {});
      if (stack) await stack.stop();
    });
    beforeEach(async () => {
      stack.resetFaults();
      await stack.resetStats();
      await app.evaluate(() => {
        SUPERVISOR.startMs = 45000;
        if (cur) closePlayer();
        window.__playing = [];
        if (!window.__playingHooked) {
          window.__playingHooked = true;
          document.getElementById('v').addEventListener('playing', () => window.__playing.push(cur ? cur.id : null));
        }
      });
      await app.waitFor(() => document.body.classList.contains('no-media'));
    });

    test('zapping A→B→C in one tick ends with exactly C playing', async () => {
      const ids = await app.evaluate(() => { const [a, b, c] = catalog.live; play(a); play(b); play(c); return [a.id, b.id, c.id]; });
      await app.waitPlaying({ minTime: 0.3 });
      await app.sleep(600);
      const s = await state();
      assert.equal(s.cur, ids[2]);
      assert.ok(s.playing, 'C is playing');
      assert.deepEqual([...new Set(await app.evaluate(() => window.__playing))], [ids[2]], 'only C ever started playing');
      assert.ok(stack.stats().activeStreams <= 1, `server sees ${stack.stats().activeStreams} open streams`);
      app.assertNoErrors({ allow: [/TransmuxingController|Unsupported media|MEDIA_ERR|Hls|mpegts/i] });
    });

    test('staggered zapping across channels and movies settles on the last one', async () => {
      const last = await app.evaluate(async () => {
        const pool = [...catalog.live.slice(0, 6), ...catalog.vod.slice(0, 4)];
        let item;
        for (let i = 0; i < 14; i++) {
          item = pool[(i * 7) % pool.length];
          play(item);
          await new Promise((r) => setTimeout(r, i % 3 === 0 ? 0 : 25 + (i % 5) * 20));
        }
        return item.id;
      });
      await app.waitPlaying({ minTime: 0.3, timeout: 30000 });
      await app.sleep(500);
      const s = await state();
      assert.equal(s.cur, last);
      assert.ok(s.playing);
      assert.ok(stack.stats().activeStreams <= 1, `open streams: ${stack.stats().activeStreams}`);
      app.assertNoErrors({ allow: [/TransmuxingController|Unsupported media|MEDIA_ERR|Hls|mpegts/i] });
    });

    test('closing while the stream is still loading leaves nothing behind', async () => {
      await app.evaluate(() => { play(catalog.live[0]); closePlayer(); });
      await app.sleep(1500);
      const s = await state();
      assert.equal(s.cur, null);
      assert.equal(s.idle, true);
      assert.equal(s.hls || s.mp, false, 'no engine attached');
      assert.equal(s.released, true, 'video element is emptied');
      assert.equal(s.msg, 'idle');
      assert.deepEqual(await app.evaluate(() => window.__playing), [], 'nothing started playing');
      assert.equal(await app.evaluate(() => [startTimer, stallTimer]).then((t) => t.join()), '0,0', 'supervisor timers cleared');
    });

    test('a library that arrives after the viewer moved on is never attached', async () => {
      // hls.js is already loaded by earlier tests in this page, so reload into a fresh document with a slow library.
      const page = app.page;
      await page.route('**/hls.min.js', async (route) => { await new Promise((r) => setTimeout(r, 900)); route.continue(); });
      await app.reload();
      assert.equal(await app.evaluate(() => typeof window.Hls), 'undefined', 'hls.js is not loaded at boot');
      await stack.resetStats();
      const ids = await app.evaluate(() => { const [a, b, c] = catalog.live; play(a); return [a.id, b.id, c.id]; });
      await app.sleep(150);
      await app.evaluate((id) => { play(catalog.live.find((x) => x.id === id)); }, ids[1]);
      await app.sleep(150);
      await app.evaluate((id) => { play(catalog.live.find((x) => x.id === id)); }, ids[2]);
      await app.waitPlaying({ minTime: 0.3, timeout: 30000 });
      await app.sleep(400);
      const live = stack.stats().log.filter((e) => e.p.startsWith('/live/'));
      const touched = new Set(live.map((e) => e.p.split('/').pop().split('.')[0]));
      const sId = (id) => id.split(':')[1];
      assert.ok(!touched.has(sId(ids[0])) && !touched.has(sId(ids[1])), `abandoned channels were requested: ${[...touched]}`);
      assert.ok(touched.has(sId(ids[2])));
      await page.unroute('**/hls.min.js');
      await app.evaluate(() => closePlayer());
      // closing while the (slow) library is still on its way
      await app.reload();
      await page.route('**/hls.min.js', async (route) => { await new Promise((r) => setTimeout(r, 700)); route.continue(); });
      await stack.resetStats();
      await app.evaluate(() => { play(catalog.live[0]); });
      await app.sleep(200);
      await app.evaluate(() => closePlayer());
      await app.sleep(1500);
      assert.equal((await state()).hls, false);
      assert.equal(stack.stats().log.filter((e) => e.p.startsWith('/live/')).length, 0, 'the stream must not be requested after close');
      await page.unroute('**/hls.min.js');
    });

    test('a movie that fails on every engine ends in the error card, and Retry plays it once the server recovers', async () => {
      stack.setFaults([{ target: 'movie', kind: 'status', status: 503, times: 30 }]);
      const id = await app.evaluate(() => { play(catalog.vod[0]); return catalog.vod[0].id; });
      await app.waitFor(() => document.getElementById('msg').dataset.state === 'error', null, { timeout: 30000 });
      const failed = await state();
      assert.equal(failed.msg, 'error');
      assert.match(failed.msgText, /server had a problem|503/i);
      assert.equal(failed.released, true, 'the dead stream is released');
      assert.equal(failed.hls || failed.mp, false);
      stack.resetFaults();
      await app.evaluate(() => Events.emit('player:retry'));
      await app.waitPlaying({ minTime: 0.3 });
      const ok = await state();
      assert.equal(ok.cur, id);
      assert.notEqual(ok.msg, 'error');
    });

    test('a silent server ends in the error card after the start timeout', async () => {
      await app.evaluate(() => { SUPERVISOR.startMs = 2500; });
      stack.setFaults([{ target: 'stream', kind: 'hang' }]);
      await app.evaluate(() => { play(catalog.vod[1]); });
      await app.waitFor(() => document.getElementById('msg').dataset.state === 'error', null, { timeout: 15000 });
      const s = await state();
      assert.match(s.msgText, /stopped responding|Could not play/i);
      assert.equal(s.released, true);
    });

    test('a live channel falls through hls.js and mpegts.js to native playback without double-attaching engines', async () => {
      await app.evaluate(() => { play(catalog.live[3]); });
      await app.waitPlaying({ minTime: 0.5, timeout: 30000 });
      const s = await state();
      assert.equal(s.hls, false, 'hls.js is released once native took over');
      assert.equal(s.mp, false, 'mpegts.js is released once native took over');
      assert.equal(await app.evaluate(() => document.querySelectorAll('video').length), 1);
      assert.equal(await app.evaluate(() => typeof window.Hls), 'function', 'hls.js was loaded on demand');
    });
  });
}

describe('library loading', () => {
  let stack;
  let browser;
  before(async () => {
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser();
  });
  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });

  test('hls.js and mpegts.js are not fetched at boot or for a plain movie, and load once when first needed', async () => {
    const app = await h.openApp({ profile: 'desktop', stack, browser });
    try {
      const libRequests = () => app.page.evaluate(() => performance.getEntriesByType('resource').filter((r) => /hls\.min\.js|mpegts\.js/.test(r.name)).map((r) => r.name.split('/').pop()));
      assert.deepEqual(await libRequests(), [], 'no library at boot');
      assert.deepEqual(await app.evaluate(() => [typeof window.Hls, typeof window.mpegts]), ['undefined', 'undefined']);
      await app.evaluate(() => { play(catalog.vod[0]); });
      await app.waitPlaying({ minTime: 0.5 });
      assert.deepEqual(await libRequests(), [], 'a movie that plays natively needs no library');
      await app.evaluate(() => closePlayer());
      for (let i = 0; i < 3; i++) {
        await app.evaluate((n) => { play(catalog.live[n]); }, i);
        await app.waitPlaying({ minTime: 0.2, timeout: 30000 });
        await app.evaluate(() => closePlayer());
      }
      const loaded = await libRequests();
      assert.equal(loaded.filter((n) => n === 'hls.min.js').length, 1, `hls.js requested once: ${loaded}`);
    } finally {
      await app.close();
    }
  });

  test('when a library cannot load, that engine is skipped and the next one plays', async () => {
    const live = await h.openApp({ profile: 'desktop', stack, browser });
    try {
      await live.page.route('**/hls.min.js', (route) => route.abort());
      await live.page.route('**/mpegts.js', (route) => route.abort());
      await live.reload();
      await live.evaluate(() => { play(catalog.live[0]); });
      await live.waitPlaying({ minTime: 0.5, timeout: 30000 });
      assert.deepEqual(await live.evaluate(() => [typeof window.Hls, typeof window.mpegts]), ['undefined', 'undefined']);
      const logs = await live.evaluate(() => uiLogs.map((l) => `${l.message} ${l.details}`).join('\n'));
      assert.match(logs, /HLS library failed to load/);
      await live.page.unroute('**/hls.min.js');
      await live.page.unroute('**/mpegts.js');
      // the failure is not cached: the next channel loads the library and uses it
      await live.evaluate(() => closePlayer());
      await live.evaluate(() => { play(catalog.live[1]); });
      await live.waitPlaying({ minTime: 0.5, timeout: 30000 });
      assert.equal(await live.evaluate(() => typeof window.Hls), 'function');
    } finally {
      await live.close();
    }
  });
});
