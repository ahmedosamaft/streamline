'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('../helpers/load-script');
const { FakeElement, FakeDialog } = require('../helpers/fake-dom');

const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

/** Loads events + platform + dialogs with the given dialogs registered in a fake document. */
function setup({ ua, ids = [] } = {}) {
  const dialogs = Object.fromEntries(ids.map((id) => [id, new FakeDialog(id)]));
  const document = { getElementById: (id) => dialogs[id] || null, createElement: (tag) => new FakeElement(tag) };
  const win = loadScripts(['js/platform.js', 'js/events.js', 'js/dialogs.js'], { navigator: ua ? { userAgent: ua } : {}, document });
  const emitted = [];
  win.Events.on('dialog:open', (d) => emitted.push(['open', d.id]));
  win.Events.on('dialog:close', (d) => emitted.push(['close', d.id]));
  return { win, DM: win.DialogManager, dialogs, emitted };
}

describe('DialogManager (modal presenter)', () => {
  test('open shows the dialog, emits dialog:open and runs beforeOpen/afterOpen once', () => {
    const { DM, dialogs, emitted } = setup({ ids: ['dlg'] });
    const calls = [];
    DM.configure({ beforeOpen: (d) => calls.push(['before', d.id]), afterOpen: (d, f) => calls.push(['after', d.id, f]) });
    DM.open(dialogs.dlg, 'focus-me');
    assert.equal(DM.isOpen(dialogs.dlg), true);
    assert.deepEqual(dialogs.dlg.calls, ['showModal']);
    assert.deepEqual(emitted, [['open', 'dlg']]);
    assert.deepEqual(calls, [['before', 'dlg'], ['after', 'dlg', 'focus-me']]);
  });

  test('opening an already open dialog only re-runs afterOpen (focus), not the show or the events', () => {
    const { DM, dialogs, emitted } = setup({ ids: ['dlg'] });
    const calls = [];
    DM.configure({ beforeOpen: () => calls.push('before'), afterOpen: () => calls.push('after') });
    DM.open(dialogs.dlg);
    DM.open(dialogs.dlg);
    assert.deepEqual(dialogs.dlg.calls, ['showModal']);
    assert.deepEqual(emitted, [['open', 'dlg']]);
    assert.deepEqual(calls, ['before', 'after', 'after']);
  });

  test('close hides, emits dialog:close and runs afterClose; closing a closed dialog does nothing', () => {
    const { DM, dialogs, emitted } = setup({ ids: ['dlg'] });
    const calls = [];
    DM.configure({ afterClose: (d) => calls.push(d.id) });
    DM.close(dialogs.dlg);
    assert.deepEqual(emitted, []);
    DM.open(dialogs.dlg);
    DM.close(dialogs.dlg);
    assert.equal(DM.isOpen(dialogs.dlg), false);
    assert.deepEqual(emitted, [['open', 'dlg'], ['close', 'dlg']]);
    assert.deepEqual(calls, ['dlg']);
  });

  test('null dialogs are ignored by open/close and isOpen is false', () => {
    const { DM } = setup();
    DM.configure({});
    assert.doesNotThrow(() => { DM.open(null); DM.close(null); });
    assert.equal(DM.isOpen(null), false);
  });

  test('a browser without <dialog>.showModal falls back to the open attribute', () => {
    const { DM } = setup();
    DM.configure({});
    const d = new FakeElement('div', { id: 'legacy' });
    d.open = false;
    DM.open(d);
    assert.equal(DM.isOpen(d), true);
    DM.close(d);
    assert.equal(DM.isOpen(d), false);
  });

  test('showModal throwing (e.g. detached node) still opens the dialog', () => {
    const { DM } = setup();
    DM.configure({});
    const d = new FakeDialog('x');
    d.showModal = () => { throw new Error('InvalidStateError'); };
    DM.open(d);
    assert.equal(DM.isOpen(d), true);
  });

  test('active() is the highest-priority open dialog according to the configured order', () => {
    const { DM, dialogs } = setup({ ids: ['vkbdDlg', 'dlg', 'settingsDlg'] });
    DM.configure({ order: ['vkbdDlg', 'dlg', 'settingsDlg'] });
    assert.equal(DM.active(), null);
    DM.open(dialogs.settingsDlg);
    assert.equal(DM.active().id, 'settingsDlg');
    DM.open(dialogs.dlg);
    assert.equal(DM.active().id, 'dlg');
    DM.open(dialogs.vkbdDlg);
    assert.equal(DM.active().id, 'vkbdDlg');
    DM.close(dialogs.vkbdDlg);
    assert.equal(DM.active().id, 'dlg');
  });

  test('desktop and TV profiles keep every dialog a centred modal', () => {
    const { DM, dialogs } = setup({ ids: ['dlg'] });
    DM.configure({});
    DM.open(dialogs.dlg);
    assert.equal(dialogs.dlg.classList.contains('page'), false);
    assert.equal(dialogs.dlg.querySelector(':scope>.page-bar'), null);
  });
});

describe('DialogManager (mobile page presenter)', () => {
  test('dialogs become full-screen pages with a titled app bar and a back button', () => {
    const { DM, dialogs } = setup({ ua: MOBILE_UA, ids: ['settingsDlg'] });
    DM.configure({});
    const h3 = new FakeElement('h3');
    h3.textContent = 'Settings';
    dialogs.settingsDlg.append(h3);
    DM.open(dialogs.settingsDlg);
    assert.equal(dialogs.settingsDlg.classList.contains('page'), true);
    const bar = dialogs.settingsDlg.querySelector(':scope>.page-bar');
    assert.ok(bar, 'page bar added');
    assert.equal(bar.querySelector('.page-title').textContent, 'Settings');
    assert.equal(dialogs.settingsDlg.children[0], bar, 'bar is the first child');
    bar.querySelector('.page-back').click();
    assert.equal(DM.isOpen(dialogs.settingsDlg), false, 'back button closes the page');
  });

  test('the page bar is built once however often the dialog is opened', () => {
    const { DM, dialogs } = setup({ ua: MOBILE_UA, ids: ['dlg'] });
    DM.configure({});
    DM.open(dialogs.dlg);
    DM.close(dialogs.dlg);
    DM.open(dialogs.dlg);
    assert.equal(dialogs.dlg.children.filter((c) => c.classList.contains('page-bar')).length, 1);
  });

  test('the title falls back to aria-label when there is no heading', () => {
    const { DM, dialogs } = setup({ ua: MOBILE_UA });
    DM.configure({});
    const d = new FakeDialog('vkbdDlg2', { 'aria-label': 'On-Screen Keyboard' });
    DM.open(d);
    assert.equal(d.querySelector('.page-title').textContent, 'On-Screen Keyboard');
  });

  test('the on-screen keyboard, select list and exit prompt stay small overlays on mobile', () => {
    const { DM, dialogs } = setup({ ua: MOBILE_UA, ids: ['vkbdDlg', 'tvSelectDlg', 'tvExitDlg'] });
    DM.configure({});
    for (const d of Object.values(dialogs)) {
      DM.open(d);
      assert.equal(d.classList.contains('page'), false, d.id);
    }
  });
});
