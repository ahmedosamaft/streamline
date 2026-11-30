'use strict';
/* Memory through the life of a session: boot (catalog from the cache), scrolling the grid, playing a title, and after
 * closing the player. PSS of the app process and of the WebView renderer from `dumpsys meminfo`, the JS heap from the
 * page, and what the whole device still has free.
 * The catalog is the local mock provider's (tests/mock/xtream-server.js on --mock-port, default 9333).
 * Options: --scrolls=40 (swipes through the grid)  --play-ms=6000  --mock-port=9333 */
const mock = require('../mock');

const mb = (kb) => (Number.isFinite(kb) ? Math.round(kb / 1024) : 'n/a');

async function snapshot(dev, page, label) {
  const memory = dev.memory();
  const heap = await page.eval('performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1').catch(() => -1);
  return {
    stage: label,
    appPss: mb(memory.app?.pssKb),
    appJava: mb(memory.app?.javaKb),
    appNative: mb(memory.app?.nativeKb),
    appGfx: mb(memory.app?.graphicsKb),
    webPss: mb(memory.renderer?.pssKb),
    jsHeap: heap,
    totalPss: mb(memory.totalPssKb),
    deviceFree: mb(memory.systemAvailableKb)
  };
}

module.exports = {
  description: 'meminfo through boot, scrolling the grid, playing a title and closing the player (mock catalog)',
  async run({ dev, args, log, table, result, check }) {
    const port = Number(args['mock-port']) || mock.MOCK.port;
    const scrolls = Number(args.scrolls) || 40;
    const playMs = Number(args['play-ms']) || 6000;
    mock.expose(port);

    dev.start();
    await dev.sleep(2500);
    let page = await dev.page();
    if ((await mock.catalogSize(page)) === 0) await mock.seed(page, { port });
    // The same starting point every time: no watch history (it would open the app on the History section).
    await page.eval("['watchHistory', 'watchProg', 'seriesLast', 'lastSec', 'last'].forEach((key) => localStorage.removeItem(key)); true");
    page.close();

    // From the cache, like a returning user.
    dev.coldStart();
    page = await dev.page({ timeoutMs: 30000 });
    await mock.waitForCatalog(page);
    await dev.sleep(4000);
    const rows = [await snapshot(dev, page, 'boot (cached catalog)')];

    const grid = await dev.deviceRect(page, '#list');
    for (let i = 0; i < scrolls; i++) {
      const down = i % 8 < 6; // mostly down, a few back up
      dev.swipe(grid.cx, down ? grid.y + grid.height * 0.8 : grid.y + grid.height * 0.2, grid.cx, down ? grid.y + grid.height * 0.2 : grid.y + grid.height * 0.8, 220);
    }
    await dev.sleep(1500);
    rows.push(await snapshot(dev, page, `after ${scrolls} swipes`));

    await page.eval("document.querySelector('#list').scrollTop = 0; true");
    await dev.sleep(800);
    const card = await dev.tapElement(page, '#list .ch');
    const started = Date.now();
    let playing = false;
    while (Date.now() - started < 20000 && !playing) {
      await dev.sleep(400);
      playing = await page.eval("(() => { const v = document.getElementById('v'); return Boolean(v && v.currentTime > 0.5 && !v.paused); })()");
    }
    check('a title plays on a real tap', playing, `card at ${Math.round(card.cx)},${Math.round(card.cy)}`);
    await dev.sleep(playMs);
    rows.push(await snapshot(dev, page, 'playing'));

    dev.back();
    await dev.sleep(1500);
    dev.back();
    await dev.sleep(1500);
    rows.push(await snapshot(dev, page, 'after closing the player'));

    log(table(rows));
    result('rows', rows);
    page.close();
  }
};
