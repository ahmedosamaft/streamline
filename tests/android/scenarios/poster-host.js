'use strict';
/* A poster host that never answers (an ISP-blocked or overloaded image CDN: the connection attempt just hangs) must not keep
 * a title from starting. The title is played once as a control, then every poster of the Movies grid is pointed at a black
 * hole, the grid is scrolled, and the same title is played again: it has to start within --max-start-ms.
 * (Seen on the emulator under heavy host load: a few starts that took 18-20 s with several hundred poster requests hanging;
 * with the host quiet the same runs start in 3-5 s, and forcing hundreds of extra hung requests by re-rendering the list did
 * not slow the start, so the cause was not pinned on the posters. Worth watching if the poster loading is ever changed.)
 * The catalog is the local mock provider's (tests/mock/xtream-server.js on --mock-port, default 9333).
 * Options: --host=10.255.255.1 (any address the emulator's NAT drops)  --scrolls=40  --max-start-ms=12000 */
const app = require('../app');
const mock = require('../mock');

module.exports = {
  description: 'posters on a black-holed host, grid scrolled: a title still starts (--host=, --scrolls=, --max-start-ms=)',
  async run({ dev, args, log, result, check }) {
    const host = args.host || '10.255.255.1';
    const scrolls = Number(args.scrolls) || 40;
    const maxStartMs = Number(args['max-start-ms']) || 12000;
    mock.expose(Number(args['mock-port']) || mock.MOCK.port);

    dev.coldStart();
    const page = await app.open();
    await page.eval("document.querySelector('[data-sec=vod]') && document.querySelector('[data-sec=vod]').click(); true");
    await dev.sleep(1500);

    const timedPlay = async () => {
      const started = Date.now();
      try {
        await app.playFirst(page, { attempts: 1, timeoutMs: 30000 });
        return Date.now() - started;
      } catch {
        return Infinity;
      }
    };
    const closePlayer = async () => {
      dev.back();
      await dev.sleep(900);
      dev.back();
      await dev.sleep(1200);
    };

    const control = await timedPlay();
    await closePlayer();
    log(`control: the title started in ${control} ms`);

    await page.eval(`(() => {
      let next = 0;
      const base = 'http://${host}:9335/p/';
      const swap = (img) => { if (!img.src.startsWith(base)) { img.src = base + (next++) + '.png'; window.__swaps = next; } };
      document.querySelectorAll('#list img, #groups img').forEach(swap);
      new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        if (node.tagName === 'IMG') swap(node);
        else node.querySelectorAll && node.querySelectorAll('img').forEach(swap);
      }))).observe(document.body, { childList: true, subtree: true });
      return true;
    })()`);
    const grid = await dev.deviceRect(page, '#list');
    for (let i = 0; i < scrolls; i++) {
      const down = i % 8 < 6;
      dev.swipe(grid.cx, down ? grid.y + grid.height * 0.85 : grid.y + grid.height * 0.2, grid.cx, down ? grid.y + grid.height * 0.15 : grid.y + grid.height * 0.85, 180);
    }
    const requested = await page.eval('window.__swaps || 0');
    const pending = await page.eval("[...document.querySelectorAll('img')].filter((img) => !img.complete).length");
    log(`${requested} poster requests sent to ${host}, ${pending} images still pending in the page`);

    const blocked = await timedPlay();
    log(`with the poster host black-holed: the title started in ${Number.isFinite(blocked) ? `${blocked} ms` : 'no time (it never started)'}`);
    result('startMs', { control, blocked, requested, pending, host, scrolls });
    check(`the title starts within ${maxStartMs} ms with ${requested} poster requests hanging`, blocked <= maxStartMs, Number.isFinite(blocked) ? `${blocked} ms (control ${control} ms)` : `never started (control ${control} ms)`);

    await page.send('Page.reload').catch(() => {});
    page.close();
  }
};
