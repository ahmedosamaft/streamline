'use strict';
/* Storage abuse: a full or blocked localStorage, IndexedDB that is missing, broken, hanging or full, garbage in every saved
 * setting, storage wiped while the app runs, a heavy user's saved state. The app must boot, keep working with what it has
 * in memory, say what could not be saved, and never throw. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const h = require('../helpers/harness');
const R = require('../helpers/robust');
const { config } = require('../helpers/stack');
const { sleep } = require('../helpers/util');

const BOOT = { ready: 'none', lag: true };
const init = (fn, arg) => ({ fn, arg });

/** Everyday use: favourite a title, change the theme, search, play a movie for a moment, close it. */
async function everyday(app) {
  await app.section('vod');
  await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
  await app.page.evaluate(() => document.querySelector('#heroBanner [data-hero="fav"]').click());
  await app.page.waitForFunction(() => document.querySelector('#heroBanner [data-hero="fav"] .heart.on'), null, { timeout: 5000 });
  const theme = await app.evaluate(() => document.documentElement.dataset.theme || '');
  await app.page.evaluate(() => { const sw = [...document.querySelectorAll('#themes .sw')]; sw[Math.min(3, sw.length - 1)].click(); });
  await app.page.waitForFunction((was) => (document.documentElement.dataset.theme || '') !== was, theme, { timeout: 5000 });
  await app.search('Midnight Harbor');
  assert.ok((await app.cardTitles()).length > 0, 'search found nothing');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime: 2 });
  await app.closePlayerUi();
  await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
}

const mentions = async (app, re) => (await R.appLogs(app)).some((l) => re.test(`${l.message} ${l.details}`));

suite('storage', { size: 'small' }, ({ t, profile }) => {
  const wide = profile === 'mobile';

  // ---- localStorage ----
  t('localStorage full from the start: the catalog loads, everyday use works, and the log says what could not be saved', { open: { ...BOOT, initScripts: [init(R.INIT.lsFull)] } }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
    assert.ok(view.cards > 0, JSON.stringify(view));
    assert.ok(await app.evaluate(() => window.__fillerChars > 1000000), 'the storage was not really filled');
    await everyday(app);
    assert.ok(await mentions(app, /storage is full|could not be saved|could not save|quota/i), 'nothing in the log about the storage being full');
  });

  t('every localStorage write throws QuotaExceededError: everyday use still works', { profiles: ['mobile', 'tv'], open: { ...BOOT, initScripts: [init(R.INIT.lsQuota)] } }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
    assert.ok(view.cards > 0);
    await everyday(app);
    assert.ok(await mentions(app, /storage is full|could not be saved|could not save|quota/i), 'nothing in the log about the failed writes');
  });

  t('storage blocked entirely (privacy mode): sign in, use the app, no crash; the next start asks again', {
    profiles: ['mobile', 'tv'], // desktop would start in TV mode here: its layout preference lives in the storage that is blocked
    open: { login: 'ui', initScripts: [init(R.INIT.lsBlocked)] }
  }, async (app) => {
    await app.waitNoDialogs();
    assert.ok((await app.view()).cards > 0);
    assert.ok(await mentions(app, /storage is blocked|session only|unavailable/i), 'nothing in the log about blocked storage');
    await everyday(app);
    await app.reload({ ready: false });
    const view = await R.outcome(app, { timeout: 15000 });
    await R.assertRecoverable(app, view);
    assert.ok(view.dialogs.includes('dlg') || view.cards > 0, JSON.stringify(view));
  });

  // ---- IndexedDB ----
  const IDB = [
    ['missing', R.INIT.idbMissing],
    ['throwing on access', R.INIT.idbThrows],
    ['open reports an error', R.INIT.idbOpenError],
    ['full (every write aborts with QuotaExceededError)', R.INIT.idbQuota]
  ];
  for (const [label, fn] of IDB) {
    t(`IndexedDB ${label}: boot, browse, open a series, and come back from a restart`, { profiles: wide ? ['mobile', 'tv'] : ['mobile'], open: { ...BOOT, initScripts: [init(fn)] } }, async (app) => {
      const view = await R.finished(app);
      await R.assertRecoverable(app, view);
      assert.ok(view.cards > 0, JSON.stringify(view));
      await app.section('series');
      await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
      await app.search('Nile Detectives');
      await app.tap(app.card('Nile Detectives'));
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24, null, { timeout: 20000 });
      assert.ok(await mentions(app, /indexeddb|cache|saved|browser storage/i), 'nothing in the log about the cache problem');
      await app.reload({ ready: false });
      await R.finished(app);
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0, null, { timeout: 20000 });
    });
  }

  t('IndexedDB that never answers does not hold the start-up hostage (bounded, then network)', {
    profiles: ['mobile', 'tv'],
    open: { ...BOOT, initScripts: [init(R.INIT.idbOpenHangs)] },
    test: { timeout: 90000 }
  }, async (app) => {
    const started = Date.now();
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    assert.ok(view.cards > 0, JSON.stringify(view));
    const took = Date.now() - started;
    assert.ok(took < 20000, `start-up waited ${Math.round(took / 1000)} s for IndexedDB`);
  });

  // ---- garbage in the saved settings ----
  // Settings whose wrong-typed values still brick the start (see the todo tests below); the matrix leaves them out so it stays meaningful.
  const NON_STRING = ['a number', 'a boolean', 'an array', 'an object', 'deep nesting'];
  const BRICKING = { subColor: 'applySubAppearance() calls subColor.toLowerCase() without checking the type (js/app.js): any non-string saved value throws during start-up, the boot-failure card appears, and its "Clear cached catalog" button does not remove the setting, so every restart fails the same way', proxyUrl: 'a non-string saved proxy URL is used as text without a type guard (js/app.js start-up): the app dies at boot, and the recovery card cannot clear it' };
  const keys = R.storageKeys(config().root).filter((k) => k !== 'xtMeta' && !(k in BRICKING));
  if (wide) {
    /** True when a start with this one saved setting damaged does not end in a loaded catalog (fast: the failure shows at once or not at all). */
    const breaksStart = async (ctx, entries) => {
      await ctx.stack.resetMock();
      const probe = await h.openApp({ profile: 'mobile', stack: ctx.stack, browser: ctx.browser, ...BOOT, initScripts: [init(R.INIT.lsRaw, { entries })] });
      try {
        const v = await R.outcome(probe, { timeout: 10000 }).catch(() => null);
        const errs = probe.takeErrors();
        return !v || v.fatal || !v.cards || errs.length > 0;
      } finally { await probe.close(); }
    };
    for (const [label, raw] of R.GARBAGE) {
      t(`every saved setting holds ${label}: the app starts and loads the catalog`, { open: { ...BOOT, initScripts: [init(R.INIT.lsRaw, { entries: Object.fromEntries(keys.map((k) => [k, raw])) })] }, test: { timeout: 400000 } }, async (app, ctx) => {
        try {
          const view = await R.outcome(app, { timeout: 30000 });
          await R.assertRecoverable(app, view);
          await app.page.waitForFunction(() => Number((document.querySelector('#cnt-vod') || {}).textContent.replace(/\D/g, '')) > 0, null, { timeout: 20000 });
          await app.page.evaluate(() => document.querySelector('#list .ch').click());
          assert.ok(await app.alive());
          app.assertNoErrors();
        } catch (err) {
          // Find which keys do the damage, one at a time, so the failure names them.
          const guilty = [];
          for (const key of keys) if (await breaksStart(ctx, { [key]: raw })) guilty.push(key);
          err.message = `${err.message}\n(keys that break the start on their own: ${guilty.join(', ') || 'none individually'}; keys tried: ${keys.join(', ')})`;
          throw err;
        }
      });
    }
    for (const [key, why] of Object.entries(BRICKING)) {
      if (!R.storageKeys(config().root).includes(key)) continue;
      t(`a saved "${key}" of the wrong type does not brick the app`, { open: { login: 'none', ready: 'none' }, test: { todo: why, timeout: 300000 }, allowErrors: true }, async (app, ctx) => {
        const broken = [];
        for (const [label, raw] of R.GARBAGE.filter(([l]) => NON_STRING.includes(l))) if (await breaksStart(ctx, { [key]: raw })) broken.push(label);
        assert.deepEqual(broken, [], `"${key}" holding ${broken.join(' / ')} stops the app from starting`);
      });
    }
  }

  t('a damaged saved login (xtMeta) shows the login dialog instead of crashing', { profiles: ['mobile', 'tv'], open: { login: 'none', ready: 'none', lag: true, initScripts: [init(R.INIT.lsRaw, { entries: { xtMeta: '{"s":12,"u":null,"p":[' } })] } }, async (app) => {
    const view = await R.outcome(app, { timeout: 15000 });
    await R.assertRecoverable(app, view);
    assert.ok(view.dialogs.includes('dlg'), `the login dialog should open: ${JSON.stringify(view)}`);
  });

  t('a saved login with the wrong types (numbers, nulls, arrays) does not crash the start', { profiles: ['mobile'], open: { login: 'none', ready: 'none', lag: true, initScripts: [init(R.INIT.lsRaw, { entries: { xtMeta: '{"s":[1],"u":{"a":1},"p":12345}' } })] } }, async (app) => {
    const view = await R.outcome(app, { timeout: 40000 });
    await R.assertRecoverable(app, view);
  });

  // ---- wiped while running ----
  t('all site data wiped while the app runs: everyday use continues, the next start asks for the login', { profiles: ['mobile', 'tv'] }, async (app) => {
    await app.waitNoDialogs();
    await app.waitPersisted();
    await app.page.evaluate(async () => {
      localStorage.clear();
      await new Promise((resolve) => { const r = indexedDB.deleteDatabase('streamline_cache_db'); r.onsuccess = r.onerror = r.onblocked = () => resolve(); setTimeout(resolve, 3000); });
    });
    await everyday(app);
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.search('Nile Detectives');
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24, null, { timeout: 20000 });
    assert.ok(await app.alive());
    await app.page.evaluate(() => localStorage.clear());
    await app.reload({ ready: false });
    const view = await R.outcome(app, { timeout: 15000 });
    await R.assertRecoverable(app, view);
    assert.ok(view.dialogs.includes('dlg'), `with nothing saved the login dialog should open: ${JSON.stringify(view)}`);
  });

  t('the cache database deleted under a running app is recreated on the next write', { profiles: ['mobile'] }, async (app) => {
    await app.waitNoDialogs();
    await app.waitPersisted();
    await app.page.evaluate(() => new Promise((resolve) => { const r = indexedDB.deleteDatabase('streamline_cache_db'); r.onsuccess = r.onerror = r.onblocked = () => resolve(); setTimeout(resolve, 3000); }));
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.search('Nile Detectives');
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24, null, { timeout: 20000 });
    await sleep(500);
    assert.ok(await app.alive());
  });

  // ---- a heavy user's state ----
  t('a lot of saved state (30 000 favourites, 20 000 progress entries, 250 history items) still starts quickly', {
    profiles: ['mobile', 'tv'],
    open: {
      ...BOOT,
      storage: {
        fav: Array.from({ length: 30000 }, (_, i) => `vod:${10000 + (i % 200)}-${i}`),
        watchProg: Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`vod:${900000 + i}`, { pos: i % 600, dur: 7200, pct: (i % 100) / 100, completed: false }])),
        watchHistory: Array.from({ length: 250 }, (_, i) => ({ id: `vod:${10000 + (i % 200)}`, kind: 'vod', name: `History item ${i}`, url: `http://x.invalid/movie/a/b/${i}.mp4`, group: 'Movies', watchedAt: 1780000000000 - i * 1000 }))
      }
    }
  }, async (app) => {
    const started = Date.now();
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    assert.ok(Date.now() - started < 15000, `start took ${Math.round((Date.now() - started) / 1000)} s with a heavy saved state`);
    await R.stayResponsive(app, async () => { await app.section('live'); await app.section('vod'); await app.search('Harbor'); }, { maxMs: 1500 });
  });
});
