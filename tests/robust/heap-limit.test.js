'use strict';
/* Memory-starved devices: the same huge catalog booted in browsers whose JS heap is capped (--max-old-space-size).
 * A TV has far less memory than this machine. The page must survive the cap that a real TV gives it (the app's job is
 * to stay inside it); smaller caps are measured and reported (see the NOTES in the run output) so the cliff is known.
 * SL_HEAP_LIMITS=512,256,192,128 overrides the list; limits at or above SL_HEAP_MUST_PASS (default 256) must pass. */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');
const R = require('../helpers/robust');

const LIMITS = (process.env.SL_HEAP_LIMITS || '512,256,192,128').split(',').map(Number).filter(Boolean);
const MUST_PASS = Number(process.env.SL_HEAP_MUST_PASS) || 256;
const PROFILES = h.profiles(['tv', 'mobile']);

describe('huge catalog under a capped JS heap', () => {
  let stack;
  before(async () => { stack = await h.startStack({ size: 'huge' }); });
  after(async () => { if (stack) await stack.stop(); });

  for (const profile of PROFILES) {
    for (const limit of LIMITS) {
      const mustPass = limit >= MUST_PASS;
      test(`[${profile}] heap capped at ${limit} MB${mustPass ? '' : ' (informational)'}`, { timeout: 400000 }, async (nodeTest) => {
        await stack.resetMock();
        const browser = await h.launchBrowser({ args: [`--js-flags=--max-old-space-size=${limit}`] });
        let app;
        try {
          app = await h.openApp({ profile, stack, browser, ready: 'none', lag: true, isolate: true });
          let view;
          let failure = '';
          try {
            view = await R.finished(app, { timeout: 240000 });
          } catch (err) {
            failure = err.message.slice(0, 200);
          }
          const crashed = app.takeErrors().filter((e) => e.type === 'crash');
          const heap = await app.metrics().then((m) => Math.round(m.heapUsed / 1048576)).catch(() => -1);
          nodeTest.diagnostic(`${profile} @ ${limit} MB heap cap: ${crashed.length ? 'the page CRASHED (out of memory)' : failure ? `did not finish (${failure})` : `ok, ${view.cards} cards, ${heap} MB in use`}`);
          if (!mustPass) return;
          assert.equal(crashed.length, 0, `the page ran out of memory with a ${limit} MB heap`);
          assert.equal(failure, '', failure);
          await R.assertRecoverable(app, view);
          assert.ok(R.count(view, 'vod') > 20000, `the catalog is incomplete at ${limit} MB: ${JSON.stringify(view.counts)}`);
          await app.search('Harbor', { timeout: 60000 });
          assert.ok(await app.alive());
        } finally {
          if (app) await app.close();
          await browser.close().catch(() => {});
        }
      });
    }
  }
});
