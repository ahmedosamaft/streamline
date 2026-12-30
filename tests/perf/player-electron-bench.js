'use strict';
/* Electron main-process benchmark: one large gzip catalog request through the IPC HTTP client, in one or two checkouts
 * measured alternately so machine load affects both the same way.
 *
 *   node tests/perf/player-electron-bench.js --root <checkout> [--compare <checkout>] [--size default|huge] [--runs 3] [--requests 3] [--label name]
 *
 * round trip   renderer-side time of window.streamline.httpRequest (network + gunzip + IPC copy)
 * main stall   longest gap of a 10 ms timer in the main process while the request ran (what freezes IPC, logs, window events)
 * main RSS     peak resident memory of the main process above its idle level during the request
 * JSON.parse   renderer cost of parsing the text (identical in both checkouts, reported to show what the renderer pays)
 * Prints a table and writes tests/reports/player-electron-bench-<label>.json. One Electron at a time, always closed. */

const fs = require('fs');
const path = require('path');
const { createMockServer, CREDENTIALS } = require('../mock/xtream-server');

const REPO = path.resolve(__dirname, '..', '..');
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const ROOT = path.resolve(opt('root', REPO));
const COMPARE = opt('compare', '');
const SIZE = opt('size', 'default');
const RUNS = Number(opt('runs', 3));
const REQUESTS = Number(opt('requests', 3));
const LABEL = opt('label', 'run');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (values) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };

const electronPath = require(path.join(REPO, 'node_modules', 'electron'));
const playwright = require('playwright-core');

async function measure(root, url, tag) {
  console.error(`launch ${tag} (${root})`);
  const userData = path.join(REPO, 'tests', '.cache', `electron-bench-${process.pid}-${tag}`);
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const app = await playwright._electron.launch({ executablePath: electronPath, args: [root, `--user-data-dir=${userData}`], cwd: root });
  const rows = [];
  try {
    const win = await app.firstWindow();
    const seen = [];
    win.on('console', (m) => seen.push(`${m.type()}: ${m.text().slice(0, 160)}`));
    win.on('pageerror', (e) => seen.push(`pageerror: ${String(e).slice(0, 160)}`));
    try {
      // the first document of a Playwright-launched Electron sometimes has no preload API; any later navigation has it
      const hasApi = (timeout) => win.waitForFunction(() => Boolean(window.streamline), null, { timeout, polling: 100 }); // not rAF: a covered window with throttling on never paints
      await hasApi(10000).catch(async () => {
        await win.reload();
        await hasApi(30000);
      });
    } catch (err) {
      console.error(`no preload API after the reload: url=${win.url()} console=${JSON.stringify(seen.slice(-5))}`);
      throw err;
    }
    await sleep(1500); // let the app's own startup settle so it does not pollute the probe
    await app.evaluate(() => {
      const probe = globalThis.__benchProbe = { max: 0, peak: 0, last: Date.now() };
      probe.timer = setInterval(() => {
        const now = Date.now();
        probe.max = Math.max(probe.max, now - probe.last - 10);
        probe.last = now;
        probe.peak = Math.max(probe.peak, process.memoryUsage.rss());
      }, 10);
    });
    for (let i = 0; i <= REQUESTS; i++) { // the first request warms the JIT and is not reported
      await app.evaluate(() => { const p = globalThis.__benchProbe; p.max = 0; p.last = Date.now(); p.base = process.memoryUsage.rss(); p.peak = p.base; });
      const page = await win.evaluate(async (u) => {
        const t0 = performance.now();
        const res = await window.streamline.httpRequest({ url: u, ua: 'bench' });
        const t1 = performance.now();
        const data = JSON.parse(res.text);
        const t2 = performance.now();
        return { status: res.status, chars: res.text.length, items: Array.isArray(data) ? data.length : -1, roundTripMs: t1 - t0, parseMs: t2 - t1 };
      }, url);
      const main = await app.evaluate(() => { const p = globalThis.__benchProbe; return { stallMs: p.max, rssMB: (p.peak - p.base) / 1048576 }; });
      if (i > 0) rows.push({ ...page, ...main });
      await sleep(300);
    }
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(userData, { recursive: true, force: true });
  }
  return rows;
}

(async () => {
  const mock = createMockServer({ size: SIZE, gzip: true });
  const base = (await mock.listen(0)).url;
  const url = `${base}/player_api.php?username=${CREDENTIALS.username}&password=${CREDENTIALS.password}&action=get_vod_streams`;
  const subjects = [{ name: 'A', root: ROOT, rows: [] }, ...(COMPARE ? [{ name: 'B', root: path.resolve(COMPARE), rows: [] }] : [])];
  try {
    for (let run = 0; run < RUNS; run++) {
      for (const s of subjects) {
        for (let attempt = 1; ; attempt++) {
          try { s.rows.push(...await measure(s.root, url, `${s.name}${run}`)); break; } catch (err) {
            if (attempt >= 3) throw err;
            console.error(`launch failed (${String(err.message).split('\n')[0]}), retrying`);
          }
        }
        await sleep(1500);
      }
    }
  } finally {
    await mock.close().catch(() => {});
  }
  const keys = ['roundTripMs', 'stallMs', 'rssMB', 'parseMs'];
  const summary = subjects.map((s) => ({ name: s.name, root: s.root, chars: s.rows[0] && s.rows[0].chars, items: s.rows[0] && s.rows[0].items, samples: s.rows.length, median: Object.fromEntries(keys.map((k) => [k, median(s.rows.map((r) => r[k]))])), max: Object.fromEntries(keys.map((k) => [k, Math.max(...s.rows.map((r) => r[k]))])) }));
  console.log(`size=${SIZE} gzip catalog: ${summary[0].items} items, ${(summary[0].chars / 1048576).toFixed(1)} M chars`);
  console.log('subject  roundTrip(ms)  mainStall(ms)  mainRSS(+MB)  JSON.parse(ms)   [median / max over samples]');
  for (const s of summary) {
    const cell = (k, d = 0) => `${s.median[k].toFixed(d)} / ${s.max[k].toFixed(d)}`;
    console.log(`${s.name.padEnd(8)} ${cell('roundTripMs').padStart(13)}  ${cell('stallMs').padStart(13)}  ${cell('rssMB', 1).padStart(12)}  ${cell('parseMs').padStart(14)}   ${s.root}`);
  }
  const out = path.join(REPO, 'tests', 'reports', `player-electron-bench-${LABEL}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ size: SIZE, runs: RUNS, requests: REQUESTS, subjects: summary.map((s, i) => ({ ...s, rows: subjects[i].rows })) }, null, 2));
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
