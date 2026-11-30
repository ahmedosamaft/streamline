'use strict';
/* Cold start: force-stop, start, then read what the system and the WebView report. N runs, medians.
 *   total/wait  TotalTime / WaitTime of `am start -W` (first app frame; the web page has not painted at that point)
 *   native      process fork -> the page starts navigating (Application, Capacitor bridge, WebView creation)
 *   fp/fcp/lcp  process fork -> first paint / first contentful paint / largest contentful paint of the page
 *   dcl         process fork -> DOMContentLoaded
 *   settled     process fork -> end of the last main-thread long task (>50 ms) while the page boots
 *   busy        total long-task time while the page boots
 *   cls         layout shift score of the boot (a jump of the page after its first paint)
 *   mem         PSS of the app process and of the WebView renderer once the page has settled
 * Options: --runs=5  --settle=5000 (ms to let the page settle before reading) */

const pad = (value) => (Number.isFinite(value) ? Math.round(value) : 'n/a');

module.exports = {
  description: 'cold start timing (am start -W, first paint, long tasks, layout shift) and memory after boot, medians of --runs',
  async run({ dev, args, log, table, result, check }) {
    const runs = Number(args.runs) || 5;
    const settleMs = Number(args.settle) || 5000;
    const rows = [];

    for (let run = 1; run <= runs; run++) {
      const system = dev.coldStart();
      const page = await dev.page({ timeoutMs: 30000 });
      await dev.sleep(settleMs);
      const processStart = dev.processStartEpochMs();
      const web = await dev.webTimings(page);
      const memory = dev.memory();
      page.close();

      const sincePid = (offset) => web.origin + offset - processStart;
      const longTasks = web.tasks.filter((task) => task.start < settleMs);
      const lastLongTaskEnd = longTasks.reduce((end, task) => Math.max(end, task.start + task.duration), 0);
      rows.push({
        run,
        totalMs: system.totalMs,
        waitMs: system.waitMs,
        nativeMs: web.origin - processStart,
        fpMs: sincePid(web.paint['first-paint']),
        fcpMs: sincePid(web.paint['first-contentful-paint']),
        lcpMs: web.lcp ? sincePid(web.lcp.t) : NaN,
        dclMs: sincePid(web.dcl),
        settledMs: lastLongTaskEnd ? sincePid(lastLongTaskEnd) : NaN,
        busyMs: longTasks.reduce((sum, task) => sum + task.duration, 0),
        cls: Number(web.shifts.reduce((sum, shift) => sum + shift.value, 0).toFixed(3)),
        appPssMb: memory.app ? memory.app.pssKb / 1024 : NaN,
        webPssMb: memory.renderer ? memory.renderer.pssKb / 1024 : NaN
      });
    }

    const shown = (row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, key === 'cls' ? value : pad(value)]));
    log(table(rows.map(shown)));
    const summary = {};
    for (const key of Object.keys(rows[0])) if (key !== 'run') summary[key] = dev.median(rows.map((row) => row[key]));
    log('\nmedian over', runs, 'runs:', shown(summary));
    result('runs', rows);
    result('median', summary);
    check('every run reached first contentful paint', rows.every((row) => Number.isFinite(row.fcpMs)));
  }
};
