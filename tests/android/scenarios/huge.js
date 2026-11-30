'use strict';
/* A provider the size of a real one (huge mock: 32,000 movies, 15,000 series, 11,000 channels): the first load from the
 * network with the peak memory it takes, then cold starts from the cache (time to first paint, main-thread blocking,
 * memory). Afterwards the default catalog is put back unless --keep.
 * Needs the huge mock: node tests/android/mock-server.js --port 9334 --size huge
 * Options: --mock-port=9334  --runs=3 (cached cold starts)  --keep */
const mock = require('../mock');

const mb = (kb) => (Number.isFinite(kb) ? Math.round(kb / 1024) : 'n/a');

module.exports = {
  description: 'huge catalog (58,000 items): first load peak memory and time, then cached cold starts',
  async run({ dev, args, log, table, result, check }) {
    const port = Number(args['mock-port']) || 9334;
    const runs = Number(args.runs) || 3;
    mock.expose(port);
    mock.expose(mock.MOCK.port);

    dev.start();
    await dev.sleep(2500);
    let page = await dev.page();

    // First load, with the peak sampled while it happens.
    const started = Date.now();
    let loading = true;
    let peakApp = 0;
    let peakWeb = 0;
    const sampler = (async () => {
      while (loading) {
        const now = dev.memory();
        peakApp = Math.max(peakApp, now.app ? now.app.pssKb : 0);
        peakWeb = Math.max(peakWeb, now.renderer ? now.renderer.pssKb : 0);
        await dev.sleep(200);
      }
    })();
    let items = 0;
    try {
      items = await mock.seed(page, { port, fresh: true, timeoutMs: 300000 });
    } finally {
      loading = false;
      await sampler;
    }
    const loadMs = Date.now() - started;
    await dev.sleep(3000);
    const loaded = dev.memory();
    check('the huge catalog loaded', items > 50000, `${items} items in ${Math.round(loadMs / 1000)} s`);
    log(`first load: ${items} items in ${Math.round(loadMs / 1000)} s; peak app ${mb(peakApp)} MB, peak renderer ${mb(peakWeb)} MB; after: app ${mb(loaded.app.pssKb)} MB, renderer ${mb(loaded.renderer.pssKb)} MB`);
    result('firstLoad', { items, loadMs, peakAppMb: mb(peakApp), peakWebMb: mb(peakWeb), appMb: mb(loaded.app.pssKb), webMb: mb(loaded.renderer.pssKb) });
    page.close();

    // Cold starts from the cache.
    const rows = [];
    for (let run = 1; run <= runs; run++) {
      const system = dev.coldStart();
      page = await dev.page({ timeoutMs: 30000 });
      const t0 = Date.now();
      let alive = true;
      let peakBootWeb = 0;
      const watch = (async () => {
        while (alive) {
          const now = dev.memory();
          peakBootWeb = Math.max(peakBootWeb, now.renderer ? now.renderer.pssKb : 0);
          await dev.sleep(200);
        }
      })();
      await mock.waitForCatalog(page, { min: 50000, timeoutMs: 120000 });
      const catalogMs = Date.now() - t0;
      await dev.sleep(5000);
      alive = false;
      await watch;
      const processStart = dev.processStartEpochMs();
      const web = await dev.webTimings(page);
      const memory = dev.memory();
      const longTasks = web.tasks.filter((task) => task.start < 15000);
      rows.push({
        run,
        totalMs: system.totalMs,
        fcpMs: Math.round(web.origin + web.paint['first-contentful-paint'] - processStart),
        catalogReadyMs: Math.round(web.origin - processStart + catalogMs),
        longestTaskMs: Math.round(Math.max(0, ...longTasks.map((task) => task.duration))),
        busyMs: Math.round(longTasks.reduce((sum, task) => sum + task.duration, 0)),
        appMb: mb(memory.app.pssKb),
        webMb: mb(memory.renderer.pssKb),
        webPeakMb: mb(peakBootWeb)
      });
      page.close();
    }
    log(table(rows));
    result('cachedBoots', rows);
    result('median', Object.fromEntries(Object.keys(rows[0]).filter((key) => key !== 'run').map((key) => [key, dev.median(rows.map((row) => row[key]))])));
    check('no crash while booting 58,000 cached items', dev.rendererCrashes() === 0 && dev.problems().length === 0);

    if (!args.keep) {
      page = await dev.page({ timeoutMs: 30000 });
      await mock.seed(page, { fresh: true });
      page.close();
    }
  }
};
