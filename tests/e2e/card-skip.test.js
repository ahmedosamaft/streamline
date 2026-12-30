'use strict';
/* Grid cards below the fold skip their contents (content-visibility) on the TV (lite effects, 1080p) and on portrait phones. What must hold: a
 * skipped card keeps the height of the tallest card (so one drawn later can only be shorter and never grows into the focus ring or the hint
 * bar), paint containment cuts neither the focus ring nor the ink of the text, the remote still reaches a card that is skipped, the list never
 * grows while it is scrolled, and what does not skip is untouched: the cards of a strip (a strip is as tall as its tallest card, which a card
 * that is not drawn cannot say), a desktop, a TV with full effects or in a window that is not 1080p, a landscape phone's grid. Geometry is
 * measured in the page, so no screenshots are compared. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

/** Rows of cards (a strip, or a grid row): the estimate each card carries and the height it really has with nothing skipped. */
const ROWS = () => {
  const list = document.getElementById('list');
  const cards = [...list.querySelectorAll('.ch.card')];
  const est = cards.map((c) => parseFloat(String(getComputedStyle(c).containIntrinsicBlockSize).replace('auto', '')) || 0);
  const mode = cards.map((c) => getComputedStyle(c).contentVisibility);
  const style = document.createElement('style');
  style.textContent = 'body #list .ch.card{content-visibility:visible!important;padding:0!important;margin:0!important}';
  document.head.append(style);
  void document.body.offsetHeight;
  const rects = cards.map((c) => c.getBoundingClientRect());
  style.remove();
  const rows = new Map();
  cards.forEach((c, i) => {
    const strip = c.closest('.row-strip');
    const key = strip ? `strip:${[...list.querySelectorAll('.row-strip')].indexOf(strip)}` : `grid:${Math.round(rects[i].top + list.scrollTop)}`;
    const row = rows.get(key) || { est: 0, real: 0, wide: c.classList.contains('wide'), mode: mode[i], grid: !strip, n: 0 };
    row.est = Math.max(row.est, est[i]);
    row.real = Math.max(row.real, rects[i].height);
    row.n++;
    rows.set(key, row);
  });
  return [...rows.values()];
};

/** The ring of the focused card against every box that clips it: scroll containers and the card itself (paint containment). */
const RING = () => {
  const card = tvFocusedEl.closest('.ch.card');
  const thumb = card.querySelector('.thumb').getBoundingClientRect();
  const RING_PX = 12;
  const ring = { l: thumb.left - RING_PX, r: thumb.right + RING_PX, t: thumb.top - RING_PX, b: thumb.bottom + RING_PX };
  const cuts = [];
  for (let n = card; n && n !== document.documentElement; n = n.parentElement) {
    const cs = getComputedStyle(n);
    const paints = n === card && cs.contentVisibility !== 'visible';
    if (!paints && cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
    const r = n.getBoundingClientRect();
    const box = { l: r.left + n.clientLeft, r: r.left + n.clientLeft + (paints ? r.width : n.clientWidth), t: r.top + n.clientTop, b: r.top + n.clientTop + (paints ? r.height : n.clientHeight) };
    if ((paints || cs.overflowX !== 'visible') && (ring.l < box.l - 0.5 || ring.r > box.r + 0.5)) cuts.push(`${n.id || n.className}: x`);
    if ((paints || cs.overflowY !== 'visible') && (ring.t < box.t - 0.5 || ring.b > box.b + 0.5)) cuts.push(`${n.id || n.className}: y`);
  }
  const bar = document.getElementById('tvRemoteBar');
  const barTop = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().top : innerHeight;
  const text = card.querySelector('b').getBoundingClientRect();
  return { cuts, underBar: Math.max(0, Math.round(text.bottom - barTop)), drawn: thumb.width > 0 && thumb.height > 0 };
};

/** Scrolls the list from top to bottom in window-sized steps (drawing every card), then back to the top. */
const SCROLL_THROUGH = async () => {
  const list = document.getElementById('list');
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const before = list.scrollHeight;
  for (let y = 0; y < list.scrollHeight && y < 60000; y += Math.round(list.clientHeight * 0.8)) {
    list.scrollTop = y;
    await raf2();
  }
  list.scrollTop = 0;
  await raf2();
  return { before, after: list.scrollHeight };
};

const chip = (app, name) => app.page.evaluate((n) => { const g = [...document.querySelectorAll('#groups .g')].find((e) => e.dataset.g === n); if (g) g.click(); return Boolean(g); }, name);
const otherChip = (app, i = 1) => app.page.evaluate((k) => { const g = [...document.querySelectorAll('#groups .g')].filter((e) => e.dataset.g && !['All', 'Favorites', 'Continue'].includes(e.dataset.g))[k]; if (g) g.click(); return Boolean(g); }, i);

/** Every row's estimate is never smaller than the real height, and the tallest card of each kind is matched to the pixel. */
function assertEstimates(rows, where) {
  assert.ok(rows.length >= 3, `${where}: ${rows.length} rows`);
  for (const r of rows) assert.equal(r.mode, 'auto', `${where}: cards skip their contents`);
  for (const r of rows) assert.ok(r.est >= r.real - 0.5, `${where}: the estimate ${r.est} is smaller than a real row of ${r.real}`);
  for (const est of new Set(rows.map((r) => r.est))) {
    const tallest = Math.max(...rows.filter((r) => r.est === est).map((r) => r.real));
    assert.ok(est - tallest <= 1, `${where}: the estimate ${est} is above the tallest real card of its kind (${tallest}): it must equal the height of a full card`);
  }
}

suite('card-skip', { profiles: ['tv', 'mobile', 'desktop'], size: 'default' }, ({ t, profile }) => {
  const SKIPPING = { profiles: ['tv', 'mobile'] };
  const modesOf = (app, sel) => app.evaluate((s) => [...new Set([...document.querySelectorAll(s)].map((c) => getComputedStyle(c).contentVisibility))], sel);

  t('skipped grid cards keep the height of the tallest card: movies, channels, search results', SKIPPING, async (app) => {
    for (const [name, prep] of [
      ['movie grid', async () => { await app.section('vod'); await otherChip(app); }],
      ['channel grid', async () => { await app.section('live'); await otherChip(app); }],
      ['search results', async () => { await app.section('vod'); await app.search('harbor'); }]
    ]) {
      await prep();
      await app.sleep(700);
      await app.listSettled(); // the tail of a long list is written in idle slots: measure the whole list
      assertEstimates(await app.evaluate(ROWS), `${profile} ${name}`);
    }
  });

  t('the cards of a strip are never skipped: a strip is as tall as its tallest card', SKIPPING, async (app) => {
    for (const sec of ['vod', 'series', 'live']) {
      await app.section(sec);
      await chip(app, 'All');
      await app.sleep(600);
      assert.deepEqual(await modesOf(app, '#list .row-strip .ch.card'), ['visible'], `${sec} rows`);
    }
  });

  t('a card keeps its place: the padding that cancels the negative margin moves nothing', SKIPPING, async (app) => {
    await app.section('vod');
    await otherChip(app);
    await app.sleep(500);
    const r = await app.evaluate(() => {
      const card = document.querySelector('#list .card-grid .ch.card');
      const cs = getComputedStyle(card);
      const c = card.getBoundingClientRect();
      const th = card.querySelector('.thumb').getBoundingClientRect();
      return { pad: parseFloat(cs.paddingLeft), margin: parseFloat(cs.marginLeft), scrollMargin: parseFloat(cs.scrollMarginLeft), box: cs.boxSizing, left: th.left - c.left, top: th.top - c.top, width: th.width, cardWidth: c.width, declared: parseFloat(cs.width) };
    });
    assert.equal(r.box, 'content-box');
    assert.equal(r.margin, -r.pad, 'the margin cancels the padding');
    assert.ok(r.pad > 0);
    assert.equal(r.left, r.pad, 'the poster starts after the padding');
    assert.equal(r.top, r.pad);
    assert.ok(Math.abs(r.width - r.declared) <= 0.5, `the poster is ${r.width}px wide, the card rule says ${r.declared}px`);
    assert.ok(Math.abs(r.cardWidth - (r.width + 2 * r.pad)) <= 0.5);
    if (profile === 'tv') assert.equal(r.scrollMargin, -r.pad, 'scrolling a card into view stops where it always did');
  });

  t('no box of a card sticks out of its padding box: the ink of its text is never cut', SKIPPING, async (app) => {
    for (const [name, prep] of [
      ['movie grid', async () => { await app.section('vod'); await otherChip(app); }],
      ['channel grid', async () => { await app.section('live'); await otherChip(app); }],
      ['series grid', async () => { await app.section('series'); await otherChip(app); }]
    ]) {
      await prep();
      await app.sleep(700);
      await app.listSettled();
      const out = await app.evaluate(() => {
        const bad = [];
        for (const card of document.querySelectorAll('#list .ch.card')) {
          const c = card.getBoundingClientRect();
          for (const child of card.querySelectorAll('.thumb, b, .gr')) {
            const r = child.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue; // skipped, or display:none
            if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5) bad.push(`${child.tagName}.${child.className} of ${card.dataset.idx}`);
          }
        }
        return bad.slice(0, 5);
      });
      assert.deepEqual(out, [], `${name}: a child sticks out of its card`);
    }
  });

  t('the list never grows while the cards are drawn as it is scrolled', SKIPPING, async (app) => {
    for (const [name, prep] of [
      ['rows', async () => { await app.section('vod'); await chip(app, 'All'); }],
      ['grid', async () => { await app.section('vod'); await otherChip(app); }]
    ]) {
      await prep();
      await app.sleep(700);
      await app.listSettled(); // the list grows while its tail is written, not while its cards are drawn
      const { before, after } = await app.evaluate(SCROLL_THROUGH);
      assert.ok(after <= before + 1, `${name}: the list grew from ${before}px to ${after}px as its cards were drawn`);
    }
  });

  t('the layouts that are not calibrated for it do not skip: a TV with full effects, a TV window that is not 1080p', { profiles: ['tv'] }, async (app) => {
    await app.section('vod');
    await otherChip(app);
    await app.sleep(400);
    assert.deepEqual(await modesOf(app, '#list .card-grid .ch.card'), ['auto'], 'TV, lite effects, 1080p');
    await app.page.evaluate(() => Platform.fx.set('full'));
    await app.sleep(300);
    assert.deepEqual(await modesOf(app, '#list .card-grid .ch.card'), ['visible'], 'TV with full effects (the glow of the ring reaches past a card)');
    await app.page.evaluate(() => Platform.fx.set('auto'));
    await app.resize(1280, 720);
    await app.sleep(500);
    assert.deepEqual(await modesOf(app, '#list .card-grid .ch.card'), ['visible'], 'a window that is not 1080p (the grid column widths are not the calibrated ones)');
  });

  t('desktop windows never skip', { profiles: ['desktop'] }, async (app) => {
    await app.section('vod');
    await otherChip(app);
    await app.sleep(500);
    assert.deepEqual(await modesOf(app, '#list .ch.card'), ['visible']);
  });

  t('a phone in landscape does not skip its grid (as many columns as fit)', { profiles: ['mobile'] }, async (app) => {
    await app.section('vod');
    await otherChip(app);
    await app.sleep(700);
    assert.deepEqual(await modesOf(app, '#list .card-grid .ch.card'), ['auto'], 'portrait');
    await app.rotate('landscape');
    await app.sleep(700);
    assert.deepEqual(await modesOf(app, '#list .card-grid .ch.card'), ['visible'], 'landscape');
  });

  t('a redraw behind the remote puts the ring back on the same card, even one that was skipped', { profiles: ['tv'] }, async (app) => {
    await app.section('vod');
    await otherChip(app);
    await app.sleep(800);
    await app.evaluate(() => { document.getElementById('list').scrollTop = 0; setTvFocus(document.querySelector('#list .ch.card')); });
    await app.sleep(150);
    const id = await app.evaluate(() => { const cards = [...document.querySelectorAll('#list .ch.card')]; const target = cards[Math.floor(cards.length * 0.85)]; setTvFocus(target); return target.dataset.itemId; });
    await app.sleep(250);
    // the same list written again (what a background refresh behind a dialog does): every card is a new element, all of them skipped again
    const after = await app.evaluate(() => { const list = document.getElementById('list'); lastHtml.delete(list); render(); return tvFocusedEl && tvFocusedEl.dataset.itemId; });
    await app.sleep(300);
    assert.equal(after, id, 'the ring is on the same card');
    assert.deepEqual(await app.evaluate(RING), { cuts: [], underBar: 0, drawn: true });
  });

  t('the remote reaches grid cards that are skipped: a jump to a card never drawn, then the arrows', { profiles: ['tv'] }, async (app) => {
    // Stepping one row at a time always lands on a card the 50 % margin of content-visibility has already drawn; a focus that is restored
    // (closing a title, a dialog, a refresh) or set from a script lands on a card that was never drawn.
    for (const [name, prep, keys] of [
      ['movie grid', async () => { await app.section('vod'); await otherChip(app); }, ['Up', 'Up', 'Up', 'Right', 'Left', 'Down', 'Down', 'Down', 'Down']],
      ['channel grid', async () => { await app.section('live'); await otherChip(app, 0); }, ['Up', 'Right', 'Left', 'Down']]
    ]) {
      await prep();
      await app.sleep(800);
      await app.evaluate(() => { document.getElementById('list').scrollTop = 0; setTvFocus(document.querySelector('#list .ch.card')); });
      await app.sleep(150);
      const jump = await app.evaluate(() => {
        const cards = [...document.querySelectorAll('#list .ch.card')];
        const target = cards[Math.floor(cards.length * 0.85)];
        const skipped = Boolean(target.checkVisibility) && !target.querySelector('.thumb').checkVisibility({ contentVisibilityAuto: true });
        const estimate = target.getBoundingClientRect().height;
        setTvFocus(target);
        return { skipped, estimate, after: target.getBoundingClientRect().height };
      });
      if (name === 'movie grid') assert.equal(jump.skipped, true, `${name}: the target had been skipped before the jump`);
      assert.ok(Math.abs(jump.after - jump.estimate) <= 40, `${name}: the card was ${jump.estimate}px before it was drawn and ${jump.after}px after`);
      await app.sleep(200);
      assert.deepEqual(await app.evaluate(RING), { cuts: [], underBar: 0, drawn: true }, `${name}: after the jump`);
      for (const key of keys) {
        await app.press(key);
        await app.sleep(200);
        assert.deepEqual(await app.evaluate(RING), { cuts: [], underBar: 0, drawn: true }, `${name}: after ${key}`);
      }
    }
  });
});
