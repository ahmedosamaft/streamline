'use strict';
/* The Glass style in the browser: off by default and never on a TV, chosen in Settings and remembered after a restart, simple glass when it has
 * to be, the page running behind the floating header and tab bar, and a tab bar that keeps its taps. Colours are measured in tests/unit/glass.test.js. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const look = (app) => app.evaluate(() => ({
  glass: document.documentElement.dataset.glass || '', app: document.documentElement.dataset.glassApp || '', simple: document.body.classList.contains('glass-simple'),
  stored: localStorage.getItem('style'), light: document.documentElement.style.getPropertyValue('--page-light').slice(0, 14)
}));
const pick = (app, style) => app.evaluate((s) => document.querySelector(`#styleSeg [data-style="${s}"]`).click(), style);
const OFF = { glass: '', app: '', simple: false, light: '' };

suite('glass', {}, ({ t, profile }) => {
  t('glass: a phone and a desktop window start in the classic style; Glass is chosen in Settings, survives a restart, and Classic brings everything back', { profiles: ['mobile', 'desktop'], open: { query: 'lite=0' } }, async (app) => {
    const paint = () => app.evaluate(async () => { await new Promise((r) => setTimeout(r, 400)); const cs = (s) => getComputedStyle(document.querySelector(s)); return [cs('body').backgroundColor, cs('.search input').backgroundColor, cs('#groups .g').backgroundImage, cs('#groups .g').boxShadow, cs('#rail').margin, cs('#list').paddingTop, cs('#list').marginTop]; });
    const classic = await paint();
    assert.deepEqual(await look(app), { ...OFF, stored: null });
    await app.tap(profile === 'mobile' ? '#mSettingsBtn' : '#settingsBtn');
    await app.page.waitForSelector('#settingsDlg[open] #styleSeg');
    await app.tap('#styleSeg [data-style="glass"]');
    const on = { glass: 'dark', app: profile, simple: false, stored: '"glass"', light: 'url(data:image' };
    assert.deepEqual(await look(app), on);
    assert.deepEqual(await app.evaluate(() => [...document.querySelectorAll('#styleSeg button')].map((b) => [b.getAttribute('role'), b.getAttribute('aria-checked')])), [['radio', 'false'], ['radio', 'true']]);
    assert.notDeepEqual(await paint(), classic);
    await app.waitPersisted();
    await app.reload();
    assert.deepEqual(await look(app), on, 'still glass after a restart');
    await app.evaluate(() => document.querySelector('#themes [data-th="daylight"]').click());
    assert.equal((await look(app)).glass, 'light', 'a light theme gives light glass');
    await app.evaluate(() => document.querySelector('#themes [data-th="ember"]').click());
    await pick(app, 'classic');
    assert.deepEqual(await look(app), { ...OFF, stored: '"classic"' });
    assert.deepEqual(await paint(), classic, 'nothing of it is left');
  });

  t('glass: a TV has no such setting and ignores a stored or requested one', { profiles: ['tv'], open: { query: 'style=glass', storage: { style: 'glass' } } }, async (app) => {
    const r = await look(app);
    assert.deepEqual({ ...r, stored: null }, { ...OFF, stored: null });
    assert.equal(await app.evaluate(() => document.querySelector('#styleSeg').closest('.set-row').hidden), true);
  });

  t('glass: TV mode on a desktop switches it off and back on', { profiles: ['desktop'], open: { query: 'style=glass' } }, async (app) => {
    assert.equal((await look(app)).glass, 'dark');
    await app.evaluate(() => document.querySelector('#tvModeBtn').click());
    assert.equal((await look(app)).glass, '');
    assert.match(await app.evaluate(() => document.querySelector('#styleSub').textContent), /TV Mode/);
    await app.evaluate(() => document.querySelector('#tvModeBtn').click());
    assert.equal((await look(app)).glass, 'dark');
  });

  t('glass: simple glass has no live blur; the choice in Settings wins over the measurement, battery saver wins over the choice', { profiles: ['mobile', 'desktop'], open: { query: 'style=glass' } }, async (app) => {
    const blur = () => app.evaluate(() => [...document.querySelectorAll('body, body *')].flatMap((el) => [null, '::before', '::after'].map((p) => getComputedStyle(el, p).backdropFilter)).filter((v) => v && v !== 'none').length);
    const choose = (mode) => app.evaluate((m) => document.querySelector(`#fxSeg [data-fx="${m}"]`).click(), mode);
    await choose('full');
    assert.equal((await look(app)).simple, false);
    assert.ok((await blur()) >= 2, 'full glass blurs');
    assert.equal(await app.evaluate(() => [...document.querySelectorAll('#list *, #groups *')].filter((el) => getComputedStyle(el).backdropFilter !== 'none').length), 0, 'nothing inside the scrolling list does');
    await choose('lite');
    assert.equal((await look(app)).simple, true);
    assert.equal(await blur(), 0);
    await choose('full');
    await app.evaluate(() => Glass.device({ powerSave: true }));
    assert.equal((await look(app)).simple, true, 'battery saver');
    assert.match(await app.evaluate(() => document.querySelector('#styleSub').textContent), /battery saver/);
    await app.evaluate(() => Glass.device({ powerSave: false }));
    assert.equal((await look(app)).simple, false);
  });

  t('glass: the page runs behind the header and the tab bar, starts clear of the header, and its last card clears the tab bar', { profiles: ['mobile', 'desktop'], open: { query: 'style=glass&lite=0' } }, async (app) => {
    const r = await app.evaluate(async () => {
      groupBySec.vod = 'All'; render(); listTail.flush(Infinity);
      const list = document.getElementById('list'), box = (e) => e.getBoundingClientRect();
      const wait = () => new Promise((r2) => setTimeout(r2, 400));
      await wait();
      const first = box(list.querySelector('.ch.card')), chips = box(document.getElementById('groups')), out = { listTop: box(list).top, first: first.top, chips: chips.bottom };
      list.scrollTop = 1e6; await wait(); list.scrollTop = 1e6; await wait();
      const cards = list.querySelectorAll('.ch.card'), rail = document.getElementById('rail');
      return { ...out, listBottom: box(list).bottom, last: box(cards[cards.length - 1]).bottom, floor: Platform.isMobile ? box(rail).top : innerHeight, height: innerHeight, sideways: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(r.listTop <= 0 && r.listBottom >= r.height - 1, `the list spans the window (${r.listTop} to ${r.listBottom} of ${r.height})`);
    assert.ok(r.first >= r.chips - 1, `first card at ${r.first}, chips end at ${r.chips}`);
    assert.ok(r.last <= r.floor, `last card ends at ${r.last}, free down to ${r.floor}`);
    assert.ok(r.sideways <= 0);
  });

  t('glass: every point of the tab bar belongs to the tab bar', { profiles: ['mobile'], open: { query: 'style=glass&lite=0' } }, async (app) => {
    const r = await app.evaluate(() => {
      const rail = document.getElementById('rail'), b = rail.getBoundingClientRect(), leaks = [];
      for (let x = b.left + 34; x < b.right - 34; x += 3) for (const y of [b.top + 1, b.top + 6, b.top + b.height / 2, b.bottom - 6, b.bottom - 1]) if (!rail.contains(document.elementFromPoint(x, y))) leaks.push([x, y]);
      return { leaks: leaks.length, height: b.height, gap: innerHeight - b.bottom, tabs: [...rail.querySelectorAll('.sec')].map((s) => Math.round(s.getBoundingClientRect().height)) };
    });
    assert.equal(r.leaks, 0);
    assert.equal(r.height, 68);
    assert.equal(r.gap, 8);
    assert.ok(r.tabs.every((h) => h >= 48), `touch targets ${r.tabs}`);
  });

  t('glass: the player opens, docks above the tab bar and closes', { profiles: ['mobile'], open: { query: 'style=glass&lite=0' } }, async (app) => {
    await app.evaluate(() => document.querySelector('#list .ch.card').click());
    await app.waitPlaying({ minTime: 0.5 });
    await app.back();
    await app.waitFor(() => document.body.classList.contains('mini') && !document.body.classList.contains('mini-anim'));
    const r = await app.evaluate(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(); const v = box('.stage'), hit = document.elementFromPoint(300, box('main').top + 30); return { width: box('main').width, bar: box('main').bottom, rail: box('#rail').top, picture: [Math.round(v.width), Math.round(v.height)], onTop: Boolean(hit.closest('.mini-bar')) }; });
    assert.ok(r.bar <= r.rail, `bar ends at ${r.bar}, tabs start at ${r.rail}`);
    assert.equal(r.width, 396);
    assert.deepEqual(r.picture, [107, 60]);
    assert.equal(r.onTop, true, 'the bar is above the list');
    await app.back();
    await app.waitFor(() => document.body.classList.contains('no-media'));
  });
});
