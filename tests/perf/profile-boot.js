'use strict';
/* Where does boot time go? CPU-profiles a cold and a warm boot of the app (any checkout, any profile) and prints the
 * self time per script and the hottest functions, so two builds can be compared without guessing.
 *
 *   node tests/perf/profile-boot.js [--root DIR] [--profile mobile|tv|desktop] [--size small|default|huge] [--cpu 1] [--runs 3] [--top 12]
 *
 * One fresh browser context per run: the first load has no login (so it caches nothing), the saved login is then
 * stored and the tab is reloaded under the profiler: that is the cold boot (the catalog comes from the provider; the
 * script and style files are already in the browser cache, so this is about the app's own work). The next reload is
 * the warm boot (catalog from the cache). Numbers are medians over the runs, in milliseconds of main-thread JS time
 * (sampling profiler self time), so they exclude network waits, layout and paint. */

const path = require('path');
const h = require('../helpers/harness');
const { median } = require('../helpers/util');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

/** Self time (ms) per script URL and per function from a Profiler.stop() result. */
function analyse(profile, rootUrl) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dt = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i], (self.get(profile.samples[i]) || 0) + (dt[i] || 0) / 1000);
  const scripts = new Map();
  const functions = new Map();
  for (const [id, ms] of self) {
    const cf = byId.get(id).callFrame;
    const url = cf.url ? cf.url.replace(rootUrl, '') || '/' : `(${cf.functionName || 'native'})`;
    scripts.set(url, (scripts.get(url) || 0) + ms);
    const fn = `${cf.functionName || '(anonymous)'} ${cf.url ? `${path.basename(cf.url)}:${cf.lineNumber + 1}` : ''}`.trim();
    functions.set(fn, (functions.get(fn) || 0) + ms);
  }
  const idle = scripts.get('(idle)') || 0;
  scripts.delete('(idle)');
  scripts.delete('(program)');
  return { scripts, functions, totalMs: [...self.values()].reduce((a, b) => a + b, 0) - idle };
}

async function profiled(app, action) {
  await app.cdp.send('Profiler.enable');
  await app.cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await app.cdp.send('Profiler.start');
  await action();
  await app.waitReady({ timeout: 180000 });
  const { profile } = await app.cdp.send('Profiler.stop');
  return analyse(profile, app.appUrl);
}

async function oneRun(browser, stack, profileName, cpu) {
  const app = await h.openApp({ profile: profileName, stack, browser, login: 'none', ready: 'none', throttle: { cpu } });
  try {
    const login = { s: stack.mockUrl, u: stack.creds.username, p: stack.creds.password };
    await app.page.evaluate((v) => localStorage.setItem('xtMeta', JSON.stringify(v)), login);
    const cold = await profiled(app, () => app.page.reload({ waitUntil: 'domcontentloaded' }));
    await app.waitNoDialogs().catch(() => {});
    await app.waitPersisted({ timeout: 90000 });
    const warm = await profiled(app, () => app.page.reload({ waitUntil: 'domcontentloaded' }));
    return { cold, warm };
  } finally {
    await app.close();
  }
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || h.config().root);
  const profileName = args.profile || 'mobile';
  const runs = Number(args.runs) || 3;
  const top = Number(args.top) || 12;
  const cpu = Number(args.cpu) || 1;
  const stack = await h.startStack({ size: args.size || 'default', root, mock: { cacheLists: true } });
  const browser = await h.launchBrowser();
  try {
    const results = [];
    for (let i = 0; i < runs; i++) results.push(await oneRun(browser, stack, profileName, cpu));
    for (const phase of ['cold', 'warm']) {
      const list = results.map((r) => r[phase]);
      const urls = [...new Set(list.flatMap((r) => [...r.scripts.keys()]))];
      const fns = [...new Set(list.flatMap((r) => [...r.functions.keys()]))];
      const med = (pick, key) => median(list.map((r) => pick(r).get(key) || 0));
      const scriptRows = urls.map((u) => [u, med((r) => r.scripts, u)]).sort((a, b) => b[1] - a[1]).slice(0, top);
      const fnRows = fns.map((f) => [f, med((r) => r.functions, f)]).sort((a, b) => b[1] - a[1]).slice(0, top);
      console.log(`\n== ${phase} boot, ${profileName}, ${args.size || 'default'} catalog, ${cpu}x CPU, ${root}`);
      console.log(`main-thread time excluding idle (median of ${runs}): ${median(list.map((r) => r.totalMs)).toFixed(0)} ms`);
      console.log('self time by script:');
      for (const [u, ms] of scriptRows) console.log(`  ${ms.toFixed(1).padStart(7)} ms  ${u}`);
      console.log('hottest functions:');
      for (const [f, ms] of fnRows) console.log(`  ${ms.toFixed(1).padStart(7)} ms  ${f}`);
    }
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
})().catch((err) => { console.error(err); process.exit(1); });
