'use strict';
/* TV remote control: d-pad focus never gets stuck or lost, Enter opens, Back unwinds, colour keys, the on-screen
 * keyboard typed with the remote, dialogs trap focus, fullscreen playback keys. TV profile only. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const FOCUS = () => {
  const all = document.querySelectorAll('.tv-focus');
  const el = all[0];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const dlg = el.closest('dialog');
  const zone = dlg ? `dialog:${dlg.id}` : el.closest('#rail') ? 'rail' : el.closest('#groups') ? 'groups' : el.closest('#seriesNav') ? 'seriesNav'
    : el.closest('#list') ? (el.dataset.hero !== undefined ? 'hero' : 'list') : el.closest('header') ? 'header' : el.closest('#fsCtrlBar') ? 'fsbar' : el.closest('#stage') ? 'stage' : 'other';
  return {
    count: all.length,
    zone,
    id: el.id,
    item: el.dataset.itemId || '',
    hero: el.dataset.hero || '',
    key: el.dataset.vkChar !== undefined ? el.dataset.vkChar : el.dataset.vkAct || '',
    text: (el.textContent || '').trim().slice(0, 40),
    box: { x: r.x, y: r.y, w: r.width, h: r.height },
    visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
  };
};
const focus = (app) => app.evaluate(FOCUS);
const sig = (f) => (f ? `${f.zone}|${f.id}|${f.item}|${f.hero}|${f.key}|${f.text}` : 'none');

/** Presses a key and returns the focus afterwards (keydown handlers run synchronously). */
async function press(app, key, times = 1) {
  let f = await focus(app);
  for (let i = 0; i < times; i++) {
    await app.press(key);
    f = await focus(app);
  }
  return f;
}

/** Presses `key` until the focus is in `zone` (max `limit` presses). */
async function pressUntil(app, key, zone, limit = 12) {
  let f = await focus(app);
  for (let i = 0; i < limit && (!f || f.zone !== zone); i++) f = await press(app, key);
  return f;
}

/** Moves the focus onto `selector` with the arrow keys alone, the way a person with a remote would. */
async function navigateTo(app, selector, limit = 45) {
  for (let i = 0; i < limit; i++) {
    const state = await app.evaluate((sel) => {
      const target = document.querySelector(sel);
      const cur = document.querySelector('.tv-focus');
      if (!target || !cur) return { found: false };
      if (cur === target) return { found: true, done: true };
      const a = cur.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      return { found: true, dx: b.x + b.width / 2 - (a.x + a.width / 2), dy: b.y + b.height / 2 - (a.y + a.height / 2) };
    }, selector);
    if (!state.found) throw new Error(`navigateTo: ${selector} or the focus is missing`);
    if (state.done) return i;
    const key = Math.abs(state.dx) >= Math.abs(state.dy) ? (state.dx > 0 ? 'Right' : 'Left') : (state.dy > 0 ? 'Down' : 'Up');
    await app.press(key);
  }
  throw new Error(`navigateTo: gave up after ${limit} presses on ${selector}; focus is ${JSON.stringify(await focus(app))}`);
}

const keyBtn = (ch) => `#vkGrid [data-vk-char="${ch}"]`;
const preview = (app) => app.evaluate(() => document.querySelector('#vkPreviewTxt').textContent);

async function typeWithRemote(app, text) {
  for (const ch of text) {
    await navigateTo(app, keyBtn(ch));
    await app.press('Enter');
  }
}

suite('tv-navigation', { profiles: ['tv'] }, ({ t }) => {
  t('starts with exactly one visible focus on the first card', async (app) => {
    const f = await focus(app);
    assert.equal(f.count, 1);
    assert.equal(f.zone, 'list');
    assert.ok(f.item.startsWith('vod:'), `focused ${f.item}`);
    assert.equal(f.visible, true);
  });

  t('the d-pad reaches every zone: hero, chips, rail tabs, settings, and comes back', async (app) => {
    const seen = new Set();
    let f = await focus(app);
    seen.add(f.zone);
    f = await pressUntil(app, 'Up', 'hero');
    assert.equal(f.zone, 'hero', 'Up from the cards reaches the hero buttons');
    assert.ok(['play', 'fav', 'swap'].includes(f.hero));
    f = await pressUntil(app, 'Up', 'groups');
    assert.equal(f.zone, 'groups', 'Up from the hero reaches the category chips');
    seen.add('groups');
    // Left from the first chip lands on the rail.
    f = await pressUntil(app, 'Left', 'rail', 30);
    assert.equal(f.zone, 'rail', 'Left reaches the navigation rail');
    const railIds = new Set();
    for (const key of [...Array(8).fill('Up'), ...Array(10).fill('Down')]) {
      f = await press(app, key);
      if (f.zone === 'rail') railIds.add(f.text.replace(/\d+$/, '') || f.id);
    }
    assert.ok(railIds.size >= 6, `rail entries visited: ${[...railIds].join(', ')}`);
    f = await pressUntil(app, 'Right', 'list', 6).then((x) => (x.zone === 'groups' || x.zone === 'list' || x.zone === 'hero' ? x : press(app, 'Right')));
    assert.ok(['groups', 'list', 'hero'].includes(f.zone), `Right from the rail returns to the content (${f.zone})`);
    assert.ok(f.visible);
  });

  t('a long walk with every arrow keeps exactly one visible focus and never gets stuck', async (app) => {
    await app.tap(app.chip('All')); // several rows of cards: a richer layout to walk through
    await app.page.waitForFunction(() => document.querySelectorAll('#list .row-sec').length > 3);
    await app.press('Down');
    const dirs = ['Down', 'Down', 'Right', 'Right', 'Down', 'Left', 'Up', 'Right', 'Down', 'Down', 'Left', 'Left', 'Up', 'Up', 'Right'];
    const visited = new Set();
    let stuckRun = 0;
    let last = sig(await focus(app));
    for (let round = 0; round < 6; round++) {
      for (const key of dirs) {
        const f = await press(app, key);
        assert.ok(f, `a focus exists after ${key}`);
        assert.equal(f.count, 1, `exactly one focused element after ${key}`);
        assert.equal(f.visible, true, `the focus is on screen after ${key}: ${sig(f)}`);
        visited.add(sig(f));
        const now = sig(f);
        stuckRun = now === last ? stuckRun + 1 : 0;
        assert.ok(stuckRun < 8, `eight presses in a row moved nothing (${now})`);
        last = now;
      }
    }
    assert.ok(visited.size >= 12, `the walk visited ${visited.size} different targets`);
  });

  t('Enter on a card plays it full screen, and Back unwinds: fullscreen, player, then the exit prompt', async (app) => {
    const first = (await focus(app)).item;
    await app.press('Enter');
    await app.waitPlaying({ minTime: 1 });
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs'), null, { timeout: 8000 });
    assert.equal(await app.isPlayerOpen(), true);

    await app.press('Back');
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs'), null, { timeout: 5000 });
    assert.equal(await app.isPlayerOpen(), true, 'the first Back only leaves fullscreen');

    await app.sleep(300); // the app ignores a second Back within 250 ms
    await app.press('Back');
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 5000 });
    const f = await focus(app);
    assert.equal(f.item, first, 'the focus is back on the card that was played');

    await app.sleep(300);
    await app.press('Back');
    await app.page.waitForSelector('#tvExitDlg[open]', { timeout: 5000 });
    assert.equal((await focus(app)).id, 'tvExitCancel', 'the exit prompt defaults to Cancel');
    await app.sleep(300);
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('tvExitDlg').open);
    assert.ok((await app.snapshot()).cards > 0, 'still in the app');
  });

  t('Enter on a rail tab switches section and the focus stays usable', async (app) => {
    await pressUntil(app, 'Left', 'rail', 30);
    await navigateTo(app, '#rail .sec[data-sec="series"]');
    await app.press('Enter');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    const f = await focus(app);
    assert.ok(f && f.visible, 'a focus exists after the section changed');
    assert.equal(f.count, 1);
  });

  t('the blue button cycles the sections', async (app) => {
    const order = ['history', 'vod', 'series', 'live'];
    let at = order.indexOf(await app.activeSection());
    for (let i = 0; i < 5; i++) {
      await app.press('Blue');
      at = (at + 1) % order.length;
      await app.page.waitForFunction((want) => document.querySelector('#sections .sec.on')?.dataset.sec === want, order[at]);
      assert.equal(await app.evaluate(() => document.querySelectorAll('.tv-focus').length), 1);
    }
  });

  t('the on-screen keyboard is typed with the d-pad and Enter, and Done shows the results', async (app) => {
    await app.press('Green');
    await app.page.waitForSelector('#vkbdDlg[open]');
    const f = await focus(app);
    assert.equal(f.zone, 'dialog:vkbdDlg');
    await typeWithRemote(app, 'night');
    assert.equal(await preview(app), 'night');
    await app.press('Green'); // Done
    await app.page.waitForFunction(() => !document.getElementById('vkbdDlg').open);
    await app.page.waitForFunction(() => document.querySelector('#list .row-title')?.textContent.includes('Results for'), null, { timeout: 10000 });
    assert.equal(await app.evaluate(() => document.querySelector('#q').value), 'night');
    assert.ok((await app.cardTitles()).includes('Midnight Harbor'));
    assert.equal((await focus(app)).zone, 'list', 'focus lands on the first result');
  });

  t('keyboard colour keys: red deletes, yellow adds a space, blue switches to Arabic', async (app) => {
    await app.press('Green');
    await app.page.waitForSelector('#vkbdDlg[open]');
    await typeWithRemote(app, 'ab');
    await app.press('Red');
    assert.equal(await preview(app), 'a');
    await app.press('Yellow');
    assert.equal(await preview(app), 'a ');
    await app.press('Blue');
    await app.page.waitForSelector('#vkGrid [data-vk-char="ب"]');
    await navigateTo(app, '#vkGrid [data-vk-char="ب"]');
    await app.press('Enter');
    assert.equal(await preview(app), 'a ب');
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('vkbdDlg').open);
  });

  t('Settings traps the focus inside the dialog and Back closes it', async (app) => {
    await pressUntil(app, 'Left', 'rail', 30);
    await navigateTo(app, '#settingsBtn');
    await app.press('Enter');
    await app.page.waitForSelector('#settingsDlg[open]');
    for (const key of ['Down', 'Down', 'Up', 'Right', 'Left', 'Down', 'Down', 'Down', 'Up', 'Up', 'Right', 'Down']) {
      const f = await press(app, key);
      assert.ok(f && f.zone === 'dialog:settingsDlg', `focus stays in the dialog after ${key}: ${f && f.zone}`);
    }
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('settingsDlg').open);
    assert.ok((await focus(app)).visible, 'focus returns to the page');
  });

  t('in fullscreen the arrows seek, Enter pauses and the bar shows', async (app) => {
    await app.press('Enter');
    await app.waitPlaying({ minTime: 2 });
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs'));
    const before = (await app.video()).currentTime;
    await app.press('Right');
    await app.page.waitForFunction((t0) => document.querySelector('#v').currentTime >= t0 + 8, before, { timeout: 5000 });
    await app.press('Left');
    await app.page.waitForFunction((t0) => document.querySelector('#v').currentTime < t0 + 8, before, { timeout: 5000 });
    await app.press('Enter');
    await app.page.waitForFunction(() => document.querySelector('#v').paused, null, { timeout: 5000 });
    assert.equal(await app.evaluate(() => getComputedStyle(document.querySelector('#fsCtrlBar')).opacity !== '0' || document.querySelector('#fsCtrlBar').classList.contains('show')), true, 'the control bar is visible while paused');
    await app.press('Enter');
    await app.page.waitForFunction(() => !document.querySelector('#v').paused, null, { timeout: 5000 });
  });

  t('CH+ and CH- zap between channels', async (app) => {
    for (let i = 0; i < 4 && (await app.activeSection()) !== 'live'; i++) await app.press('Blue');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await app.tap('#list .ch');
    await app.page.waitForFunction(() => !document.body.classList.contains('no-media'));
    const name = () => app.evaluate(() => document.querySelector('#title').textContent.trim());
    const first = await name();
    await app.press('ChDown');
    await app.page.waitForFunction((was) => document.querySelector('#title').textContent.trim() !== was, first, { timeout: 8000 });
    const second = await name();
    assert.notEqual(second, first);
    await app.press('ChUp');
    await app.page.waitForFunction((was) => document.querySelector('#title').textContent.trim() !== was, second, { timeout: 8000 });
    assert.equal(await name(), first);
  });

  t('opening a series moves the focus to its Back button and Back returns to the series card', async (app) => {
    for (let i = 0; i < 4 && (await app.activeSection()) !== 'series'; i++) await app.press('Blue');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
    await navigateTo(app, '#list .ch');
    const card = await focus(app);
    assert.ok(card.item.startsWith('series:'), `focus on a series card (${card.item})`);
    await app.press('Enter');
    await app.page.waitForFunction(() => !document.querySelector('#seriesNav').hidden);
    assert.equal((await focus(app)).id, 'backSeries');
    await app.sleep(300);
    await app.press('Back');
    await app.page.waitForFunction(() => document.querySelector('#seriesNav').hidden);
    assert.equal((await focus(app)).item, card.item, 'the series card has the focus again');
  });

  t('the focus survives a re-render (toggling a favorite with red)', async (app) => {
    const before = await focus(app);
    await app.press('Red');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').length === 1);
    const after = await focus(app);
    assert.ok(after && after.count === 1 && after.visible, 'a visible focus remains');
    assert.equal(after.item, before.item, 'on the same card');
  });

  t('a re-render behind the exit prompt does not strand the focus when the prompt closes', {
    test: { todo: 'js/app.js DialogManager afterClose: when the element that had the focus before the dialog is gone (a render ran behind it, e.g. the background catalog refresh), nothing takes the focus, so the ring stays on the hidden button of the closed dialog' }
  }, async (app) => {
    await app.press('Back');
    await app.page.waitForSelector('#tvExitDlg[open]');
    await app.evaluate(() => render());
    await app.sleep(350);
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('tvExitDlg').open);
    const f = await focus(app);
    assert.ok(f && f.count === 1 && f.visible, `the focus ring should be on something visible: ${JSON.stringify(f)}`);
  });

  t('colour keys do not act on the page behind a dialog', {
    test: { todo: 'js/app.js keydown: the colour-key handler runs before the modal-dialog check, so Blue cycles the section and moves the focus out of the exit prompt (Green/Yellow open more dialogs on top, Red toggles a favourite behind it)' }
  }, async (app) => {
    const section = await app.activeSection();
    await app.press('Back');
    await app.page.waitForSelector('#tvExitDlg[open]');
    await app.sleep(350);
    await app.press('Blue');
    assert.equal(await app.activeSection(), section, 'the section behind the dialog changed');
    assert.equal((await focus(app)).zone, 'dialog:tvExitDlg', 'the focus left the dialog');
  });

  t('hero: Left and Right switch the pick while the hero is focused', async (app) => {
    await pressUntil(app, 'Up', 'hero');
    const swap = await app.evaluate(() => Boolean(document.querySelector('#list [data-hero="swap"]')));
    assert.ok(swap, 'the hero has its picker');
    const title = () => app.evaluate(() => document.querySelector('#heroBanner .hero-title').textContent.trim());
    const first = await title();
    await app.evaluate(() => document.querySelector('#list [data-hero="swap"]').focus());
    // Focus the pager the way the remote does: Down from Play/Favorite reaches it.
    let f = await focus(app);
    for (let i = 0; i < 4 && (!f || f.hero !== 'swap'); i++) f = await press(app, 'Down');
    if (!f || f.hero !== 'swap') f = await pressUntil(app, 'Up', 'hero');
    await app.press('Right');
    await app.page.waitForFunction((was) => document.querySelector('#heroBanner .hero-title').textContent.trim() !== was, first, { timeout: 5000 });
    assert.notEqual(await title(), first);
  });
});
