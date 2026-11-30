'use strict';
/* Boilerplate for per-profile e2e files: one provider + one browser per file, a fresh logged-in app (new browser
 * context, empty storage) for every test, failure screenshots, and a final check that the page raised no uncaught error.
 *
 *   suite('browse', { profiles: ['mobile', 'tv', 'desktop'] }, ({ t, profile }) => {
 *     t('shows the catalog', async (app, ctx) => { ... });
 *     t('first run', { open: { login: 'none', ready: 'none' } }, async (app) => { ... });
 *     t('not done yet', { test: { todo: 'reason' }, allowErrors: true }, async (app) => { ... });
 *   });
 * Test names get "[profile] " in front so the runner's failure list says where it broke. */

const { test, describe, before, after } = require('node:test');
const h = require('./harness');

function suite(name, { profiles = ['mobile', 'tv', 'desktop'], size, mock } = {}, define) {
  describe(name, () => {
    let stack;
    let browser;
    before(async () => {
      stack = await h.startStack({ size, mock });
      browser = await h.launchBrowser();
    });
    after(async () => {
      if (browser) await browser.close().catch(() => {});
      if (stack) await stack.stop();
    });

    for (const profile of h.profiles(profiles)) {
      const ctx = {
        profile,
        get stack() { return stack; },
        get browser() { return browser; },
        /** t(title, [{ open, faults, test, allowErrors, allow, profiles }], async (app, ctx, nodeTestContext) => {})
         *  faults: mock fault rules, or a (sync or async) function of the stack returning them, applied before the app opens. */
        t(title, optsOrFn, maybeFn) {
          const opts = typeof optsOrFn === 'function' ? {} : optsOrFn || {};
          const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
          if (opts.profiles && !opts.profiles.includes(profile)) return; // this test is for other profiles
          test(`[${profile}] ${title}`, opts.test || {}, async (nodeTest) => {
            await stack.resetMock();
            if (opts.faults) stack.setFaults(typeof opts.faults === 'function' ? await opts.faults(stack) : opts.faults);
            const app = await h.openApp({ profile, stack, browser, ...(opts.open || {}) });
            try {
              await fn(app, ctx, nodeTest);
              if (!opts.allowErrors) app.assertNoErrors({ allow: opts.allow || [] });
            } catch (err) {
              await app.screenshot(`FAIL-${title}`).catch(() => {});
              throw err;
            } finally {
              await app.close();
            }
          });
        }
      };
      describe(`[${profile}]`, () => define(ctx));
    }
  });
}

module.exports = { suite };
