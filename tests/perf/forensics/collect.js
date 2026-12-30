'use strict';
/* Performance forensics, collection: records a Chrome trace and a V8 CPU profile for each phase of a session on a
 * given checkout (cold boot, warm boot, tab switch, chip switch, search typing, D-pad, play start) and stores a
 * per-phase summary next to the raw recordings.
 *
 *   node tests/perf/forensics/collect.js --root DIR --label NAME [--profile tv|mobile|desktop] [--cpu 6] [--reps 3] [--first 1]
 *        [--size default] [--images raster|svg] [--phases cold,warm,tab,chip,search,dpad,play] [--keep 1] [--cache off|on]
 *        [--cats timeline|deep] [--inv 1] [--variants control,literal-vars,...] [--file 1]
 *
 * Output: tests/reports/forensics/<label>/<profile>-<cpu>x/rep<N>/{summary.json, <phase>.trace.json.gz, <phase>.cpuprofile.json.gz}
 * (raw recordings are kept for the first --keep reps, default 1). With --variants, every rep runs each variant in turn (request
 * rewrites defined in experiment.js, nothing in the repository changes) and writes to tests/reports/forensics/<label>-<variant>/....
 * (--cache off): a TV starts the packaged app from file://, where nothing is cached and every script is compiled again.
 * Posters are PNG (--images raster) unless told otherwise: an SVG poster is a document of its own that lays out and paints on
 * the main thread, which a real catalog's JPEG posters do not. --cats deep adds the blink and cc categories to name the
 * main-thread time the timeline leaves unlabelled; --inv 1 records invalidation tracking in the interaction phases. */

const fs = require('fs');
const path = require('path');
const h = require('../../helpers/harness');
const { sleep } = require('../../helpers/util');
const { startTrace, startProfile, writeGzJson, CATEGORIES } = require('./trace');
const { analyzeTrace, analyzeProfile } = require('./analyze');
const { VARIANTS, VROOT, prepareVariant, prepareVroot, materializeVariant } = require('./experiment');

const REPORTS = path.join(__dirname, '..', '..', 'reports', 'forensics');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

async function record(ctx, name, action, { invalidation = false } = {}) {
  const dir = ctx.dir;
  const traceFile = path.join(dir, `${name}.trace.json.gz`);
  const cats = invalidation ? CATEGORIES.invalidation : CATEGORIES[ctx.cats] || CATEGORIES.timeline;
  const trace = await startTrace(ctx.browser, traceFile, cats);
  const prof = await startProfile(ctx.app.cdp, 500);
  const mark = (label) => ctx.app.page.evaluate((l) => performance.mark(l), label).catch(() => {});
  const t0 = Date.now();
  let extra = {};
  let profile;
  let info;
  try {
    await mark('fx:start');
    extra = (await action()) || {};
    await mark('fx:end');
  } finally {
    profile = await prof.stop().catch(() => null);
    info = await trace.stop();
  }
  const wallMs = Date.now() - t0;
  const traceSummary = await analyzeTrace(traceFile, { readyMs: extra.readyMs });
  const profSummary = profile ? analyzeProfile(profile, ctx.app.appUrl) : null;
  if (ctx.keep) { if (profile) writeGzJson(path.join(dir, `${name}.cpuprofile.json.gz`), profile); } else fs.rmSync(traceFile, { force: true });
  return { wallMs, extra, traceBytes: info.bytes, trace: traceSummary, profile: profSummary };
}

const PHASES = {
  async cold(ctx) {
    const { app } = ctx;
    await app.cdp.send('Network.setCacheDisabled', { cacheDisabled: ctx.cacheOff });
    await app.page.goto('about:blank'); // nothing left to tear down when the recorded navigation starts
    return record(ctx, 'cold', async () => {
      await app.goto('', { ready: false });
      await app.waitReady({ timeout: 240000 });
      const marks = await app.bootMarks();
      await sleep(2500); // deferred work that follows the first interactive moment
      return { readyMs: marks.catalogReady, firstCardsMs: marks.firstCards, fcp: marks.fcp, lcp: marks.lcp };
    });
  },
  async warm(ctx) {
    const { app } = ctx;
    await app.waitNoDialogs().catch(() => {});
    await app.waitPersisted({ timeout: 120000 });
    await sleep(2000);
    await app.cdp.send('Network.setCacheDisabled', { cacheDisabled: ctx.cacheOff });
    await app.page.goto('about:blank');
    const result = await record(ctx, 'warm', async () => {
      await app.goto('', { ready: false });
      await app.waitReady({ timeout: 240000 });
      const marks = await app.bootMarks();
      await sleep(2500);
      return { readyMs: marks.catalogReady, firstCardsMs: marks.firstCards, fcp: marks.fcp, lcp: marks.lcp };
    });
    await app.cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
    await sleep(1500);
    return result;
  },
  async tab(ctx) {
    const { app } = ctx;
    await app.section('vod');
    await sleep(1500);
    return record(ctx, 'tab', async () => {
      const latencies = [];
      for (const sec of ['live', 'series', 'vod', 'history', 'live', 'series', 'vod', 'history']) {
        const ms = await app.page.evaluate(async (name) => {
          const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const t0 = performance.now();
          document.querySelector(`#sections .sec[data-sec="${name}"]`).click();
          await raf2();
          return performance.now() - t0;
        }, sec);
        latencies.push({ sec, ms: Math.round(ms * 10) / 10 });
        await sleep(1000);
      }
      return { latencies };
    }, { invalidation: ctx.inv });
  },
  async chip(ctx) {
    const { app } = ctx;
    await app.section('vod');
    await sleep(1500);
    return record(ctx, 'chip', async () => {
      const latencies = [];
      for (let i = 0; i < 6; i++) {
        const ms = await app.page.evaluate(async (n) => {
          const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const chips = [...document.querySelectorAll('#groups .g')];
          const t0 = performance.now();
          if (chips[n]) chips[n].click();
          await raf2();
          return performance.now() - t0;
        }, i + 1);
        latencies.push({ n: i + 1, ms: Math.round(ms * 10) / 10 });
        await sleep(1000);
      }
      return { latencies };
    }, { invalidation: ctx.inv });
  },
  async search(ctx) {
    const { app } = ctx;
    await app.section('vod');
    await sleep(1500);
    const result = await record(ctx, 'search', async () => {
      for (const ch of 'harbo') {
        await app.page.evaluate((c) => { const q = document.querySelector('#q'); q.value += c; q.dispatchEvent(new Event('input', { bubbles: true })); }, ch);
        await sleep(140);
      }
      await sleep(3000); // the debounce and the render of the results
      return { results: await app.page.evaluate(() => document.querySelectorAll('#list .ch').length) };
    }, { invalidation: ctx.inv });
    await app.clearSearch().catch(() => {});
    await sleep(1500);
    return result;
  },
  async dpad(ctx) {
    const { app } = ctx;
    await app.section('vod');
    await sleep(1500);
    return record(ctx, 'dpad', async () => {
      await app.press('Down', { times: 20, delay: 150 });
      await sleep(1200);
      return { focus: await app.page.evaluate(() => { const f = document.querySelector('.tv-focus'); return f ? (f.dataset.itemId || f.id || f.className) : null; }) };
    }, { invalidation: ctx.inv });
  },
  async play(ctx) {
    const { app } = ctx;
    await app.section('vod');
    await sleep(1500);
    const result = await record(ctx, 'play', async () => {
      const t0 = Date.now();
      await app.tap('#list .ch');
      await app.waitPlaying({ minTime: 0.3, timeout: 120000 });
      const startMs = Date.now() - t0;
      await sleep(1500);
      return { startMs };
    }, { invalidation: ctx.inv });
    await app.closePlayerUi().catch(() => {});
    await sleep(1000);
    return result;
  }
};

async function oneRep(browser, stack, opts, rep, outDir, variant) {
  const dir = path.join(outDir, `rep${rep}`);
  fs.mkdirSync(dir, { recursive: true });
  const startUrl = variant && opts.file ? require('url').pathToFileURL(path.join(VROOT, variant.basePath)).href : undefined; // the TV loads the packaged app from file://
  const app = await h.openApp({ profile: opts.profile, stack, browser, login: 'none', ready: 'none', throttle: { cpu: opts.cpu }, basePath: variant ? variant.basePath : '', startUrl });
  const ctx = { app, browser, dir, keep: rep <= opts.keep, cacheOff: opts.cache !== 'on', inv: opts.inv === '1', cats: opts.cats };
  const phases = {};
  try {
    await app.page.evaluate((v) => localStorage.setItem('xtMeta', JSON.stringify(v)), { s: stack.mockUrl, u: stack.creds.username, p: stack.creds.password });
    if (!opts.phases.includes('cold')) { // the interaction phases need a loaded catalog
      await app.page.reload({ waitUntil: 'domcontentloaded' });
      await app.waitReady({ timeout: 240000 });
      await app.waitPersisted({ timeout: 120000 });
      await sleep(2000);
    }
    for (const name of opts.phases) {
      if (name === 'dpad' && opts.profile !== 'tv') continue;
      const t0 = Date.now();
      try {
        phases[name] = await PHASES[name](ctx);
        console.log(`  ${variant ? `${variant.name} ` : ''}rep ${rep} ${name.padEnd(6)} ${((Date.now() - t0) / 1000).toFixed(1)} s  busy ${phases[name].trace.whole.busyMs} ms  trace ${(phases[name].traceBytes / 1024).toFixed(0)} kB`);
      } catch (err) {
        phases[name] = { error: String(err && err.message ? err.message : err).slice(0, 300) };
        console.log(`  ${variant ? `${variant.name} ` : ''}rep ${rep} ${name} FAILED: ${phases[name].error}`);
      }
    }
  } finally {
    await app.close();
  }
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ meta: { root: opts.root, profile: opts.profile, cpu: opts.cpu, cacheOff: ctx.cacheOff, images: opts.images, cats: opts.cats, rep, variant: variant ? variant.name : null }, phases }, null, 1));
  return phases;
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const opts = {
    root: path.resolve(args.root || h.config().root),
    label: args.label || 'adhoc',
    profile: args.profile || 'tv',
    cpu: Number(args.cpu) || 6,
    reps: Number(args.reps) || 3,
    first: Number(args.first) || 1,
    keep: args.keep === undefined ? 1 : Number(args.keep),
    size: args.size || 'default',
    images: args.images || 'raster',
    cache: args.cache || 'off',
    cats: args.cats || 'timeline',
    inv: args.inv || '0',
    variants: args.variants ? args.variants.split(',') : [],
    file: args.file === '1',
    phases: (args.phases || 'cold,warm,tab,chip,search,dpad,play').split(',')
  };
  // With --variants each rep runs every variant in turn (see experiment.js) and each lands in its own LABEL-VARIANT directory.
  const variants = [];
  const vroot = opts.variants.length ? prepareVroot(opts.root) : null;
  for (const name of opts.variants) {
    if (!VARIANTS[name]) throw new Error(`unknown variant "${name}" (known: ${Object.keys(VARIANTS).join(', ')})`);
    variants.push({ name, basePath: await materializeVariant(name, opts.root, await prepareVariant(name, opts.root)) });
  }
  const runs = variants.length ? variants : [null];
  const dirOf = (v) => path.join(REPORTS, v ? `${opts.label}-${v.name}` : opts.label, `${opts.profile}-${opts.cpu}x`);
  for (const v of runs) fs.mkdirSync(dirOf(v), { recursive: true });
  console.log(`forensics ${opts.label}: ${opts.profile} ${opts.cpu}x, reps ${opts.first}..${opts.first + opts.reps - 1}, root ${opts.root}, images ${opts.images}, cache ${opts.cache}, categories ${opts.cats}, invalidation ${opts.inv}${variants.length ? `, variants ${opts.variants.join(',')}` : ''}`);
  const stack = await h.startStack({ size: opts.size, root: vroot || opts.root, mock: { cacheLists: true, images: opts.images } });
  const browser = await h.launchBrowser();
  try {
    for (let rep = opts.first; rep < opts.first + opts.reps; rep++) for (const v of runs) await oneRep(browser, stack, opts, rep, dirOf(v), v);
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
  console.log(`done: ${runs.map(dirOf).join(', ')}`);
})().catch((err) => { console.error(err); process.exit(1); });
