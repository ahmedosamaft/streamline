'use strict';
/* Open/close cycles: does anything pile up? Three phases, each repeated --cycles times:
 *   title  open a title with a real tap, let it play, close the player with Back (mini player, then closed)
 *   home   leave the app with Home and come back
 *   pip    play a title, Home (it floats), come back, close the player
 * After a few warm-up cycles a meminfo snapshot is taken every --every cycles (the page's JS heap is collected first, so
 * the numbers are what is retained): PSS of the app and of the renderer, and the Activities / WebViews / Views counts that
 * must stay flat. The verdict compares the first snapshots with the last ones.
 * The catalog is the local mock provider's (tests/mock/xtream-server.js on --mock-port, default 9333).
 * Options: --cycles=30  --pip-cycles=15  --every=5  --warmup=3  --play-ms=1500  --phases=title,home,pip
 *          --max-app-mb=12 (allowed growth of the app PSS)  --max-web-mb=30 (of the renderer PSS) */
const app = require('../app');
const mock = require('../mock');

const mb = (kb) => (Number.isFinite(kb) ? Math.round(kb / 1024) : NaN);
const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : NaN;
};

module.exports = {
  description: 'open/close cycles (title, home, picture-in-picture): meminfo and the Activities/WebViews counts must not grow',
  async run({ dev, args, log, table, result, check }) {
    const port = Number(args['mock-port']) || mock.MOCK.port;
    const cycles = Number(args.cycles) || 30;
    const pipCycles = Number(args['pip-cycles']) || Math.ceil(cycles / 2);
    const every = Number(args.every) || 5;
    const warmup = Number(args.warmup) || 3;
    const playMs = Number(args['play-ms']) || 1500;
    const maxApp = Number(args['max-app-mb']) || 12;
    const maxWeb = Number(args['max-web-mb']) || 30;
    const phases = String(args.phases || 'title,home,pip').split(',');
    mock.expose(port);

    dev.start();
    await dev.sleep(2500);
    let page = await dev.page({ timeoutMs: 30000 });
    if ((await mock.catalogSize(page)) === 0) await mock.seed(page, { port });
    await page.eval("['watchHistory', 'watchProg', 'seriesLast', 'lastSec', 'last'].forEach((key) => localStorage.removeItem(key)); true");
    page.close();
    dev.coldStart();
    page = await app.open();

    // The page connection survives everything below; if it did not (a crash), a new one is taken.
    const alive = async () => {
      if (await page.eval('1').catch(() => 0) === 1) return page;
      page.close();
      page = await dev.page({ timeoutMs: 30000 });
      return page;
    };

    const snapshot = async (cycle) => {
      await (await alive()).send('HeapProfiler.collectGarbage').catch(() => {});
      const memory = dev.memory();
      return { cycle, appPss: mb(memory.app?.pssKb), webPss: mb(memory.renderer?.pssKb), java: mb(memory.app?.javaKb), native: mb(memory.app?.nativeKb), gfx: mb(memory.app?.graphicsKb), views: memory.app?.views, activities: memory.app?.activities, webViews: memory.app?.webViews, deviceFree: mb(memory.systemAvailableKb) };
    };

    const closePlayer = async () => {
      dev.back();
      await dev.sleep(900);
      dev.back();
      await dev.sleep(900);
    };

    const CYCLE = {
      async title() {
        await app.playFirst(await alive());
        await dev.sleep(playMs);
        await closePlayer();
      },
      async home() {
        dev.home();
        await dev.sleep(700);
        dev.start();
        await dev.sleep(900);
      },
      async pip() {
        await app.playFirst(await alive());
        await dev.sleep(900);
        dev.home();
        await dev.sleep(1300);
        dev.start();
        await dev.sleep(1000);
        await closePlayer();
      }
    };

    for (const phase of phases) {
      if (!CYCLE[phase]) throw new Error(`unknown phase ${phase}`);
      const total = phase === 'pip' ? pipCycles : cycles;
      const rows = [];
      let failed = 0;
      for (let cycle = 1; cycle <= total + warmup; cycle++) {
        try {
          await CYCLE[phase]();
        } catch (error) {
          failed++;
          log(`${phase} cycle ${cycle}: ${error.message}`);
          dev.back();
          await dev.sleep(900);
        }
        const done = cycle - warmup;
        if (done === 0 || (done > 0 && (done % every === 0 || done === total))) rows.push(await snapshot(done));
      }
      log(`\n${phase}: ${total} cycles after ${warmup} warm-up (${failed} failed)\n${table(rows)}`);
      result(phase, rows);

      const head = rows.slice(0, 2);
      const tail = rows.slice(-2);
      const grew = (key) => median(tail.map((row) => row[key])) - median(head.map((row) => row[key]));
      const last = rows.at(-1);
      check(`${phase}: every cycle ran`, failed === 0, `${failed} of ${total + warmup} failed`);
      check(`${phase}: one activity and one WebView at the end`, last.activities === 1 && last.webViews === 1, `${last.activities} activities, ${last.webViews} WebViews`);
      check(`${phase}: the view count does not grow`, last.views <= rows[0].views * 1.25 + 20, `${rows[0].views} -> ${last.views}`);
      check(`${phase}: app PSS grows by at most ${maxApp} MB`, grew('appPss') <= maxApp, `${grew('appPss') >= 0 ? '+' : ''}${grew('appPss')} MB`);
      check(`${phase}: renderer PSS grows by at most ${maxWeb} MB`, grew('webPss') <= maxWeb, `${grew('webPss') >= 0 ? '+' : ''}${grew('webPss')} MB`);
    }

    check('no crash or ANR of the app in logcat', dev.problems().length === 0, dev.problems().slice(0, 2).join(' | '));
    page.close();
  }
};
