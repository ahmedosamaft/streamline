'use strict';
/* Connectivity: no network at start, a connection that drops mid-session, a provider that answers late or never, slow
 * links, posters that never arrive. The page never freezes, every state is explained, and playback and the catalog
 * resume by themselves when the connection is back. SL_SLOW=1 adds the cases that wait out the app's 25 s timeouts. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');
const { sleep } = require('../helpers/util');

const SLOW = process.env.SL_SLOW === '1';
const BOOT = { ready: 'none', lag: true };
const onlineControl = (initial) => ({ fn: R.INIT.onlineControl, arg: { initial } });
const setOnline = (app, value) => app.page.evaluate((v) => window.__slSetOnline(v), value);
const resetAll = [{ target: '*', kind: 'reset' }];

suite('network', { size: 'small' }, ({ t, profile }) => {
  t('no connection at first start: explained, offline banner, and the catalog loads by itself when it is back', {
    open: { ...BOOT, initScripts: [onlineControl(false)] },
    faults: resetAll
  }, async (app, ctx) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    await R.assertExplained(app, view);
    assert.equal(view.cards, 0);
    assert.equal(view.offlineBanner, true, 'no offline banner');
    ctx.stack.resetFaults();
    await setOnline(app, true);
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0, null, { timeout: 30000 });
    assert.equal((await app.view()).offlineBanner, false, 'the offline banner stayed after the connection came back');
  });

  t('a cached catalog opens instantly with no connection, and playback fails with a message instead of spinning', {
    open: { lag: true, initScripts: [onlineControl(true)] },
    allow: R.PLAYER_NOISE
  }, async (app, ctx) => {
    await app.waitNoDialogs();
    await app.waitPersisted();
    await setOnline(app, false);
    ctx.stack.setFaults(resetAll);
    await ctx.stack.resetStats();
    await app.reload({ ready: false });
    const view = await R.outcome(app, { timeout: 8000 });
    assert.ok(view.cards > 0, 'the cached catalog did not show');
    assert.equal(view.offlineBanner, true);
    assert.equal(R.apiCalls(ctx.stack).total, 0, 'a fresh cache should not need the provider');

    await R.pickMovie(app);
    await app.page.waitForFunction(() => document.querySelector('#msg').dataset.state === 'error', null, { timeout: 60000 });
    assert.ok((await app.page.evaluate(() => document.querySelector('#msg').textContent.trim())).length > 0, 'the error card has no text');

    // Back online: the app retries by itself.
    ctx.stack.resetFaults();
    await setOnline(app, true);
    await app.waitPlaying({ minTime: 0.5, timeout: 40000 });
  });

  t('the connection drops mid-session: browsing keeps working, playback explains itself and resumes when it is back', {
    open: { lag: true },
    allow: R.PLAYER_NOISE
  }, async (app) => {
    await app.waitNoDialogs();
    await app.setOffline(true);
    await app.page.waitForFunction(() => !navigator.onLine, null, { timeout: 5000 });
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.search('Nile');
    assert.ok((await app.cardTitles()).some((x) => /Nile/.test(x)), 'search stopped working offline');
    await app.clearSearch();
    await R.pickMovie(app);
    await app.page.waitForFunction(() => document.querySelector('#msg').dataset.state === 'error', null, { timeout: 60000 });
    await app.setOffline(false);
    await app.waitPlaying({ minTime: 0.5, timeout: 40000 });
    assert.equal((await app.view()).offlineBanner, false);
  });

  t('a provider that answers after 15 s: the page never freezes and the catalog arrives', {
    profiles: ['mobile', 'tv'],
    open: BOOT,
    faults: [{ target: 'get_vod_streams', kind: 'hang', ms: 15000 }],
    test: { timeout: 120000 }
  }, async (app) => {
    const started = Date.now();
    await app.page.waitForFunction(() => { const l = document.querySelector('#appLoadingScreen'); return l && !l.hidden; }, null, { timeout: 10000 });
    await R.stayResponsive(app, async () => {
      // The viewer is not locked out while it waits: the settings dialog opens and closes on demand.
      await sleep(4000);
      await app.page.evaluate(() => document.querySelector('#settingsBtn').click());
      await app.page.waitForSelector('#settingsDlg[open]', { timeout: 2000 });
      await app.page.evaluate(() => document.querySelector('#closeSettingsBtn').click());
      await app.page.waitForFunction(() => !document.querySelector('#settingsDlg[open]'), null, { timeout: 2000 });
      assert.match(await app.page.evaluate(() => document.querySelector('#appLoadingText').textContent), /\S/, 'the loading screen says nothing');
      await R.finished(app, { timeout: 60000 });
    }, { maxMs: 500 });
    const view = await app.view();
    assert.ok(view.cards > 0 && R.count(view, 'vod') > 0, `the catalog never arrived: ${JSON.stringify(view)}`);
    assert.ok(Date.now() - started >= 14000, 'the 15 s delay was not applied');
  });

  t('a slow link (slow 3G) boots to a usable catalog with a live loading screen', {
    profiles: ['mobile'],
    open: { ...BOOT, throttle: { network: 'slow3g' } },
    test: { timeout: 180000 }
  }, async (app) => {
    const view = await R.finished(app, { timeout: 150000, calm: 1500 });
    await R.assertRecoverable(app, view);
    assert.ok(view.cards > 0, JSON.stringify(view));
    assert.ok(R.count(view, 'vod') > 0 && R.count(view, 'live') > 0 && R.count(view, 'series') > 0, JSON.stringify(view.counts));
  });

  t('posters that never arrive do not block the catalog, scrolling or playback', {
    open: { ...BOOT },
    faults: [{ target: 'img', kind: 'hang' }],
    test: { timeout: 120000 }
  }, async (app) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    assert.ok(view.cards > 0);
    await R.stayResponsive(app, async () => {
      if (profile === 'tv') await app.press('Down', { times: 6, delay: 120 });
      else await app.scrollBy('#list', 900);
    }, { maxMs: 500 });
    await R.pickMovie(app);
    await app.waitPlaying({ minTime: 1, timeout: 40000 });
  });

  t('posters that all answer 404 fall back to the generated placeholders', { open: BOOT, faults: [{ target: 'img', kind: 'status', status: 404 }] }, async (app) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    await sleep(1500);
    const broken = await app.page.evaluate(() => [...document.querySelectorAll('#list .thumb img')].filter((i) => i.complete && i.naturalWidth === 0).length);
    assert.equal(broken, 0, `${broken} broken-image icons are visible`);
  });

  t('a failing provider is not hammered: no retry storm in the 12 seconds after the failure', {
    profiles: ['mobile'],
    open: BOOT,
    faults: [{ target: 'api', kind: 'status', status: 500 }, { target: 'm3u', kind: 'status', status: 500 }]
  }, async (app, ctx) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    const before = R.apiCalls(ctx.stack).total;
    await sleep(12000);
    const after = R.apiCalls(ctx.stack).total;
    assert.equal(after, before, `${after - before} more requests while idle: something is retrying on a timer`);
  });

  if (SLOW) {
    t('a provider that never answers: the app gives up with an explanation, and the next attempt works', {
      profiles: ['mobile'],
      open: BOOT,
      faults: [{ target: 'get_vod_streams', kind: 'hang' }],
      test: { timeout: 150000 }
    }, async (app, ctx) => {
      const started = Date.now();
      const view = await R.finished(app, { timeout: 120000 });
      await R.assertRecoverable(app, view);
      await R.assertExplained(app, view);
      assert.ok(Date.now() - started < 90000, `gave up after ${Math.round((Date.now() - started) / 1000)} s`);
      ctx.stack.resetFaults();
      await setOnline(app, false).catch(() => {});
      await setOnline(app, true).catch(() => {});
      await app.page.evaluate(() => { const b = document.querySelector('#list [data-open-xt]'); if (b) b.click(); });
      if (await app.page.evaluate(() => Boolean(document.querySelector('#dlg[open]')))) await app.page.evaluate(() => document.querySelector('#load').click());
      await app.waitReady({ timeout: 40000 });
    });
  }
});
