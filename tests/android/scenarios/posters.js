'use strict';
/* Poster memory: the movie grid with big pictures. The mock provider's posters are tiny generated SVGs, but real providers
 * often serve 1000 to 3000 px covers, and a decoded 2000x3000 picture is 24 MB (PNG has no scaled decoding, so this is the
 * worst case; JPEG and WebP decode smaller). A local server answers every poster request with a generated PNG of the given
 * size, the Movies grid is scrolled through, and the memory of the renderer and of the app process is sampled on the way.
 * The catalog is the local mock provider's (tests/mock/xtream-server.js on --mock-port, default 9333).
 * Options: --sizes=600x900,1500x2250,2000x3000  --scrolls=50  --poster-port=9335  --max-growth-mb=450 */
const http = require('http');
const zlib = require('zlib');
const app = require('../app');
const mock = require('../mock');

const VARIANTS = 12; // distinct pictures; every request URL is still different, so each one is fetched and decoded on its own

/** An RGB PNG of the given size: a smooth, cheap-to-compress picture, but full size in memory once decoded. */
function makePng(width, height, seed) {
  const stride = width * 3 + 1;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const base = y * stride;
    for (let x = 0; x < width; x++) {
      const offset = base + 1 + x * 3;
      rows[offset] = ((x * 255) / width + seed * 21) & 255;
      rows[offset + 1] = ((y * 255) / height + seed * 7) & 255;
      rows[offset + 2] = (x >> 3) + (y >> 4) + seed * 13;
    }
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

function posterServer(port) {
  const cache = new Map();
  const stats = { requests: 0, bytes: 0 };
  const server = http.createServer((request, response) => {
    const match = /^\/p\/(\d+)x(\d+)\/(\d+)\.png/.exec(request.url);
    if (!match) {
      response.writeHead(404).end();
      return;
    }
    const [width, height, index] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const key = `${width}x${height}:${index % VARIANTS}`;
    if (!cache.has(key)) cache.set(key, makePng(width, height, index % VARIANTS));
    const body = cache.get(key);
    stats.requests++;
    stats.bytes += body.length;
    response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=600' });
    response.end(body);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, stats })));
}

const mb = (kb) => (Number.isFinite(kb) ? Math.round(kb / 1024) : NaN);

module.exports = {
  description: 'Movies grid scrolled with 600x900 / 1500x2250 / 2000x3000 posters: renderer and app memory, no renderer kill',
  async run({ dev, args, log, table, result, check }) {
    const mockPort = Number(args['mock-port']) || mock.MOCK.port;
    const posterPort = Number(args['poster-port']) || 9335;
    const sizes = String(args.sizes || '600x900,1500x2250,2000x3000').split(',');
    const scrolls = Number(args.scrolls) || 50;
    const maxGrowth = Number(args['max-growth-mb']) || 450;
    mock.expose(mockPort);
    dev.adb(['reverse', `tcp:${posterPort}`, `tcp:${posterPort}`]);
    const { server, stats } = await posterServer(posterPort);
    const crashesBefore = dev.rendererCrashes();
    const rows = [];

    try {
      dev.start();
      await dev.sleep(2500);
      let page = await dev.page({ timeoutMs: 30000 });
      if ((await mock.catalogSize(page)) === 0) await mock.seed(page, { port: mockPort });
      await page.eval("['watchHistory', 'watchProg', 'seriesLast', 'lastSec', 'last'].forEach((key) => localStorage.removeItem(key)); true");
      page.close();

      for (const size of sizes) {
        const [width, height] = size.split('x').map(Number);
        dev.coldStart();
        page = await app.open();
        await page.eval("document.querySelector('[data-sec=vod]') && document.querySelector('[data-sec=vod]').click(); true");
        await dev.sleep(1500);
        // Every poster the grid asks for becomes one of the big pictures, whichever way the list is (re)rendered.
        await page.eval(`(() => {
          let next = 0;
          const base = 'http://localhost:${posterPort}/p/${size}/';
          const swap = (img) => { if (!img.src.startsWith(base)) { img.src = base + (next++) + '.png'; window.__swaps = next; } };
          document.querySelectorAll('#list img, #groups img').forEach(swap);
          new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach((node) => {
            if (node.nodeType !== 1) return;
            if (node.tagName === 'IMG') swap(node);
            else node.querySelectorAll && node.querySelectorAll('img').forEach(swap);
          }))).observe(document.body, { childList: true, subtree: true });
          return true;
        })()`);
        const requestsBefore = stats.requests;
        const bytesBefore = stats.bytes;
        await dev.sleep(2500);

        const sample = async (label) => {
          const memory = dev.memory();
          const images = await page.eval(`(() => {
            const all = [...document.querySelectorAll('#list img')];
            return { total: all.length, loaded: all.filter((img) => img.complete && img.naturalWidth > 0).length, swapped: window.__swaps || 0 };
          })()`).catch(() => ({ total: -1, loaded: -1, swapped: -1 }));
          return {
            size,
            stage: label,
            webPss: mb(memory.renderer?.pssKb),
            appPss: mb(memory.app?.pssKb),
            appGfx: mb(memory.app?.graphicsKb),
            webGfx: mb(memory.renderer?.graphicsKb),
            imgs: `${images.loaded}/${images.total}`,
            swapped: images.swapped,
            fetched: stats.requests - requestsBefore,
            device: mb(memory.systemAvailableKb)
          };
        };

        const start = await sample('grid shown');
        rows.push(start);
        const grid = await dev.deviceRect(page, '#list');
        let peak = start;
        for (let i = 0; i < scrolls; i++) {
          const down = i % 10 < 8;
          dev.swipe(grid.cx, down ? grid.y + grid.height * 0.85 : grid.y + grid.height * 0.2, grid.cx, down ? grid.y + grid.height * 0.15 : grid.y + grid.height * 0.85, 180);
          if (i % 10 === 9) {
            await dev.sleep(1500); // the fling settles and the pictures in reach finish loading
            const now = await sample(`after ${i + 1} swipes`);
            if (now.webPss + now.appPss > peak.webPss + peak.appPss) peak = now;
          }
        }
        await page.eval("document.querySelector('#list').scrollTop = 0; true");
        await dev.sleep(6000);
        const settled = await sample('back at the top, 6 s later');
        rows.push(peak.stage === start.stage ? start : { ...peak, stage: `peak (${peak.stage})` }, settled);

        const decodedMb = Math.round((width * height * 4) / 1048576);
        const growth = peak.webPss + peak.appPss - (start.webPss + start.appPss);
        log(`${size}: ${decodedMb} MB decoded per picture, ${stats.requests - requestsBefore} pictures fetched (${Math.round((stats.bytes - bytesBefore) / 1048576)} MB), memory grew by ${growth} MB at the peak`);
        check(`${size}: memory growth at the peak stays under ${maxGrowth} MB`, growth <= maxGrowth, `+${growth} MB (app + renderer PSS)`);
        check(`${size}: the renderer was not killed while scrolling`, dev.rendererCrashes() === crashesBefore && (await page.eval('1').catch(() => 0)) === 1);
        // Big pictures must not get in the way of playback.
        const played = await app.playFirst(page).then(() => true, () => false);
        check(`${size}: a title still plays after the grid was scrolled`, played);
        if (played) {
          dev.back();
          await dev.sleep(900);
          dev.back();
          await dev.sleep(900);
        }
        await page.send('Page.reload').catch(() => {}); // drops the picture swap again
        page.close();
      }
    } finally {
      server.close();
      try {
        dev.adb(['reverse', '--remove', `tcp:${posterPort}`], { check: false });
      } catch {
        // a busy host can time adb out; the rule goes with the emulator anyway
      }
    }

    log(table(rows));
    result('rows', rows);
    check('no crash or ANR of the app in logcat', dev.problems().length === 0, dev.problems().slice(0, 2).join(' | '));
  }
};
