'use strict';
/* The TV screens that tests/e2e/design-fit-screens.test.js walks with the probes of tests/helpers/fit.js. Each screen is a state of one
 * logged-in app (kind 'main'), of a first run ('first-run'), of a crashed start ('fatal') or of a provider with hostile titles
 * ('hostile'). `go(app)` puts the app into the state from wherever the last screen left it; `reset(app)` is what it starts from. */

const LONG_AR = 'ليالي القاهرة الطويلة جدا والتي لا تنتهي أبدا في عنوان واحد طويل للغاية يتجاوز عرض الشاشة بكثير';
const LONG_EN = 'The Extraordinarily Long And Winding Title That Never Seems To End, Not Even When You Think It Has Finally Run Out Of Words';

// What the app itself stores after watching these: movies (one in progress, one finished), a channel, an episode, a long title.
const HISTORY = [
  { id: 'vod:10000', kind: 'vod', isVod: true, sId: 10000, name: 'Midnight Harbor', group: 'EN | Action', ext: 'mp4', logo: '', url: '', altUrl: '' },
  { id: 'vod:10002', kind: 'vod', isVod: true, sId: 10002, name: LONG_AR, group: 'AR | أفلام عربية', ext: 'mp4', logo: '', url: '', altUrl: '' },
  { id: 'live:500044', kind: 'live', sId: 500044, name: 'AR: Crescent Drama | الدلتا FHD', group: 'AR | قنوات عامة', ext: 'ts', logo: '', url: '', altUrl: '' },
  { id: 'ep:3000001', kind: 'episode', epId: 3000001, seriesId: 20000, seriesKey: 'series:20000', seriesName: 'Nile Detectives', season: 'Season 1', name: 'Nile Detectives S01E02 · The Arrival', group: 'EN | Drama Series', ext: 'mp4', logo: '', url: '', altUrl: '' },
  { id: 'vod:10055', kind: 'vod', isVod: true, sId: 10055, name: `Return to Marrakesh with a very very long English title that should wrap onto two lines at least ${LONG_EN}`, group: 'EN | Drama', ext: 'mp4', logo: '', url: '', altUrl: '' }
];
const now = Date.now();
const SEED = {
  watchHistory: HISTORY.map((x, i) => ({ ...x, watchedAt: now - i * 3600e3 })),
  watchProg: { 'vod:10000': { pos: 9, dur: 20, pct: 45, completed: false, updatedAt: now }, 'vod:10002': { pos: 0, dur: 20, pct: 100, completed: true, updatedAt: now } },
  fav: ['vod:10002', 'vod:10000', 'live:500044']
};

/** How each kind of screen opens the app (options of the harness' openApp). */
const OPEN = {
  main: { storage: SEED },
  'first-run': { login: 'none', ready: 'none' },
  hostile: { storage: SEED },
  fatal: {}
};

const frames = (app) => app.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const until = (app, fn, arg) => app.page.waitForFunction(fn, arg, { timeout: 15000, polling: 50 });

/** Back to the plain home screen of Movies: no dialog, no player, no series, no search, no toast. */
async function reset(app) {
  await app.evaluate(() => {
    document.querySelectorAll('.sl-toast').forEach((el) => el.remove());
    if (isDialogOpen(document.getElementById('vkbdDlg'))) closeVirtualKeyboard(false);
    for (const d of [...document.querySelectorAll('dialog[open]')]) closeDialogModal(d);
    document.body.classList.remove('search-kbd-open');
    if (window.__slHistory) { historyList = window.__slHistory; window.__slHistory = null; }
    if (typeof cur !== 'undefined' && cur) closePlayer();
    activeSeries = null;
    activeSeason = 'All Seasons';
    groupBySec = { live: 'All', vod: 'All', series: 'All', history: 'All' };
    sec = 'vod';
    clearInterval(heroTimer);
    const q = document.getElementById('q');
    if (q.value) { q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); }
    window.dispatchEvent(new Event('online'));
  });
  await app.stack.resetFaults();
  await app.section('vod');
  await app.evaluate(() => { render(); for (const el of document.querySelectorAll('*')) if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0; } });
  await until(app, () => document.querySelectorAll('#list .ch').length > 0);
  await frames(app);
}

const openDialog = (app, id, focus) => app.evaluate(({ id, focus }) => openDialogModal(document.getElementById(id), focus ? document.querySelector(focus) : null), { id, focus });
const search = async (app, text) => { await app.search(text); await frames(app); };

/** Plays a title of the catalog and pauses it, with a favourite, a subtitle on and every action of the now-playing panel shown. A TV goes
 *  fullscreen when a title starts: the page screens leave it, the fullscreen screen keeps it. */
async function playTitle(app, title, { fullscreen = false } = {}) {
  await app.search(title);
  await app.tap(app.card(title));
  await settlePlayer(app, { fullscreen });
}
async function playEpisode(app) {
  await app.section('series');
  await app.search('Nile Detectives');
  await app.tap(app.card('Nile Detectives'));
  await until(app, () => document.querySelector('#list .ch.ep'));
  await app.tap(app.page.locator('#list .ch.ep').first());
  await settlePlayer(app, { fullscreen: false });
}
async function settlePlayer(app, { fullscreen }) {
  await app.waitPlaying({ minTime: 1 });
  await app.evaluate((fs) => {
    document.getElementById('v').pause();
    if (!isFav(cur)) toggleFav(cur);
    subState.cues = [{ start: 0, end: 1, text: 'x' }];
    subState.enabled = true;
    subState.label = 'Arabic (Saudi Arabia) - forced captions';
    updateSubBtnLabel();
    for (const id of ['restartBtn', 'openSeriesCurBtn', 'nextEpBtn', 'subBtn', 'playPauseBtn', 'seekBackBtn', 'seekFwdBtn', 'closePlayerBtn', 'fsNextBtn']) document.getElementById(id).hidden = false;
    render();
    if (fs && !isFullscreen()) setFullscreen(true);
    if (!fs && isFullscreen()) exitFullscreenMode();
  }, fullscreen);
  await app.page.waitForFunction((fs) => isFullscreen() === fs, fullscreen, { timeout: 5000 });
  await frames(app);
}

/**
 * Every probe on the screen the app is showing now, under the safe-area rules of the TV: a dialog, the keyboard, a toast and a banner
 * keep 5 % of the window free on every edge; the page keeps the overscan margins it was laid out with (--safe-x, --safe-y), and the
 * two pieces of chrome that sit on the edge of the window on purpose, the navigation rail (its left side) and the bar of remote hints
 * at the foot, are held to the page only where they can be (the rail's top and bottom, the hint bar's width). A screen that says
 * `safe` (the fullscreen player) keeps that share of the window free everywhere.
 * Returns the problems of `scan` and `rings` as { kind, el, text, px }.
 */
async function inspect(app, screen = {}) {
  const { scan, rings } = require('./fit');
  await app.evaluate(() => { if (typeof heroTimer !== 'undefined') clearInterval(heroTimer); }); // the hero changes its picture every 9 s: not while it is measured
  const dialog = await app.evaluate(() => typeof getActiveModalDialog === 'function' && Boolean(getActiveModalDialog()));
  const found = [];
  if (screen.safe) found.push(...(await scan(app, { scope: screen.scope || 'body', safe: screen.safe })));
  else if (screen.scope && screen.scope !== 'body') found.push(...(await scan(app, { scope: screen.scope, exempt: screen.exempt })));
  else if (dialog && screen.scope !== 'body') found.push(...(await scan(app)));
  else {
    const margins = await app.evaluate(() => { const s = getComputedStyle(document.body); return { l: 0, r: parseFloat(s.getPropertyValue('--safe-x')), t: parseFloat(s.getPropertyValue('--safe-y')), b: parseFloat(s.getPropertyValue('--safe-y')) }; });
    found.push(...(await scan(app, { scope: 'body', margins, exempt: ['#tvRemoteBar'] })));
    if (dialog) found.push(...(await scan(app)));
  }
  if (!screen.scope && !screen.safe) found.push(...(await rings(app)));
  found.push(...(await glyphs(app)));
  return found;
}

/** Text the app writes itself must not use symbol characters: a webOS font has no glyph for them (a box, or an emoji square in Chrome on
 *  Windows). The data of the catalog (titles, categories, a typed query) is not the app's. */
const GLYPHS = '[\\u2190-\\u21FF\\u2300-\\u23FF\\u25A0-\\u25FF\\u2600-\\u27BF\\u2B00-\\u2BFF\\uFE0F]|[\\u{1F000}-\\u{1FAFF}]';
const OWN_TEXT = '#tvRemoteBar,#rail,#vkbdDlg,#tvSelectDlg,#settingsDlg,#dlg,#tvExitDlg,.sl-host,.sl-offline,.sl-fatal,#fsCtrlBar,.acts,#seekHud,.state-title,.state-actions,.snav .back';
const glyphs = (app) => app.evaluate(({ own, src }) => {
  const re = new RegExp(src, 'u');
  const out = [];
  for (const el of document.querySelectorAll(own)) {
    if (!el.checkVisibility({ checkVisibilityCSS: true })) continue;
    const m = re.exec(el.innerText || '');
    if (m) out.push({ kind: 'glyph', el: el.id ? `#${el.id}` : el.className ? `.${String(el.className).split(' ')[0]}` : el.tagName.toLowerCase(), text: `draws "${m[0]}" (U+${m[0].codePointAt(0).toString(16).toUpperCase()}), which a TV font may not have`, px: 0 });
  }
  return out;
}, { own: OWN_TEXT, src: GLYPHS });

const SUB_RESULTS = [
  { id: 'a1', lang: 'ara', langLabel: 'Arabic', fileName: 'Midnight.Harbor.2019.1080p.BluRay.x264.YIFY.ar.srt', source: 'OpenSubtitles' },
  { id: 'a2', lang: 'eng', langLabel: 'English (United Kingdom)', fileName: `${LONG_EN}.2019.WEB-DL.DDP5.1.H.264-NTb.srt`, source: 'OpenSubtitles+' },
  { id: 'a3', lang: 'ara', langLabel: 'Arabic', fileName: LONG_AR, source: 'IPTV Server' },
  { id: 'a4', lang: 'por', langLabel: 'Portuguese (Brazil)', fileName: 'Embedded Stream Track #1 (Português)', source: 'Stream' },
  { id: 'a5', lang: 'ara', langLabel: 'Arabic', fileName: 'W'.repeat(120), source: 'OpenSubtitles' }
];

/** Screens of the logged-in app. `dialog`: the layer to scan is the open dialog (scan 'auto'); `scope` overrides it. */
const MAIN = [
  { id: 'home-movies', go: async (app) => { await until(app, () => document.querySelector('#list .row-sec')); } },
  { id: 'home-hero-long-title', go: async (app) => {
    await until(app, () => document.querySelector('#heroBanner'));
    await app.evaluate((title) => { heroSlide = 0; heroPicks[0].name = title; heroPicks[0].plot = title; drawHero(); }, `${LONG_EN} ${LONG_AR}`);
    await frames(app);
  } },
  { id: 'home-series', go: async (app) => { await app.section('series'); await until(app, () => document.querySelector('#list .ch')); } },
  { id: 'live', go: async (app) => { await app.section('live'); await until(app, () => document.querySelector('#list .ch')); } },
  { id: 'category-grid', go: async (app) => { await app.evaluate(() => { groupBySec.vod = 'EN | Action'; render(); }); await until(app, () => document.querySelector('#list .card-grid, #list .ch')); } },
  { id: 'series-detail', go: async (app) => {
    await app.section('series');
    await search(app, 'Nile Detectives');
    await app.tap(app.card('Nile Detectives'));
    await until(app, () => document.querySelector('#list .ch.ep'));
    await app.evaluate(() => {
      const s = activeSeries;
      const ep = s.episodes[1];
      seriesLast[s.id] = { epId: ep.id, name: ep.name, season: ep.season || '', pos: 33, dur: 60, pct: 55, completed: false, updatedAt: Date.now() };
      render();
    });
    await frames(app);
  } },
  { id: 'series-episodes-error', go: async (app) => {
    app.stack.setFaults({ target: 'get_series_info', kind: 'status', status: 503 });
    await app.section('series');
    await search(app, 'Mini Special');
    await app.tap(app.card('Mini Special'));
    await until(app, () => document.querySelector('#list .state.error'));
  } },
  { id: 'search-results', go: async (app) => { await search(app, 'harbor'); } },
  { id: 'search-typo', go: async (app) => { await search(app, 'harbr'); await until(app, () => document.querySelector('#list .hint')); } },
  { id: 'search-none', go: async (app) => { await search(app, 'zzzzqq'); await until(app, () => document.querySelector('#list .state')); } },
  { id: 'search-none-long-arabic', go: async (app) => { await app.section('live'); await search(app, LONG_AR); await until(app, () => document.querySelector('#list .state')); } },
  { id: 'search-other-tabs', go: async (app) => { await app.section('live'); await search(app, 'Nile Detectives'); await until(app, () => document.querySelector('#list .state')); } },
  { id: 'search-keyboard-docked', go: async (app) => { await app.evaluate(() => openVirtualKeyboard(document.getElementById('q'))); await until(app, () => document.querySelector('#vkbdDlg[open]')); }, dialog: false, scope: 'body' },
  { id: 'favorites', go: async (app) => { await app.evaluate(() => { groupBySec.vod = 'Favorites'; render(); }); await until(app, () => document.querySelector('#list .ch')); } },
  { id: 'favorites-empty', go: async (app) => { await app.section('series'); await app.evaluate(() => { groupBySec.series = 'Favorites'; render(); }); await until(app, () => document.querySelector('#list .state')); } },
  { id: 'history-all', go: async (app) => { await app.section('history'); await until(app, () => document.querySelectorAll('#list .ch').length >= 4); } },
  { id: 'history-in-progress', go: async (app) => { await app.section('history'); await app.evaluate(() => { groupBySec.history = 'In Progress'; render(); }); await frames(app); } },
  { id: 'history-empty', go: async (app) => { await app.section('history'); await app.evaluate(() => { groupBySec.history = 'Channels'; render(); window.__slHistory = historyList; historyList = []; render(); }); await until(app, () => document.querySelector('#list .state')); } },
  { id: 'settings', go: async (app) => { await openDialog(app, 'settingsDlg', '#addBtn'); } },
  { id: 'add-playlist-xtream', go: async (app) => { await app.evaluate(() => { switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); }); } },
  { id: 'add-playlist-m3u-link', go: async (app) => { await app.evaluate(() => { switchDlgTab('url'); openDialogModal(document.getElementById('dlg')); }); } },
  { id: 'add-playlist-file', go: async (app) => { await app.evaluate(() => { switchDlgTab('file'); openDialogModal(document.getElementById('dlg')); }); } },
  { id: 'add-playlist-error', go: async (app) => { await app.evaluate(() => { switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); document.getElementById('err').textContent = 'The server refused this login (HTTP 401). The account may be blocked or expired, or its connection limit is reached because another device is streaming.'; }); } },
  { id: 'keyboard-text', go: async (app) => { await app.evaluate(() => { switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('xs')); }); } },
  { id: 'keyboard-upper', go: async (app) => { await app.evaluate(() => { vkState.mode = 'upper'; vkState.lang = 'en'; switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('xu')); renderVirtualKeyboard(); }); } },
  { id: 'keyboard-symbols', go: async (app) => { await app.evaluate(() => { vkState.lang = 'en'; switchDlgTab('url'); openDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('url')); vkState.mode = 'sym'; renderVirtualKeyboard(); }); } },
  { id: 'keyboard-arabic', go: async (app) => { await app.evaluate(() => { switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('xu')); vkState.mode = 'lower'; vkState.lang = 'ar'; renderVirtualKeyboard(); }); } },
  { id: 'keyboard-password', go: async (app) => { await app.evaluate(() => { vkState.lang = 'en'; vkState.mode = 'lower'; switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); const p = document.getElementById('xp'); p.value = 'a-long-secret-password'; openVirtualKeyboard(p); }); } },
  { id: 'keyboard-numeric', go: async (app) => { await app.evaluate(() => { vkState.lang = 'en'; vkState.mode = 'lower'; $('#subSeRow').hidden = false; openSubDialog(); openVirtualKeyboard(document.getElementById('subSeason')); }); } },
  { id: 'keyboard-m3u-paste', go: async (app) => { await app.evaluate(() => { vkState.lang = 'en'; vkState.mode = 'lower'; switchDlgTab('file'); openDialogModal(document.getElementById('dlg')); openVirtualKeyboard(document.getElementById('m3uPaste')); }); } },
  { id: 'select-language', go: async (app) => { await app.evaluate(() => { openSubDialog(); openTvSelectPicker(document.getElementById('subLang')); }); } },
  { id: 'select-user-agent', go: async (app) => { await app.evaluate(() => { switchDlgTab('xt'); openDialogModal(document.getElementById('dlg')); openTvSelectPicker(document.getElementById('ua')); }); } },
  { id: 'subtitles', go: async (app) => {
    await app.evaluate((rows) => {
      openSubDialog();
      document.getElementById('subType').value = 'series';
      document.getElementById('subSeRow').hidden = false;
      document.getElementById('subQuery').value = 'The Extraordinarily Long And Winding Title';
      subState.results = rows;
      subState.matches = [{ imdbId: 'tt0000001', name: 'The Extraordinarily Long And Winding Title', year: '2019' }, { imdbId: 'tt0000002', name: 'Midnight Harbor', year: '2020' }];
      subState.imdbId = 'tt0000001';
      subState.activeId = 'a1';
      document.getElementById('subActiveInfo').textContent = 'Arabic (Saudi Arabia) - forced captions: 1,204 lines (00:01:12 - 01:55:40)';
      document.getElementById('subTransBar').hidden = false;
      document.getElementById('subErr').textContent = 'Subtitle search error: the title lookup service sent an unreadable answer. Try again in a moment.';
      renderSubTitleMatches();
      renderSubResultsList();
    }, SUB_RESULTS);
  } },
  { id: 'subtitles-empty', go: async (app) => { await app.evaluate(() => { subState.results = []; subState.matches = []; openSubDialog(); renderSubResultsList(); }); } },
  { id: 'logs', go: async (app) => {
    await app.evaluate((long) => {
      logApp('ERROR', `Could not play "${long}"`, `HTTP 403 | ${long} | ${'x'.repeat(240)}`);
      logApp('WARN', 'W'.repeat(200), '');
      logApp('INFO', 'Playlist loaded: 200 movies, 60 series, 80 channels', '');
      openLogs();
    }, LONG_EN);
    await until(app, () => document.querySelector('#logDlg[open]'));
  } },
  { id: 'exit', go: async (app) => { await openDialog(app, 'tvExitDlg', '#tvExitCancel'); } },
  { id: 'toasts', scope: '.sl-host', go: async (app) => {
    await app.evaluate((long) => {
      SafetyNet.toast('Back online', { kind: 'info', ms: 60000 });
      SafetyNet.toast('Something went wrong, but the app kept running. Details are in Settings > Logs.', { kind: 'error', ms: 60000 });
      SafetyNet.toast(`Could not play "${long.slice(0, 60)}"`, { kind: 'warn', ms: 60000 });
    }, LONG_EN);
    await until(app, () => [...document.querySelectorAll('.sl-toast')].every((t) => t.classList.contains('show')));
    await app.sleep(260);
  } },
  { id: 'offline-banner', scope: '.sl-offline', go: async (app) => {
    await app.evaluate(() => { window.dispatchEvent(new Event('offline')); SafetyNet.toast('Could not reach the server. Try again in a moment.', { kind: 'warn', ms: 60000 }); });
    await until(app, () => { const b = document.querySelector('.sl-offline'); return b && !b.hidden; });
    await app.sleep(260);
  } },
  { id: 'remote-bar', scope: '#tvRemoteBar', exempt: ['#tvRemoteBar'], go: async () => {} },
  // the player page: the stage, the now-playing panel and the list beside it; a failed stream; the fullscreen bar (5 % of the window)
  { id: 'player-movie', go: async (app) => { await playTitle(app, 'Midnight Harbor'); } },
  { id: 'player-episode', go: async (app) => { await playEpisode(app); } },
  { id: 'player-stream-error', go: async (app) => {
    app.stack.setFaults({ target: 'stream', kind: 'status', status: 403 });
    await app.evaluate(() => { SUPERVISOR.startMs = 4000; SUPERVISOR.stallMs = 3000; play(catalog.vod[1]); });
    await app.page.waitForFunction(() => document.getElementById('msg').dataset.state === 'error', null, { timeout: 25000 });
    await app.evaluate(() => { if (isFullscreen()) exitFullscreenMode(); });
    await frames(app);
  } },
  { id: 'player-fullscreen', scope: '#stage', safe: 0.05, go: async (app) => {
    await playTitle(app, 'Midnight Harbor', { fullscreen: true });
    await app.press('Up');
    await until(app, () => document.getElementById('fsCtrlBar').classList.contains('show'));
    await frames(app);
  } }
];

/** Screens of the first run (no playlist): the empty state with the dialog over it, and without. */
const FIRST_RUN = [
  { id: 'first-run-dialog', go: async (app) => { await app.page.waitForSelector('#dlg[open]'); await frames(app); } },
  { id: 'first-run-empty-state', go: async (app) => { await app.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) closeDialogModal(d); }); await until(app, () => document.querySelector('#list .state')); await frames(app); } },
  { id: 'first-run-m3u-link', go: async (app) => { await app.evaluate(() => { switchDlgTab('url'); openDialogModal(document.getElementById('dlg')); }); } },
  { id: 'first-run-file', go: async (app) => { await app.evaluate(() => { switchDlgTab('file'); openDialogModal(document.getElementById('dlg')); }); } },
  { id: 'first-run-keyboard', go: async (app) => { await app.evaluate(() => { switchDlgTab('xt'); openVirtualKeyboard(document.getElementById('xs')); }); } }
];

/** Screens of a provider with hostile titles: a 300 character category and title, markup, bidi overrides, emoji, an unnamed category. */
const HOSTILE = [
  { id: 'hostile-home', go: async (app) => { await until(app, () => document.querySelector('#list .row-sec')); } },
  { id: 'hostile-category-300', go: async (app) => { await app.evaluate(() => { groupBySec.vod = 'Z'.repeat(300); render(); }); await until(app, () => document.querySelector('#list .ch')); } },
  { id: 'hostile-5000-title', go: async (app) => { await app.evaluate(() => { groupBySec.vod = 'EN | Comedy'; render(); }); await until(app, () => document.querySelector('#list .ch')); } },
  { id: 'hostile-markup-category', go: async (app) => { await app.evaluate(() => { groupBySec.vod = '<b>Bold</b> & "quoted" <i>category</i>'; render(); }); await until(app, () => document.querySelector('#list .ch')); } },
  { id: 'hostile-search', go: async (app) => { await search(app, 'W'.repeat(40)); await until(app, () => document.querySelector('#list .ch')); } }
];

module.exports = { MAIN, FIRST_RUN, HOSTILE, OPEN, SEED, HISTORY, LONG_AR, LONG_EN, reset, inspect, frames, until };
