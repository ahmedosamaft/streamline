'use strict';
/* In-page A/B of the JS render-pipeline switches: one running page, a switch flipped between rounds (in random order), so whatever else
 * the host is doing hits both sides alike (a reloaded variant has +-200 ms of noise on this shared machine, this has a few ms).
 *
 *   node tests/perf/forensics/js-ab.js --root DIR --switch progressive [--scenarios tab,chip,burst] [--profile tv] [--cpu 6]
 *        [--rounds 8] [--size default] [--label NAME]
 *
 * A switch is a pair of page expressions (SWITCHES below) over config objects of js/app.js: "off" restores the behaviour before the
 * change, "on" the shipped one. Scenarios: tab (section switches), chip (category switches), burst (a typed search, 140 ms between keys),
 * play (click a movie, wait until it plays, close it). Each scenario reports the latency of its actions (click to two animation frames)
 * and the main-thread busy time over the whole scenario including the idle work behind it (CDP TaskDuration), as medians of the rounds and
 * as the median paired difference on - off with how many rounds were faster. Roots without the switch's config object are refused. */

const fs = require('fs');
const path = require('path');
const h = require('../../helpers/harness');
const { sleep, median, percentile } = require('../../helpers/util');
const probes = require('../probes');

const SWITCHES = {
  // two page expressions of your own: --off "listTail.budgetMs=8" --on "listTail.budgetMs=16"
  custom: { needs: 'listTail', save: 'window.__swDefaults={}' },
  // the whole list written at once, as before the progressive first paint, against head + idle chunks
  progressive: {
    needs: 'LIST_HEAD',
    off: 'Object.assign(LIST_HEAD,{cards:1e9,results:1e9,rows:1e9})',
    on: 'Object.assign(LIST_HEAD,window.__swDefaults.LIST_HEAD)',
    save: 'window.__swDefaults={LIST_HEAD:{...LIST_HEAD}}'
  },
  // a fixed 140 ms search debounce against the adaptive one
  debounce: {
    needs: 'SEARCH_DEBOUNCE',
    off: 'Object.assign(SEARCH_DEBOUNCE,{base:140,step:0,max:140,renderFactor:0,fastMs:0})',
    on: 'Object.assign(SEARCH_DEBOUNCE,window.__swDefaults.SEARCH_DEBOUNCE)',
    save: 'window.__swDefaults={SEARCH_DEBOUNCE:{...SEARCH_DEBOUNCE}}'
  },
  // a movie start that rebuilds the list behind the player against the in-place update of the playing card
  inplace: {
    needs: 'PLAY_IN_PLACE',
    off: 'PLAY_IN_PLACE.on=false',
    on: 'PLAY_IN_PLACE.on=true',
    save: 'window.__swDefaults={}'
  }
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

/** Page side: click each target in turn, wait for two frames, pause; returns the latency of every click. */
const CLICKS = {
  async tab() {
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document.querySelector('#sections .sec[data-sec="vod"]').click();
    await frames();
    await pause(900);
    const out = [];
    for (const sec of ['live', 'series', 'vod']) {
      const t0 = performance.now();
      document.querySelector(`#sections .sec[data-sec="${sec}"]`).click();
      await frames();
      out.push(performance.now() - t0);
      await pause(900);
    }
    return out;
  },
  async chip() {
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document.querySelector('#sections .sec[data-sec="vod"]').click();
    await frames();
    await pause(900);
    const out = [];
    for (const n of [1, 2, 3, 4]) {
      const el = document.querySelectorAll('#groups .g')[n];
      if (!el) continue;
      const t0 = performance.now();
      el.click();
      await frames();
      out.push(performance.now() - t0);
      await pause(900);
    }
    return out;
  }
};

async function taskMs(app) {
  const { metrics } = await app.cdp.send('Performance.getMetrics');
  return metrics.find((m) => m.name === 'TaskDuration').value * 1000;
}

const SCENARIOS = {
  async tab(app) {
    const b0 = await taskMs(app);
    const lat = await app.page.evaluate(CLICKS.tab);
    return { lat, busy: (await taskMs(app)) - b0 };
  },
  async chip(app) {
    const b0 = await taskMs(app);
    const lat = await app.page.evaluate(CLICKS.chip);
    return { lat, busy: (await taskMs(app)) - b0 };
  },
  /** Five keys 140 ms apart, then the wait the debounce and the render need: what the typist's burst costs the main thread, and how long the
   *  results of the whole word take to show (lat). The remembered search results are cleared first: a burst typed twice would be answered by the memo. */
  async burst(app) {
    await app.section('vod');
    await sleep(1500);
    await app.page.evaluate(() => { StreamlineCore.Search.clearMemo(); });
    const b0 = await taskMs(app);
    await app.page.evaluate(() => { window.__burstAt = 0; });
    for (const ch of 'harbo') {
      await app.page.evaluate((c) => { const q = document.querySelector('#q'); if (!window.__burstAt) window.__burstAt = performance.now(); q.value += c; q.dispatchEvent(new Event('input', { bubbles: true })); }, ch);
      await sleep(140);
    }
    const shown = await app.page.waitForFunction(() => ((document.querySelector('#list .row-title')?.textContent || '') === 'Results for: harbo' ? performance.now() - window.__burstAt : false), null, { timeout: 15000, polling: 20 }).then((hnd) => hnd.jsonValue()).catch(() => -1);
    await sleep(1800); // the idle work behind the answer
    const busy = (await taskMs(app)) - b0;
    const results = await app.page.evaluate(() => document.querySelectorAll('#list .ch').length);
    await app.clearSearch().catch(() => {});
    await sleep(1500);
    return { lat: [shown], busy, results };
  },
  /** With a live channel playing, step through the channels (CH+): every step plays the next one and draws the list behind the player. */
  async zap(app) {
    await app.section('live');
    await sleep(1500);
    await app.page.evaluate(() => { play(shownItems.find((x) => x.url)); });
    await sleep(3000); // the engine library, the first draw of the list beside the player and its chunks
    const b0 = await taskMs(app);
    const lat = await app.page.evaluate(async () => {
      const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const out = [];
      for (let i = 0; i < 6; i++) {
        const t0 = performance.now();
        step(1);
        await frames();
        out.push(performance.now() - t0);
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      return out;
    });
    const busy = (await taskMs(app)) - b0;
    await app.page.evaluate(() => closePlayer());
    await sleep(1500);
    return { lat, busy };
  },
  /** Down and Up on the home list (TV): key to painted focus, and the main-thread busy time of the presses. */
  async dpad(app) {
    await app.section('vod');
    await sleep(3000);
    await app.page.evaluate(probes.installDpadProbe);
    const before = await app.page.evaluate(() => window.__sl.dpad.samples.length);
    const b0 = await taskMs(app);
    for (const key of [...Array(10).fill('Down'), ...Array(10).fill('Up')]) {
      await app.press(key);
      await sleep(150);
    }
    await sleep(500);
    const busy = (await taskMs(app)) - b0;
    const lat = (await app.page.evaluate((n) => window.__sl.dpad.samples.slice(n), before)).map((s) => s.paint);
    return { lat: lat.length ? lat : [0], busy };
  },
  /** The cost of one focus scan over the cards of the list (what every D-pad press inside it pays): "off" is the scan with a visibility check
   *  per card, "on" reads the rects first and checks the list once. Use it with --switch custom --off 0 --on 0 --scenarios scan. */
  async scan(app, side) {
    await app.section('vod');
    await sleep(2500);
    await app.evaluate(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; }); // the whole list is written: the worst case
    await sleep(800);
    const ms = await app.page.evaluate(() => {
      listTail.flush(Infinity);
      const perCard = () => { const cards = [], rects = []; const nodes = document.querySelectorAll('#list .ch.card'); for (let i = 0; i < nodes.length; i++) { const r = visibleRect(nodes[i]); if (r) { cards.push(nodes[i]); rects.push(r); } } return cards.length; };
      const rectFirst = () => { const cards = [], rects = []; const list = document.getElementById('list'); if (list.closest('[hidden]') || !list.checkVisibility({ checkVisibilityCSS: true })) return 0; const nodes = list.querySelectorAll('.ch.card'); for (let i = 0; i < nodes.length; i++) { const r = nodes[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) { cards.push(nodes[i]); rects.push(r); } } return cards.length; };
      const time = (fn) => { const t0 = performance.now(); for (let i = 0; i < 20; i++) fn(); return (performance.now() - t0) / 20; };
      const out = { a: [], b: [], n: perCard() };
      if (rectFirst() !== out.n) throw new Error('the two scans disagree');
      for (let r = 0; r < 12; r++) { out.a.push(time(perCard)); out.b.push(time(rectFirst)); }
      return out;
    });
    return { lat: side === 'off' ? ms.a : ms.b, busy: 0 };
  },
  /** Click the first movie, wait until it plays, close it: the list behind the player is rebuilt on the way. */
  async play(app) {
    await app.section('vod');
    await sleep(1500);
    const b0 = await taskMs(app);
    const t0 = Date.now();
    await app.tap('#list .ch');
    await app.waitPlaying({ minTime: 0.3, timeout: 120000 });
    const lat = Date.now() - t0;
    await sleep(1200);
    const busy = (await taskMs(app)) - b0;
    await app.closePlayerUi().catch(() => {});
    await sleep(1200);
    return { lat: [lat], busy };
  }
};

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || '.');
  const profile = args.profile || 'tv';
  const cpu = Number(args.cpu) || (profile === 'tv' ? 6 : 4);
  const sw = { ...SWITCHES[args.switch] };
  if (!SWITCHES[args.switch]) throw new Error(`unknown switch "${args.switch}" (${Object.keys(SWITCHES).join(', ')})`);
  if (args.off !== undefined) sw.off = args.off;
  if (args.on !== undefined) sw.on = args.on;
  if (!sw.off || !sw.on) throw new Error('a custom switch needs --off and --on page expressions');
  const scenarios = String(args.scenarios || 'tab,chip').split(',');
  for (const s of scenarios) if (!SCENARIOS[s]) throw new Error(`unknown scenario "${s}" (${Object.keys(SCENARIOS).join(', ')})`);
  const rounds = Number(args.rounds) || 8;
  const stack = await h.startStack({ size: args.size || 'default', root, mock: { cacheLists: true, images: 'raster' } });
  const browser = await h.launchBrowser();
  const data = Object.fromEntries(scenarios.map((s) => [s, { off: [], on: [] }]));
  try {
    const app = await h.openApp({ profile, stack, browser, login: 'seed', throttle: { cpu }, readyTimeout: 240000 });
    await app.waitPersisted({ timeout: 120000 }).catch(() => {});
    await sleep(2500);
    const has = await app.page.evaluate((n) => { try { return (0, eval)(`typeof ${n}`) !== 'undefined'; } catch { return false; } }, sw.needs);
    if (!has) throw new Error(`${root} has no ${sw.needs}: this tree does not have the "${args.switch}" switch`);
    await app.page.evaluate((e) => (0, eval)(e), sw.save);
    const apply = (side) => app.page.evaluate((e) => (0, eval)(e), sw[side]);
    for (let r = 0; r < rounds; r++) {
      for (const side of ['off', 'on'].sort(() => Math.random() - 0.5)) {
        await apply(side);
        await app.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await sleep(400);
        for (const sc of scenarios) data[sc][side].push(await SCENARIOS[sc](app, side));
      }
      process.stdout.write(`  round ${r + 1}/${rounds}\n`);
    }
    await app.close();
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
  const r1 = (n) => (n == null ? '-' : String(Math.round(n * 10) / 10));
  console.log(`\njs-ab ${args.switch}: ${root} ${profile} ${cpu}x, ${rounds} rounds (ms; per round the median latency of the scenario's actions and the main-thread busy time over the scenario; delta = median paired on - off, wins = rounds where on was faster)`);
  console.log('scenario'.padEnd(9) + 'metric'.padEnd(9) + 'off'.padStart(10) + 'on'.padStart(10) + 'delta'.padStart(10) + 'wins'.padStart(8) + '   off p25-p75'.padEnd(18) + 'on p25-p75');
  for (const sc of scenarios) {
    for (const metric of ['lat', 'busy']) {
      const per = (side) => data[sc][side].map((x) => (metric === 'lat' ? median(x.lat) : x.busy));
      const off = per('off'), on = per('on');
      const deltas = on.map((v, i) => v - off[i]);
      const q = (a) => `${r1(percentile(a, 25))}-${r1(percentile(a, 75))}`;
      console.log(sc.padEnd(9) + metric.padEnd(9) + r1(median(off)).padStart(10) + r1(median(on)).padStart(10) + `${median(deltas) >= 0 ? '+' : ''}${r1(median(deltas))}`.padStart(10) + `${deltas.filter((d) => d < 0).length}/${deltas.length}`.padStart(8) + `   ${q(off)}`.padEnd(18) + q(on));
    }
  }
  if (args.label) {
    const file = path.join(__dirname, '..', '..', 'reports', 'forensics', `js-ab-${args.label}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ root, switch: args.switch, profile, cpu, rounds, data }, null, 1));
  }
})().catch((err) => { console.error(err); process.exit(1); });
