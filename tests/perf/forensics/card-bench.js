'use strict';
/* Card cost micro-benchmark: what a poster grid costs the main thread per card in a checkout, isolated from everything else.
 * The app is booted once per checkout to capture its own stylesheets and the markup its buildCard() produces for 300 movies; then,
 * in one blank page, fresh documents are built from those (interleaved, so host load hits all alike): the cards are inserted and the
 * time to parse, to compute styles and to lay out is measured. Per card: elements, parse / style / layout ms.
 *
 *   node tests/perf/forensics/card-bench.js --root DIR --compare BASELINE_DIR [--profile tv] [--cpu 1] [--rounds 20] [--cards 300]
 *
 * Variants of the head's CSS can be added with --variants literal-vars,no-pseudo,... (names of css-bench transforms). */

const fs = require('fs');
const path = require('path');
const h = require('../../helpers/harness');
const { sleep } = require('../../helpers/util');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

/** Runs in the booted app: the cards the app itself would render, and the CSS the page uses. */
function capture(count) {
  const css = [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n');
  const items = catalog.vod.slice(0, count); // classic-script globals of js/app.js
  const html = items.map((it, i) => buildCard(it, i, false)).join('').replace(/<img\b[^>]*>/g, '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="">');
  return { css, html, bodyClass: document.body.className, cards: items.length };
}

/** Runs in a blank page: one fresh iframe document per measurement. */
function pageBench({ configs, rounds }) {
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:absolute;left:0;top:0;width:1920px;height:1080px;border:0';
  document.body.append(iframe);
  const out = Object.fromEntries(configs.map((c) => [c.name, { parse: [], style: [], layout: [] }]));
  const elements = {};
  for (let r = 0; r < rounds; r++) {
    for (const c of configs.slice().sort(() => Math.random() - 0.5)) {
      const doc = iframe.contentDocument;
      doc.open();
      doc.write(`<!doctype html><html><head><style>${c.css}</style></head><body class="${c.bodyClass}"><div id="list" class="list"><div class="card-grid"></div></div></body></html>`);
      doc.close();
      void doc.defaultView.getComputedStyle(doc.body).display;
      const grid = doc.querySelector('.card-grid');
      const t0 = performance.now();
      grid.innerHTML = c.html;
      const t1 = performance.now();
      void doc.defaultView.getComputedStyle(grid).display;
      void grid.firstElementChild && doc.defaultView.getComputedStyle(grid.lastElementChild).display;
      const t2 = performance.now();
      void grid.offsetHeight;
      const t3 = performance.now();
      out[c.name].parse.push(t1 - t0);
      out[c.name].style.push(t2 - t1);
      out[c.name].layout.push(t3 - t2);
      elements[c.name] = grid.querySelectorAll('*').length;
    }
  }
  iframe.remove();
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { elements: elements[k], parse: med(v.parse), style: med(v.style), layout: med(v.layout) }]));
}

async function captureTree(root, profile, cards) {
  const stack = await h.startStack({ size: 'default', root, mock: { cacheLists: true, images: 'raster' } });
  const browser = await h.launchBrowser();
  try {
    const app = await h.openApp({ profile, stack, browser, login: 'seed', throttle: { cpu: 1 } });
    await app.section('vod');
    await sleep(1500);
    const data = await app.page.evaluate(capture, cards);
    await app.close();
    return data;
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const profile = args.profile || 'tv';
  const cards = Number(args.cards) || 300;
  const head = await captureTree(path.resolve(args.root || '.'), profile, cards);
  const base = args.compare ? await captureTree(path.resolve(args.compare), profile, cards) : null;
  const configs = [{ name: 'head', ...head }];
  if (base) configs.push({ name: 'baseline', ...base });
  const stack = await h.startStack({ size: 'small', root: path.resolve(args.root || '.'), mock: {} });
  const browser = await h.launchBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Math.max(1, Number(args.cpu) || 1) });
    await page.goto('about:blank');
    const res = await page.evaluate(pageBench, { configs, rounds: Number(args.rounds) || 20 });
    const r = (n) => (Math.round(n * 100) / 100).toFixed(2);
    console.log(`card-bench ${profile} cpu ${args.cpu || 1}x, ${head.cards} cards, ${args.rounds || 20} rounds (medians, ms for the whole grid; per card in brackets)`);
    console.log('tree'.padEnd(10) + 'html KB'.padStart(9) + 'elems'.padStart(8) + 'el/card'.padStart(9) + 'parse'.padStart(10) + 'style'.padStart(10) + 'layout'.padStart(10) + 'total'.padStart(10) + 'per card'.padStart(10));
    for (const c of configs) {
      const v = res[c.name];
      const total = v.parse + v.style + v.layout;
      console.log(c.name.padEnd(10) + (Buffer.byteLength(c.html) / 1024).toFixed(0).padStart(9) + String(v.elements).padStart(8) + (v.elements / c.cards).toFixed(1).padStart(9) + r(v.parse).padStart(10) + r(v.style).padStart(10) + r(v.layout).padStart(10) + r(total).padStart(10) + r(total / c.cards).padStart(10));
    }
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
})().catch((err) => { console.error(err); process.exit(1); });
