'use strict';
/* A/B: two APKs measured in alternation, so whatever else loads this machine hits both alike. Each pair installs A, runs
 * one discarded warm-up launch (the first start after an install is slower), measures one cold start, then does the same
 * for B. The result is the median of the per-pair differences (B - A) next to the medians of both.
 * Usage: node tests/android/run.js ab --a=baseline.apk --b=app-debug.apk [--pairs=6] [--settle=4500]
 * The app keeps its data across the installs (same signature), so both start from the same cached catalog. */
const { coldStartRun } = require('../measure');

const KEYS = ['totalMs', 'applicationMs', 'activityGapMs', 'bridgeMs', 'pageStartMs', 'paintGapMs', 'nativeMs', 'fcpMs', 'settledMs', 'busyMs', 'appPssMb', 'webPssMb'];
const round = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : 'n/a');

module.exports = {
  description: 'A/B cold start of two APKs in alternation (--a=, --b=, --pairs=): median of the per-pair differences',
  async run({ dev, args, log, table, result }) {
    if (!args.a || !args.b) throw new Error('usage: ab --a=<apk> --b=<apk> [--pairs=6]');
    const pairs = Number(args.pairs) || 6;
    const settleMs = Number(args.settle) || 4500;
    const runs = { a: [], b: [] };

    const measure = async (label, apk) => {
      dev.install(apk);
      dev.start();
      await dev.sleep(7000); // warm-up launch after the install
      runs[label].push(await coldStartRun({ settleMs }));
    };

    for (let pair = 1; pair <= pairs; pair++) {
      // Alternate which one goes first, so a slow minute does not always land on the same side.
      const order = pair % 2 ? ['a', 'b'] : ['b', 'a'];
      for (const label of order) await measure(label, args[label]);
      log(`pair ${pair}/${pairs}: A fcp ${round(runs.a.at(-1).fcpMs)} ms (${runs.a.at(-1).items} items), B fcp ${round(runs.b.at(-1).fcpMs)} ms (${runs.b.at(-1).items} items)`);
    }

    const rows = KEYS.map((key) => {
      const a = runs.a.map((row) => row[key]);
      const b = runs.b.map((row) => row[key]);
      const deltas = a.map((value, index) => b[index] - value);
      return { metric: key, A: round(dev.median(a)), B: round(dev.median(b)), 'B-A (median of pairs)': round(dev.median(deltas)), 'B-A (%)': `${round((dev.median(deltas) / dev.median(a)) * 100)}%` };
    });
    log(`\n${table(rows)}`);
    result('runs', runs);
    result('summary', rows);
  }
};
