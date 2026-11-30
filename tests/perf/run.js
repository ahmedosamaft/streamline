'use strict';
/* Performance suite: node tests/perf/run.js --label baseline [--root DIR] [--profile mobile,tv,desktop]
 *                   [--size small,default,huge] [--cpu 1,4,6] [--net none,fast3g] [--runs 3] [--full] [--no-interact]
 *                   [--images svg|raster] [--note TEXT] (free text kept in the report, e.g. for a root exported with git archive, which has no git info)
 * Without --profile/--size/--cpu it runs a standard set of cells (mobile 1x/4x, TV 1x/6x, desktop 1x; small, default
 * and huge catalogs). Posters are the mock's SVG drawings by default (comparable with older reports); --images raster serves
 * PNG bodies instead, which cost the page what a real catalog's JPEG posters cost (an SVG poster is a document of its own that
 * lays out and paints on the main thread). Results go to tests/reports/<label>.json and a table; compare two runs with
 * node tests/perf/compare.js A.json B.json. One browser at a time, everything is stopped when done. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const h = require('../helpers/harness');
const { measureCell } = require('./scenarios');
const { summaryTables, cellKey } = require('./report');

const STANDARD = [
  ['mobile', 'small', 1], ['mobile', 'default', 1], ['mobile', 'default', 4], ['mobile', 'default', 4, 'fast3g'], ['mobile', 'huge', 1],
  ['tv', 'small', 1], ['tv', 'default', 1], ['tv', 'default', 6], ['tv', 'huge', 6],
  ['desktop', 'small', 1], ['desktop', 'default', 1], ['desktop', 'huge', 1]
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    if (['full', 'no-interact', 'help', 'list'].includes(key)) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);

function planCells(args) {
  const filtered = args.profile || args.size || args.cpu || args.net;
  const nets = args.net ? list(args.net) : ['none'];
  if (!filtered && !args.full) return STANDARD.map(([profile, size, cpu, net]) => ({ profile, size, cpu, network: net || 'none' }));
  const profiles = args.profile ? list(args.profile) : h.PROFILES && Object.keys(h.PROFILES);
  const sizes = args.size ? list(args.size) : args.full ? ['small', 'default', 'huge'] : ['small', 'default'];
  const cpus = args.cpu ? list(args.cpu).map(Number) : args.full ? [1, 4, 6] : [1];
  const cells = [];
  for (const size of sizes) for (const profile of profiles) for (const cpu of cpus) for (const network of nets) cells.push({ profile, size, cpu, network });
  return cells;
}

function gitInfo(root) {
  try {
    const run = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return { commit: run('rev-parse', '--short', 'HEAD'), branch: run('rev-parse', '--abbrev-ref', 'HEAD'), dirty: run('status', '--porcelain', '--', 'js', 'styles', 'index.html', 'server.js').length > 0 };
  } catch {
    return { commit: 'unknown', branch: '', dirty: false };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node tests/perf/run.js --label NAME [--root DIR] [--note TEXT] [--profile a,b] [--size a,b] [--cpu 1,4,6] [--net none,fast3g] [--runs N] [--images svg|raster] [--full] [--no-interact] [--list]');
    return 0;
  }
  const label = args.label || 'adhoc';
  const root = path.resolve(args.root || h.config().root);
  const runs = Number(args.runs) || 3;
  const cells = planCells(args);
  if (args.list) { for (const c of cells) console.log(cellKey({ ...c, net: c.network })); return 0; }
  process.env.SL_LABEL = label;

  const git = gitInfo(root);
  const report = {
    label,
    note: args.note || '',
    images: args.images === 'raster' ? 'raster' : 'svg',
    startedAt: new Date().toISOString(),
    root,
    ...git,
    node: process.version,
    os: `${os.type()} ${os.release()}`,
    cpu: `${os.cpus()[0].model.trim()} x${os.cpus().length}`,
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
    freeMemoryGBAtStart: Number((os.freemem() / 2 ** 30).toFixed(1)),
    runs,
    cells: []
  };
  console.log(`perf "${label}"  root=${root}  commit=${git.commit}${git.dirty ? '+dirty' : ''}${args.note ? `  (${args.note})` : ''}  cells=${cells.length}  runs=${runs}`);

  const sizes = [...new Set(cells.map((c) => c.size))];
  let n = 0;
  for (const size of sizes) {
    const stack = await h.startStack({ size, root, mock: { cacheLists: true, images: args.images === 'raster' ? 'raster' : 'svg' } });
    const browser = await h.launchBrowser();
    try {
      report.chrome = browser.version();
      // The first page of a fresh browser is slower (process start-up, code caches): boot once and throw it away.
      await (await h.openApp({ profile: 'desktop', stack, browser, login: 'seed', readyTimeout: 300000 })).close();
      for (const c of cells.filter((x) => x.size === size)) {
        n++;
        const cellRuns = size === 'huge' && !args.runs ? Math.min(runs, 2) : runs;
        process.stdout.write(`[${n}/${cells.length}] ${c.profile} ${size} ${c.cpu}x${c.network !== 'none' ? ` ${c.network}` : ''} (${cellRuns} boot runs${args['no-interact'] ? '' : ' + interactions'}) ... `);
        const started = Date.now();
        try {
          const cell = await measureCell({ profile: c.profile, size, cpu: c.cpu, network: c.network, runs: cellRuns, stack, browser, interact: !args['no-interact'] });
          report.cells.push(cell);
          const m = cell.metrics;
          console.log(`${((Date.now() - started) / 1000).toFixed(0)}s  cold ready ${Math.round(m['cold.catalogReady'].median)} ms, errors ${m['cold.pageErrors'].max}`);
        } catch (err) {
          report.cells.push({ profile: c.profile, size, cpu: c.cpu, net: c.network, runs: cellRuns, error: String(err && err.message || err).slice(0, 500), metrics: {} });
          console.log(`FAILED: ${String(err && err.message || err).split('\n')[0]}`);
        }
      }
    } finally {
      await browser.close().catch(() => {});
      await stack.stop();
    }
  }

  report.finishedAt = new Date().toISOString();
  const dir = path.join(__dirname, '..', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 1));
  console.log(`\n${summaryTables(report.cells)}\n\nwrote ${file}`);
  return report.cells.some((c) => c.error) ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
