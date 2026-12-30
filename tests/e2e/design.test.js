'use strict';
/* Design system: the visual invariants that must hold on every platform: no horizontal overflow, placeholders that never print
 * an id, the typo hint, an entrance fade that cannot leave the list dimmed, the effects switch, and (TV) a focus ring and text
 * that are never clipped or hidden behind the hint bar. Geometry is measured in the page, so no screenshots are compared. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const overflowX = (app) => app.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

suite('design', {}, ({ t, profile }) => {
  t('design: no screen scrolls sideways (home, series, live, history, settings)', async (app) => {
    for (const sec of ['vod', 'series', 'live', 'history']) {
      await app.evaluate((s) => document.querySelector(`#sections .sec[data-sec="${s}"]`).click(), sec);
      await app.sleep(500);
      assert.ok((await overflowX(app)) <= 0, `${sec}: the page is ${await overflowX(app)}px wider than the window`);
    }
    await app.tap(profile === 'mobile' ? '#mSettingsBtn' : '#settingsBtn');
    await app.page.waitForSelector('#settingsDlg[open]');
    assert.ok((await overflowX(app)) <= 0, 'settings');
  });

  t('design: every thumbnail has a hue class and a placeholder that never shows an id', async (app) => {
    await app.evaluate(() => { groupBySec.vod = 'All'; render(); });
    await app.sleep(600);
    const r = await app.evaluate(() => {
      const thumbs = [...document.querySelectorAll('#list .thumb')];
      const inline = thumbs.filter((t) => t.hasAttribute('style')).length;
      const noHue = thumbs.filter((t) => !/\bhu\d+\b/.test(t.className)).length;
      // fail every poster the way the browser reports it: ui-kit.js drops the picture and the placeholder takes its place (a card with a
      // picture carries no monogram until then: it is made from the title)
      thumbs.forEach((t) => t.querySelector('img')?.dispatchEvent(new Event('error')));
      const shown = thumbs.map((t) => getComputedStyle(t, '::before').content).filter((c) => c && c !== 'none' && c !== 'normal');
      return { n: thumbs.length, inline, noHue, shown: shown.length, withId: shown.filter((c) => /\d{3,}|·/.test(c)) };
    });
    assert.ok(r.n > 10, `${r.n} thumbnails`);
    assert.equal(r.inline, 0, 'no inline styles on thumbnails');
    assert.equal(r.noHue, 0, 'a hue class on every thumbnail');
    assert.equal(r.shown, r.n, 'every placeholder draws its monogram');
    assert.deepEqual(r.withId, [], 'a placeholder shows initials only');
  });

  t('design: a typo shows "Showing results for ..." and a clean search shows nothing', async (app) => {
    await app.search('harbr');
    await app.page.waitForSelector('#list .hint', { timeout: 5000 });
    const hint = await app.evaluate(() => ({ text: document.querySelector('#list .hint').textContent.trim(), term: document.querySelector('#list .hint bdi').textContent, dir: document.querySelector('#list .hint bdi').getAttribute('dir') }));
    assert.match(hint.text, /^Showing results for harbor$/);
    assert.equal(hint.dir, 'auto');
    await app.search('harbor');
    await app.sleep(500);
    assert.equal(await app.evaluate(() => document.querySelectorAll('#list .hint').length), 0, 'no hint without a correction');
    await app.clearSearch();
    assert.equal(await app.evaluate(() => document.querySelectorAll('#list .hint').length), 0);
  });

  t('design: the entrance fade ends at once on reduced motion and never leaves the list dimmed', { open: { query: 'lite=0' } }, async (app) => {
    await app.evaluate(() => document.querySelector('#sections .sec[data-sec="series"]').click());
    await app.sleep(700);
    const settled = await app.evaluate(() => ({ opacity: getComputedStyle(document.getElementById('list')).opacity, running: document.getElementById('list').getAnimations().length }));
    assert.deepEqual(settled, { opacity: '1', running: 0 });
    // a throttled page: the frames never come, the safety timer must still finish the fade
    const stuck = await app.evaluate(async () => {
      const list = document.getElementById('list');
      const fade = list.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      fade.pause();
      document.querySelector('#sections .sec[data-sec="vod"]').click();
      await new Promise((r) => setTimeout(r, 700));
      return list.getAnimations().length;
    });
    assert.equal(stuck, 0, 'no animation is left on the list');
  });

  t('design: Visual effects Auto / Full / Lite switch the lite look and are remembered', { profiles: ['desktop', 'mobile'] }, async (app) => {
    await app.tap(profile === 'mobile' ? '#mSettingsBtn' : '#settingsBtn');
    await app.page.waitForSelector('#settingsDlg[open]');
    const lite = () => app.evaluate(() => document.body.classList.contains('fx-lite'));
    await app.page.evaluate(() => document.querySelector('#fxSeg [data-fx="lite"]').click());
    assert.equal(await lite(), true);
    assert.equal(await app.evaluate(() => JSON.parse(localStorage.getItem('fx'))), 'lite');
    const blur = await app.evaluate(() => getComputedStyle(document.querySelector('#settingsDlg'), '::backdrop').backdropFilter || 'none');
    assert.ok(/^none/.test(blur), `no backdrop blur in lite (${blur})`);
    await app.page.evaluate(() => document.querySelector('#fxSeg [data-fx="full"]').click());
    assert.equal(await lite(), false);
    await app.page.evaluate(() => document.querySelector('#fxSeg [data-fx="auto"]').click());
    assert.equal(await app.evaluate(() => JSON.parse(localStorage.getItem('fx'))), 'auto');
  });

  t('design: the phone hero keeps a compact poster, a two-line title and the side gutters', { profiles: ['mobile'] }, async (app) => {
    await app.evaluate(() => { const it = heroPicks[0]; it.name = 'The Extraordinarily Long and Winding Road to the Last Remaining Kingdom of Forgotten Dreams'; drawHero(); });
    await app.sleep(400);
    const r = await app.evaluate(() => {
      const hero = document.querySelector('#heroBanner');
      const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
      const title = hero.querySelector('.hero-title');
      const poster = hero.querySelector('.hero-poster');
      const vw = document.documentElement.clientWidth;
      return { vw, hero: box(hero), title: box(title), poster: poster ? box(poster) : null, lines: Math.round(title.clientHeight / parseFloat(getComputedStyle(title).lineHeight)), chipsLeft: document.querySelector('#groups .g').getBoundingClientRect().left, brandLeft: document.querySelector('header .brand').getBoundingClientRect().left };
    });
    assert.ok(r.poster && r.poster.w > 40, 'the poster thumbnail is shown');
    assert.ok(r.title.r <= r.poster.l + 0.5, 'the title never runs under the poster');
    assert.ok(r.lines <= 2, `${r.lines} title lines`);
    for (const [name, left] of [['hero', r.hero.l], ['chips', r.chipsLeft], ['header', r.brandLeft]]) assert.ok(Math.abs(left - 16) <= 1, `${name} gutter ${left}px`);
    assert.ok(Math.abs(r.vw - r.hero.r - 16) <= 1, 'right gutter of the hero');
  });

  t('design: TV focus ring is never clipped, the title is clear of the hint bar, and the hero stays whole on the first card', { profiles: ['tv'] }, async (app) => {
    await app.evaluate(() => { document.querySelector('#sections .sec[data-sec="live"]').click(); });
    await app.sleep(700);
    await app.evaluate(() => { document.getElementById('list').scrollTop = 0; setTvFocus(document.querySelector('#list .ch.card')); });
    const measure = () => app.evaluate(() => {
      const card = tvFocusedEl.closest('.ch.card');
      const thumb = card.querySelector('.thumb').getBoundingClientRect();
      const RING = 12;
      const ring = { l: thumb.left - RING, r: thumb.right + RING, t: thumb.top - RING, b: thumb.bottom + RING };
      const cuts = [];
      for (let n = card.parentElement; n && n !== document.documentElement; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const r = n.getBoundingClientRect();
        const box = { l: r.left + n.clientLeft, r: r.left + n.clientLeft + n.clientWidth, t: r.top + n.clientTop, b: r.top + n.clientTop + n.clientHeight };
        if (cs.overflowX !== 'visible' && (ring.l < box.l - 0.5 || ring.r > box.r + 0.5)) cuts.push(`${n.id || n.className}: x`);
        if (cs.overflowY !== 'visible' && (ring.t < box.t - 0.5 || ring.b > box.b + 0.5)) cuts.push(`${n.id || n.className}: y`);
      }
      const bar = document.getElementById('tvRemoteBar');
      const barTop = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().top : innerHeight;
      const textBottom = card.querySelector('b').getBoundingClientRect().bottom;
      return { cuts, underBar: Math.max(0, Math.round(textBottom - barTop)) };
    });
    assert.deepEqual(await measure(), { cuts: [], underBar: 0 }, 'first card');
    for (let i = 0; i < 8; i++) {
      await app.press('Right');
      await app.sleep(160);
    }
    assert.deepEqual(await measure(), { cuts: [], underBar: 0 }, 'a card at the end of the row (live: 5 per row)');
    for (let i = 0; i < 3; i++) {
      await app.press('Down');
      await app.sleep(260);
      assert.deepEqual(await measure(), { cuts: [], underBar: 0 }, `after ${i + 1} Down`);
    }
  });
});
