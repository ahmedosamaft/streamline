'use strict';
/* TV: a dialog that closes always hands the focus to something that can be seen (the same card when it is still there, else the
 * first card or chip), and an open dialog owns the remote: colour, transport and channel keys do nothing to the page behind it.
 * Covers every dialog, a dialog over a dialog (the on-screen keyboard over "+ Playlist"), a render running behind the dialog (the
 * background catalog refresh does exactly that), a title playing under the dialog and a search that is still waiting for its
 * pause when the keyboard closes (the seeded TV monkey found that one). TV profile only. */

const assert = require('node:assert/strict');
const R = require('../helpers/robust');
const { suite } = require('../helpers/suite');

const FOCUS = () => {
  const all = document.querySelectorAll('.tv-focus');
  const el = all[0];
  if (!el) return { count: 0 };
  const r = el.getBoundingClientRect();
  const dlg = el.closest('dialog');
  return {
    count: all.length,
    zone: dlg ? `dialog:${dlg.id}` : el.closest('#list') ? 'list' : el.closest('#groups') ? 'groups' : 'page',
    item: el.dataset.itemId || '',
    visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden',
    inClosedDialog: Boolean(dlg) && !dlg.open
  };
};
const focus = (app) => app.evaluate(FOCUS);

/** The ring and the list under it: `below` is how far past the first screen the ring's card sits (positive: a list scrolled to the top hides it). */
const ring = (app) => app.evaluate(() => {
  const el = document.querySelector('.tv-focus');
  const list = document.querySelector('#list');
  const r = el.getBoundingClientRect();
  return {
    count: document.querySelectorAll('.tv-focus').length,
    item: el.dataset.itemId || '',
    visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
    below: Math.round(r.top - list.getBoundingClientRect().top + list.scrollTop - list.clientHeight),
    scroll: list.scrollTop
  };
});

/** The search box waits for a pause after a key before it draws its results (SEARCH_DEBOUNCE). The pause is held here so that the
 *  test, not the clock, decides when it ends: releaseSearchPause runs the searches the app has not cancelled meanwhile. */
const holdSearchPause = (app) => app.evaluate(() => {
  const PAUSE = 4321;
  const held = new Map();
  const realSet = window.setTimeout;
  const realClear = window.clearTimeout;
  let n = 0;
  SEARCH_DEBOUNCE.base = PAUSE;
  SEARCH_DEBOUNCE.max = PAUSE;
  window.setTimeout = (fn, ms, ...args) => {
    if (ms !== PAUSE) return realSet.call(window, fn, ms, ...args);
    const id = `held-${++n}`;
    held.set(id, () => fn(...args));
    return id;
  };
  window.clearTimeout = (id) => { if (!held.delete(id)) realClear.call(window, id); };
  window.releaseSearchPause = () => {
    const searches = [...held.values()];
    held.clear();
    searches.forEach((run) => run());
    return searches.length;
  };
});
const releaseSearchPause = (app) => app.evaluate(() => window.releaseSearchPause());

/** Everything a key pressed behind a dialog could change. */
const snapshot = (app) => app.evaluate(() => {
  const v = document.querySelector('#v');
  const ring = document.querySelector('.tv-focus');
  const dlg = ring && ring.closest('dialog');
  return {
    section: document.querySelector('#sections .sec.on')?.dataset.sec,
    favourites: JSON.parse(localStorage.getItem('fav') || '[]').length,
    playing: cur ? cur.name : '',
    paused: v.paused,
    time: Math.round(v.currentTime),
    dialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.id).join(),
    focusIn: dlg ? dlg.id : ring ? 'page' : 'none'
  };
});

const OPEN = {
  settings: () => openDialogModal(document.getElementById('settingsDlg'), document.getElementById('addBtn')),
  logs: () => openLogs(),
  subtitles: () => openSubDialog(),
  exit: () => openDialogModal(document.getElementById('tvExitDlg'), document.getElementById('tvExitCancel')),
  playlist: () => openDialogModal(document.getElementById('dlg'))
};
const DIALOG_ID = { settings: 'settingsDlg', logs: 'logDlg', subtitles: 'subDlg', exit: 'tvExitDlg', playlist: 'dlg' };
const REMOTE_KEYS = ['Red', 'Green', 'Yellow', 'Blue', 'Play', 'Pause', 'Stop', 'FastForward', 'Rewind', 'ChUp', 'ChDown'];

suite('tv-dialogs', { profiles: ['tv'] }, ({ t }) => {
  for (const name of Object.keys(OPEN)) {
    t(`${name}: closing it after the list was rendered behind it puts the focus back on the same card`, async (app) => {
      const before = await focus(app);
      assert.ok(before.item, 'a card has the focus to start with');
      await app.evaluate(OPEN[name]);
      await app.page.waitForFunction((id) => document.getElementById(id).open, DIALOG_ID[name]);
      assert.match((await focus(app)).zone, /^dialog:/, 'the focus moved into the dialog');
      await app.evaluate(() => render());
      await app.sleep(150);
      await app.press('Back');
      await app.page.waitForFunction((id) => !document.getElementById(id).open, DIALOG_ID[name]);
      const after = await focus(app);
      assert.equal(after.count, 1, 'exactly one focus ring');
      assert.equal(after.visible, true, 'the ring is on something that can be seen');
      assert.equal(after.inClosedDialog, false, 'not on a button of the closed dialog');
      assert.equal(after.item, before.item, 'on the same title as before the dialog');
    });
  }

  t('a dialog over a dialog: the keyboard closes onto its input, the playlist dialog onto the card, with a render behind both', async (app) => {
    const card = (await focus(app)).item;
    await app.evaluate(OPEN.playlist);
    await app.page.waitForFunction(() => document.getElementById('dlg').open);
    await app.evaluate(() => setTvFocus(document.getElementById('xu'))); // the dialog starts on Load once the login is filled in
    await app.press('Enter'); // OK on a text field opens the on-screen keyboard
    await app.page.waitForFunction(() => document.getElementById('vkbdDlg').open);
    await app.evaluate(() => render());
    await app.sleep(150);
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('vkbdDlg').open);
    const input = await focus(app);
    assert.deepEqual([input.count, input.visible, input.zone], [1, true, 'dialog:dlg'], `the keyboard hands the focus back into the dialog: ${JSON.stringify(input)}`);
    await app.sleep(350);
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('dlg').open);
    const after = await focus(app);
    assert.deepEqual([after.count, after.visible, after.inClosedDialog, after.item], [1, true, false, card]);
  });

  t('when nothing of the old place is left the ring goes to the first card, never to the closed dialog', async (app) => {
    await app.evaluate(OPEN.exit);
    await app.page.waitForFunction(() => document.getElementById('tvExitDlg').open);
    // the whole list is replaced by an empty view and back: neither the card nor its item id exist any more
    await app.evaluate(() => { document.querySelector('#list').innerHTML = ''; });
    await app.sleep(150);
    await app.press('Back');
    await app.page.waitForFunction(() => !document.getElementById('tvExitDlg').open);
    const after = await focus(app);
    assert.equal(after.count, 1);
    assert.equal(after.inClosedDialog, false);
    assert.equal(after.visible, true, `the focus is on something visible: ${JSON.stringify(after)}`);
    assert.notEqual(after.zone, 'list', 'the list is empty, so the ring is on a chip or a button');
  });

  for (const name of Object.keys(OPEN)) {
    t(`${name}: colour, transport and channel keys do nothing to the page behind it while a title plays`, async (app) => {
      await app.search('Midnight Harbor');
      await app.tap(app.card('Midnight Harbor'));
      await app.waitPlaying({ minTime: 1 });
      await app.evaluate(OPEN[name]);
      await app.page.waitForFunction((id) => document.getElementById(id).open, DIALOG_ID[name]);
      await app.sleep(300);
      const before = await snapshot(app);
      assert.equal(before.dialogs, DIALOG_ID[name]);
      assert.equal(before.paused, false, 'the title is playing');
      for (const key of REMOTE_KEYS) {
        await app.press(key);
        await app.sleep(60);
        const now = await snapshot(app);
        // the playing position moves on by itself: a seek or a stop would show as a jump or as no title
        const changed = Object.keys(before).filter((k) => k !== 'time' && now[k] !== before[k]).map((k) => `${k}: ${before[k]} -> ${now[k]}`);
        assert.deepEqual(changed, [], `${key} changed something behind the ${name} dialog`);
        assert.ok(Math.abs(now.time - before.time) <= 4, `${key} moved the playing position (${before.time} -> ${now.time})`);
      }
      await app.evaluate((id) => closeDialogModal(document.getElementById(id)), DIALOG_ID[name]);
      await app.sleep(200);
      await app.press('Pause');
      await app.page.waitForFunction(() => document.querySelector('#v').paused, null, { timeout: 4000 });
    });
  }

  t('the on-screen keyboard keeps its own colour keys and none of them reaches the page behind it', async (app) => {
    const before = await snapshot(app);
    await app.press('Green'); // opens the keyboard for the search box
    await app.page.waitForFunction(() => document.getElementById('vkbdDlg').open);
    await app.press('a');
    await app.press('b');
    const preview = () => app.evaluate(() => document.querySelector('#vkPreviewTxt').textContent);
    assert.equal(await preview(), 'ab');
    await app.press('Red'); // delete
    assert.equal(await preview(), 'a');
    await app.press('Yellow'); // space
    assert.equal(await preview(), 'a ');
    const lang = () => app.evaluate(() => vkState.lang);
    const first = await lang();
    await app.press('Blue'); // keyboard language
    assert.notEqual(await lang(), first);
    const during = await snapshot(app);
    assert.equal(during.section, before.section, 'Blue did not cycle the section');
    assert.equal(during.favourites, before.favourites, 'Red did not toggle a favourite');
    assert.equal(during.dialogs, 'vkbdDlg', 'Green and Yellow opened nothing else');
    await app.press('Green'); // done
    await app.page.waitForFunction(() => !document.getElementById('vkbdDlg').open);
    const after = await focus(app);
    assert.deepEqual([after.count, after.visible, after.inClosedDialog], [1, true, false]);
  });

  t('CH+ and CH- with the ring low in the list: it follows the playing channel and stays in view', { allow: R.PLAYER_NOISE }, async (app) => {
    await app.section('live');
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 20, null, { timeout: 15000 });
    await app.tap(app.page.locator('#list .ch').first());
    await app.waitPlaying({ minTime: 0.3, timeout: 40000 });
    await app.press('Back'); // out of the fullscreen the TV starts a title in: it plays on beside the list
    await app.sleep(400);
    await app.press('Right'); // into the list
    for (let i = 0; i < 14; i++) await app.press('Down');
    const low = await focus(app);
    assert.ok(low.item && low.visible, 'the ring is on a row lower in the list');
    for (const key of ['ChDown', 'ChDown', 'ChDown', 'ChUp']) {
      await app.press(key);
      await app.sleep(450);
      const f = await focus(app);
      assert.deepEqual([f.count, f.visible], [1, true], `after ${key} the ring is in view: ${JSON.stringify(f)}`);
      assert.equal(f.item, await app.evaluate(() => cur && cur.id), `after ${key} the ring is on the channel that plays`);
    }
  });

  t('closing a title whose row is not in the list any more leaves the ring on something visible', async (app) => {
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
    await app.evaluate(() => { document.querySelector('#q').value = 'no such title anywhere'; }); // the list is drawn from this when the title closes
    await app.press('Back'); // leaves fullscreen
    await app.sleep(400);
    await app.press('Back'); // closes the player
    await app.page.waitForFunction(() => !cur);
    await app.sleep(250);
    const f = await focus(app);
    assert.deepEqual([f.count, f.visible, f.inClosedDialog], [1, true, false], `the ring settled on something visible: ${JSON.stringify(f)}`);
  });

  t('a list that scrolled away from the ring while a key was handled: the ring is brought back into view', async (app) => {
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 10, null, { timeout: 15000 });
    for (let i = 0; i < 9; i++) await app.press('Down');
    assert.equal((await focus(app)).visible, true, 'the ring is on a lower row, in view');
    await app.evaluate(() => { document.querySelector('#list').scrollTop = 0; }); // what a list drawn again late does to the scroll position
    const lost = await focus(app);
    assert.deepEqual([lost.count, lost.visible], [1, false], 'the ring is out of view now');
    await app.press('Stop'); // any key that is not an arrow: the check runs once the key has been handled
    await app.page.waitForFunction(() => { const r = document.querySelector('.tv-focus').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }, null, { timeout: 3000 });
    assert.equal((await focus(app)).item, lost.item, 'the same card, scrolled back');
  });

  t('the keyboard closes before the search of the letter just typed has run: nothing happens later to the list under the ring', async (app) => {
    await holdSearchPause(app);
    await app.press('Green'); // the keyboard for the search box
    await app.page.waitForFunction(() => document.getElementById('vkbdDlg').open);
    await app.press('a'); // its search waits for the pause
    await app.press('Back'); // the keyboard closes before the pause is over
    await app.page.waitForFunction(() => !document.getElementById('vkbdDlg').open);
    assert.equal(await app.evaluate(() => document.querySelector('#q').value), 'a');
    for (let i = 0; i < 4; i++) await app.press('Down'); // down the results, past the first screen
    const low = await ring(app);
    assert.deepEqual([low.count, low.visible], [1, true], `the ring is in view: ${JSON.stringify(low)}`);
    assert.ok(low.below > 0, `the ring is on a card below the first screen of the results (${low.below}): a list scrolled to the top would hide it`);
    const waiting = await releaseSearchPause(app); // the pause ends: whatever the app still had waiting runs now
    const after = await ring(app);
    assert.deepEqual([after.count, after.visible, after.item, after.scroll], [1, true, low.item, low.scroll], `the ring is where it was and the list did not move: ${JSON.stringify(after)}`);
    assert.equal(waiting, 0, 'the search that was waiting ran when the keyboard closed: none is left to run later');
  });

  t('a search that runs while the ring is low in the list (typed without the keyboard): the ring is brought back into view', async (app) => {
    await app.section('series');
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 10, null, { timeout: 15000 });
    await holdSearchPause(app);
    for (let i = 0; i < 4; i++) await app.press('Down'); // down the rows of the series page
    const low = await ring(app);
    assert.deepEqual([low.count, low.visible], [1, true], `the ring is in view: ${JSON.stringify(low)}`);
    assert.ok(low.below > 0, `the ring is on a card below the first screen (${low.below})`);
    // typed without the on-screen keyboard (a hardware keyboard, the TV's own input method), so the ring is not in a dialog
    await app.evaluate(() => { const q = document.querySelector('#q'); q.value = 'a'; q.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await releaseSearchPause(app), 1, 'the search was waiting for its pause');
    const after = await ring(app);
    assert.deepEqual([after.count, after.visible], [1, true], `the ring is in view after the search: ${JSON.stringify(after)}`);
  });

  t('with no dialog open the colour keys act on the page again, and PageUp/PageDown may scroll a dialog', async (app) => {
    const start = await app.activeSection();
    await app.press('Blue');
    await app.page.waitForFunction((was) => document.querySelector('#sections .sec.on')?.dataset.sec !== was, start);
    // the key handler runs in the capture phase: a default that was prevented is what tells that it swallowed the key
    const prevented = (key) => app.evaluate((k) => { const e = new KeyboardEvent('keydown', { key: k, cancelable: true, bubbles: true }); window.dispatchEvent(e); return e.defaultPrevented; }, key);
    await app.evaluate(() => openLogs());
    await app.page.waitForFunction(() => document.getElementById('logDlg').open);
    assert.equal(await prevented('ColorF0Red'), true, 'a colour key is swallowed behind a dialog');
    assert.equal(await prevented('PageDown'), false, 'PageDown is left alone so the log can scroll');
    await app.evaluate(() => closeDialogModal(document.getElementById('logDlg')));
    assert.equal(await prevented('PageDown'), true, 'with no dialog PageDown is still a channel key');
  });
});
