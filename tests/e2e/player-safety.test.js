'use strict';
/* The safety net: uncaught errors become a log entry plus a small toast (never a blank screen), a broken startup shows a
 * recovery card, a corrupt cache entry cannot block boot, and going offline is visible and recovers by itself. */
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

const toasts = (app) => app.page.evaluate(() => [...document.querySelectorAll('.sl-toast')].map((t) => ({ text: t.textContent, error: t.classList.contains('error') })));

describe('safety net', () => {
  let stack;
  let browser;
  let app;

  before(async () => {
    stack = await h.startStack({ size: 'small' });
    browser = await h.launchBrowser();
    app = await h.openApp({ profile: 'desktop', stack, browser });
  });
  after(async () => {
    if (app) await app.close();
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });
  beforeEach(async () => {
    await app.evaluate(() => document.querySelectorAll('.sl-toast').forEach((t) => t.remove()));
    app.takeErrors();
  });

  test('an uncaught error is logged and shown as a toast, and the app keeps working', async () => {
    await app.evaluate(() => { setTimeout(() => { throw new TypeError('synthetic failure in some feature'); }, 0); });
    await app.waitFor(() => document.querySelector('.sl-toast.error'), null, { timeout: 5000 });
    const [toast] = await toasts(app);
    assert.match(toast.text, /Something went wrong/);
    assert.doesNotMatch(toast.text, /synthetic failure/, 'internals are for the log, not for the viewer');
    const logged = await app.evaluate(() => uiLogs.filter((l) => /synthetic failure/.test(l.message)).map((l) => `${l.level}|${l.message}`));
    assert.equal(logged.length, 1);
    assert.match(logged[0], /^ERROR\|error: TypeError: synthetic failure/);
    assert.ok((await app.cardCount()) > 0, 'the list is still on screen');
    assert.equal(await app.evaluate(() => Boolean(document.querySelector('.sl-fatal'))), false);
    await app.evaluate(() => { play(catalog.vod[0]); });
    await app.waitPlaying({ minTime: 0.3 });
    await app.evaluate(() => closePlayer());
  });

  test('unhandled promise rejections are logged; an AbortError is not an error', async () => {
    await app.evaluate(() => { Promise.reject(new Error('async trouble')); Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })); });
    await app.waitFor(() => uiLogs.some((l) => /async trouble/.test(l.message)), null, { timeout: 5000 });
    assert.equal(await app.evaluate(() => uiLogs.some((l) => /cancelled/.test(l.message))), false);
  });

  test('a failing feature cannot flood the log or bury the screen in toasts', async () => {
    await app.evaluate(async () => {
      for (let i = 0; i < 120; i++) { setTimeout(() => { throw new Error('repeating failure'); }, 0); await new Promise((r) => setTimeout(r, 2)); }
    });
    await app.sleep(500);
    const repeated = await app.evaluate(() => uiLogs.filter((l) => /repeating failure/.test(l.message)).length);
    assert.ok(repeated <= 6, `${repeated} log entries for one repeating error`);
    assert.ok((await toasts(app)).length <= 3);
  });

  test('a throwing subtitle step does not stop the other playback updates', async () => {
    await app.evaluate(() => { play(catalog.vod[1]); });
    await app.waitPlaying({ minTime: 0.5 });
    // malformed cue data: a list that throws when it is read (the subtitle code itself no longer chokes on null entries)
    await app.evaluate(() => { subState.enabled = true; subState.cues = new Proxy([{ start: 0, end: 99, text: 'x' }], { get(list, key) { if (key === 'length') throw new TypeError('malformed cue list'); return list[key]; } }); ensureSubTicker(); });
    await app.waitFor(() => cur && Number(document.getElementById('v').currentTime) > 3.2, null, { timeout: 15000 });
    await app.sleep(300);
    const progress = await app.evaluate(() => watchProg[cur.id]);
    assert.ok(progress && progress.pos >= 3, `progress is still recorded while the subtitle overlay throws (${JSON.stringify(progress)})`);
    assert.ok(await app.evaluate(() => uiLogs.some((l) => /subtitle|TypeError/i.test(l.message))), 'the failure is logged');
    await app.evaluate(() => { clearSubtitles(true); closePlayer(); });
  });

  test('offline shows a banner, back online hides it and announces it', async () => {
    await app.evaluate(() => { window.__net = []; Events.on('net:offline', () => window.__net.push('offline')); Events.on('net:online', () => window.__net.push('online')); });
    await app.setOffline(true);
    await app.waitFor(() => { const b = document.querySelector('.sl-offline'); return b && !b.hidden; }, null, { timeout: 5000 });
    assert.match(await app.evaluate(() => document.querySelector('.sl-offline').textContent), /offline/i);
    await app.setOffline(false);
    await app.waitFor(() => document.querySelector('.sl-offline').hidden, null, { timeout: 5000 });
    assert.deepEqual(await app.evaluate(() => window.__net), ['offline', 'online']);
    assert.ok((await toasts(app)).some((t) => /Back online/.test(t.text)));
  });

  test('a stream that failed while offline is retried automatically when the connection returns', async () => {
    await app.setOffline(true);
    await app.evaluate(() => { SUPERVISOR.startMs = 60000; play(catalog.vod[2]); });
    await app.waitFor(() => document.getElementById('msg').dataset.state === 'error', null, { timeout: 30000 });
    assert.match(await app.evaluate(() => document.getElementById('msg').textContent), /offline/i);
    await app.setOffline(false);
    await app.waitPlaying({ minTime: 0.3, timeout: 30000 });
    assert.equal(await app.evaluate(() => document.getElementById('msg').dataset.state !== 'error'), true);
    await app.evaluate(() => closePlayer());
  });
});

describe('boot recovery', () => {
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

  test('a corrupt fast-boot snapshot is ignored and the app still starts', async () => {
    const app = await h.openApp({ profile: 'desktop', stack, browser, storage: { fastBootV1: { vod: { length: 3 }, xtSession: null } } });
    try {
      assert.ok((await app.cardCount()) > 0, 'the catalog loaded from the server instead');
      const after = await app.evaluate(() => {
        let snapshot = 'missing';
        try {
          const parsed = JSON.parse(localStorage.getItem('fastBootV1'));
          snapshot = parsed === null ? 'removed' : (Array.isArray(parsed.vod) ? 'valid' : 'still corrupt');
        } catch { snapshot = 'unparseable'; }
        return {
          snapshot,
          movies: catalog.vod.length,
          fatal: Boolean(document.querySelector('.sl-fatal')),
          loaderHidden: document.getElementById('appLoadingScreen').hidden
        };
      });
      assert.ok(['removed', 'valid'].includes(after.snapshot), `the damaged snapshot was ${after.snapshot}`);
      assert.equal(after.movies, stack.counts.vod, 'the catalog is the provider\'s, not the damaged snapshot\'s');
      assert.equal(after.fatal, false, 'no recovery card for a recoverable cache problem');
      assert.equal(after.loaderHidden, true, 'no endless loading screen');
      app.assertNoErrors();
    } finally {
      await app.close();
    }
  });

  test('a startup crash shows a recovery card (Reload / Clear cached catalog / Reset settings) instead of a dead screen', async () => {
    const app = await h.openApp({ profile: 'desktop', stack, browser });
    try {
      await app.page.route('**/js/app.js', (route) => route.fulfill({ contentType: 'application/javascript', body: 'throw new Error("boot failure");' }));
      await app.page.reload({ waitUntil: 'domcontentloaded' });
      await app.waitFor(() => document.querySelector('.sl-fatal'), null, { timeout: 10000 });
      const card = await app.evaluate(() => ({
        buttons: [...document.querySelectorAll('.sl-fatal button')].map((b) => b.textContent),
        loaderHidden: document.getElementById('appLoadingScreen').hidden,
        focused: document.activeElement.textContent
      }));
      assert.deepEqual(card.buttons, ['Reload', 'Clear cached catalog', 'Reset settings']);
      assert.equal(card.loaderHidden, true);
      assert.equal(card.focused, 'Reload');
      await app.press('Right');
      assert.equal(await app.evaluate(() => document.activeElement.textContent), 'Clear cached catalog', 'arrow keys move between the buttons (remote friendly)');
      await app.page.unroute('**/js/app.js');
      await app.page.evaluate(() => document.querySelector('.sl-fatal button').click());
      await app.waitReady();
      assert.ok((await app.cardCount()) > 0, 'Reload brings the app back');
    } finally {
      await app.close();
    }
  });

  test('"Clear cached catalog" removes only the catalog snapshots, not logins or history', async () => {
    const app = await h.openApp({ profile: 'desktop', stack, browser, storage: { watchHistory: [{ id: 'vod:1', name: 'Keep me', kind: 'vod' }] } });
    try {
      await app.page.evaluate(() => SafetyNet.clearCachesAndReload());
      await app.page.waitForLoadState('domcontentloaded');
      await app.waitReady();
      const kept = await app.evaluate(() => ({ xt: Boolean(localStorage.getItem('xtMeta')), history: JSON.parse(localStorage.getItem('watchHistory') || '[]').some((x) => x.name === 'Keep me') }));
      assert.deepEqual(kept, { xt: true, history: true });
    } finally {
      await app.close();
    }
  });
});
