'use strict';
/* A weak device: the whole app driven at 4x and 6x CPU slowdown (a TV or a cheap phone). Every step has a generous time
 * budget (they catch pathological slowness, not small regressions; tests/perf measures those), the page must keep
 * answering, and on the TV a burst of D-pad presses must move the focus step by step without losing or doubling any. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { sleep, percentile } = require('../helpers/util');

const nextPaint = (app) => app.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const timed = async (fn) => { const t0 = Date.now(); const result = await fn(); return { ms: Date.now() - t0, result }; };

suite('throttle', { size: 'default' }, ({ t, profile }) => {
  for (const cpu of [4, 6]) {
    const budget = (ms) => ms * (cpu / 4); // the budgets below are for 4x
    t(`the whole app at ${cpu}x CPU slowdown: every step finishes inside its budget`, {
      open: { throttle: { cpu }, lag: true, isolate: true, readyTimeout: 180000 },
      test: { timeout: 420000 }
    }, async (app, ctx, nodeTest) => {
      const marks = await app.bootMarks();
      const slow = [];
      const step = async (label, limit, fn) => {
        const { ms, result } = await timed(fn);
        app.actions.push({ label: `${cpu}x ${label}`, ms });
        if (ms > limit) slow.push(`${label}: ${Math.round(ms)} ms (budget ${Math.round(limit)})`);
        return result;
      };
      assert.ok(marks.catalogReady < budget(25000), `the catalog took ${Math.round(marks.catalogReady)} ms to become ready`);

      for (const section of ['live', 'series', 'vod', 'history', 'vod']) {
        await step(`tab ${section}`, budget(2500), async () => {
          await app.page.evaluate((s) => document.querySelector(`#sections .sec[data-sec="${s}"]`).click(), section);
          await app.page.waitForFunction((s) => document.querySelector('#sections .sec.on')?.dataset.sec === s && document.querySelector('#list').children.length > 0, section, { timeout: 30000 });
          await nextPaint(app);
        });
      }

      await step('category chips', budget(2500) * 3, async () => {
        for (let i = 1; i <= 3; i++) {
          await app.page.evaluate((n) => { const g = document.querySelectorAll('#groups .g'); if (g[n]) g[n].click(); }, i);
          await nextPaint(app);
        }
      });

      await step('search', budget(6000), async () => { await app.search('Harbor', { timeout: 30000 }); await nextPaint(app); });
      assert.ok((await app.cardTitles()).some((x) => /Harbor/.test(x)), 'search found nothing');
      await app.clearSearch();

      await step('open a series', budget(8000), async () => {
        await app.section('series');
        await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
        await app.search('Nile Detectives', { timeout: 30000 });
        await app.tap(app.card('Nile Detectives'));
        await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24 && !document.querySelector('#list .sk'), null, { timeout: 60000 });
      });
      await step('play an episode', budget(20000), async () => {
        await app.tap(app.page.locator('#list .ch').nth(1));
        await app.waitPlaying({ minTime: 0.5, timeout: 90000 });
      });
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'));

      await step('play a movie', budget(20000), async () => {
        await app.section('vod');
        await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
        await app.search('Midnight Harbor', { timeout: 30000 });
        await app.tap(app.card('Midnight Harbor'));
        await app.waitPlaying({ minTime: 0.5, timeout: 90000 });
      });
      await app.closePlayerUi();

      const lag = await app.lag();
      nodeTest.diagnostic(`${cpu}x: catalog ready ${Math.round(marks.catalogReady)} ms; slowest stall ${Math.round(lag.max)} ms (${lag.over500} over 500 ms); ${app.actions.filter((a) => a.label.startsWith(`${cpu}x `)).map((a) => `${a.label.slice(3)} ${Math.round(a.ms)}`).join(', ')}`);
      assert.equal(slow.length, 0, `steps over budget at ${cpu}x: ${slow.join('; ')}`);
      assert.ok(lag.max < budget(4000), `the page froze for ${Math.round(lag.max)} ms`);
    });
  }

  t('TV, 6x CPU: a row of D-pad presses moves the focus one card each, and a fast burst loses or doubles none', {
    profiles: ['tv'],
    open: { throttle: { cpu: 6 }, lag: true, isolate: true, readyTimeout: 180000 },
    test: { timeout: 240000 }
  }, async (app, ctx, nodeTest) => {
    await app.waitNoDialogs();
    await app.section('vod');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    // Open one category (a plain grid), put the focus on its first card, and read the first row from the geometry.
    await app.page.evaluate(() => { const g = [...document.querySelectorAll('#groups .g')].find((c) => c.dataset.g === 'EN | Action'); if (g) g.click(); });
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'EN | Action');
    const row = await app.page.evaluate(() => {
      const cards = [...document.querySelectorAll('#list .ch.card')];
      const top = cards[0].getBoundingClientRect().top;
      return cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) < 4).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((c) => c.dataset.itemId);
    });
    assert.ok(row.length >= 4, `expected a row of cards, got ${row.length}`);
    const focusOn = (id) => app.page.evaluate((x) => { const el = document.querySelector('.tv-focus'); return Boolean(el) && el.dataset.itemId === x; }, id);
    const focus = (id) => app.page.evaluate((x) => setTvFocus(document.querySelector(`#list .ch[data-item-id="${x}"]`)), id);
    await focus(row[0]);
    await sleep(300);
    assert.equal(await focusOn(row[0]), true, 'the first card has the focus');

    const presses = Math.min(10, row.length - 1);
    const gaps = [];
    for (let i = 0; i < presses; i++) {
      const t0 = Date.now();
      await app.press('Right');
      await app.page.waitForFunction((id) => { const el = document.querySelector('.tv-focus'); return Boolean(el) && el.dataset.itemId === id; }, row[i + 1], { timeout: 5000 });
      await nextPaint(app);
      gaps.push(Date.now() - t0);
      await sleep(40);
    }
    nodeTest.diagnostic(`Right x${presses} (one at a time): p50 ${Math.round(percentile(gaps, 50))} ms, p95 ${Math.round(percentile(gaps, 95))} ms`);
    assert.ok(percentile(gaps, 95) < 900, `a key press took ${Math.round(percentile(gaps, 95))} ms to show (p95)`);

    // The same presses as a fast burst: every one must be honoured, in order, once the page catches up.
    await focus(row[0]);
    await sleep(300);
    await app.press('Right', { times: presses, delay: 25 });
    await app.page.waitForFunction((id) => { const el = document.querySelector('.tv-focus'); return Boolean(el) && el.dataset.itemId === id; }, row[presses], { timeout: 20000 });
    await sleep(600);
    assert.equal(await focusOn(row[presses]), true, 'a burst of presses lost or doubled a move');
  });
});
