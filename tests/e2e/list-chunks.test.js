'use strict';
/* Progressive list painting (js/list-chunks.js): a long list writes its first cards at once and the rest in idle chunks. The idle slots are
 * held back by a stub so every state is deterministic; the app must behave exactly as if the whole list had been written at once. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');

/** Idle callbacks are queued instead of run (freeze) until thaw() hands them to the real requestIdleCallback. */
const freeze = (app) => app.evaluate(() => {
  window.__idleQ = [];
  window.__ric = window.requestIdleCallback;
  window.__cic = window.cancelIdleCallback;
  window.requestIdleCallback = (cb) => window.__idleQ.push(cb);
  window.cancelIdleCallback = () => {};
});
const thaw = (app) => app.evaluate(() => {
  window.requestIdleCallback = window.__ric;
  window.cancelIdleCallback = window.__cic;
  for (const cb of window.__idleQ.splice(0)) window.requestIdleCallback(cb);
});
const state = (app) => app.evaluate(() => ({
  cards: document.querySelectorAll('#list .ch').length,
  rows: document.querySelectorAll('#list .row-sec').length,
  pending: listTail.pending,
  written: listTail.written,
  items: shownItems.length,
  head: LIST_HEAD.cards,
  idx: [...document.querySelectorAll('#list .ch')].map((e) => Number(e.dataset.idx))
}));
const biggest = async (app) => (await app.chips()).filter((c) => !['All', 'Favorites', 'Continue'].includes(c.name)).sort((a, b) => b.count - a.count)[0];
/** Where two markups part, with a little of each around it (a long markup diff is unreadable). */
const firstDiff = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i} of ${a.length}/${b.length}: [${a.slice(Math.max(0, i - 100), i + 100)}] against [${b.slice(Math.max(0, i - 100), i + 100)}]`;
};
const openCategory = async (app, name) => {
  await app.tap(app.chip(name));
  await app.page.waitForFunction((n) => document.querySelector('#groups .g.on')?.dataset.g === n, name);
};

suite('list-chunks', { size: 'default' }, ({ t, profile }) => {
  for (const view of ['category grid', 'rows of the All chip', 'search results']) {
    t(`${view}: a head is written first, the rest follows, and the result is the markup of one whole write`, async (app) => {
      await freeze(app);
      if (view === 'category grid') await openCategory(app, (await biggest(app)).name);
      else if (view === 'rows of the All chip') await openCategory(app, 'All');
      else await app.search('a');
      const first = await state(app);
      assert.ok(first.pending > 0, `something is waiting for an idle slot (${JSON.stringify({ ...first, idx: undefined })})`);
      assert.ok(first.cards > 0 && first.cards < first.items, `a head is on screen: ${first.cards} of ${first.items}`);
      if (view !== 'rows of the All chip') assert.ok(first.cards <= first.head && first.cards >= Math.min(first.head, 24), `the head holds ${first.cards} cards (${first.head} asked)`);
      else assert.ok(first.rows >= 2 && first.rows < 14, `a few rows first (${first.rows})`);
      // what the head shows is the start of the list: contiguous card indexes
      for (let i = 1; i < first.idx.length; i++) assert.equal(first.idx[i], first.idx[i - 1] + 1, 'cards are in order, none missing');
      await thaw(app);
      await app.listSettled();
      const done = await state(app);
      assert.equal(done.pending, 0);
      assert.equal(done.cards, done.items - (await app.evaluate(() => heroPicks.length)), 'every card of the list is in');
      for (let i = 1; i < done.idx.length; i++) assert.equal(done.idx[i], done.idx[i - 1] + 1, 'cards stay in order');
      const markup = () => app.evaluate(() => document.getElementById('list').innerHTML
        .replace(/<img[^>]*>/g, '').replace(/ nop"/g, '"') // pictures that loaded or failed are marked and removed by the image handlers
        .replace(/ data-ini="[^"]*"/g, '') // and a poster that failed gets its monogram from them, when its error event comes
        .replace(/ style="transform: scaleX\([^)]*\);"/g, '')); // and the hero's timer fills its progress bar
      const progressive = await markup();
      await app.evaluate(() => {
        const saved = { ...LIST_HEAD };
        Object.assign(LIST_HEAD, { cards: 1e9, results: 1e9, rows: 1e9 });
        lastHtml.delete(document.getElementById('list')); // forget what was written so the same list is written again, whole
        render();
        Object.assign(LIST_HEAD, saved);
      });
      const written = await markup();
      assert.ok(progressive === written, `head + chunks make exactly the markup of one write: ${firstDiff(progressive, written)}`);
    });
  }

  t('a render in between drops what is left of the earlier list', async (app) => {
    const chips = (await app.chips()).filter((c) => !['All', 'Favorites', 'Continue'].includes(c.name)).sort((a, b) => b.count - a.count);
    const [a, b] = chips;
    await openCategory(app, a.name);
    await freeze(app);
    await openCategory(app, b.name);
    assert.ok((await state(app)).pending > 0);
    await thaw(app);
    await app.listSettled();
    const ids = await app.page.$$eval('#list .ch', (els) => els.map((e) => e.dataset.itemId));
    assert.equal(ids.length, Math.min(b.count, await app.evaluate(() => Platform.profile.gridCap)));
    assert.deepEqual([...new Set(ids.map((id) => app.stack.categoryOf('vod', id)))], [b.name], 'only the cards of the category on screen');
  });

  t('rendering the same list again keeps its nodes and does not restart the tail', async (app) => {
    await freeze(app);
    await openCategory(app, (await biggest(app)).name);
    const before = await app.evaluate(() => { window.__first = document.querySelector('#list .card-grid .ch'); return { written: listTail.written, pending: listTail.pending }; });
    assert.ok(before.pending > 0);
    const after = await app.evaluate(() => { render(); return { same: window.__first === document.querySelector('#list .card-grid .ch'), written: listTail.written, pending: listTail.pending }; });
    assert.equal(after.same, true, 'the first card is the same node');
    assert.deepEqual({ written: after.written, pending: after.pending }, before);
    await thaw(app);
    await app.listSettled();
  });

  t('the category chips keep their nodes while a search changes their counts and marks', async (app) => {
    await app.listSettled();
    const before = await app.evaluate(() => { window.__chip = document.querySelector('#groups .g'); return [...document.querySelectorAll('#groups .g')].map((b) => b.querySelector('span').textContent); });
    await app.search('midnight');
    const during = await app.evaluate(() => ({
      same: window.__chip === document.querySelector('#groups .g'),
      counts: [...document.querySelectorAll('#groups .g')].map((b) => b.querySelector('span').textContent),
      zero: document.querySelectorAll('#groups .g.zero').length,
      on: document.querySelectorAll('#groups .g.on').length
    }));
    assert.equal(during.same, true, 'the first chip is the same node');
    assert.notDeepEqual(during.counts, before, 'the counts follow the query');
    assert.ok(during.zero > 0, 'categories without a match are dimmed');
    assert.equal(during.on, 1, 'one chip is on');
    await app.clearSearch();
    await app.listSettled();
    const after = await app.evaluate(() => ({ same: window.__chip === document.querySelector('#groups .g'), counts: [...document.querySelectorAll('#groups .g')].map((b) => b.querySelector('span').textContent), zero: document.querySelectorAll('#groups .g.zero').length }));
    assert.deepEqual(after.counts, before, 'and come back');
    assert.equal(after.zero, 0);
    assert.equal(after.same, true);
  });

  t('scrolling near the end of what is written writes the next part without waiting for an idle slot', async (app) => {
    await freeze(app);
    await openCategory(app, (await biggest(app)).name);
    const before = (await state(app)).written;
    await app.evaluate(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; });
    await app.page.waitForFunction((n) => listTail.written > n, before, { timeout: 5000 });
    await thaw(app);
    await app.listSettled();
  });

  t('idle slots write about three heads and stop: the rest waits for a scroll, the D-pad or a newer list', async (app) => {
    await openCategory(app, (await biggest(app)).name);
    await app.page.waitForFunction(() => listTail.written > 0, null, { timeout: 5000 });
    await app.sleep(1500); // every idle slot the page has
    const rested = await app.evaluate(() => ({ cards: document.querySelectorAll('#list .ch').length, pending: listTail.pending, head: LIST_HEAD.cards, fill: LIST_HEAD.fill, written: listTail.written }));
    assert.ok(rested.pending > 0, 'the end of a long category is not written');
    assert.ok(rested.cards >= rested.head && rested.cards <= rested.head * rested.fill + 40, `${rested.cards} cards after the idle slots (head ${rested.head}, fill ${rested.fill}x)`);
    await app.evaluate(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; });
    await app.page.waitForFunction((n) => listTail.written > n, rested.written, { timeout: 5000 });
  });

  t('a list that is scrolled and stays the same view is written whole', async (app) => {
    await freeze(app);
    await openCategory(app, (await biggest(app)).name);
    await app.evaluate(() => { document.getElementById('list').scrollTop = 120; });
    await app.page.waitForFunction(() => listScrolled === true, null, { timeout: 5000 });
    const out = await app.evaluate(() => {
      toggleFav(shownItems[heroPicks.length + 2]); // a card changes: the list is written again
      render();
      return { pending: listTail.pending, scrollTop: document.getElementById('list').scrollTop, cards: document.querySelectorAll('#list .ch').length, items: shownItems.length - heroPicks.length };
    });
    assert.equal(out.pending, 0, 'nothing is left for later');
    assert.equal(out.cards, out.items, 'every card is in');
    assert.ok(out.scrollTop > 0, 'the scroll offset survived');
  });

  t('the first write of a new view starts at the top even when the list was scrolled', async (app) => {
    await openCategory(app, (await biggest(app)).name);
    await app.listSettled();
    await app.evaluate(() => { document.getElementById('list').scrollTop = 600; });
    await app.page.waitForFunction(() => listScrolled === true, null, { timeout: 5000 });
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    assert.equal(await app.evaluate(() => document.getElementById('list').scrollTop), 0);
    await app.listSettled();
  });

  t('zapping to the next channel leaves the list as it is and only moves the playing mark', { allow: R.PLAYER_NOISE }, async (app) => {
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await app.listSettled();
    await app.evaluate(() => { play(shownItems.find((x) => x.url)); });
    await app.page.waitForFunction(() => document.querySelector('#list .ch.on'));
    await app.listSettled();
    const before = await app.evaluate(() => {
      window.__row = document.querySelector('#list .ch');
      return { rows: document.querySelectorAll('#list .ch').length, on: [...document.querySelectorAll('#list .ch.on')].map((e) => e.dataset.itemId) };
    });
    assert.equal(before.on.length, 1, 'the open channel is marked');
    await app.evaluate(() => step(1));
    const after = await app.evaluate(() => ({
      same: window.__row === document.querySelector('#list .ch'),
      rows: document.querySelectorAll('#list .ch').length,
      on: [...document.querySelectorAll('#list .ch.on')].map((e) => e.dataset.itemId),
      cur: cur.id
    }));
    assert.equal(after.same, true, 'the first row is the same node: the list was not written again');
    assert.equal(after.rows, before.rows);
    assert.deepEqual(after.on, [after.cur], 'the mark moved to the channel that plays now');
    assert.notEqual(after.cur, before.on[0]);
    await app.evaluate(() => step(-1));
    assert.deepEqual(await app.evaluate(() => [...document.querySelectorAll('#list .ch.on')].map((e) => e.dataset.itemId)), before.on, 'and back');
    await app.closePlayerUi();
  });

  t('zapping past the written part of a long list writes the row it lands on, marks it and follows it', { allow: R.PLAYER_NOISE }, async (app) => {
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await openCategory(app, 'All');
    await app.listSettled();
    assert.ok(await app.evaluate(() => shownItems.filter((x) => x.url).length) > 120, 'a long list to zap through');
    await freeze(app); // no idle slot writes the tail: only the zapping does
    await app.evaluate(() => { play(shownItems.find((x) => x.url)); });
    await app.page.waitForFunction(() => document.querySelector('#list .ch.on'));
    const start = await state(app);
    assert.ok(start.pending > 0 && start.cards < 60, `the tail is waiting (${start.cards} rows written)`);
    const steps = await app.evaluate((n) => {
      const out = [];
      for (let k = 0; k < n; k++) {
        step(1);
        const on = [...document.querySelectorAll('#list .ch.on')];
        const row = on[0];
        const box = row && row.getBoundingClientRect();
        const list = document.getElementById('list').getBoundingClientRect();
        out.push({ marked: on.length, isCur: Boolean(row) && row.dataset.itemId === cur.id, inView: Boolean(box) && box.bottom > list.top && box.top < list.bottom });
      }
      return out;
    }, 90);
    const bad = steps.map((s, i) => ({ ...s, step: i + 1 })).filter((s) => s.marked !== 1 || !s.isCur || !s.inView);
    assert.deepEqual(bad.slice(0, 3), [], `every zap marks exactly the row of the channel that plays and scrolls it into view (${bad.length} of ${steps.length} did not)`);
    await thaw(app);
    await app.listSettled();
    assert.equal(await app.evaluate(() => document.querySelectorAll('#list .ch.on').length), 1, 'still one marked row when the tail is written');
    await app.closePlayerUi();
  });

  t('what changes the rows still writes the list beside the player: a favourite appears on its row', { allow: R.PLAYER_NOISE }, async (app) => {
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await app.listSettled();
    await app.evaluate(() => { play(shownItems.find((x) => x.url)); });
    await app.page.waitForFunction(() => document.querySelector('#list .ch.on'));
    await app.listSettled();
    await app.evaluate(() => { window.__row = document.querySelector('#list .ch'); });
    const out = await app.evaluate(() => {
      toggleFav(cur);
      render();
      const on = document.querySelector('#list .ch.on');
      return { redrawn: window.__row !== document.querySelector('#list .ch'), hearted: Boolean(on && on.querySelector('.star.on')), marked: document.querySelectorAll('#list .ch.on').length };
    });
    assert.equal(out.redrawn, true, 'a changed row is a changed markup: the list is written');
    assert.equal(out.hearted, true, 'the heart is on the open channel');
    assert.equal(out.marked, 1, 'and it is still the only marked row');
    await app.closePlayerUi();
  });

  t('the list beside the player writes the playing row at once and finishes the rest', async (app) => {
    const group = await biggest(app);
    await openCategory(app, group.name);
    await app.listSettled();
    await freeze(app);
    const idx = Math.min(group.count - 1, 100);
    await app.evaluate((i) => { play(shownItems[i + heroPicks.length]); }, idx);
    const first = await app.evaluate(() => ({ on: Boolean(document.querySelector('#list .ch.on')), onIdx: Number(document.querySelector('#list .ch.on')?.dataset.idx), pending: listTail.pending, cards: document.querySelectorAll('#list .ch').length }));
    assert.equal(first.on, true, 'the playing row is in the list at once');
    assert.ok(first.cards >= 24, `${first.cards} rows written first`);
    await thaw(app);
    await app.listSettled();
    const done = await state(app);
    assert.equal(done.pending, 0);
    assert.equal(done.cards, done.items, 'all rows are in');
    await app.closePlayerUi();
  });

  t('Down and Right at the end of the written part move on, like in a list that is written whole', { profiles: ['tv'] }, async (app) => {
    await freeze(app);
    await openCategory(app, (await biggest(app)).name);
    const lastHead = await app.evaluate(() => Math.max(...[...document.querySelectorAll('#list .ch')].map((e) => Number(e.dataset.idx))));
    const press = async (key) => {
      await app.evaluate((i) => setTvFocus(document.querySelector(`#list .ch[data-idx="${i}"]`)), lastHead);
      await app.press(key);
      return app.evaluate(() => tvFocusedEl?.dataset.idx ?? tvFocusedEl?.id ?? '');
    };
    const frozen = { down: await press('Down'), right: await press('Right') };
    assert.ok(Number(frozen.down) > lastHead, `Down leaves the written part (card ${frozen.down})`);
    await thaw(app);
    await app.listSettled();
    const whole = { down: await press('Down'), right: await press('Right') };
    assert.deepEqual(frozen, whole, 'the same cards get the focus');
  });

  t('Back from a series gives the focus to its card even when the card was not written yet', { profiles: ['tv'] }, async (app) => {
    await app.tap('#sections .sec[data-sec="series"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await app.listSettled();
    await freeze(app);
    const picked = await app.evaluate(() => {
      const at = Math.min(shownItems.length - 1, heroPicks.length + 90);
      const item = shownItems[at];
      openSeries(item);
      return { id: item.id, at };
    });
    await app.page.waitForFunction(() => Boolean(document.querySelector('#seriesNav:not([hidden])')));
    await app.back();
    await app.page.waitForFunction((id) => tvFocusedEl?.dataset.itemId === id, picked.id, { timeout: 5000 });
    assert.ok(await app.evaluate(() => Boolean(document.querySelector('#list .ch.tv-focus'))));
    await thaw(app);
    await app.listSettled();
  });
});
