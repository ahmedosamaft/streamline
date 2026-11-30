'use strict';
/* Every call the app makes to the provider, broken in every way a real panel breaks (HTTP errors, rate limits, HTML
 * pages, truncated or malformed JSON, resets, slow bodies, nonsense payloads). Whatever the provider does the app has to
 * stay alive, never spin for ever, leave the viewer a way forward, say what went wrong, keep the sections that did load,
 * and heal when the provider comes back. The full action x fault matrix runs on one profile; the others get a sample. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');
const { sleep } = require('../helpers/util');

const ACTIONS = ['auth', 'get_vod_categories', 'get_vod_streams', 'get_live_categories', 'get_live_streams', 'get_series_categories', 'get_series'];
const LIST_SECTION = { get_vod_streams: 'vod', get_live_streams: 'live', get_series: 'series' };
const SECTIONS = ['vod', 'live', 'series'];

const FAULTS = {
  'HTTP 500': { kind: 'status', status: 500 },
  'HTTP 503 with Retry-After': { kind: 'status', status: 503 },
  'HTTP 429': { kind: 'status', status: 429 },
  'HTTP 403': { kind: 'status', status: 403 },
  'HTTP 404': { kind: 'status', status: 404 },
  'malformed JSON': { kind: 'malformed' },
  'empty list': { kind: 'empty' },
  'HTML error page with status 200': { kind: 'body', body: '<html><body><h1>Access blocked by firewall</h1></body></html>' },
  'wrong content type': { kind: 'wrongType' },
  'truncated body': { kind: 'truncate', fraction: 0.4 },
  'connection reset': { kind: 'reset' },
  'slow answer (2 s)': { kind: 'latency', ms: 2000 },
  'slow body (30 kB/s)': { kind: 'drip', bytesPerSec: 30000 }
};
// The faults that still deliver the full payload: nothing may be lost.
const HARMLESS = new Set(['wrong content type', 'slow answer (2 s)', 'slow body (30 kB/s)']);
// A representative sample for the profiles that do not run the whole matrix.
const SAMPLE = [['auth', 'HTTP 500'], ['auth', 'malformed JSON'], ['get_vod_streams', 'HTTP 503 with Retry-After'], ['get_live_streams', 'connection reset'], ['get_series', 'truncated body'], ['get_vod_categories', 'malformed JSON']];

const BOOT = { ready: 'none', lag: true }; // the saved login is there, the cache is not: the app has to ask the provider

suite('api-faults', { size: 'small' }, ({ t, profile }) => {
  const cases = profile === 'mobile'
    ? ACTIONS.flatMap((action) => Object.keys(FAULTS).map((fault) => [action, fault]))
    : SAMPLE;

  for (const [action, fault] of cases) {
    t(`${action}: ${fault}`, { open: BOOT, faults: [{ target: action, ...FAULTS[fault] }] }, async (app) => {
      const view = await R.finished(app, { timeout: 60000 });
      await R.assertRecoverable(app, view);
      await R.assertExplained(app, view);
      const calls = R.apiCalls(app.stack);
      assert.ok(calls.total <= 40, `the app hammered the provider: ${calls.total} requests ${JSON.stringify(calls.byAction)}`);

      if (HARMLESS.has(fault)) {
        for (const s of SECTIONS) assert.ok(R.count(view, s) > 0, `${s} should be complete after "${fault}" on ${action}: ${JSON.stringify(view.counts)}`);
        return;
      }
      if (action === 'auth') {
        // Without a usable login answer the app falls back to the M3U playlist, which is healthy here.
        assert.ok(view.cards > 0, `no catalog after "${fault}" on auth (the M3U fallback did not kick in): ${JSON.stringify(view)}`);
        return;
      }
      for (const s of SECTIONS) {
        if (s === LIST_SECTION[action]) continue;
        assert.ok(R.count(view, s) > 0, `one broken call (${action}: ${fault}) must not empty ${s}: ${JSON.stringify(view.counts)}`);
      }
      const logs = await R.appLogs(app);
      if (fault !== 'empty list') assert.ok(logs.some((l) => /WARN|ERROR/.test(l.level)), `"${fault}" on ${action} left no WARN/ERROR in the log`);
    });
  }

  t('429 on the first calls only: the app gets through without hammering', { profiles: ['mobile'], open: BOOT, faults: [{ target: 'api', kind: 'status', status: 429, times: 2 }] }, async (app) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    assert.ok(view.cards > 0, `the catalog never loaded after two 429s: ${JSON.stringify(view)}`);
    const calls = R.apiCalls(app.stack);
    assert.ok(calls.total <= 20, `too many requests for two rate-limited answers: ${JSON.stringify(calls)}`);
  });

  t('every API call answers 500: an empty state with a way back in, and the next start heals', { profiles: ['mobile', 'tv'], open: BOOT, faults: [{ target: 'api', kind: 'status', status: 500 }, { target: 'm3u', kind: 'status', status: 500 }] }, async (app, ctx) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    await R.assertExplained(app, view);
    assert.equal(view.cards, 0);
    assert.ok(view.actions.length > 0 || view.dialogs.length > 0, 'no way to retry or sign in again');
    ctx.stack.resetFaults();
    await app.reload({ ready: false });
    await app.waitReady({ timeout: 40000 });
    assert.ok((await app.view()).cards > 0, 'the catalog did not come back after the provider recovered');
  });

  t('a list that failed is not remembered as an empty section: after the provider recovers it comes back', {
    profiles: ['mobile'],
    open: BOOT,
    faults: [{ target: 'get_live_streams', kind: 'status', status: 500 }],
    test: { todo: 'a catalog saved while the live list failed is served from the cache for hours; nothing re-fetches the missing list (core: persistCatalog / refreshCatalogInBackground)' }
  }, async (app, ctx) => {
    const first = await R.finished(app);
    assert.ok(R.count(first, 'vod') > 0 && R.count(first, 'live') === 0, `precondition: movies loaded, live failed: ${JSON.stringify(first.counts)}`);
    await app.waitPersisted().catch(() => {});
    ctx.stack.resetFaults();
    await app.reload({ ready: false });
    await R.finished(app);
    await app.page.waitForFunction(() => Number((document.querySelector('#cnt-live') || {}).textContent.replace(/\D/g, '')) > 0, null, { timeout: 15000 });
  });

  t('the manual reload from the login dialog works after a failed start', { profiles: ['mobile', 'tv'], open: BOOT, faults: [{ target: 'api', kind: 'status', status: 503 }, { target: 'm3u', kind: 'status', status: 503 }] }, async (app, ctx) => {
    const view = await R.finished(app, { timeout: 60000 });
    await R.assertRecoverable(app, view);
    ctx.stack.resetFaults();
    await app.page.evaluate(() => { document.querySelector('#list [data-open-xt]').click(); });
    await app.page.waitForSelector('#dlg[open]');
    await app.page.evaluate(() => document.querySelector('#load').click());
    await app.waitReady({ timeout: 40000 });
    await app.waitNoDialogs();
    assert.ok((await app.view()).cards > 0);
  });

  t('wrong password: the dialog says so, nothing is cached, the app stays usable', { open: { login: 'ui', ready: 'none' } }, async (app, ctx) => {
    await app.page.waitForSelector('#dlg[open]');
    await app.fillLogin({ server: ctx.stack.mockUrl, user: 'demo', pass: 'not-the-password' });
    await app.page.evaluate(() => document.querySelector('#load').click());
    await app.page.waitForFunction(() => /invalid|password|auth/i.test(document.querySelector('#err').textContent), null, { timeout: 30000 });
    const view = await app.view();
    assert.equal(view.loader, false);
    assert.equal(view.cards, 0);
    assert.ok(await app.alive());
    assert.equal(await app.page.evaluate(() => document.querySelector('#load').disabled), false, 'the Load button stayed disabled');
    // The right password works from the same dialog.
    await app.fillLogin({ pass: ctx.stack.creds.password });
    await app.page.evaluate(() => document.querySelector('#load').click());
    await app.waitReady({ timeout: 40000 });
  });

  const BAD_SERVERS = [
    ['not a URL', 'not a url at all'],
    ['unsupported scheme', 'ftp://example.invalid:21'],
    ['only a scheme', 'http://'],
    ['spaces', '   '],
    ['unicode host', 'http://مثال.invalid'],
    ['a 5 kB string', `http://${'a'.repeat(5000)}.invalid`],
    ['markup', '<img src=x onerror=window.__xss=1>'],
    ['a port nothing listens on', 'http://127.0.0.1:9']
  ];
  for (const [label, server] of BAD_SERVERS) {
    t(`login with a bad server address (${label}) is refused with a message`, { profiles: ['mobile'], open: { login: 'ui', ready: 'none' } }, async (app, ctx) => {
      await app.page.waitForSelector('#dlg[open]');
      await app.fillLogin({ server, user: 'demo', pass: 'demo' });
      await app.page.evaluate(() => document.querySelector('#load').click());
      await app.page.waitForFunction(() => document.querySelector('#err').textContent.trim().length > 0, null, { timeout: 40000 });
      const err = await app.page.evaluate(() => document.querySelector('#err').textContent);
      assert.ok(err.length < 600, `the message is a wall of text (${err.length} chars)`);
      assert.equal((await app.view()).loader, false);
      assert.equal(await app.page.evaluate(() => window.__xss), undefined, 'markup in the server address ran');
      assert.equal(await app.page.evaluate(() => document.querySelector('#load').disabled), false, 'the Load button stayed disabled');
      assert.ok(await app.alive());
    });
  }

  // ---- payloads that are valid JSON but not what a provider should send ----
  const realItems = async (stack, action) => (await (await fetch(`${stack.mockUrl}/player_api.php?username=demo&password=demo&action=${action}`)).json());
  const body = (json) => ({ kind: 'body', contentType: 'application/json', body: typeof json === 'string' ? json : JSON.stringify(json) });

  t('junk entries (numbers, strings, empty objects, missing ids) in the movie list do not discard the good ones', {
    profiles: ['mobile'],
    open: BOOT,
    faults: async (stack) => {
      const real = await realItems(stack, 'get_vod_streams');
      const junk = [7, 'text', [], {}, { stream_id: null, name: null }, { name: { nested: 1 } }, { stream_id: 'abc', name: 99 }, { stream_id: 123456, name: 'x'.repeat(5000), category_id: {} }];
      return [{ target: 'get_vod_streams', ...body([junk[0], junk[1], real[0], junk[2], junk[3], real[1], junk[4], junk[5], real[2], junk[6], junk[7], real[3]]) }];
    }
  }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
    assert.ok(R.count(view, 'vod') >= 4, `the four good movies must survive the junk: ${JSON.stringify(view.counts)}`);
    for (const s of ['live', 'series']) assert.ok(R.count(view, s) > 0, `${s} was lost: ${JSON.stringify(view.counts)}`);
  });

  t('a null entry in the movie list does not throw away the whole catalog', {
    profiles: ['mobile'],
    open: BOOT,
    faults: async (stack) => {
      const real = await realItems(stack, 'get_vod_streams');
      return [{ target: 'get_vod_streams', ...body([real[0], null, real[1], null]) }];
    },
    test: { todo: 'loadViaXtream maps provider rows without a null check ("Cannot read properties of null"): one null row fails the whole refresh, live and series included (js/app.js loadViaXtream; core Catalog.hydrate already skips bad saved rows)' }
  }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
    assert.equal(R.count(view, 'vod'), 2, `the two real movies must show: ${JSON.stringify(view.counts)}`);
    for (const s of ['live', 'series']) assert.ok(R.count(view, s) > 0, `${s} was lost: ${JSON.stringify(view.counts)}`);
  });

  t('the movie list as an object (PHP arrays with gaps), with numbers as strings, loads', {
    profiles: ['mobile'],
    open: BOOT,
    faults: async (stack) => {
      const real = await realItems(stack, 'get_vod_streams');
      const asObject = Object.fromEntries(real.slice(0, 30).map((m, i) => [String(i * 2), { ...m, stream_id: String(m.stream_id), rating: Number(m.rating) || 0, added: Number(m.added) }]));
      return [{ target: 'get_vod_streams', ...body(asObject) }];
    }
  }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
    assert.equal(R.count(view, 'vod'), 30, JSON.stringify(view.counts));
  });

  t('a login answer without user_info is handled', { profiles: ['mobile'], open: BOOT, faults: [{ target: 'auth', ...body({ unexpected: true }) }] }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
  });

  t('an expired account (status Expired) is reported, not loaded as empty', { profiles: ['mobile'], open: BOOT, faults: [{ target: 'auth', ...body({ user_info: { auth: 1, status: 'Expired', exp_date: '1', max_connections: '1', active_cons: '0' }, server_info: {} }) }] }, async (app) => {
    const view = await R.finished(app);
    await R.assertRecoverable(app, view);
    const logs = await R.appLogs(app);
    assert.ok(logs.some((l) => /expired|not active/i.test(`${l.message} ${l.details}`)) || view.toasts.some((x) => /expired|not active/i.test(x)), `no mention of the expired account: ${JSON.stringify(view.toasts)} ${JSON.stringify(logs.slice(-4))}`);
  });

  // ---- series details ----
  const backFromSeries = (app) => (profile === 'desktop' ? app.tap('#backSeries') : app.back());
  const openSeriesCard = async (app, title) => {
    await app.waitReady();
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.search(title);
    await app.tap(app.card(title));
    // Skeleton gone: either the episodes or an explanation.
    await app.page.waitForFunction(() => {
      const nav = document.querySelector('#seriesNav');
      return nav && !nav.hidden && !document.querySelector('#list .sk') && (document.querySelectorAll('#list .ch').length > 0 || document.querySelector('#list .empty'));
    }, null, { timeout: 40000 });
  };

  const SERIES_FAULTS = {
    'HTTP 500': { kind: 'status', status: 500 },
    'HTTP 429': { kind: 'status', status: 429 },
    'malformed JSON': { kind: 'malformed' },
    'empty answer': { kind: 'empty' },
    'HTML page': { kind: 'body', body: '<html>blocked</html>' },
    'connection reset': { kind: 'reset' },
    'truncated body': { kind: 'truncate', fraction: 0.5 }
  };
  for (const [fault, rule] of Object.entries(SERIES_FAULTS)) {
    if (profile !== 'mobile' && !['HTTP 500', 'malformed JSON'].includes(fault)) continue;
    t(`opening a series when its details fail (${fault}): an explanation, Back works, and a retry succeeds`, { faults: [{ target: 'get_series_info', ...rule }] }, async (app, ctx) => {
      await openSeriesCard(app, 'Nile Detectives');
      const failed = await app.view();
      assert.equal(failed.loader, false);
      assert.equal(failed.cards, 0, 'episodes appeared although the details request failed');
      assert.match(await app.page.evaluate(() => document.querySelector('#list').textContent), /couldn.t load|no episodes|unavailable|error|try again|reconnect|http/i, 'nothing explains why there are no episodes');
      await backFromSeries(app);
      await app.page.waitForFunction(() => { const n = document.querySelector('#seriesNav'); return !n || n.hidden; }, null, { timeout: 10000 });
      ctx.stack.resetFaults();
      await app.tap(app.card('Nile Detectives'));
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0 && !document.querySelector('#list .sk'), null, { timeout: 30000 });
      assert.equal(await app.page.evaluate(() => document.querySelectorAll('#list .ch').length), 24);
    });
  }

  t('series details answering after 12 s: the page stays responsive and Back still works while it waits', { faults: [{ target: 'get_series_info', kind: 'hang', ms: 12000 }], open: { lag: true }, test: { timeout: 90000 } }, async (app) => {
    await app.waitReady();
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.search('Nile Detectives');
    await R.stayResponsive(app, async () => {
      await app.tap(app.card('Nile Detectives'));
      await app.page.waitForFunction(() => document.querySelector('#list .sk'), null, { timeout: 5000 });
      await sleep(2500);
      await backFromSeries(app);
      await app.page.waitForFunction(() => { const n = document.querySelector('#seriesNav'); return !n || n.hidden; }, null, { timeout: 8000 });
    }, { maxMs: 600 });
    assert.equal(await app.page.evaluate(() => Boolean(document.querySelector('#list .sk'))), false, 'the skeleton stayed after going back');
    // The late answer must not drag the viewer back into the series they left.
    await sleep(11000);
    assert.equal(await app.page.evaluate(() => { const n = document.querySelector('#seriesNav'); return Boolean(n && !n.hidden); }), false, 'the late answer re-opened the series page');
  });

  t('series details with junk episodes (null entries, missing numbers, odd types) show the valid ones', {
    profiles: ['mobile'],
    faults: async (stack) => {
      const info = await (await fetch(`${stack.mockUrl}/player_api.php?username=demo&password=demo&action=get_series_info&series_id=${stack.known.series[0].id}`)).json();
      const first = Object.values(info.episodes)[0];
      const mangled = { ...info, episodes: { 1: [null, 5, 'x', { id: null }, { ...first[0] }, { id: '77', title: {}, container_extension: 9 }, { ...first[1] }], bogus: 'nope' }, seasons: 'none' };
      return [{ target: 'get_series_info', ...body(mangled) }];
    }
  }, async (app) => {
    await openSeriesCard(app, 'Nile Detectives');
    assert.ok(await app.alive());
    const rows = await app.page.evaluate(() => document.querySelectorAll('#list .ch').length);
    assert.ok(rows >= 2, `the two valid episodes should show (rows: ${rows})`);
  });
});
