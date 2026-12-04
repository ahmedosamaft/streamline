'use strict';
/* Every kind of broken stream (dead, silent, truncated, corrupt, throttled, mislabelled...) must end in either working
 * playback or the error card within a bounded time, never an endless spinner, and must leave the player clean. */
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

const FAULTS = [
  { name: 'silent server', rule: { kind: 'hang' } },
  { name: 'connection reset', rule: { kind: 'reset' } },
  { name: 'HTTP 500', rule: { kind: 'status', status: 500 } },
  { name: 'HTTP 403', rule: { kind: 'status', status: 403 } },
  { name: 'HTTP 404', rule: { kind: 'status', status: 404 } },
  { name: 'HTTP 429', rule: { kind: 'status', status: 429 } },
  { name: 'truncated stream', rule: { kind: 'truncate', fraction: 0.2 } },
  { name: 'corrupt stream', rule: { kind: 'malformed' } },
  { name: 'empty answer', rule: { kind: 'empty' } },
  { name: 'wrong content type', rule: { kind: 'wrongType', contentType: 'text/html' } },
  { name: 'HTML error page', rule: { kind: 'body', body: '<html><body>Access blocked</body></html>' } },
  { name: 'very slow server', rule: { kind: 'drip', bytesPerSec: 400 } }
];
const BOUND_MS = 20000;

describe('broken streams never leave a spinner', () => {
  let stack;
  let browser;
  let app;

  before(async () => {
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser();
    app = await h.openApp({ profile: 'tv', stack, browser });
  });
  after(async () => {
    if (app) await app.close();
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });
  beforeEach(async () => {
    stack.resetFaults();
    await app.evaluate(() => {
      SUPERVISOR.startMs = 6000;
      SUPERVISOR.stallMs = 3000;
      if (cur) closePlayer();
    });
    await app.waitFor(() => document.body.classList.contains('no-media'));
  });

  for (const kind of ['vod', 'live']) {
    for (const { name, rule } of FAULTS) {
      test(`${kind === 'vod' ? 'movie' : 'channel'}: ${name}`, async () => {
        stack.setFaults([{ target: 'stream', ...rule }]);
        await app.evaluate((k) => { play(catalog[k][1]); }, kind);
        const started = Date.now();
        await app.waitFor(() => {
          const v = document.getElementById('v');
          const state = document.getElementById('msg').dataset.state;
          return state === 'error' || (state === 'ready' && !v.paused && v.currentTime > 0.2);
        }, null, { timeout: BOUND_MS });
        const outcome = await app.evaluate(() => ({
          state: document.getElementById('msg').dataset.state,
          text: document.getElementById('msg').textContent,
          loading: isStreamLoading
        }));
        if (outcome.state === 'error') {
          assert.ok(outcome.text.length > 10, 'the error card explains something');
          const clean = await app.evaluate(() => {
            const v = document.getElementById('v');
            return { released: !v.hasAttribute('src') && v.networkState === 0, engines: Boolean(hls) || Boolean(mp), timers: startTimer + stallTimer, loading: isStreamLoading };
          });
          assert.deepEqual(clean, { released: true, engines: false, timers: 0, loading: false }, `error card must release everything (${name})`);
        }
        assert.ok(Date.now() - started < BOUND_MS, 'bounded');
        stack.resetFaults();
        await app.evaluate(() => closePlayer());
      });
    }
  }
});

/* The same broken streams with the app's reconnect policy on (the harness turns it off): every one is asked for again, and the outcome is
 * still bounded and clean: working playback, or the error card once the attempts are used up (a stream that is gone, 404, is not asked for again). */
describe('broken streams are asked for again, then end in the card', () => {
  const KINDS = ['silent server', 'connection reset', 'HTTP 500', 'HTTP 403', 'HTTP 404', 'truncated stream'];
  const BOUND = 6 * 6000 + 5 * 300 + 10000; // six attempts that each wait for the start timeout, five delays, some slack
  let stack;
  let browser;
  let app;

  before(async () => {
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser();
    app = await h.openApp({ profile: 'tv', stack, browser });
  });
  after(async () => {
    if (app) await app.close();
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });
  beforeEach(async () => {
    stack.resetFaults();
    await app.evaluate(() => {
      SUPERVISOR.startMs = 6000;
      SUPERVISOR.stallMs = 3000;
      Object.assign(RECONNECT, { attempts: 5, delayMs: 300, healthyMs: 10000 });
      if (cur) closePlayer();
    });
    await app.waitFor(() => document.body.classList.contains('no-media'));
  });

  for (const { name, rule } of FAULTS.filter((f) => KINDS.includes(f.name))) {
    test(`movie: ${name}`, { timeout: BOUND + 30000 }, async () => {
      stack.setFaults([{ target: 'stream', ...rule }]);
      await app.evaluate(() => { play(catalog.vod[1]); });
      const started = Date.now();
      await app.waitFor(() => {
        const v = document.getElementById('v');
        const state = document.getElementById('msg').dataset.state;
        return state === 'error' || (state === 'ready' && !v.paused && v.currentTime > 0.2);
      }, null, { timeout: BOUND });
      const outcome = await app.evaluate(() => ({ state: document.getElementById('msg').dataset.state, text: document.getElementById('msg').textContent, reconnects }));
      assert.ok(outcome.reconnects <= 5, `at most five attempts (${outcome.reconnects})`);
      if (outcome.state === 'error') {
        assert.ok(outcome.text.length > 10, 'the error card explains something');
        if (name === 'HTTP 404') assert.doesNotMatch(outcome.text, /^Tried/, 'a stream that is gone is not asked for again');
        else assert.match(outcome.text, /^Tried 5 times to reconnect\./, `the card says it tried (${name})`);
        const clean = await app.evaluate(() => {
          const v = document.getElementById('v');
          return { released: !v.hasAttribute('src') && v.networkState === 0, engines: Boolean(hls) || Boolean(mp), timers: startTimer + stallTimer + reconnectTimer + healthyTimer, loading: isStreamLoading };
        });
        assert.deepEqual(clean, { released: true, engines: false, timers: 0, loading: false }, `the card must leave nothing running (${name})`);
      }
      assert.ok(Date.now() - started < BOUND, 'bounded');
      stack.resetFaults();
      await app.evaluate(() => closePlayer());
      assert.deepEqual(await app.evaluate(() => [reconnectTimer, healthyTimer, reconnects]), [0, 0, 0], 'closing leaves no attempt behind');
    });
  }
});
