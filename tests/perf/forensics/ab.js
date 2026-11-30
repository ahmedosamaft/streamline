'use strict';
/* In-page A/B runner: toggles variants of the app inside ONE running page and measures them alternately, so whatever else the machine
 * is doing hits every variant alike (reloading a variant per run has +-200 ms of noise on a shared host; this has a few ms).
 *
 *   node tests/perf/forensics/ab.js --root DIR --variants cv-cards,progressive,... --scenarios tab,chip,rerender,dpad
 *        [--profile tv] [--cpu 6] [--rounds 10] [--size default] [--label NAME]
 *
 * A variant (see experiment.js) is CSS injected into the page and/or source patches applied to the app's own global functions
 * (renderCardsView, visibleRect, paintHeroBackdrop...) by re-evaluating their patched source; "original" restores everything.
 * Scenarios: tab (section switches), chip (category switches), rerender (the same list rendered again: what a skipped identical
 * render would save), dpad (key to painted focus, TV). Each round runs every variant once, in random order; the report gives medians
 * and the median per-round difference against the original (with how many rounds were faster). */

const fs = require('fs');
const path = require('path');
const h = require('../../helpers/harness');
const { sleep, median, percentile } = require('../../helpers/util');
const probes = require('../probes');
const { VARIANTS } = require('./experiment');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

const FUNCS = ['renderCardsView', 'visibleRect', 'paintHeroBackdrop', 'drawHero', 'applyTvModeState', 'render', 'setCatalog'];

/** Serialisable form of a variant: injected CSS and [from, to] patches (regular expressions as { re, flags }). */
function specOf(name) {
  const rw = VARIANTS[name].rewrite || {};
  const ser = (x) => (x instanceof RegExp ? { re: x.source, flags: x.flags } : x);
  return { css: rw.css || '', pairs: (rw.pairs || []).map(([from, to]) => [ser(from), to]) };
}

/** Page side: puts a variant in place (restoring the original functions and CSS first). */
function applySpec(spec) {
  window.__abOrig = window.__abOrig || Object.fromEntries(FUNCS_IN_PAGE.map((n) => [n, window[n]]));
  let style = document.getElementById('__ab');
  if (!style) { style = document.createElement('style'); style.id = '__ab'; document.head.append(style); }
  for (const n of FUNCS_IN_PAGE) if (window.__abOrig[n]) window[n] = window.__abOrig[n];
  style.textContent = spec.css || '';
  const byFn = {};
  const re = (x) => (typeof x === 'string' ? x : new RegExp(x.re, x.flags));
  for (const [fromRaw, to] of spec.pairs) {
    const from = re(fromRaw);
    const owner = FUNCS_IN_PAGE.find((n) => window.__abOrig[n] && (typeof from === 'string' ? window.__abOrig[n].toString().includes(from) : new RegExp(from.source, from.flags.replace('g', '')).test(window.__abOrig[n].toString())));
    if (!owner) throw new Error(`no function holds the patch ${String(from).slice(0, 60)}`);
    (byFn[owner] = byFn[owner] || []).push([from, to]);
  }
  for (const [name, pairs] of Object.entries(byFn)) {
    let src = window.__abOrig[name].toString();
    for (const [from, to] of pairs) src = src.replace(from, to);
    window[name] = (0, eval)(`(${src})`);
  }
  return Object.keys(byFn);
}

const PAGE_SCENARIOS = {
  async tab() {
    const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document.querySelector('#sections .sec[data-sec="vod"]').click();
    await raf2();
    await pause(500);
    const out = [];
    for (const sec of ['live', 'series', 'vod']) {
      const t0 = performance.now();
      document.querySelector(`#sections .sec[data-sec="${sec}"]`).click();
      await raf2();
      out.push(performance.now() - t0);
      await pause(500);
    }
    return out;
  },
  async chip() {
    const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document.querySelector('#sections .sec[data-sec="vod"]').click();
    await raf2();
    await pause(500);
    const out = [];
    for (const n of [1, 2, 3, 4]) {
      const el = document.querySelectorAll('#groups .g')[n];
      if (!el) continue;
      const t0 = performance.now();
      el.click();
      await raf2();
      out.push(performance.now() - t0);
      await pause(500);
    }
    return out;
  },
  async hero() {
    const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document.querySelector('#sections .sec[data-sec="vod"]').click();
    await raf2();
    await pause(500);
    const out = [];
    for (let i = 0; i < 4; i++) {
      const t0 = performance.now();
      drawHero();
      await raf2();
      out.push(performance.now() - t0);
      await pause(300);
    }
    return out;
  },
  async rerender() {
    const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document.querySelector('#sections .sec[data-sec="vod"]').click();
    await raf2();
    await pause(400);
    render();
    await raf2();
    await pause(300);
    const out = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      render();
      await raf2();
      out.push(performance.now() - t0);
      await pause(300);
    }
    return out;
  }
};

async function dpadScenario(app) {
  const { page } = app;
  await app.section('vod');
  await sleep(800);
  await page.evaluate(probes.installDpadProbe);
  const keys = [...Array(4).fill('Down'), ...Array(4).fill('Up')];
  const before = await page.evaluate(() => window.__sl.dpad.samples.length);
  for (const key of keys) {
    const seen = await page.evaluate(probes.readDpad);
    await app.press(key);
    await page.waitForFunction((n) => window.__sl.dpad.samples.length > n, seen, { timeout: 1500, polling: 10 }).catch(() => {});
  }
  const samples = await page.evaluate((n) => window.__sl.dpad.samples.slice(n), before);
  return samples.map((s) => s.paint);
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || '.');
  const profile = args.profile || 'tv';
  const names = ['original', ...String(args.variants || '').split(',').filter(Boolean)];
  const scenarios = String(args.scenarios || 'tab,chip,rerender').split(',');
  for (const v of names.slice(1)) if (!VARIANTS[v]) throw new Error(`unknown variant "${v}"`);
  const specs = Object.fromEntries(names.map((n) => [n, n === 'original' ? { css: '', pairs: [] } : specOf(n)]));
  const stack = await h.startStack({ size: args.size || 'default', root, mock: { cacheLists: true, images: 'raster' } });
  const browser = await h.launchBrowser();
  const data = Object.fromEntries(scenarios.map((s) => [s, Object.fromEntries(names.map((n) => [n, []]))]));
  try {
    const app = await h.openApp({ profile, stack, browser, login: 'seed', throttle: { cpu: Number(args.cpu) || 6 }, readyTimeout: 240000 });
    await app.waitPersisted({ timeout: 120000 }).catch(() => {});
    await sleep(2000);
    await app.page.evaluate((f) => { window.FUNCS_IN_PAGE = f; }, FUNCS);
    const rounds = Number(args.rounds) || 10;
    for (let r = 0; r < rounds; r++) {
      for (const name of names.slice().sort(() => Math.random() - 0.5)) {
        await app.page.evaluate(applySpec, specs[name]);
        await app.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await sleep(300);
        for (const sc of scenarios) {
          const values = sc === 'dpad' ? await dpadScenario(app) : await app.page.evaluate(PAGE_SCENARIOS[sc]);
          data[sc][name].push(values);
        }
      }
      process.stdout.write(`  round ${r + 1}/${rounds}\n`);
    }
    const r1 = (n) => (n == null ? '-' : String(Math.round(n * 10) / 10));
    console.log(`\nab ${root} ${profile} ${args.cpu || 6}x, ${rounds} rounds (ms; per round the median of that scenario's samples; delta = median paired difference vs original, wins = rounds faster)`);
    console.log('scenario'.padEnd(10) + 'variant'.padEnd(24) + 'median'.padStart(9) + 'p25'.padStart(9) + 'p75'.padStart(9) + 'delta'.padStart(10) + 'wins'.padStart(8));
    for (const sc of scenarios) {
      const perRound = (n) => data[sc][n].map((vals) => median(vals));
      const base = perRound('original');
      for (const n of names) {
        const mine = perRound(n);
        const pooled = data[sc][n].flat();
        const deltas = mine.map((v, i) => v - base[i]);
        console.log(sc.padEnd(10) + n.padEnd(24) + r1(median(pooled)).padStart(9) + r1(percentile(pooled, 25)).padStart(9) + r1(percentile(pooled, 75)).padStart(9) + (n === 'original' ? ''.padStart(10) : `${median(deltas) >= 0 ? '+' : ''}${r1(median(deltas))}`.padStart(10)) + (n === 'original' ? ''.padStart(8) : `${deltas.filter((d) => d < 0).length}/${deltas.length}`.padStart(8)));
      }
    }
    await app.close();
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
  if (args.label) {
    const file = path.join(__dirname, '..', '..', 'reports', 'forensics', `ab-${args.label}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ root, profile, cpu: Number(args.cpu) || 6, rounds: Number(args.rounds) || 10, names, data }, null, 1));
  }
})().catch((err) => { console.error(err); process.exit(1); });
