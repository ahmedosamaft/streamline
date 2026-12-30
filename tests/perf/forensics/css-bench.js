'use strict';
/* CSS cost micro-benchmark: how long style work takes under variations of the stylesheets, measured inside one page with the variants
 * interleaved (so host load hits all of them alike; an end-to-end boot comparison on a busy machine has +-200 ms of noise, this has a
 * few ms).
 *
 *   node tests/perf/forensics/css-bench.js --root DIR [--compare BASELINE_DIR] [--profile tv] [--cpu 1] [--rounds 15]
 *
 * Two measurements per config (every config is the stylesheets as <style> elements, so they only differ in what they contain):
 *   first   a fresh document holding the page shell (index.html's body markup) gets the whole CSS inserted and is styled once: parse,
 *           rule-set building and the first style resolution, the cost the first recalc after the stylesheets arrive pays
 *   recalc  every element of that document restyled (a universal rule is toggled): matching, cascade, var(), pseudo-elements
 * Configs rewrite the CSS: var() baked to literals, rules with :has() / :not() / pseudo-elements / masks removed, shadows,
 * transitions, gradients and calc() stripped, mobile.css / player.css dropped. With --compare the other checkout's own shell + CSS is
 * measured too (the head's CSS cannot be applied to the baseline's markup, so each tree brings both). */

const fs = require('fs');
const path = require('path');
const h = require('../../helpers/harness');
const { sleep } = require('../../helpers/util');
const { VARIANTS, prepareVariant } = require('./experiment');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

const dropLines = (re) => (text) => text.split('\n').filter((l) => !re.test(l)).join('\n');
const strip = (re) => (text) => text.replace(re, '');

const TRANSFORMS = {
  'literal-vars': { files: ['app.css', 'player.css', 'mobile.css'], fn: null /* filled from the experiment variant */ },
  'no-has': { files: ['app.css', 'mobile.css'], fn: dropLines(/:has\(/) },
  'no-not': { files: ['app.css', 'mobile.css'], fn: dropLines(/:not\(/) },
  'no-pseudo': { files: ['app.css', 'mobile.css'], fn: dropLines(/::?(before|after)/) },
  'no-mask': { files: ['app.css'], fn: dropLines(/mask/) },
  'no-shadow': { files: ['app.css', 'player.css'], fn: strip(/box-shadow:[^;}]*;?/g) },
  'no-transition': { files: ['app.css', 'player.css'], fn: strip(/transition:[^;}]*;?/g) },
  'no-gradient': { files: ['app.css', 'player.css'], fn: (t) => t.replace(/(linear|radial|conic)-gradient\((?:[^()]|\([^()]*\))*\)/g, 'none') },
  'no-calc': { files: ['app.css'], fn: (t) => t.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, '0') }
};

/** The markup of index.html's body without its scripts: the page shell the first stylesheet pass runs over. */
function shellOf(root) {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const start = html.indexOf('<body');
  const open = html.indexOf('>', start) + 1;
  return html.slice(open, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');
}

/** Page side: cycles the configs round-robin; each is a list of CSS texts (one <style> per sheet) plus its own shell markup. */
function pageBench({ configs, rounds, flips, bodyClass }) {
  const flush = (doc) => { void doc.defaultView.getComputedStyle(doc.body).display; };
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  const out = Object.fromEntries(configs.map((c) => [c.name, { recalc: [], first: [] }]));
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:absolute;left:-99999px;top:0;width:1280px;height:720px;border:0';
  document.body.append(iframe);
  for (let r = 0; r < rounds; r++) {
    for (const c of configs.slice().sort(() => Math.random() - 0.5)) {
      const doc = iframe.contentDocument;
      doc.open();
      doc.write(`<!doctype html><html><head></head><body class="${bodyClass}">${c.shell}</body></html>`);
      doc.close();
      flush(doc);
      const t0 = performance.now();
      for (const css of c.css) { const st = doc.createElement('style'); st.textContent = css; doc.head.append(st); }
      flush(doc);
      out[c.name].first.push(performance.now() - t0);
      const flip = [];
      const du = doc.createElement('style');
      du.textContent = '*{--bench:1}';
      doc.head.append(du);
      for (let k = 0; k < flips; k++) {
        du.disabled = !du.disabled;
        const t1 = performance.now();
        flush(doc);
        flip.push(performance.now() - t1);
      }
      out[c.name].recalc.push(med(flip));
    }
  }
  iframe.remove();
  const elements = Object.fromEntries(configs.map((c) => { const d = document.implementation.createHTMLDocument(''); d.body.innerHTML = c.shell; return [c.name, d.querySelectorAll('*').length]; }));
  return { elements, results: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { recalc: med(v.recalc), first: med(v.first), n: v.first.length }])) };
}

function cssOf(root) {
  const dir = path.join(root, 'styles');
  const out = {};
  for (const f of ['tokens.css', 'app.css', 'player.css', 'mobile.css']) if (fs.existsSync(path.join(dir, f))) out[f] = fs.readFileSync(path.join(dir, f), 'utf8');
  return out;
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || '.');
  const profile = args.profile || 'tv';
  const files = cssOf(root);
  const shell = shellOf(root);
  const shared = await prepareVariant('literal-vars', root);
  TRANSFORMS['literal-vars'].fn = (text, file) => VARIANTS['literal-vars'].rewrite(`styles/${file}`, text, shared);
  const cfg = (name, over = {}, drop = []) => ({ name, shell, css: Object.entries(files).filter(([f]) => !drop.includes(f)).map(([f, t]) => (over[f] ? over[f](t, f) : t)) });
  const configs = [cfg('original')];
  for (const f of ['mobile.css', 'player.css']) if (files[f]) configs.push(cfg(`without ${f}`, {}, [f]));
  configs.push(cfg('without mobile+player', {}, ['mobile.css', 'player.css']));
  for (const [name, t] of Object.entries(TRANSFORMS)) configs.push(cfg(name, Object.fromEntries(t.files.filter((f) => files[f]).map((f) => [f, t.fn]))));
  if (args.compare) {
    const bRoot = path.resolve(args.compare);
    configs.push({ name: 'BASELINE tree (own shell + css)', shell: shellOf(bRoot), css: Object.values(cssOf(bRoot)) });
  }
  const stack = await h.startStack({ size: 'small', root, mock: { images: 'raster' } });
  const browser = await h.launchBrowser();
  try {
    const app = await h.openApp({ profile, stack, browser, login: 'seed', throttle: { cpu: Number(args.cpu) || 1 } });
    await sleep(500);
    const res = await app.page.evaluate(pageBench, { configs, rounds: Number(args.rounds) || 15, flips: 3, bodyClass: profile === 'tv' ? 'tv-mode fx-lite' : profile === 'mobile' ? 'mobile fx-lite' : '' });
    const o = res.results.original;
    const r = (n) => (Math.round(n * 100) / 100).toFixed(2);
    console.log(`css-bench ${root} ${profile} cpu ${args.cpu || 1}x, ${args.rounds || 15} rounds (medians; first = parse + rule sets + first style of the page shell, recalc = restyle of every element)`);
    console.log('config'.padEnd(34) + 'elements'.padStart(9) + 'first ms'.padStart(10) + 'delta'.padStart(9) + 'recalc ms'.padStart(11) + 'delta'.padStart(9) + '   css bytes');
    for (const c of configs) {
      const v = res.results[c.name];
      const bytes = c.css.reduce((n, t) => n + Buffer.byteLength(t), 0);
      console.log(c.name.padEnd(34) + String(res.elements[c.name]).padStart(9) + r(v.first).padStart(10) + `${v.first - o.first >= 0 ? '+' : ''}${r(v.first - o.first)}`.padStart(9) + r(v.recalc).padStart(11) + `${v.recalc - o.recalc >= 0 ? '+' : ''}${r(v.recalc - o.recalc)}`.padStart(9) + String(bytes).padStart(12));
    }
    await app.close();
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
})().catch((err) => { console.error(err); process.exit(1); });
