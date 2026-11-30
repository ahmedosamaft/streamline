'use strict';
/* Zapping: channels (and movies) selected faster than they can start. The latest pick must win, the old streams must be
 * released at once (providers allow only a couple of connections per account), there is only ever one <video>, and the
 * player ends in a settled state instead of an endless "loading". */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');
const { sleep } = require('../helpers/util');

const BOOT = { lag: true, isolate: true };
const SETTLE_MS = 3500;

/** Which item the player holds and how much of the media machinery exists. */
const playerState = (app) => app.page.evaluate(() => ({
  id: cur ? cur.id : null,
  name: cur ? cur.name : null,
  videos: document.querySelectorAll('video').length,
  msg: document.querySelector('#msg').dataset.state,
  src: (document.querySelector('#v').currentSrc || document.querySelector('#v').src || ''),
  engines: { hls: Boolean(typeof hls !== 'undefined' && hls), mp: Boolean(typeof mp !== 'undefined' && mp) },
  shown: shownItems.filter((x) => x.url).map((x) => x.id)
}));

/** The provider's view: streams still open, the most that were open at once, and how many were refused for being over the limit. */
const provider = async (stack) => (await (await fetch(`${stack.mockUrl}/__mock/stats`)).json());

suite('zapping', { size: 'small' }, ({ t, profile }) => {
  const slowStreams = (stack) => stack.setConfig({ mediaBytesPerSec: 20000, maxConnections: 2 });

  t('30 channel changes in 5 seconds: the last one wins, one video element, old streams released', {
    open: BOOT,
    allow: R.PLAYER_NOISE,
    test: { timeout: 120000 }
  }, async (app, ctx, nodeTest) => {
    slowStreams(ctx.stack);
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await app.page.evaluate(() => { SUPERVISOR.startMs = 8000; SUPERVISOR.stallMs = 6000; });
    await app.tap(app.page.locator('#list .ch').first());
    await app.page.waitForFunction(() => cur && document.querySelector('#msg').dataset.state !== 'idle', null, { timeout: 10000 });
    const start = await playerState(app);
    const startIndex = start.shown.indexOf(start.id);
    assert.ok(startIndex >= 0 && start.shown.length > 40, `precondition: a channel list of at least 40 (${start.shown.length}) with the current one in it`);

    const steps = 30;
    const stepMs = 165;
    const began = Date.now();
    for (let i = 0; i < steps; i++) {
      // ChannelUp/Down on the remote; the other profiles click the next card, which is the same "select another channel".
      if (profile === 'tv') await app.press('ChDown');
      else await app.page.evaluate((id) => { const el = document.querySelector(`#list .ch[data-item-id="${id}"]`); if (el) el.click(); }, start.shown[Math.min(start.shown.length - 1, startIndex + i + 1)]);
      await sleep(stepMs);
    }
    const burst = Date.now() - began;
    assert.ok(burst < 9000, `the key presses took ${burst} ms, the test is not rapid enough`);

    // The viewer waits for the last channel: it must end up playing or showing the failure card, within the supervisor's limits.
    await app.page.waitForFunction(() => { const s = document.querySelector('#msg').dataset.state; return s === 'ready' || s === 'error'; }, null, { timeout: 30000 });
    await sleep(SETTLE_MS);

    const end = await playerState(app);
    const expected = start.shown[Math.min(start.shown.length - 1, startIndex + steps)];
    assert.equal(end.id, expected, `the player should hold the last channel picked (${expected}), holds ${end.id}`);
    assert.equal(end.videos, 1, `${end.videos} <video> elements`);
    const stats = await provider(ctx.stack);
    nodeTest.diagnostic(`${profile}: ${steps} zaps in ${burst} ms; final state "${end.msg}"; provider saw peak ${stats.maxActiveStreams} open streams, ${stats.denied} refused, ${stats.aborted} aborted, ${stats.activeStreams} still open`);
    assert.equal(stats.denied, 0, `${stats.denied} stream requests were refused as over the connection limit: old streams were not released fast enough (peak ${stats.maxActiveStreams})`);
    assert.ok(stats.activeStreams <= 1, `${stats.activeStreams} streams still open on the provider after settling`);
    assert.ok(stats.maxActiveStreams <= 3, `up to ${stats.maxActiveStreams} streams were open at the same time`);
    await app.closePlayerUi();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
    await sleep(1500);
    assert.equal((await provider(ctx.stack)).activeStreams, 0, 'a stream stayed open after the player closed');
  });

  t('twenty movies started in a row: the last one plays, nothing else keeps downloading', {
    open: BOOT,
    test: { timeout: 120000 }
  }, async (app, ctx) => {
    slowStreams(ctx.stack);
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    await app.page.evaluate(() => { const g = [...document.querySelectorAll('#groups .g')].find((c) => c.dataset.g === 'All'); if (g) g.click(); });
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'All');
    const ids = await app.page.evaluate(() => [...document.querySelectorAll('#list .ch')].slice(0, 20).map((c) => c.dataset.itemId));
    assert.equal(ids.length, 20);
    for (const id of ids) {
      await app.page.evaluate((x) => { const el = document.querySelector(`#list .ch[data-item-id="${x}"]`); if (el) el.click(); }, id);
      await sleep(220);
    }
    await app.waitPlaying({ minTime: 0.5, timeout: 30000 });
    const end = await playerState(app);
    assert.equal(end.id, ids[ids.length - 1], 'the last movie picked should be the one playing');
    assert.equal(end.videos, 1);
    await sleep(1000);
    const stats = await provider(ctx.stack);
    assert.equal(stats.denied, 0, `${stats.denied} movie requests refused as over the limit`);
    assert.ok(stats.activeStreams <= 2, `${stats.activeStreams} downloads still open`);
  });

  t('a channel that fails and one that works, alternating quickly, never mixes the two', {
    open: BOOT,
    allow: R.PLAYER_NOISE,
    test: { timeout: 90000 }
  }, async (app, ctx) => {
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await app.page.evaluate(() => { SUPERVISOR.startMs = 6000; SUPERVISOR.stallMs = 4000; });
    const ids = await app.page.evaluate(() => [...document.querySelectorAll('#list .ch')].slice(0, 4).map((c) => c.dataset.itemId));
    ctx.stack.setFaults([{ target: 'live', kind: 'status', status: 404 }]);
    for (let i = 0; i < 12; i++) {
      await app.page.evaluate((x) => document.querySelector(`#list .ch[data-item-id="${x}"]`).click(), ids[i % ids.length]);
      await sleep(90);
    }
    await app.page.waitForFunction(() => document.querySelector('#msg').dataset.state === 'error', null, { timeout: 40000 });
    const failed = await playerState(app);
    assert.equal(failed.id, ids[(12 - 1) % ids.length]);
    ctx.stack.resetFaults();
    // The viewer retries; the working stream must start cleanly after all the failures.
    await app.page.evaluate((x) => document.querySelector(`#list .ch[data-item-id="${x}"]`).click(), ids[0]);
    await app.page.waitForFunction(() => { const s = document.querySelector('#msg').dataset.state; return s === 'ready' || s === 'error'; }, null, { timeout: 30000 });
    const after = await playerState(app);
    assert.equal(after.id, ids[0]);
    assert.equal(after.videos, 1);
  });
});
