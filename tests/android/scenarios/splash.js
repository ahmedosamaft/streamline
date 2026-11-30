'use strict';
/* The launch splash waits for the page's first paint whatever the page's images do, and still lets go when the page itself
 * cannot load. Capacitor reports every failed request to the activity's WebView listener, a poster on a dead host
 * included, and a guard that took that for a failed page released the splash before the page had painted (and marked the
 * first paint a second time).
 *   - Posters that fail at once: the mock resets every image request (what a refused connection or a failed DNS lookup
 *     looks like to the WebView; a 404 never reaches the guard, it is an HTTP error and not a failed load). Cold starts must
 *     log exactly one "page painted" mark, and not before the page's first contentful paint.
 *   - A main frame that fails (the page is sent to a closed port) still reaches the guard.
 * Needs the default mock catalog: node tests/mock/xtream-server.js --port 9333 --size default
 * Options: --runs=3  --mock-port=9333 */
const app = require('../app');
const mock = require('../mock');

/** The app's Startup marks since the last logcatClear(): [{ at: ms after the process was forked, step }]. */
const startupMarks = (dev) =>
  dev
    .logcat('-s Startup:I')
    .split('\n')
    .map((line) => /Startup\s*:\s*\+(\d+) ms\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ at: Number(match[1]), step: match[2].trim() }));

module.exports = {
  description: 'the launch splash waits for the first paint when every poster fails at once; a page that cannot load still releases it',
  async run({ dev, args, log, check, result }) {
    const port = Number(args['mock-port']) || mock.MOCK.port;
    const runs = Number(args.runs) || 3;
    mock.expose(port);
    const rows = [];

    try {
      dev.start();
      const seeding = await dev.page({ timeoutMs: 30000 });
      await mock.ensureSeeded(seeding, { port });
      await seeding.send('Network.clearBrowserCache'); // posters cached from an earlier run would not be requested at all
      seeding.close();
      await mock.faults({ reset: true }, port);
      await mock.faults({ kind: 'reset', target: 'img' }, port);

      for (let run = 1; run <= runs; run++) {
        dev.forceStop();
        dev.home();
        await dev.sleep(1500);
        dev.logcatClear();
        dev.start();
        const painted = await app.waitFor(() => startupMarks(dev).some((mark) => /^page painted/.test(mark.step)), { timeoutMs: 30000, intervalMs: 250 });
        await dev.sleep(2500); // the failing posters report within moments of the first paint
        const releases = startupMarks(dev).filter((mark) => /^page painted/.test(mark.step));
        const forkedAt = dev.processStartEpochMs();
        const page = await dev.page({ timeoutMs: 20000 });
        const contentful = await page.eval("(() => { const entry = performance.getEntriesByName('first-contentful-paint')[0]; return entry ? performance.timeOrigin + entry.startTime : 0; })()");
        page.close();
        const early = releases.length ? Math.round(contentful - (forkedAt + releases[0].at)) : NaN; // ms the splash went before the page painted
        const cut = (await mock.faults({}, port)).reduce((sum, rule) => sum + (rule.fired || 0), 0);
        rows.push({ run, marks: releases.map((mark) => mark.at), early, cut });
        log(`run ${run}: "page painted" marks at ${releases.map((mark) => `+${mark.at} ms`).join(', ') || 'none'}; the first paint was reported ${Number.isFinite(early) ? `${-early} ms after` : '?'} the page's first contentful paint; ${cut} poster requests cut so far`);
        check(`run ${run}: the page painted`, painted && Number.isFinite(early));
        check(`run ${run}: the splash was released once`, releases.length === 1, `${releases.length} "page painted" marks`);
        check(`run ${run}: ...and not before the page's first contentful paint`, Number.isFinite(early) && early <= 60, `${early} ms early (clock conversion error about +-20 ms)`);
      }
      check('the posters really failed on the wire (the mock cut requests)', rows.every((row) => row.cut > 0), `${rows.at(-1)?.cut} cut`);

      log('\n== a page that cannot load');
      dev.start();
      const page = await dev.page({ timeoutMs: 20000 });
      dev.logcatClear();
      await page.send('Page.navigate', { url: 'http://127.0.0.1:9/' }).catch(() => {});
      const reached = await app.waitFor(() => startupMarks(dev).some((mark) => /splash goes/.test(mark.step)), { timeoutMs: 10000 });
      check('a main frame that fails to load still reaches the guard', reached, startupMarks(dev).map((mark) => mark.step).join(' | '));
      page.close();
    } finally {
      await mock.faults({ reset: true }, port).catch(() => {});
      dev.forceStop(); // the last page is an error page
      mock.unexpose(port);
    }
    result('runs', rows);
  }
};
