'use strict';
/* Where a cold start spends its time, from the app's own Startup marks (adb logcat -s Startup): the step each mark names
 * and how long after the previous one it came, medians over --runs cold starts. Marks are relative to the moment the
 * process was forked, so they stay comparable between runs even when the machine is busy.
 * Options: --runs=7  --settle=6000 */
const STEPS = [
  'application onCreate',
  'activity onCreate',
  'bridge up (WebView created, plugins loaded)',
  'page started',
  'window focused (first frame is up)',
  'page commit visible',
  'page painted: splash goes'
];

module.exports = {
  description: 'cold start timeline from the app Startup marks (Application, Activity, WebView, first frame, first paint), medians of --runs',
  async run({ dev, args, log, table, result, check }) {
    const runs = Number(args.runs) || 7;
    const settleMs = Number(args.settle) || 6000;
    const rows = [];

    for (let run = 1; run <= runs; run++) {
      dev.forceStop();
      await dev.sleep(600);
      dev.shell('logcat -c', { check: false });
      const system = dev.coldStart({ settleMs: 100 });
      await dev.sleep(settleMs);
      const marks = {};
      for (const line of dev.shell('logcat -d -s Startup:I', { check: false }).split('\n')) {
        const match = /Startup\s*:\s*\+(\d+) ms\s+(.*)$/.exec(line);
        if (match && marks[match[2].trim()] === undefined) marks[match[2].trim()] = Number(match[1]);
      }
      rows.push({ run, totalMs: system.totalMs, ...marks });
    }

    const table1 = [];
    let previous = 0;
    for (const step of STEPS) {
      const at = dev.median(rows.map((row) => row[step]));
      const gap = dev.median(rows.map((row, index) => row[step] - (STEPS[STEPS.indexOf(step) - 1] ? row[STEPS[STEPS.indexOf(step) - 1]] : 0)));
      table1.push({ step, 'at (ms)': Math.round(at), 'since previous (ms)': Math.round(gap) });
      previous = at;
    }
    table1.push({ step: 'am start -W TotalTime', 'at (ms)': Math.round(dev.median(rows.map((row) => row.totalMs))), 'since previous (ms)': '' });
    log(table(table1));
    result('runs', rows);
    result('median', table1);
    check('every step was reached in every run', rows.every((row) => STEPS.every((step) => Number.isFinite(row[step]))), STEPS.filter((step) => rows.some((row) => !Number.isFinite(row[step]))).join(', '));
  }
};
