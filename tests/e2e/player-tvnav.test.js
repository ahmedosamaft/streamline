'use strict';
/* TV remote navigation must feel exactly like the one polished on a real TV. The focus mover was optimised (one geometry
 * pass per key instead of three, no document-wide scans), so this test holds it to the old behaviour: the pre-optimisation
 * functions are read from git history (the sprint's base commit) and run as an oracle next to the current ones. At every
 * step of long deterministic key walks over all screens (home rows, 500-card grid, history, series, live list, player
 * list, dialogs, on-screen keyboard) both are asked where the focus would go from the same state: the answers must match.
 * Because both run on the live page, the test keeps holding while other areas change the markup or the content. */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const h = require('../helpers/harness');

const BASE_COMMIT = '6afc7bf';
const REFERENCE_FUNCTIONS = ['isElVisible', 'getFocusableCandidates', 'focusRail', 'moveInCards', 'moveTvFocus'];

/** Source of the reference functions as they were at the base commit, or null when git history is not available. */
function referenceSource() {
  let text;
  try {
    text = execFileSync('git', ['show', `${BASE_COMMIT}:js/app.js`], { cwd: h.REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  return REFERENCE_FUNCTIONS.map((name) => {
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
    if (start < 0) throw new Error(`reference function ${name} not found at ${BASE_COMMIT}`);
    let end = start;
    while (end < lines.length && lines[end] !== '}') end++; // top-level functions close with "}" in column 0
    return lines.slice(start, end + 1).join('\n');
  }).join('\n');
}
const REFERENCE = referenceSource();

/** Deterministic key walk: a small LCG picks the direction, so every run presses the same keys. */
function walk(seed, length, keys = ['Up', 'Down', 'Left', 'Right']) {
  let s = seed >>> 0;
  const out = [];
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out.push(keys[(s >>> 16) % keys.length]);
  }
  return out;
}

/** Runs in the page: where would each implementation move the focus from the current state (nothing is applied). */
const SETUP_ORACLE = (referenceFunctions) => {
  const describe = (el) => {
    if (!el) return null;
    const d = el.dataset || {};
    const id = d.itemId || d.hero || d.g || d.sn || d.sec || d.vkChar || d.vkAct || d.vkSet || d.tvOptIdx || d.subId || el.id || '';
    const index = [...document.querySelectorAll(el.tagName.toLowerCase())].indexOf(el);
    return `${el.tagName.toLowerCase()}#${id}@${index}`;
  };
  // The reference runs in its own scope so its functions shadow the current ones; only the final "apply focus" is a capturing stub.
  const reference = new Function(`
    let captured = null;
    function setTvFocus(el) { if (!el || !isElVisible(el)) return false; captured = el; return true; }
    ${referenceFunctions}
    return (dir) => { captured = null; const ret = moveTvFocus(dir); return { ret, target: captured }; };
  `)();
  const current = (dir) => {
    const real = window.setTvFocus;
    let captured = null;
    window.setTvFocus = (el) => { if (!el || !isElVisible(el)) return false; captured = el; return true; };
    try { return { ret: moveTvFocus(dir), target: captured }; } finally { window.setTvFocus = real; }
  };
  window.__oracle = (dir) => {
    const a = current(dir);
    const b = reference(dir);
    return { now: describe(a.target), was: describe(b.target), nowRet: a.ret, wasRet: b.ret, from: describe(tvFocusedEl) };
  };
};

describe('TV D-pad navigation behaves exactly like the original implementation', { skip: REFERENCE ? false : 'git history with the base commit is not available' }, () => {
  let stack;
  let browser;
  let app;
  let compared = 0;

  before(async () => {
    stack = await h.startStack({ size: 'default' });
    browser = await h.launchBrowser();
    app = await h.openApp({ profile: 'tv', stack, browser });
    await app.evaluate(SETUP_ORACLE, REFERENCE);
  });
  after(async () => {
    if (app) await app.close();
    if (browser) await browser.close().catch(() => {});
    if (stack) await stack.stop();
  });

  /** Presses the keys for real; before each press, asks both implementations where it would go and compares. */
  async function walkAndCompare(name, keys) {
    for (let i = 0; i < keys.length; i++) {
      const dir = keys[i].toLowerCase();
      // moving between hero slides redraws the hero (state), so asking twice would move it twice: let the real press do it
      const skipOracle = await app.evaluate(() => Boolean(tvFocusedEl && tvFocusedEl.dataset.hero === 'swap'));
      if (!skipOracle) {
        const o = await app.evaluate((d) => window.__oracle(d), dir);
        assert.deepEqual({ target: o.now, ret: o.nowRet }, { target: o.was, ret: o.wasRet }, `${name}: key #${i} (${keys[i]}) from ${o.from}: now ${o.now}, original ${o.was}`);
        compared++;
      }
      await app.press(keys[i]);
    }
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
    await walkAndCompare('home', walk(11, 160));
  });

  test('grid of search results at the search cap', async () => {
    await reset();
    await app.search('a');
    assert.equal(await app.cardCount(), await app.evaluate(() => Platform.profile.searchCap), 'the grid holds exactly the platform search cap');
    await app.evaluate(() => { setTvFocus(document.querySelector('#list .ch.card')); });
    await walkAndCompare('grid500', [...walk(12, 140), ...Array(30).fill('Right'), ...Array(30).fill('Down'), ...Array(12).fill('Left'), ...Array(40).fill('Up')]);
    await app.clearSearch();
  });

  test('a small result set and the empty state', async () => {
    await reset();
    await app.search('night');
    await app.evaluate(() => { setTvFocus(document.querySelector('#list .ch.card') || document.querySelector('#list .ch')); });
    await walkAndCompare('grid-small', walk(13, 80));
    await app.search('zzzzqqqq');
    await app.evaluate(() => { setTvFocus(document.querySelector('#list .empty button') || document.querySelector('#groups .g') || document.querySelector('#rail .sec')); });
    await walkAndCompare('grid-empty', walk(14, 40));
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
    await walkAndCompare('history', walk(15, 120));
  });

  test('a series: back bar, seasons, episode list', async () => {
    await reset();
    await app.evaluate(() => { sec = 'series'; openSeries(catalog.series[0]); });
    await app.waitFor(() => document.querySelectorAll('#list .ch').length > 3, null, { timeout: 20000 });
    await app.evaluate(() => setTvFocus(document.querySelector('#backSeries') || document.querySelector('#list .ch')));
    await walkAndCompare('series', walk(16, 100));
    await app.evaluate(() => { activeSeries = null; render(); });
  });

  test('live channels', async () => {
    await reset();
    await app.evaluate(() => { sec = 'live'; render(); document.getElementById('list').scrollTop = 0; setTvFocus(document.querySelector('#list .ch')); });
    await walkAndCompare('live', walk(17, 100));
  });

  test('vertical list while a player is open', async () => {
    await reset();
    await app.evaluate(() => { play(catalog.vod[3]); });
    await app.waitPlaying({ minTime: 0.2 });
    await app.evaluate(() => setTvFocus(document.querySelector('#list .ch.on') || document.querySelector('#list .ch') || document.getElementById('stage')));
    await walkAndCompare('player-list', walk(18, 120));
    await app.evaluate(() => closePlayer());
  });

  test('dialogs: settings, login form, subtitles, on-screen keyboard, option picker', async () => {
    await reset();
    await app.evaluate(() => openDialogModal(document.getElementById('settingsDlg'), document.getElementById('addBtn')));
    await walkAndCompare('dlg-settings', walk(19, 60));
    await app.evaluate(() => { closeDialogModal(document.getElementById('settingsDlg')); openDialogModal(document.getElementById('dlg')); });
    await walkAndCompare('dlg-login', walk(20, 60));
    await app.evaluate(() => { closeDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('q')); });
    await walkAndCompare('vkbd', walk(21, 80));
    await app.evaluate(() => closeVirtualKeyboard(false));
    await app.evaluate(() => { play(catalog.vod[2]); });
    await app.waitPlaying({ minTime: 0.2 });
    await app.evaluate(() => { openSubDialog(); });
    await app.sleep(300);
    await walkAndCompare('dlg-subs', walk(22, 60));
    await app.evaluate(() => { closeDialogModal(document.getElementById('subDlg')); closePlayer(); });
    await app.evaluate(() => { const s = document.getElementById('ua'); openTvSelectPicker(s); });
    await walkAndCompare('dlg-select', walk(23, 30, ['Up', 'Down']));
    await app.evaluate(() => closeDialogModal(document.getElementById('tvSelectDlg')));
  });

  test('the walks really exercised the mover', () => {
    assert.ok(compared > 700, `only ${compared} moves were compared`);
  });
});
