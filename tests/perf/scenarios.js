'use strict';
/* What the perf suite measures for one cell (profile x catalog size x CPU/network throttle):
 *  - cold boot (fresh storage): first paint, first cards, catalog ready, heap/DOM, long tasks, bytes
 *  - warm boot (reload with the catalog cached)
 *  - interactions on a booted app: first and next search, tab and category switches, series open, scroll jank,
 *    d-pad latency (TV), movie start, and heap/DOM after ~25 interactions.
 * Every number is "lower is better" except fps. */

const h = require('../helpers/harness');
const { median, percentile } = require('../helpers/util');
const probes = require('./probes');

const MB = 1024 * 1024;
const SEARCHES = ['night', 'the', 'قاهرة', 'zzzzqq', '2019', 'harbor storm'];
const TABS = ['series', 'live', 'history', 'vod', 'series', 'live', 'vod', 'series', 'live', 'vod'];
const READY_TIMEOUT = { small: 60000, default: 120000, huge: 300000 };

const stat = (values) => {
  const v = values.filter((x) => Number.isFinite(x));
  return v.length ? { n: v.length, median: median(v), p95: percentile(v, 95), max: Math.max(...v), min: Math.min(...v) } : { n: 0, median: NaN, p95: NaN, max: NaN, min: NaN };
};

async function collectBoot(app) {
  // Headless Chrome presents its first frame a few hundred ms after the DOM is ready; wait for the paint entries.
  await app.page.waitForFunction(() => window.__sl.fcp > 0, null, { timeout: 8000, polling: 50 }).catch(() => {});
  const marks = await app.bootMarks();
  const m = await app.metrics({ gc: true });
  const res = await app.resources();
  const net = app.network();
  const bytes = (...types) => types.reduce((n, t) => n + ((net.byType[t] || {}).bytes || 0), 0);
  // The CDP counters (script/layout/style/task time and counts) start again from zero in every new document, so a reload
  // is measured by its own values; subtracting the previous document's totals made the warm figures negative.
  const delta = (key) => m[key];
  return {
    fcp: marks.fcp,
    lcp: marks.lcp,
    firstCards: marks.firstCards,
    catalogReady: marks.catalogReady,
    heapMB: m.heapUsed / MB,
    nodes: m.nodes,
    listeners: m.listeners,
    longTaskCount: m.longTasks.count,
    longTaskMs: m.longTasks.totalMs,
    blockingMs: m.longTasks.blockingMs,
    longTaskMaxMs: m.longTasks.maxMs,
    scriptMs: delta('scriptMs'),
    layoutMs: delta('layoutMs'),
    styleMs: delta('styleMs'),
    taskMs: delta('taskMs'),
    layoutCount: delta('layoutCount'),
    styleRecalcCount: delta('styleRecalcCount'),
    bytesTotal: net.total.bytes,
    bytesScript: bytes('Script'),
    bytesCss: bytes('Stylesheet'),
    bytesApi: bytes('XHR', 'Fetch'),
    bytesImage: bytes('Image'),
    requests: net.total.count,
    appJsBytes: res.appScriptBytes,
    vendorJsBytes: res.vendorScriptBytes,
    cssBytes: res.styleBytes,
    pageErrors: app.takeErrors().length
  };
}

async function bootRuns(ctx) {
  const { profile, stack, browser, cpu, network, runs, timeout } = ctx;
  const cold = [];
  const warm = [];
  for (let i = 0; i < runs; i++) {
    const app = await h.openApp({ profile, stack, browser, throttle: { cpu, network }, readyTimeout: timeout, login: 'seed' });
    try {
      cold.push(await collectBoot(app));
      await app.waitPersisted({ timeout: 60000 }).catch(() => {});
      app.resetNetwork();
      await app.page.reload({ waitUntil: 'domcontentloaded' });
      await app.waitReady({ timeout });
      warm.push(await collectBoot(app));
    } finally {
      await app.close();
    }
  }
  return { cold, warm };
}

const PAGE = { input: '#q', list: '#list', card: '#list .ch' };

async function scrollJank(app, profile) {
  const { page } = app;
  await page.evaluate(probes.probeClick, '#groups .g[data-g="All"]');
  await page.waitForFunction(() => document.querySelectorAll('#list .row-strip').length > 2, null, { timeout: 30000 }).catch(() => {});
  const before = await app.metrics();
  const run = await app.measureFrames(async () => {
    if (profile === 'tv') {
      await app.press('Down', { times: 30, delay: 50 });
      await app.press('Up', { times: 30, delay: 50 });
    } else if (profile === 'mobile') {
      for (let i = 0; i < 5; i++) await app.fling({ from: { x: 206, y: 720 }, to: { x: 206, y: 260 } });
      for (let i = 0; i < 5; i++) await app.fling({ from: { x: 206, y: 260 }, to: { x: 206, y: 720 } });
    } else {
      await page.mouse.move(700, 450);
      for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 160); await h.sleep(25); }
      for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -160); await h.sleep(25); }
    }
  });
  const after = await app.metrics();
  return { ...run, longTaskMs: after.longTasks.totalMs - before.longTasks.totalMs, layoutCount: after.layoutCount - before.layoutCount };
}

async function dpadLatency(app) {
  const { page } = app;
  await page.evaluate(probes.installDpadProbe);
  // Start from the first card of the first row, then walk down the rows and back, and along a row.
  const keys = [...Array(10).fill('Down'), ...Array(10).fill('Up'), ...Array(6).fill('Right'), ...Array(6).fill('Left')];
  for (const key of keys) {
    const seen = await page.evaluate(probes.readDpad);
    await app.press(key);
    await page.waitForFunction((n) => window.__sl.dpad.samples.length > n, seen, { timeout: 1000, polling: 10 }).catch(() => {});
  }
  const samples = await page.evaluate(() => window.__sl.dpad.samples);
  return { moves: samples.length, presses: keys.length, focus: stat(samples.map((s) => s.focus)), paint: stat(samples.map((s) => s.paint)) };
}

async function interactions(ctx) {
  const { profile, stack, browser, cpu, network, timeout } = ctx;
  const app = await h.openApp({ profile, stack, browser, throttle: { cpu, network }, readyTimeout: timeout, login: 'seed' });
  const { page } = app;
  try {
    await app.waitPersisted({ timeout: 60000 }).catch(() => {});
    const renderProbe = await page.evaluate(probes.installRenderProbe);
    const before = await app.metrics({ gc: true });
    let count = 0;

    const searchFirst = await page.evaluate(probes.probeSearch, { value: 'Midnight Harbor', ...PAGE });
    count++;
    const searchNext = [];
    for (const q of [...SEARCHES, '']) {
      searchNext.push(await page.evaluate(probes.probeSearch, { value: q, ...PAGE }));
      count++;
    }

    const tab = [];
    for (const sec of TABS) {
      tab.push(await page.evaluate(probes.probeClick, `#sections .sec[data-sec="${sec}"]`));
      count++;
    }

    await page.evaluate(probes.probeClick, '#sections .sec[data-sec="vod"]');
    const chipTotal = await page.$$eval('#groups .g', (els) => els.length);
    const chip = [];
    for (let i = 1; i <= Math.min(7, chipTotal); i++) {
      const r = await page.evaluate(probes.probeClick, `#groups .g:nth-child(${i})`);
      if (r) { chip.push(r); count++; }
    }

    const scroll = await scrollJank(app, profile);
    count += 2;

    const dpad = profile === 'tv' ? await dpadLatency(app) : null;
    if (dpad) count += dpad.presses;

    await page.evaluate(probes.probeClick, '#sections .sec[data-sec="series"]');
    const series = [];
    for (const index of [2, 5]) {
      const r = await page.evaluate(probes.probeSeries, { index, back: true });
      if (r) { series.push(r); count++; }
    }

    await page.evaluate(probes.probeClick, '#sections .sec[data-sec="vod"]');
    await app.search('Midnight Harbor');
    const start = await app.time('movie start', async () => {
      await app.tap(app.card('Midnight Harbor'));
      await app.waitPlaying({ minTime: 0.5, timeout: 60000 });
    });
    count++;
    await app.closePlayerUi();
    await app.clearSearch();
    count++;

    const after = await app.metrics({ gc: true });
    return {
      count,
      renderProbe,
      searchFirst,
      searchNext,
      tab,
      chip,
      scroll,
      series,
      dpad,
      movieStartMs: start.ms,
      heapBeforeMB: before.heapUsed / MB,
      heapAfterMB: after.heapUsed / MB,
      nodesBefore: before.nodes,
      nodesAfter: after.nodes,
      listenersBefore: before.listeners,
      listenersAfter: after.listeners,
      pageErrors: app.takeErrors().length
    };
  } finally {
    await app.close();
  }
}

/** Turns repeated boot samples and the one interaction pass into a flat { 'cold.fcp': {median,min,max,values}, ... } map. */
function flatten({ cold, warm, interact }) {
  const out = {};
  const add = (key, values) => { out[key] = { ...stat(values), values }; };
  const bootKeys = ['fcp', 'lcp', 'firstCards', 'catalogReady', 'heapMB', 'nodes', 'listeners', 'longTaskCount', 'longTaskMs', 'blockingMs', 'longTaskMaxMs', 'scriptMs', 'layoutMs', 'styleMs', 'taskMs', 'layoutCount', 'styleRecalcCount', 'bytesTotal', 'bytesScript', 'bytesCss', 'bytesApi', 'bytesImage', 'requests', 'appJsBytes', 'vendorJsBytes', 'cssBytes', 'pageErrors'];
  for (const k of bootKeys) {
    add(`cold.${k}`, cold.map((r) => r[k]));
    add(`warm.${k}`, warm.map((r) => r[k]));
  }
  if (!interact) return out;
  const one = (key, v) => add(key, [v]);
  one('search.first.dom', interact.searchFirst.dom);
  one('search.first.paint', interact.searchFirst.paint);
  const nx = interact.searchNext.filter((s) => s.results >= 0);
  add('search.next.paint.p50', [stat(nx.map((s) => s.paint)).median]);
  add('search.next.paint.p95', [stat(nx.map((s) => s.paint)).p95]);
  add('search.next.dom.p50', [stat(nx.map((s) => s.dom)).median]);
  if (interact.renderProbe) {
    one('search.first.render', interact.searchFirst.render);
    add('search.next.render.p50', [stat(nx.map((s) => s.render)).median]);
    add('search.next.render.max', [stat(nx.map((s) => s.render)).max]);
  }
  const t = stat(interact.tab.filter(Boolean).map((x) => x.paint));
  one('tab.paint.p50', t.median); one('tab.paint.p95', t.p95); one('tab.paint.max', t.max);
  const ts = stat(interact.tab.filter(Boolean).map((x) => x.script));
  one('tab.script.p50', ts.median);
  if (interact.renderProbe) one('tab.render.p50', stat(interact.tab.filter(Boolean).map((x) => x.render)).median);
  const c = stat(interact.chip.map((x) => x.paint));
  one('chip.paint.p50', c.median); one('chip.paint.p95', c.p95);
  if (interact.renderProbe) one('chip.render.p50', stat(interact.chip.map((x) => x.render)).median);
  one('scroll.frames', interact.scroll.frames);
  one('scroll.over50', interact.scroll.over50);
  one('scroll.over100', interact.scroll.over100);
  one('scroll.maxMs', interact.scroll.maxMs);
  one('scroll.p95Ms', interact.scroll.p95Ms);
  one('scroll.fps', interact.scroll.fps);
  one('scroll.longTaskMs', interact.scroll.longTaskMs);
  one('scroll.layoutCount', interact.scroll.layoutCount);
  const s = stat(interact.series.filter((x) => x.ok).map((x) => x.ms));
  one('series.open.p50', s.median);
  one('series.back.p50', stat(interact.series.map((x) => x.backMs)).median);
  if (interact.dpad) {
    one('dpad.focus.p50', interact.dpad.focus.median);
    one('dpad.paint.p50', interact.dpad.paint.median);
    one('dpad.paint.p95', interact.dpad.paint.p95);
    one('dpad.paint.max', interact.dpad.paint.max);
    one('dpad.moved', interact.dpad.moves);
  }
  one('play.startMs', interact.movieStartMs);
  one('after.heapMB', interact.heapAfterMB);
  one('after.heapGrowthMB', interact.heapAfterMB - interact.heapBeforeMB);
  one('after.nodes', interact.nodesAfter);
  one('after.listeners', interact.listenersAfter);
  one('interactions', interact.count);
  one('pageErrors.interactions', interact.pageErrors);
  return out;
}

/** Measures one cell. ctx: { profile, size, cpu, network, runs, stack, browser, interact } */
async function measureCell(ctx) {
  const timeout = READY_TIMEOUT[ctx.size] || 120000;
  const full = { ...ctx, timeout };
  const { cold, warm } = await bootRuns(full);
  const interact = ctx.interact === false ? null : await interactions(full);
  return { profile: ctx.profile, size: ctx.size, cpu: ctx.cpu, net: ctx.network, runs: ctx.runs, metrics: flatten({ cold, warm, interact }) };
}

module.exports = { measureCell, stat };
