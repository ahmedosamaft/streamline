'use strict';
/* Device matrix: the app on many screens, fonts, themes, navigation modes and cutouts, with screenshots and a layout
 * probe per state. Everything the run changes (wm size/density, font scale, rotation, night mode, navigation mode,
 * cutout, animations) is put back by the runner. Screenshots land in <out>/matrix/, one contact sheet per group.
 *
 * Groups (--only=sizes,fonts,themes,nav,cutouts,anim, default all):
 *   sizes    small phone, phone, large phone, big-dp phone, tablet, foldable open / cover; portrait and landscape
 *   fonts    system font scale 1.0 / 1.3 / 1.5 / 2.0 (portrait; 1.5 and 2.0 also landscape)
 *   themes   system light + light theme, system dark + dark theme
 *   nav      gesture navigation and three-button navigation
 *   cutouts  emulated display cutouts (corner, double, tall), portrait and landscape
 *   anim     animator scale 0 (the mini player docking and the page transitions must still complete)
 * Per state: browse, settings page, player (and the docked mini player in portrait).
 * The layout probe reports horizontal overflow, elements beyond the screen edges, controls inside the system-bar or
 * cutout insets, and text that is clipped without an ellipsis. Needs the default mock catalog (port 9333).
 * Options: --only=sizes,fonts  --quick (browse and player only) */
const path = require('path');
const fs = require('fs');
const app = require('../app');
const mock = require('../mock');
const frames = require('../frames');

const PHONE = { size: 'reset', density: 'reset' };

const SIZES = [
  { name: 'small-phone', size: '720x1280', density: 320 }, // 360 x 640 dp
  { name: 'phone', size: 'reset', density: 'reset' }, // 411 x 914 dp (the emulator's own 1080x2400 @ 420)
  { name: 'large-phone', size: '1440x3120', density: 560 }, // 411 x 891 dp, more pixels
  { name: 'big-dp-phone', size: '1440x3120', density: 480 }, // 480 x 1040 dp
  { name: 'tablet', size: '1600x2560', density: 320 }, // 800 x 1280 dp
  { name: 'foldable-open', size: '2208x1840', density: 420 }, // ~588 x 490 dp, nearly square
  { name: 'foldable-cover', size: '904x2316', density: 420 } // ~344 x 882 dp, a narrow cover screen
];

/** Runs in the page: what is wrong with the layout right now. */
const PROBE = `(() => {
  const vw = innerWidth, vh = innerHeight;
  const inset = (side) => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;left:0;top:0;padding-' + side + ':env(safe-area-inset-' + side + ')';
    document.body.appendChild(probe);
    const value = parseFloat(getComputedStyle(probe)['padding' + side[0].toUpperCase() + side.slice(1)]) || 0;
    probe.remove();
    return value;
  };
  const insets = { top: inset('top'), bottom: inset('bottom'), left: inset('left'), right: inset('right') };
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };
  const scrollsX = (el) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowX;
      if ((overflow === 'auto' || overflow === 'scroll' || overflow === 'hidden') && node.scrollWidth > node.clientWidth + 1) return true;
    }
    return false;
  };
  const scrollsY = (el) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1) return true;
    }
    return false;
  };
  const name = (el) => (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') || el.tagName.toLowerCase();
  const issues = [];
  const push = (kind, el, detail) => { if (issues.length < 14) issues.push({ kind, el: name(el), detail }); };

  const scrollWidth = document.documentElement.scrollWidth;
  if (scrollWidth > vw + 1) issues.push({ kind: 'overflow-x', el: 'html', detail: scrollWidth + ' > ' + vw });

  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const rect = el.getBoundingClientRect();
    const tag = el.tagName;
    const control = tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || el.getAttribute('role') === 'button';
    const inRow = scrollsX(el);
    const inColumn = scrollsY(el); // part of a scrolled page: it reaches the edges while scrolling, by design
    if (!inRow && (rect.right > vw + 1.5 || rect.left < -1.5) && !el.closest('dialog:not([open])') && getComputedStyle(el).position !== 'fixed') push('beyond-edge', el, Math.round(rect.left) + '..' + Math.round(rect.right) + ' of ' + vw);
    if (control && !inRow && el.closest('#list, #stage, .stage') === null) {
      if (!inColumn && rect.top < insets.top - 1 && rect.bottom > 0) push('under-top-inset', el, 'top ' + Math.round(rect.top) + ' < ' + insets.top);
      if (!inColumn && rect.bottom > vh - insets.bottom + 1 && rect.top < vh) push('under-bottom-inset', el, 'bottom ' + Math.round(rect.bottom) + ' > ' + (vh - insets.bottom));
      if (rect.left < insets.left - 1 && rect.right > 0) push('under-left-inset', el, 'left ' + Math.round(rect.left) + ' < ' + insets.left);
      if (rect.right > vw - insets.right + 1 && rect.left < vw) push('under-right-inset', el, 'right ' + Math.round(rect.right) + ' > ' + (vw - insets.right));
    }
    const style = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 2 && el.children.length === 0 && el.textContent.trim() && style.textOverflow !== 'ellipsis' && /hidden|clip/.test(style.overflowX) && style.whiteSpace !== 'normal') push('clipped-text', el, el.scrollWidth + ' > ' + el.clientWidth + ': ' + el.textContent.trim().slice(0, 30));
  }
  return { vw, vh, dpr: devicePixelRatio, insets, issues, body: document.body.className };
})()`;

module.exports = {
  PROBE,
  description: 'screens, densities, font scales, orientations, themes, navigation modes, cutouts: screenshots + layout probe',
  async run({ dev, args, log, outDir, check, result }) {
    mock.expose(Number(args['mock-port']) || mock.MOCK.port);
    const only = args.only ? String(args.only).split(',') : null;
    const quick = Boolean(args.quick);
    const dir = path.join(outDir, 'matrix');
    fs.mkdirSync(dir, { recursive: true });
    const report = [];

    // A fresh start without watch history, which would open the app on the History section instead of the catalog.
    dev.start();
    await dev.sleep(2500);
    const first = await dev.page({ timeoutMs: 30000 });
    if ((await mock.catalogSize(first)) === 0) await mock.seed(first, { port: Number(args['mock-port']) || mock.MOCK.port });
    await first.eval("['watchHistory', 'watchProg', 'seriesLast', 'lastSec', 'last'].forEach((key) => localStorage.removeItem(key)); true");
    first.close();
    dev.coldStart();
    let page = await app.open();

    // A change of the navigation mode or of the cutout swaps a system overlay, which Android answers by relaunching every
    // activity (a resource-paths change cannot be declared as handled): the page is a new one, on the cached catalog. The
    // relaunch can come several seconds after the change on a busy host, so wait for the page to actually be a new one.
    async function reconnect(change) {
      const origin = await page.eval('performance.timeOrigin').catch(() => null);
      change();
      const until = Date.now() + 15000;
      let relaunched = false;
      while (Date.now() < until && !relaunched) {
        await dev.sleep(800);
        const now = await page.eval('performance.timeOrigin').catch(() => null);
        if (now === null) {
          page.close();
          page = await dev.page({ timeoutMs: 30000 }).catch(() => page);
          relaunched = true;
        } else if (now !== origin) {
          relaunched = true;
        }
      }
      await mock.waitForCatalog(page, { min: 3000, timeoutMs: 60000 });
      await dev.sleep(2000);
    }

    async function settle(ms = 1800) {
      await dev.sleep(ms);
    }

    /** Locks the rotation and waits until the page has the viewport that rotation gives on a screen of `config`. */
    async function rotateTo(config, rotation) {
      const [width, height] = (config.size === 'reset' ? '1080x2400' : config.size).split('x').map(Number);
      const dpi = config.density === 'reset' ? 420 : config.density;
      const dp = (pixels) => Math.round((pixels * 160) / dpi);
      const expected = rotation % 2 === 0 ? [dp(width), dp(height)] : [dp(height), dp(width)];
      dev.rotate(rotation);
      const until = Date.now() + 10000;
      while (Date.now() < until) {
        await dev.sleep(400);
        const [w, h] = await page.eval('[innerWidth, innerHeight]').catch(() => [0, 0]);
        if (Math.abs(w - expected[0]) <= 3 && Math.abs(h - expected[1]) <= 40) break; // height varies with the system bars
      }
      await settle(1500);
    }

    /** One state of the app, photographed and probed. Returns the small frame for the group's contact sheet. */
    async function capture(label, group, shots) {
      const probe = await page.eval(PROBE).catch((error) => ({ error: error.message, issues: [] }));
      const file = dev.screencap(path.join(dir, `${label}.png`));
      const small = frames.shrunk(frames.decodePng(fs.readFileSync(file)), 2);
      shots.push({ label, small });
      const issues = probe.issues || [];
      report.push({ group, label, viewport: probe.vw ? `${probe.vw}x${probe.vh} @${probe.dpr}` : '?', insets: probe.insets, issues });
      const summary = issues.slice(0, 3).map((issue) => `${issue.kind} ${issue.el}`).join('; ');
      log(`${label.padEnd(44)} ${probe.vw ? `${probe.vw}x${probe.vh}`.padEnd(10) : '?'.padEnd(10)} ${issues.length ? `${issues.length} issue(s): ${summary}` : 'ok'}`);
    }

    /** browse + settings + player (+ mini) for the current screen configuration. */
    async function states(prefix, group, shots, { mini = true } = {}) {
      await page.eval("document.querySelector('#list') && (document.querySelector('#list').scrollTop = 0); true");
      await settle();
      await capture(`${prefix}-browse`, group, shots);
      if (!quick) {
        await page.eval("document.getElementById('mSettingsBtn') && document.getElementById('mSettingsBtn').click(); true");
        await settle(1500);
        await capture(`${prefix}-settings`, group, shots);
        dev.back();
        await settle(1200);
      }
      try {
        await app.playFirst(page);
        await settle(1500);
        await capture(`${prefix}-player`, group, shots);
        if (mini) {
          dev.back();
          await settle(1500);
          await capture(`${prefix}-mini`, group, shots);
        }
        dev.back();
        await settle(1200);
        if (await page.eval("!document.body.classList.contains('no-media')")) {
          dev.back();
          await settle(1000);
        }
      } catch (error) {
        log(`${prefix}: the player did not start (${error.message})`);
        report.push({ group, label: `${prefix}-player`, issues: [{ kind: 'player-failed', el: '', detail: error.message }] });
      }
    }

    /** Contact sheets: the screens of a group at one height, wrapped into rows (at most 12 per sheet so each stays legible). */
    function sheet(group, shots) {
      for (let part = 0; part * 12 < shots.length; part++) {
        const chunk = shots.slice(part * 12, part * 12 + 12);
        const file = path.join(dir, `sheet-${group}${shots.length > 12 ? `-${part + 1}` : ''}.png`);
        fs.writeFileSync(file, frames.png(frames.flowSheet(chunk.map((shot) => shot.small), { height: 520, maxWidth: 2300 }), 1));
        log(`contact sheet: ${file}  (${chunk.map((shot) => shot.label.replace(/^size-|^font-|^theme-|^nav-|^cutout-/, '')).join(', ')})`);
      }
    }

    const wanted = (group) => !only || only.includes(group);

    if (wanted('sizes')) {
      log('\n== sizes');
      const shots = [];
      for (const config of SIZES.filter((entry) => !args.sizes || String(args.sizes).split(',').includes(entry.name))) {
        dev.setSize(config.size);
        dev.setDensity(config.density);
        for (const [rotation, tag] of [[0, 'portrait'], [1, 'landscape']]) {
          await rotateTo(config, rotation);
          await states(`size-${config.name}-${tag}`, 'sizes', shots, { mini: rotation === 0 });
        }
      }
      dev.rotate(0);
      dev.setSize('reset');
      dev.setDensity('reset');
      await settle(2500);
      sheet('sizes', shots);
    }

    if (wanted('fonts')) {
      log('\n== fonts');
      const shots = [];
      for (const scale of [1.0, 1.3, 1.5, 2.0]) {
        dev.setFontScale(scale);
        await settle(2500);
        await states(`font-${scale}-portrait`, 'fonts', shots, { mini: scale <= 1.5 });
        if (scale >= 1.5) {
          await rotateTo(PHONE, 1);
          await states(`font-${scale}-landscape`, 'fonts', shots, { mini: false });
          await rotateTo(PHONE, 0);
        }
      }
      dev.setFontScale(1.0);
      await settle(2000);
      sheet('fonts', shots);
    }

    if (wanted('themes')) {
      log('\n== themes');
      const shots = [];
      const original = await page.eval("localStorage.getItem('theme')");
      for (const [night, theme] of [['no', 'yt-light'], ['yes', 'yt-dark']]) {
        dev.setNight(night);
        await page.eval(`applyTheme(${JSON.stringify(theme)}); true`);
        await settle(2500);
        await states(`theme-system-${night === 'yes' ? 'dark' : 'light'}-${theme}`, 'themes', shots);
      }
      await page.eval(`applyTheme(${JSON.stringify(original ? JSON.parse(original) : 'yt-light')}); true`);
      dev.setNight('no');
      await settle(1500);
      sheet('themes', shots);
    }

    if (wanted('nav')) {
      log('\n== navigation modes');
      const shots = [];
      for (const mode of ['threeButton', 'gesture']) {
        await reconnect(() => dev.setNavigation(mode));
        await states(`nav-${mode}-portrait`, 'nav', shots);
        // Three-button navigation moves the bar to the side in landscape, to the right (rotation 1) or the left (rotation 3).
        for (const rotation of mode === 'threeButton' ? [1, 3] : [1]) {
          await rotateTo(PHONE, rotation);
          await states(`nav-${mode}-landscape${rotation}`, 'nav', shots, { mini: true });
        }
        await rotateTo(PHONE, 0);
      }
      sheet('nav', shots);
    }

    if (wanted('cutouts')) {
      log('\n== display cutouts');
      const shots = [];
      for (const kind of ['corner', 'double', 'tall']) {
        await reconnect(() => dev.setCutout(kind));
        for (const [rotation, tag] of [[0, 'portrait'], [1, 'landscape']]) {
          await rotateTo(PHONE, rotation);
          await states(`cutout-${kind}-${tag}`, 'cutouts', shots, { mini: rotation === 0 });
        }
      }
      await reconnect(() => dev.setCutout(null));
      await rotateTo(PHONE, 0);
      sheet('cutouts', shots);
    }

    if (wanted('anim')) {
      log('\n== animator scale 0');
      const shots = [];
      dev.setAnimations(0);
      await settle(1500);
      await states('anim-off', 'anim', shots);
      const docked = await page.eval("document.body.classList.contains('no-media')");
      check('animations off: the player closes cleanly and the grid is back', docked, `body: ${await page.eval('document.body.className')}`);
      dev.setAnimations(1);
      sheet('anim', shots);
    }

    const bad = report.filter((entry) => entry.issues.length);
    log(`\n${report.length} states probed, ${bad.length} with layout findings`);
    for (const entry of bad) log(` - ${entry.label}: ${entry.issues.map((issue) => `${issue.kind} ${issue.el} (${issue.detail})`).slice(0, 4).join(' | ')}`);
    result('states', report);
    check('no state failed to render', report.every((entry) => !entry.issues.some((issue) => issue.kind === 'player-failed')));
    page.close();
  }
};
