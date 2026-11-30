'use strict';
/* TV remote navigation must feel exactly like the one polished on a real TV. These scripted key walks over every screen
 * (home rows, 500-card grid, history, series, live list, player list, dialogs, on-screen keyboard) are compared with a
 * golden trace recorded from the pre-optimisation implementation: the same keys must land on the same elements.
 *
 *   SL_RECORD=1 node tests/e2e/run.js --file player-tvnav --root <old checkout>   rewrites tests/fixtures/player-dpad-traces.json */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness');

const GOLDEN = path.join(__dirname, '..', 'fixtures', 'player-dpad-traces.json');
const RECORD = process.env.SL_RECORD === '1';
const golden = !RECORD && fs.existsSync(GOLDEN) ? JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) : {};
const recorded = {};

/** Deterministic key walk: a small LCG picks Up/Down/Left/Right, so every run presses the same keys. */
function walk(seed, length, keys = ['Up', 'Down', 'Left', 'Right']) {
  let s = seed >>> 0;
  const out = [];
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out.push(keys[(s >>> 16) % keys.length]);
  }
  return out;
}

const DESCRIBE = () => {
  const el = tvFocusedEl;
  if (!el) return '(none)';
  const d = el.dataset || {};
  const id = d.itemId || d.hero || d.g || d.sn || d.sec || d.vkChar || d.vkAct || d.vkSet || d.tvOptIdx || d.subId || el.id || '';
  const cls = (el.className && String(el.className).split(/\s+/)[0]) || '';
  return `${el.tagName.toLowerCase()}#${id}.${cls}${id ? '' : ':' + (el.textContent || '').trim().slice(0, 14)}`;
};

describe('TV D-pad navigation matches the golden traces', () => {
  let stack;
  let browser;
  let app;

  before(async () => {
    stack = await h.startStack({ size: 'default' });
    browser = await h.launchBrowser();
    app = await h.openApp({ profile: 'tv', stack, browser });
  });
  after(async () => {
    if (RECORD) {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
      fs.writeFileSync(GOLDEN, JSON.stringify(recorded, null, 0));
    }
    if (app) await app.close();
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });

  async function trace(name, keys) {
    const seen = [await app.evaluate(DESCRIBE)];
    for (const key of keys) {
      await app.press(key);
      seen.push(await app.evaluate(DESCRIBE));
    }
    if (RECORD) {
      recorded[name] = { keys, focus: seen };
      return;
    }
    const want = golden[name];
    assert.ok(want, `no golden trace "${name}" (record one with SL_RECORD=1 against the reference checkout)`);
    assert.deepEqual(want.keys, keys, 'the key script changed');
    const firstDiff = seen.findIndex((f, i) => f !== want.focus[i]);
    assert.equal(firstDiff, -1, `focus diverged after key #${firstDiff} (${keys[firstDiff - 1]}): got ${seen[firstDiff]}, expected ${want.focus[firstDiff]}`);
  }

  const reset = async () => {
    await app.evaluate(() => {
      for (const d of document.querySelectorAll('dialog[open]')) closeDialogModal(d);
      if (cur) closePlayer();
      document.getElementById('q').value = '';
      sec = 'vod'; groupBySec = { live: 'All', vod: 'All', series: 'All', history: 'All' }; activeSeries = null;
      render();
      document.getElementById('list').scrollTop = 0;
      setTvFocus(document.querySelector('#list [data-hero="play"]') || document.querySelector('#list .ch'));
    });
    await app.sleep(150);
  };

  test('home rows: hero, category chips, poster rows, rail', async () => {
    await reset();
    await trace('home', walk(11, 160));
  });

  test('grid of 500 search results', async () => {
    await reset();
    await app.search('a');
    assert.equal(await app.cardCount(), 500);
    await app.evaluate(() => { setTvFocus(document.querySelector('#list .ch.card')); });
    await trace('grid500', [...walk(12, 140), ...Array(30).fill('Right'), ...Array(30).fill('Down'), ...Array(12).fill('Left'), ...Array(40).fill('Up')]);
    await app.clearSearch();
  });

  test('a small result set and the empty state', async () => {
    await reset();
    await app.search('night');
    await app.evaluate(() => { setTvFocus(document.querySelector('#list .ch.card') || document.querySelector('#list .ch')); });
    await trace('grid-small', walk(13, 80));
    await app.search('zzzzqqqq');
    await app.evaluate(() => { setTvFocus(document.querySelector('#list .empty button') || document.querySelector('#groups .g') || document.querySelector('#rail .sec')); });
    await trace('grid-empty', walk(14, 40));
    await app.clearSearch();
  });

  test('watch history list with star and delete buttons', async () => {
    await reset();
    for (let i = 0; i < 6; i++) {
      await app.evaluate((n) => { play(catalog.vod[n]); }, i);
      await app.waitPlaying({ minTime: 0.05 });
      await app.evaluate(() => closePlayer());
    }
    await app.evaluate(() => { sec = 'history'; render(); setTvFocus(document.querySelector('#list .ch')); });
    await app.sleep(200);
    await trace('history', walk(15, 120));
  });

  test('a series: back bar, seasons, episode list', async () => {
    await reset();
    await app.evaluate(() => { sec = 'series'; openSeries(catalog.series[0]); });
    await app.waitFor(() => document.querySelectorAll('#list .ch').length > 3, null, { timeout: 20000 });
    await app.evaluate(() => setTvFocus(document.querySelector('#backSeries') || document.querySelector('#list .ch')));
    await trace('series', walk(16, 100));
    await app.evaluate(() => { activeSeries = null; render(); });
  });

  test('live channels', async () => {
    await reset();
    await app.evaluate(() => { sec = 'live'; render(); document.getElementById('list').scrollTop = 0; setTvFocus(document.querySelector('#list .ch')); });
    await trace('live', walk(17, 100));
  });

  test('vertical list while a player is open', async () => {
    await reset();
    await app.evaluate(() => { play(catalog.vod[3]); });
    await app.waitPlaying({ minTime: 0.2 });
    await app.evaluate(() => setTvFocus(document.querySelector('#list .ch.on') || document.querySelector('#list .ch') || document.getElementById('stage')));
    await trace('player-list', walk(18, 120));
    await app.evaluate(() => closePlayer());
  });

  test('dialogs: settings, login form, subtitles, on-screen keyboard, option picker', async () => {
    await reset();
    await app.evaluate(() => openDialogModal(document.getElementById('settingsDlg'), document.getElementById('addBtn')));
    await trace('dlg-settings', walk(19, 60));
    await app.evaluate(() => { closeDialogModal(document.getElementById('settingsDlg')); openDialogModal(document.getElementById('dlg')); });
    await trace('dlg-login', walk(20, 60));
    await app.evaluate(() => { closeDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('q')); });
    await trace('vkbd', walk(21, 80));
    await app.evaluate(() => closeVirtualKeyboard(false));
    await app.evaluate(() => { play(catalog.vod[2]); });
    await app.waitPlaying({ minTime: 0.2 });
    await app.evaluate(() => { openSubDialog(); });
    await app.sleep(300);
    await trace('dlg-subs', walk(22, 60));
    await app.evaluate(() => { closeDialogModal(document.getElementById('subDlg')); closePlayer(); });
    await app.evaluate(() => { const s = document.getElementById('ua'); openTvSelectPicker(s); });
    await trace('dlg-select', walk(23, 30, ['Up', 'Down']));
    await app.evaluate(() => closeDialogModal(document.getElementById('tvSelectDlg')));
  });
});
