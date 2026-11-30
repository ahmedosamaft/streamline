// Renders the brand SVGs in assets/brand/ into every raster asset the platforms need:
//   LG webOS      icon.png (80), largeIcon.png (130)
//   Windows/web   icon.ico (16-256)
//   Android       mipmap-*/ic_launcher{,_round,_foreground,_monochrome}.png, drawable-nodpi/ic_splash_mark.png
//   Repo preview  assets/brand/icon-1024.png
// Usage: node scripts/build-brand.js   (needs the playwright-core devDependency and Google Chrome)
// The XML side (adaptive icon, colours, splash layer-list) is hand-written under android/app/src/main/res.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const BRAND = path.join(ROOT, 'assets', 'brand');
const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');

const svg = (name) => fs.readFileSync(path.join(BRAND, name), 'utf8');
const ICON = svg('icon.svg');
const ICON_SMALL = svg('icon-small.svg');
const MARK = svg('mark.svg');
const MARK_MONO = svg('mark-mono.svg');

// mark.svg's viewBox origin/size and the minimal circle enclosing the mark (icon.svg units).
// Adaptive-icon and splash placements put that circle inside the platform safe zone.
const VIEW = { x: 124, y: 107, w: 278, h: 298 };
const HULL = { cx: 225.1, cy: 256, r: 168.9 };
const ADAPTIVE_SAFE = (33 / 108) * 0.94; // Android keeps 66dp of the 108dp layer visible in every mask; 6% breathing room
const SPLASH_SAFE = (96 / 288) * 0.94; // Android 12 splash icon: circle of 2/3 of the 288dp canvas

const shell = (css, body) => `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}${css}</style>${body}`;
const full = (markup, size) => shell(`svg{display:block;width:${size}px;height:${size}px}`, markup);
const round = (markup, size) => shell(`.r{width:${size}px;height:${size}px;border-radius:50%;overflow:hidden}svg{display:block;width:100%;height:100%}`, `<div class="r">${markup}</div>`);
const placed = (markup, canvas, safe) => {
  const k = (canvas * safe) / HULL.r;
  const left = canvas / 2 + (VIEW.x - HULL.cx) * k;
  const top = canvas / 2 + (VIEW.y - HULL.cy) * k;
  return shell(`svg{position:absolute;left:${left}px;top:${top}px;width:${VIEW.w * k}px;height:${VIEW.h * k}px}`, markup);
};

function ico(frames) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(frames.length, 4);
  let offset = 6 + 16 * frames.length;
  const dirs = frames.map(({ size, png }) => {
    const d = Buffer.alloc(16);
    d[0] = d[1] = size >= 256 ? 0 : size;
    d.writeUInt16LE(1, 4);
    d.writeUInt16LE(32, 6);
    d.writeUInt32LE(png.length, 8);
    d.writeUInt32LE(offset, 12);
    offset += png.length;
    return d;
  });
  return Buffer.concat([head, ...dirs, ...frames.map((f) => f.png)]);
}

const write = (file, buf) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  console.log(`${path.relative(ROOT, file)}  ${buf.length} B`);
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const shot = async (html, w, h = w) => {
      await page.setViewportSize({ width: w, height: h });
      await page.setContent(html, { waitUntil: 'load' });
      return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
    };
    const icon = (size) => shot(full(size <= 64 ? ICON_SMALL : ICON, size), size);

    write(path.join(ROOT, 'icon.png'), await icon(80));
    write(path.join(ROOT, 'largeIcon.png'), await icon(130));
    write(path.join(BRAND, 'icon-1024.png'), await icon(1024));
    // One frame at a time: they share this page, and concurrent shots resize its viewport under each other (the 16 to 128 px frames came out as cropped corners)
    const frames = [];
    for (const size of [16, 24, 32, 48, 64, 128, 256]) frames.push({ size, png: await icon(size) });
    write(path.join(ROOT, 'icon.ico'), ico(frames));

    const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
    for (const [name, scale] of Object.entries(densities)) {
      const dir = path.join(RES, `mipmap-${name}`);
      const launcher = Math.round(48 * scale);
      const layer = Math.round(108 * scale);
      write(path.join(dir, 'ic_launcher.png'), await icon(launcher));
      write(path.join(dir, 'ic_launcher_round.png'), await shot(round(launcher <= 64 ? ICON_SMALL : ICON, launcher), launcher));
      write(path.join(dir, 'ic_launcher_foreground.png'), await shot(placed(MARK, layer, ADAPTIVE_SAFE), layer));
      write(path.join(dir, 'ic_launcher_monochrome.png'), await shot(placed(MARK_MONO, layer, ADAPTIVE_SAFE), layer));
    }
    write(path.join(RES, 'drawable-nodpi', 'ic_splash_mark.png'), await shot(placed(MARK, 1152, SPLASH_SAFE), 1152));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
