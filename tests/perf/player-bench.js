'use strict';
/* Player / runtime benchmark. Runs the same scenarios against any checkout so before/after numbers come from one tool:
 *
 *   node tests/perf/player-bench.js --root <checkout> --label before [--only boot,leak,dpad,seek] [--runs 5] [--cycles 60]
 *
 * boot   TV profile, 6x CPU throttle, reload from cache: first paint, time to catalog, script time, bytes by type.
 * leak   open/close a movie (native) and a live channel (hls.js -> native fallback) N times; heap / DOM nodes / listeners.
 * dpad   TV profile, 6x CPU, a 500-card grid: key -> next frame latency per D-pad press, plus the focus trace.
 * seek   main-thread cost of seek key presses with a large watch history, and of pausing with a 500-card list.
 * playcpu main-thread time per 10 s of playback, of seeking and of a paused player (6x CPU, TV, 500 cards behind the player).
 * Prints a table and writes tests/reports/player-bench-<label>.json. One browser at a time, everything closed on exit. */

const fs = require('fs');
const path = require('path');
const h = require('../helpers/harness');

const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const ROOT = path.resolve(opt('root', path.join(__dirname, '..', '..')));
const COMPARE = opt('compare', '');   // second checkout, measured interleaved with --root (boot only)
const LABEL = opt('label', 'run');
const ONLY = (opt('only', 'boot,leak,dpad,seek')).split(',');
const RUNS = Number(opt('runs', 5));
const CYCLES = Number(opt('cycles', 60));
const log = (...a) => console.log(...a);

/** Boot cost per checkout, TV profile at 6x CPU. With --compare the two checkouts are reloaded alternately so machine
 *  load drifts affect both the same way. cold = every request hits the server, warm = the HTTP cache may answer. */
async function boot() {
  const roots = [ROOT, ...(COMPARE ? [path.resolve(COMPARE)] : [])];
  const browser = await h.launchBrowser();
  const subjects = [];
  try {
    for (const root of roots) {
      const stack = await h.startStack({ size: 'small', root });
      const app = await h.openApp({ profile: 'tv', stack, browser });
      // The first boot downloaded and cached the catalog; wait until the snapshot is persisted so reloads boot from cache.
      await app.waitFor(() => { try { return Boolean(localStorage.getItem('fastBootV1')); } catch { return false; } }, null, { timeout: 15000 });
      await app.sleep(500);
      subjects.push({ root, stack, app, cold: [], warm: [] });
    }
    for (const mode of ['cold', 'warm']) {
      for (let i = 0; i < RUNS + 1; i++) {
        for (const s of subjects) {
          await s.app.throttle({ cpu: 6 });
          await s.app.cdp.send('Network.setCacheDisabled', { cacheDisabled: mode === 'cold' });
          s.app.resetNetwork();
          const t = await s.app.time('boot', () => s.app.reload());
          const m = await s.app.metrics();
          const nav = await s.app.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { dcl: n.domContentLoadedEventEnd, interactive: n.domInteractive }; });
          const net = s.app.network();
          await s.app.throttle({ cpu: 1 });
          if (i === 0) continue; // warm-up run
          s[mode].push({
            fcp: m.fcp,
            interactive: nav.interactive,
            dcl: nav.dcl,
            readyWall: t.ms,
            // Performance.getMetrics counters restart with each document, so the post-reload values are the boot cost.
            scriptMs: m.scriptMs,
            longTaskMs: m.longTasks.totalMs,
            bytes: net.total.bytes,
            scriptBytes: (net.byType.Script || {}).bytes || 0,
            scriptCount: (net.byType.Script || {}).count || 0
          });
        }
      }
    }
    for (const s of subjects) s.app.assertNoErrors();
  } finally {
    for (const s of subjects) { await s.app.close().catch(() => {}); await s.stack.stop().catch(() => {}); }
    await browser.close().catch(() => {});
  }
  const keys = ['fcp', 'interactive', 'dcl', 'readyWall', 'scriptMs', 'longTaskMs', 'bytes', 'scriptBytes', 'scriptCount'];
  return Object.fromEntries(subjects.map((s, i) => [i === 0 ? 'A' : 'B', {
    root: s.root,
    ...Object.fromEntries(['cold', 'warm'].map((mode) => [mode, { runs: s[mode], median: Object.fromEntries(keys.map((k) => [k, h.median(s[mode].map((r) => r[k]))])) }]))
  }]));
}

async function leak() {
  const stack = await h.startStack({ size: 'small', root: ROOT });
  const browser = await h.launchBrowser();
  const out = {};
  let app;
  try {
    app = await h.openApp({ profile: 'desktop', stack, browser });
    const cycle = async (kind, i) => {
      await app.evaluate(({ kind: k, i: n }) => { const list = catalog[k]; play(list[n % list.length]); }, { kind, i });
      await app.waitPlaying({ minTime: 0.1, timeout: 25000 });
      await app.evaluate(() => closePlayer());
      await app.waitFor(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
    };
    for (const kind of ['vod', 'live']) {
      for (let i = 0; i < 4; i++) await cycle(kind, i); // warm-up: lazy libraries, caches, JIT
      const samples = [];
      const snap = async (n) => { const m = await app.metrics({ gc: true }); samples.push({ cycle: n, heapMB: m.heapUsed / 1048576, nodes: m.nodes, listeners: m.listeners }); };
      await snap(0);
      for (let n = 1; n <= CYCLES; n++) {
        await cycle(kind, n + 4);
        if (n % 10 === 0) await snap(n);
      }
      const first = samples[0], last = samples[samples.length - 1];
      out[kind] = { samples, heapDeltaMB: last.heapMB - first.heapMB, nodesDelta: last.nodes - first.nodes, listenersDelta: last.listeners - first.listeners };
    }
    out.pageErrors = app.takeErrors().filter((e) => !/TransmuxingController|Unsupported media|MEDIA_ERR|Hls|mpegts/i.test(e.text)).map((e) => e.text.slice(0, 200));
  } finally {
    if (app) await app.close();
    await browser.close().catch(() => {});
    await stack.stop();
  }
  return out;
}

/** Presses the key plan on the current view and returns one { key, ms, handler, focus } per press (6x CPU is applied by the caller). */
const DPAD_PLAN = [['Right', 12], ['Down', 8], ['Left', 6], ['Up', 4], ['Down', 6], ['Right', 6]];
async function installKeyProbe(app) {
  // Latency probe: this capture-phase listener runs before the app's own and records the key time; the end is taken
  // once the frame that follows the app's handler has been produced.
  await app.evaluate(() => {
    window.__dp = { t0: 0, done: [] };
    window.addEventListener('keydown', () => {
      const dp = window.__dp;
      dp.t0 = performance.now();
      const entry = { ms: 0, handler: 0 };
      // handler: a message queued now is processed once the key's event handlers have all run (before the frame)
      const h1 = new MessageChannel();
      h1.port1.onmessage = () => { entry.handler = performance.now() - dp.t0; };
      h1.port2.postMessage(0);
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { entry.ms = performance.now() - dp.t0; dp.done.push(entry); };
      requestAnimationFrame(() => ch.port2.postMessage(0));
    }, true);
  });
}
async function runKeyPlan(app, plan = DPAD_PLAN) {
  const trace = [];
  for (const [key, times] of plan) {
    for (let i = 0; i < times; i++) {
      const before = await app.evaluate(() => window.__dp.done.length);
      await app.press(key);
      await app.waitFor((n) => window.__dp.done.length > n, before, { timeout: 15000 });
      const last = await app.evaluate(() => { const e = window.__dp.done[window.__dp.done.length - 1]; return { ms: e.ms, handler: e.handler, focus: (tvFocusedEl && (tvFocusedEl.dataset.itemId || tvFocusedEl.id)) || '' }; });
      trace.push({ key, ms: last.ms, handler: last.handler, focus: last.focus });
    }
  }
  return trace;
}
const summarize = (trace) => {
  const ms = trace.map((t) => t.ms);
  const by = (k) => { const v = trace.filter((t) => t.key === k); return { n: v.length, median: h.median(v.map((t) => t.ms)), max: Math.max(...v.map((t) => t.ms)) }; };
  return {
    n: ms.length, median: h.median(ms), p95: h.percentile(ms, 95), max: Math.max(...ms), mean: ms.reduce((a, b) => a + b, 0) / ms.length,
    byKey: Object.fromEntries(['Right', 'Left', 'Down', 'Up'].map((k) => [k, by(k)]))
  };
};

async function dpad() {
  const stack = await h.startStack({ size: 'default', root: ROOT });
  const browser = await h.launchBrowser();
  const out = {};
  let app;
  try {
    app = await h.openApp({ profile: 'tv', stack, browser });
    await app.search('a');
    out.cards = await app.cardCount();
    await installKeyProbe(app);
    await app.evaluate(() => { const first = document.querySelector('#list .ch.card') || document.querySelector('#list .ch'); setTvFocus(first); });
    await app.sleep(300);
    await app.throttle({ cpu: 6 });
    const trace = await runKeyPlan(app);
    await app.throttle({ cpu: 1 });
    out.latency = summarize(trace);
    out.focusTrace = trace.map((t) => t.focus);
    app.assertNoErrors();
  } finally {
    if (app) await app.close();
    await browser.close().catch(() => {});
    await stack.stop();
  }
  return out;
}

/** The pre-optimisation focus mover (from the sprint's base commit) installed into the same page and alternated with the
 *  current one, so both run on the same product, the same view and the same machine load. */
async function dpadab() {
  const { execFileSync } = require('child_process');
  const names = ['isElVisible', 'getFocusableCandidates', 'focusRail', 'moveInCards', 'moveTvFocus', 'setTvFocus'];
  const lines = execFileSync('git', ['show', '6afc7bf:js/app.js'], { cwd: h.REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split(/\r?\n/);
  const source = names.map((name) => {
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
    let end = start;
    while (end < lines.length && lines[end] !== '}') end++;
    return lines.slice(start, end + 1).join('\n');
  }).join('\n');
  const stack = await h.startStack({ size: 'default', root: ROOT });
  const browser = await h.launchBrowser();
  const out = { old: [], current: [] };
  let app;
  try {
    app = await h.openApp({ profile: 'tv', stack, browser });
    await app.search('a');
    out.cards = await app.cardCount();
    await installKeyProbe(app);
    await app.evaluate((src) => {
      const old = new Function(`${src}\nreturn { isElVisible, getFocusableCandidates, focusRail, moveInCards, moveTvFocus, setTvFocus };`)();
      const current = { isElVisible, getFocusableCandidates, focusRail, moveInCards, moveTvFocus, setTvFocus };
      window.__useNav = (mode) => { Object.assign(window, mode === 'old' ? old : current); };
    }, source);
    await app.throttle({ cpu: 6 });
    for (let round = 0; round < Math.max(2, RUNS); round++) {
      for (const mode of round % 2 ? ['current', 'old'] : ['old', 'current']) {
        await app.evaluate((m) => { window.__useNav(m); document.getElementById('list').scrollTop = 0; setTvFocus(document.querySelector('#list .ch.card')); }, mode);
        await app.sleep(200);
        out[mode].push(...(await runKeyPlan(app)));
      }
    }
    await app.throttle({ cpu: 1 });
    app.assertNoErrors();
  } finally {
    if (app) await app.close();
    await browser.close().catch(() => {});
    await stack.stop();
  }
  const result = { cards: out.cards, old: summarize(out.old), current: summarize(out.current) };
  result.sameFocusPath = JSON.stringify(out.old.map((t) => t.focus)) === JSON.stringify(out.current.map((t) => t.focus));
  return result;
}

/** On-screen keyboard on the search box: arrow moves and character presses at 6x CPU, with the live search re-rendering behind it. */
async function vkbd() {
  const stack = await h.startStack({ size: 'default', root: ROOT });
  const browser = await h.launchBrowser();
  const out = {};
  let app;
  try {
    app = await h.openApp({ profile: 'tv', stack, browser });
    await installKeyProbe(app);
    await app.evaluate(() => { openVirtualKeyboard(document.getElementById('q')); });
    await app.sleep(500);
    await app.throttle({ cpu: 6 });
    const arrows = [];
    const chars = [];
    const gaps = [];
    await app.evaluate(() => {
      window.__gaps = [];
      let last = performance.now();
      setInterval(() => { const now = performance.now(); window.__gaps.push(now - last); last = now; }, 16);
    });
    for (let i = 0; i < 14; i++) {
      for (const key of ['Right', 'Right', 'Down']) {
        const before = await app.evaluate(() => window.__dp.done.length);
        await app.press(key);
        await app.waitFor((n) => window.__dp.done.length > n, before, { timeout: 15000 });
        arrows.push(await app.evaluate(() => window.__dp.done[window.__dp.done.length - 1].ms));
      }
      const before = await app.evaluate(() => window.__dp.done.length);
      await app.press('Enter');
      await app.waitFor((n) => window.__dp.done.length > n, before, { timeout: 15000 });
      chars.push(await app.evaluate(() => window.__dp.done[window.__dp.done.length - 1].ms));
      await app.press('Up');
      await app.sleep(350); // a viewer's pause between characters; the debounced search render lands inside it
    }
    await app.sleep(1500);
    const g = await app.evaluate(() => window.__gaps.slice());
    await app.throttle({ cpu: 1 });
    out.typed = await app.evaluate(() => document.getElementById('q').value);
    out.arrow = { n: arrows.length, median: h.median(arrows), p95: h.percentile(arrows, 95), max: Math.max(...arrows) };
    out.character = { n: chars.length, median: h.median(chars), p95: h.percentile(chars, 95), max: Math.max(...chars) };
    out.mainThreadStalls = { over100ms: g.filter((x) => x > 100).length, over500ms: g.filter((x) => x > 500).length, maxMs: Math.max(...g) };
    app.assertNoErrors();
  } finally {
    if (app) await app.close();
    await browser.close().catch(() => {});
    await stack.stop();
  }
  return out;
}

async function seek() {
  const stack = await h.startStack({ size: 'default', root: ROOT });
  const browser = await h.launchBrowser();
  const out = {};
  let app;
  try {
    // A viewer with a long history: 4000 progress entries make every persistWatchState() expensive.
    const watchProg = {};
    for (let i = 0; i < 4000; i++) watchProg[`vod:${100000 + i}`] = { pos: 600 + i, dur: 7200, pct: 12, completed: false, updatedAt: Date.now() - i * 1000 };
    app = await h.openApp({ profile: 'tv', stack, browser, storage: { watchProg } });
    await app.search('a');
    out.cards = await app.cardCount();
    await app.evaluate(() => { play(shownItems.find((x) => x.url && x.kind === 'vod')); });
    await app.waitPlaying({ minTime: 1.2, timeout: 30000 });
    await app.throttle({ cpu: 6 });
    out.seek = await app.evaluate(() => {
      const times = [];
      for (let i = 0; i < 40; i++) {
        const t = performance.now();
        seekBy(i % 2 ? -10 : 10, true);
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      return { median: times[20], p95: times[38], max: times[39], total: times.reduce((a, b) => a + b, 0) };
    });
    // Pause with a full list behind the player: how long is the main thread stalled around the pause event? A heartbeat
    // timer (every 8 ms) records the longest gap; a stall shows up as one big gap.
    out.pause = await app.evaluate(async () => {
      const v = document.getElementById('v');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const runs = [];
      const idle = [];
      for (let i = 0; i < 5; i++) {
        await sleep(2500); // let anything scheduled by the previous step (progress save timer) settle first
        const gaps = [];
        let last = performance.now();
        const beat = setInterval(() => { const now = performance.now(); gaps.push(now - last); last = now; }, 8);
        v.pause();
        await sleep(1200);
        clearInterval(beat);
        v.play().catch(() => {});
        runs.push({ maxGap: Math.max(...gaps), blocked: gaps.reduce((n, g) => n + Math.max(0, g - 16), 0) });
        // control: the same heartbeat with nothing happening shows the noise floor of this machine at 6x CPU
        await sleep(2500);
        const quiet = [];
        last = performance.now();
        const beat2 = setInterval(() => { const now = performance.now(); quiet.push(now - last); last = now; }, 8);
        await sleep(1200);
        clearInterval(beat2);
        idle.push(Math.max(...quiet));
      }
      const med = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[2];
      return { maxGapMs: med('maxGap'), idleMaxGapMs: idle.sort((a, b) => a - b)[2], runs };
    });
    await app.throttle({ cpu: 1 });
    app.assertNoErrors();
  } finally {
    if (app) await app.close();
    await browser.close().catch(() => {});
    await stack.stop();
  }
  return out;
}

/** Steady-state cost of watching: main-thread time per 10 s of playback (6x CPU, TV profile, a 500-card list behind the player). */
async function playcpu() {
  const stack = await h.startStack({ size: 'default', root: ROOT });
  const browser = await h.launchBrowser();
  const out = {};
  let app;
  try {
    app = await h.openApp({ profile: 'tv', stack, browser });
    await app.search('a');
    out.cards = await app.cardCount();
    await app.evaluate(() => { play(shownItems.find((x) => x.url && x.kind === 'vod')); });
    await app.waitPlaying({ minTime: 1.2, timeout: 30000 });
    // the mock clip is 20 s long: loop it so the player stays open for the whole measurement instead of ending mid-window
    await app.evaluate(() => { document.getElementById('v').loop = true; if (!isFullscreen()) toggleFullscreen(); }); // openItem() does the same on a TV
    await app.sleep(500);
    await app.throttle({ cpu: 6 });
    const windowCost = async (label, during) => {
      const rows = [];
      for (let i = 0; i < Number(opt('windows', 5)); i++) {
        await app.sleep(1200);
        const a = await app.metrics();
        await during();
        const b = await app.metrics();
        rows.push({ scriptMs: b.scriptMs - a.scriptMs, layoutMs: b.layoutMs - a.layoutMs, styleMs: b.styleMs - a.styleMs, taskMs: b.taskMs - a.taskMs });
      }
      out[label] = Object.fromEntries(['scriptMs', 'layoutMs', 'styleMs', 'taskMs'].map((k) => [k, h.median(rows.map((r) => r[k]))]));
    };
    await windowCost('playing10s', () => app.sleep(10000));
    // seeking keeps the control bar and the progress UI updating every frame
    await windowCost('seeking10s', async () => {
      for (let i = 0; i < 20; i++) { await app.press(i % 2 ? 'Left' : 'Right'); await app.sleep(450); }
      await app.sleep(1000);
    });
    await app.evaluate(() => document.getElementById('v').pause());
    await windowCost('paused10s', () => app.sleep(10000));
    await app.throttle({ cpu: 1 });
    app.assertNoErrors();
  } finally {
    if (app) await app.close();
    await browser.close().catch(() => {});
    await stack.stop();
  }
  return out;
}

(async () => {
  const result = { label: LABEL, root: ROOT, at: new Date().toISOString() };
  const scenarios = { boot, leak, dpad, dpadab, vkbd, seek, playcpu };
  for (const name of ONLY) {
    if (!scenarios[name]) continue;
    const started = Date.now();
    log(`\n== ${name} (${LABEL}) ==`);
    try {
      result[name] = await scenarios[name]();
      const r = result[name];
      const brief = name === 'boot' ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { cold: v.cold.median, warm: v.warm.median }]))
        : name === 'leak' ? Object.fromEntries(['vod', 'live'].map((k) => [k, { heapDeltaMB: r[k].heapDeltaMB, nodesDelta: r[k].nodesDelta, listenersDelta: r[k].listenersDelta }]))
          : { ...r, focusTrace: undefined };
      log(JSON.stringify(brief, null, 1));
    } catch (err) {
      result[name] = { error: String((err && err.stack) || err) };
      log(`!! ${name} failed: ${result[name].error}`);
    }
    log(`(${((Date.now() - started) / 1000).toFixed(1)}s)`);
  }
  const outFile = path.join(h.REPORTS, `player-bench-${LABEL}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(result, null, 1));
  log(`\nwritten ${path.relative(process.cwd(), outFile)}`);
  process.exit(0);
})();
