'use strict';
/* Network layer: friendly messages per failure, cancelling or superseding a load discards its answer, offline retry. */
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

describe('playlist loading', () => {
  let stack;
  let browser;
  let app;

  /** Fills the "+ Playlist" login form with the mock account and presses Load; resolves once the button is busy. */
  const startLoad = () => app.evaluate(({ url, user, pass }) => {
    openDialogModal(document.getElementById('dlg'));
    switchDlgTab('xt');
    for (const [id, value] of [['xs', url], ['xu', user], ['xp', pass]]) document.getElementById(id).value = value;
    document.getElementById('load').click();
  }, { url: stack.mockUrl, user: stack.creds.username, pass: stack.creds.password });
  const loadError = async () => {
    await app.waitFor(() => !document.getElementById('load').disabled && document.getElementById('err').textContent !== '', null, { timeout: 30000 });
    return app.evaluate(() => document.getElementById('err').textContent);
  };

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
    stack.resetFaults();
    await stack.resetStats();
    await app.setOffline(false);
    await app.evaluate(() => {
      NET.ttfbMs = 25000; NET.idleMs = 25000;
      if (loadScope) loadScope.abort();
      closeDialogModal(document.getElementById('dlg'));
      document.getElementById('err').textContent = '';
    });
    await app.waitFor(() => !document.getElementById('load').disabled, null, { timeout: 10000 });
  });

  for (const [status, expected] of [[401, /rejected the login/], [403, /refused access/], [429, /limiting requests/], [503, /had a problem \(HTTP 503\)/]]) {
    test(`HTTP ${status} is explained in plain words`, async () => {
      stack.setFaults([{ target: ['auth', 'm3u'], kind: 'status', status }]);
      await startLoad();
      assert.match(await loadError(), expected);
    });
  }

  test('an HTML maintenance page instead of JSON is reported, not parsed', async () => {
    stack.setFaults([{ target: ['auth', 'm3u'], kind: 'body', status: 200, body: '<html><body>Down for maintenance</body></html>' }]);
    await startLoad();
    const text = await loadError();
    assert.match(text, /maintenance/i);
    assert.equal(await app.evaluate(() => /Unexpected token/.test(document.getElementById('err').textContent)), false, 'no raw JSON.parse error');
  });

  test('a server that never answers times out with a readable message', async () => {
    await app.evaluate(() => { NET.ttfbMs = 900; NET.idleMs = 900; });
    stack.setFaults([{ target: 'auth', kind: 'hang' }]);
    const started = Date.now();
    await startLoad();
    assert.match(await loadError(), /took too long/);
    assert.ok(Date.now() - started < 8000);
  });

  test('a body that stops flowing mid-download times out instead of hanging', async () => {
    await app.evaluate(() => { NET.ttfbMs = 5000; NET.idleMs = 900; });
    stack.setFaults([{ target: 'get_vod_streams', kind: 'truncate', fraction: 0.3 }, { target: 'get_vod_streams', kind: 'latency', ms: 0 }]);
    await startLoad();
    await app.waitFor(() => !document.getElementById('load').disabled, null, { timeout: 30000 });
    assert.equal(await app.evaluate(() => document.getElementById('load').textContent), 'Load');
  });

  test('closing the dialog cancels the load in flight and the old answer never replaces the catalog', async () => {
    stack.setFaults([{ target: 'get_vod_streams', kind: 'latency', ms: 2500 }]);
    await app.evaluate(() => { window.__catalogBefore = catalog; });
    await startLoad();
    await app.sleep(500);
    await app.evaluate(() => closeDialogModal(document.getElementById('dlg')));
    await app.waitFor(() => !document.getElementById('load').disabled, null, { timeout: 5000 });
    await app.sleep(3000);
    assert.equal(await app.evaluate(() => catalog === window.__catalogBefore), true, 'the catalog object was not replaced');
    assert.equal(await app.evaluate(() => document.getElementById('err').textContent), '', 'a cancelled load is not an error');
    assert.ok(stack.stats().aborted >= 1, 'the server saw the request being abandoned');
  });

  test('offline, Load says so instead of a cryptic failure', async () => {
    await app.setOffline(true);
    await startLoad();
    assert.match(await loadError(), /offline|reach that server|Could not reach/i);
    await app.setOffline(false);
  });
});

describe('startup refresh', () => {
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

  test('a refresh that fails because the server is unreachable retries by itself when the connection returns', async () => {
    stack.setFaults([{ target: ['api', 'm3u'], kind: 'reset' }]);
    const app = await h.openApp({ profile: 'desktop', stack, browser, ready: 'none' });
    try {
      await app.waitFor(() => uiLogs.some((l) => /Background catalog refresh failed/.test(l.message)), null, { timeout: 30000 });
      assert.equal(await app.evaluate(() => document.getElementById('appLoadingScreen').hidden), true, 'the loading screen is not stuck');
      assert.equal(await app.cardCount(), 0);
      stack.resetFaults();
      await app.setOffline(true);
      await app.setOffline(false);
      await app.waitReady({ timeout: 30000 });
      assert.ok((await app.cardCount()) > 0, 'the catalog arrived without the viewer doing anything');
    } finally {
      await app.close();
    }
  });

  test('a manual load supersedes a slow startup refresh; the abandoned one never touches the screen', async () => {
    stack.setFaults([{ target: 'get_vod_streams', kind: 'latency', ms: 4000 }]);
    const app = await h.openApp({ profile: 'desktop', stack, browser, ready: 'none' });
    try {
      await app.waitFor(() => document.getElementById('xs').value !== '', null, { timeout: 10000 });
      await app.sleep(600);
      stack.resetFaults();
      await app.evaluate(({ url, user, pass }) => {
        openDialogModal(document.getElementById('dlg'));
        switchDlgTab('xt');
        for (const [id, value] of [['xs', url], ['xu', user], ['xp', pass]]) document.getElementById(id).value = value;
        document.getElementById('load').click();
      }, { url: stack.mockUrl, user: stack.creds.username, pass: stack.creds.password });
      await app.waitReady({ timeout: 30000 });
      await app.sleep(4500); // long enough for the abandoned refresh to have answered, had it not been cancelled
      assert.ok((await app.cardCount()) > 0);
      assert.equal(await app.evaluate(() => uiLogs.some((l) => /Background catalog refresh failed/.test(l.message))), false);
      assert.ok(stack.stats().aborted >= 1, 'the abandoned refresh request was cancelled');
      assert.equal(await app.evaluate(() => document.getElementById('appLoadingScreen').hidden), true);
    } finally {
      await app.close();
    }
  });
});
