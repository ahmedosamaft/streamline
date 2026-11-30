'use strict';
/* Performance forensics, experiments: boots the app under variants of its own files (a stylesheet dropped, a script deferred,
 * CSS injected, a bundle...) and compares them to an unmodified control. Each variant is a rewritten copy of the checkout's served
 * files under tests/.cache/vroot/v/<name>/, served by the ordinary app server: nothing in the repository is touched, and the page
 * loads exactly like the real app (request interception changes CORS and cache behaviour, so it is not used).
 *
 *   node tests/perf/forensics/experiment.js --root DIR --variants control,no-mobile-css,literal-vars [--profile tv] [--cpu 6]
 *        [--reps 5] [--interact 1] [--search 1] [--file 1] [--size default] [--images raster|svg] [--label NAME]
 *
 * Variants are run round-robin inside every repetition (drift hits all of them alike), each in a fresh browser context. --file 1
 * loads the variant from file:// (how the LG TV starts the packaged app) instead of from the local server. Per variant
 * it reports the median of: cold boot (fresh storage, empty catalog cache) and warm boot (reload with the catalog cached) time to
 * first cards / catalog ready, style/layout/script/task time from CDP, and with --interact the tab and category switch latency
 * (TV: D-pad latency too), with --search a typing burst. Results go to tests/reports/forensics/exp-LABEL.json. */

const fs = require('fs');
const path = require('path');
const h = require('../../helpers/harness');
const { sleep, median, percentile } = require('../../helpers/util');
const probes = require('../probes');

const REPORTS = path.join(__dirname, '..', '..', 'reports', 'forensics');
const VROOT = path.join(__dirname, '..', '..', '.cache', 'vroot');
const APP_FILES = /^(index\.html|styles\/[\w.-]+\.css|js\/[\w./-]+\.js)$/;
const SERVED = ['index.html', 'icon.ico', 'icon.png', 'largeIcon.png', 'assets', 'js', 'styles'];
const TERSER = path.join(__dirname, '..', '..', '.cache', 'minify', 'node_modules', 'terser');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

// The rewrite functions carry what they do (.css: injected rules, .pairs: [from, to] source patches of js/app.js) so that ab.js can apply
// the same variants to a running page instead of a reloaded one.
const injectCss = (css) => {
  const f = (rel, text) => (rel === 'index.html' ? text.replace('</head>', `<style id="exp">${css}</style></head>`) : null);
  f.css = css;
  return f;
};
const blank = (...files) => (rel) => (files.includes(rel) ? '' : null);
const patchApp = (from, to) => {
  const f = (rel, text) => {
    if (rel !== 'js/app.js') return null;
    const found = from instanceof RegExp ? new RegExp(from.source, from.flags.replace('g', '')).test(text) : text.includes(from);
    if (!found) throw new Error(`patch target not found in app.js: ${String(from).slice(0, 70)}`);
    return text.replace(from, to);
  };
  f.pairs = [[from, to]];
  return f;
};
const compose = (...fns) => {
  const f = (rel, text, shared) => fns.reduce((acc, fn) => { const out = fn(rel, acc, shared); return out == null ? acc : out; }, text);
  f.pairs = fns.flatMap((x) => x.pairs || []);
  f.css = fns.map((x) => x.css).filter(Boolean).join('');
  return f;
};

/** Values of the default theme's custom properties on the TV: tokens.css rules for :root, the default theme, body, body.tv-mode and
 * body.fx-lite in cascade order, with nested var() resolved. Per-element ones (--h, --i...) are not in there and stay var(). */
function rootTokens(tokensCss) {
  const css = tokensCss.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{[\s\S]*?\}\s*\}/g, '');
  const active = new Set([':root', '[data-theme="ember"]', 'body', 'body.tv-mode', 'body.fx-lite']);
  const map = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(',').some((s) => active.has(s.trim()))) continue;
    for (const d of m[2].matchAll(/--([\w-]+)\s*:\s*([^;]+);?/g)) map[d[1]] = d[2].trim();
  }
  const sub = (v) => v.replace(/var\(\s*--([\w-]+)\s*(?:,\s*([^)]*))?\)/g, (all, name, fb) => (map[name] !== undefined ? map[name] : fb !== undefined ? fb : all));
  for (let pass = 0; pass < 6; pass++) for (const k of Object.keys(map)) map[k] = sub(map[k]);
  return map;
}

/** var(--token) -> the literal value, for tokens of the default theme (what a build step that bakes one theme would produce). */
const literalVars = (rel, text, shared) => {
  if (!/^styles\/(app|player|mobile)\.css$/.test(rel)) return null;
  const tokens = shared.tokens;
  return text.replace(/var\(\s*--([\w-]+)\s*(?:,\s*([^)]*))?\)/g, (all, name) => (tokens[name] !== undefined ? tokens[name] : all));
};

/** Comment and whitespace stripping that cannot change meaning (calc() operators keep their spaces). */
const minifyCss = (rel, text) => (/^styles\/.*\.css$/.test(rel) ? text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*([{};,])\s*/g, '$1').replace(/\s+/g, ' ').replace(/;}/g, '}').trim() : null);

/** The body-end scripts of index.html, in order: they are what a bundle replaces. */
function bodyScripts(root) {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const tail = html.slice(html.indexOf('</body>') > 0 ? html.lastIndexOf('<script src="js/platform.js">') : 0);
  return [...tail.matchAll(/<script src="(js\/[^"]+)"><\/script>/g)].map((m) => m[1]);
}

const bundleHtml = (rel, text, shared) => {
  if (rel !== 'index.html') return null;
  const first = shared.bundleFiles[0];
  let out = text;
  for (const f of shared.bundleFiles) out = out.replace(`<script src="${f}"></script>`, f === first ? '<script src="js/__bundle.js"></script>' : '');
  return out;
};

const terserMin = async (code) => {
  const { minify } = require(TERSER);
  const res = await minify(code, { compress: { passes: 1 }, mangle: true, ecma: 2020, format: { comments: false } });
  return res.code;
};

const VARIANTS = {
  control: {},
  control2: {},
  'no-mobile-css': { rewrite: blank('styles/mobile.css') },
  'no-player-css': { rewrite: blank('styles/player.css') },
  'no-mobile-player-css': { rewrite: blank('styles/mobile.css', 'styles/player.css') },
  'literal-vars': { rewrite: literalVars },
  'no-thumb-pseudo': { rewrite: injectCss('.thumb::before,.thumb::after{content:none!important;display:none!important}') },
  'no-hero': { rewrite: injectCss('#heroBanner{display:none!important}') },
  'cv-cards': { rewrite: injectCss('#list .ch{content-visibility:auto;contain-intrinsic-size:auto 250px}') },
  'cv-rows': { rewrite: injectCss('#list .row-sec{content-visibility:auto;contain-intrinsic-size:auto 330px}') },
  'no-search-warm': { rewrite: patchApp(/if\(!memoryGovernor\.underPressure\(\)\)Core\.Search\.warm\([^;]*\);/, '') },
  'no-lazy-img': { rewrite: patchApp(/ loading="lazy" decoding="async"/g, '') },
  'no-checkvis': { rewrite: patchApp(/if\(!el\.checkVisibility\(\{checkVisibilityCSS:true\}\)\)return null;/, '') },
  // Skip the DOM replacement when the new list is byte-identical to the one on screen (the fast-boot render and the full-catalog render usually are).
  'skip-same-render': {
    rewrite: patchApp("  list.innerHTML=parts.join('');\n  if(heroPicks.length){drawHero();startHeroRotation()}\n}", "  const html=parts.join('');\n  if(list.__lastHtml===html&&list.firstElementChild&&list.firstElementChild===list.__lastFirst){window.__skipped=(window.__skipped||0)+1;if(heroPicks.length)startHeroRotation();return}\n  list.innerHTML=html;\n  list.__lastHtml=html;list.__lastFirst=list.firstElementChild;\n  if(heroPicks.length){drawHero();startHeroRotation()}\n}")
  },
  'no-hero-paint': { rewrite: patchApp('function paintHeroBackdrop(el){', 'function paintHeroBackdrop(el){return;') },
  'idle-hero-paint': { rewrite: patchApp('  paintHeroBackdrop(el);\n  if(from!==heroSlide&&prevBg){', '  (window.requestIdleCallback||setTimeout)(()=>paintHeroBackdrop(el),{timeout:1500});\n  if(from!==heroSlide&&prevBg){') },
  'defer-boot-focus': { rewrite: patchApp('    if(initial)setTvFocus(initial);\n  }else if(!tvMode&&tvFocusedEl){', '    if(initial)(window.requestIdleCallback||setTimeout)(()=>{if(!tvFocusedEl)setTvFocus(initial)},{timeout:800});\n  }else if(!tvMode&&tvFocusedEl){') },
  'focus-no-transition': { rewrite: injectCss('body.tv-mode .tv-focus,body.tv-mode #list .ch.card.tv-focus .thumb{transition:none!important}') },
  'focus-no-scale': { rewrite: injectCss('body.tv-mode .tv-focus,body.tv-mode #list .ch.card.tv-focus .thumb{transform:none!important}') },
  'focus-static': { rewrite: injectCss('body.tv-mode .tv-focus,body.tv-mode #list .ch.card.tv-focus .thumb{transform:none!important;transition:none!important}') },
  'no-isolation': { rewrite: injectCss('.thumb{isolation:auto!important}') },
  // Posters start at opacity 0 and fade in (full-effects profile: phones, desktop): every <img> is an effect node plus a transition until it loads.
  'img-visible': { rewrite: injectCss('.thumb img:not(.ok){opacity:1!important}.thumb img{transition:none!important}') },
  'img-visible-no-isolation': { rewrite: injectCss('.thumb img:not(.ok){opacity:1!important}.thumb img{transition:none!important}.thumb{isolation:auto!important}') },
  'search-deb-400': { rewrite: patchApp('const SEARCH_DEBOUNCE={base:140,step:110,max:450,renderFactor:2,fastMs:300};', 'const SEARCH_DEBOUNCE={base:400,step:0,max:400,renderFactor:0,fastMs:0};') },
  // The whole list written at once (what the app did before the progressive first paint): head sizes so large that no tail is ever left.
  'no-progressive': { rewrite: patchApp('const LIST_HEAD={cards:isMobile?24:48,results:24,rows:24,ahead:40,fill:3,typing:1000};', 'const LIST_HEAD={cards:1e9,results:1e9,rows:1e9,ahead:40,fill:3,typing:1000};') },
  'no-thumb-mask': { rewrite: injectCss('.thumb.nop::after{display:none!important}') },
  'min-css': { rewrite: minifyCss },
  'progressive': {
    rewrite: compose(
      patchApp('<div class="card-grid">${cardsOf(filtered.slice(0,500),mixed)}</div></section>`);', '<div class="card-grid">${cardsOf(filtered.slice(0,48),mixed)}</div></section>`);gridRest=filtered.slice(48,500);gridMixed=mixed;'),
      patchApp('  list.innerHTML=parts.join(\'\');\n  if(heroPicks.length){drawHero();startHeroRotation()}\n}', '  list.innerHTML=parts.join(\'\');\n  if(heroPicks.length){drawHero();startHeroRotation()}\n  if(gridRest.length){const seq=window.__progSeq=(window.__progSeq||0)+1,rest=gridRest,grid=list.querySelector(\'.card-grid\'),mx=gridMixed;let at=0;const idle=window.requestIdleCallback||(f=>setTimeout(f,16));const next=()=>{if(seq!==window.__progSeq||!grid||!grid.isConnected)return;grid.insertAdjacentHTML(\'beforeend\',cardsOf(rest.slice(at,at+48),mx));at+=48;if(at<rest.length)idle(next,{timeout:300})};idle(next,{timeout:300})}\n}'),
      patchApp('function renderCardsView({filtered,effGrp,hasQ,rawQ,isSearchKbd,gs,secIdx}){\n  const list=$(\'#list\');', 'function renderCardsView({filtered,effGrp,hasQ,rawQ,isSearchKbd,gs,secIdx}){\n  let gridRest=[],gridMixed=false;\n  const list=$(\'#list\');')
    )
  },
  // What the measurements above support, together: no identical re-render, a 48-card first paint with the rest in idle chunks, cards
  // outside the viewport not laid out (content-visibility) and a focus ring that is not animated.
  combo: {
    rewrite: compose(
      patchApp('<div class="card-grid">${cardsOf(filtered.slice(0,500),mixed)}</div></section>`);', '<div class="card-grid">${cardsOf(filtered.slice(0,48),mixed)}</div></section>`);gridRest=filtered.slice(48,500);gridMixed=mixed;'),
      patchApp('  list.innerHTML=parts.join(\'\');\n  if(heroPicks.length){drawHero();startHeroRotation()}\n}', '  const html=parts.join(\'\');\n  if(list.__lastHtml===html&&list.firstElementChild&&list.firstElementChild===list.__lastFirst){if(heroPicks.length)startHeroRotation();return}\n  list.innerHTML=html;\n  list.__lastHtml=html;list.__lastFirst=list.firstElementChild;\n  if(heroPicks.length){drawHero();startHeroRotation()}\n  if(gridRest.length){const seq=window.__progSeq=(window.__progSeq||0)+1,rest=gridRest,grid=list.querySelector(\'.card-grid\'),mx=gridMixed;let at=0;const idle=window.requestIdleCallback||(f=>setTimeout(f,16));const next=()=>{if(seq!==window.__progSeq||!grid||!grid.isConnected)return;grid.insertAdjacentHTML(\'beforeend\',cardsOf(rest.slice(at,at+48),mx));at+=48;if(at<rest.length)idle(next,{timeout:300})};idle(next,{timeout:300})}\n}'),
      patchApp('function renderCardsView({filtered,effGrp,hasQ,rawQ,isSearchKbd,gs,secIdx}){\n  const list=$(\'#list\');', 'function renderCardsView({filtered,effGrp,hasQ,rawQ,isSearchKbd,gs,secIdx}){\n  let gridRest=[],gridMixed=false;\n  const list=$(\'#list\');'),
      injectCss('#list .ch{content-visibility:auto;contain-intrinsic-size:auto 250px}body.tv-mode .tv-focus,body.tv-mode #list .ch.card.tv-focus .thumb{transform:none!important;transition:none!important}')
    )
  },
  bundle: {
    prepare: (shared, root) => { shared.bundleFiles = bodyScripts(root); },
    rewrite: bundleHtml,
    virtual: (shared, root) => ({ 'js/__bundle.js': shared.bundleFiles.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n;\n') })
  },
  'min-js': {
    prepare: async (shared, root) => {
      shared.min = {};
      const files = fs.readdirSync(path.join(root, 'js'), { recursive: true }).filter((f) => /\.js$/.test(f)).map((f) => `js/${f.replace(/\\/g, '/')}`);
      for (const f of files) shared.min[f] = await terserMin(fs.readFileSync(path.join(root, f), 'utf8'));
    },
    rewrite: (rel, text, shared) => (shared.min[rel] !== undefined ? shared.min[rel] : null)
  },
  'bundle-min': {
    prepare: async (shared, root) => { shared.bundleFiles = bodyScripts(root); shared.bundleMin = await terserMin(shared.bundleFiles.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n;\n')); },
    rewrite: bundleHtml,
    virtual: (shared) => ({ 'js/__bundle.js': shared.bundleMin })
  },
  'bundle-min-css': {
    prepare: async (shared, root) => { shared.bundleFiles = bodyScripts(root); shared.bundleMin = await terserMin(shared.bundleFiles.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n;\n')); },
    rewrite: compose(bundleHtml, minifyCss),
    virtual: (shared) => ({ 'js/__bundle.js': shared.bundleMin })
  }
};

async function prepareVariant(name, root) {
  const spec = VARIANTS[name];
  const shared = { tokens: {} };
  const tokensFile = path.join(root, 'styles', 'tokens.css');
  if (fs.existsSync(tokensFile)) shared.tokens = rootTokens(fs.readFileSync(tokensFile, 'utf8'));
  if (spec.prepare) await spec.prepare(shared, root);
  shared.virtual = spec.virtual ? spec.virtual(shared, root) : {};
  return shared;
}

/** The scratch app root: a copy of the checkout's server.js, which then serves every variant folder under v/. */
function prepareVroot(root) {
  fs.mkdirSync(path.join(VROOT, 'v'), { recursive: true });
  fs.copyFileSync(path.join(root, 'server.js'), path.join(VROOT, 'server.js'));
  return VROOT;
}

/** Copies the checkout's served files to VROOT/v/<name>/ and applies the variant's rewrites; returns the base path to load it from. */
async function materializeVariant(name, root, shared) {
  const rewrite = VARIANTS[name].rewrite || (() => null);
  const dest = path.join(VROOT, 'v', name);
  fs.rmSync(dest, { recursive: true, force: true });
  for (const entry of SERVED) {
    const from = path.join(root, entry);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dest, entry), { recursive: true });
  }
  const files = ['index.html', ...['styles', 'js'].flatMap((d) => fs.readdirSync(path.join(dest, d), { recursive: true }).filter((f) => /\.(css|js)$/.test(f)).map((f) => `${d}/${f.replace(/\\/g, '/')}`))];
  for (const rel of files.filter((f) => APP_FILES.test(f))) {
    const file = path.join(dest, rel);
    const text = fs.readFileSync(file, 'utf8');
    const out = rewrite(rel, text, shared);
    if (out != null && out !== text) fs.writeFileSync(file, out);
  }
  for (const [rel, content] of Object.entries(shared.virtual || {})) fs.writeFileSync(path.join(dest, rel), content);
  return `v/${name}/index.html`;
}

async function dpadLatency(app) {
  const { page } = app;
  await page.evaluate(probes.installDpadProbe);
  const keys = [...Array(8).fill('Down'), ...Array(8).fill('Up'), ...Array(4).fill('Right'), ...Array(4).fill('Left')];
  for (const key of keys) {
    const seen = await page.evaluate(probes.readDpad);
    await app.press(key);
    await page.waitForFunction((n) => window.__sl.dpad.samples.length > n, seen, { timeout: 1500, polling: 10 }).catch(() => {});
  }
  const samples = await page.evaluate(() => window.__sl.dpad.samples);
  return { focus: samples.map((s) => s.focus), paint: samples.map((s) => s.paint) };
}

async function runOnce(browser, stack, opts, name, basePath) {
  const out = { variant: name };
  const startUrl = opts.file ? require('url').pathToFileURL(path.join(VROOT, basePath)).href : undefined; // the TV loads the packaged app from file://
  const app = await h.openApp({
    profile: opts.profile, stack, browser, login: 'seed', ready: 'none', throttle: { cpu: opts.cpu }, readyTimeout: 240000, basePath, startUrl
  });
  try {
    const sample = async (tag) => {
      await app.waitReady({ timeout: 240000 });
      await app.page.waitForFunction(() => window.__sl.fcp > 0, null, { timeout: 8000, polling: 50 }).catch(() => {});
      const marks = await app.bootMarks();
      await sleep(2500);
      const m = await app.metrics();
      Object.assign(out, {
        [`${tag}.fcp`]: marks.fcp, [`${tag}.firstCards`]: marks.firstCards, [`${tag}.ready`]: marks.catalogReady,
        [`${tag}.styleMs`]: m.styleMs, [`${tag}.layoutMs`]: m.layoutMs, [`${tag}.scriptMs`]: m.scriptMs, [`${tag}.taskMs`]: m.taskMs,
        [`${tag}.styleCount`]: m.styleRecalcCount, [`${tag}.layoutCount`]: m.layoutCount, [`${tag}.nodes`]: m.nodes
      });
    };
    await sample('cold');
    await app.waitPersisted({ timeout: 120000 }).catch(() => {});
    await sleep(1500);
    await app.page.goto('about:blank');
    await app.goto('', { ready: false });
    await sample('warm');
    if (opts.interact) {
      const tabs = [];
      for (const sec of ['live', 'series', 'vod', 'live', 'series', 'vod']) {
        tabs.push(await app.page.evaluate(async (name2) => {
          const next = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const t0 = performance.now();
          document.querySelector(`#sections .sec[data-sec="${name2}"]`).click();
          await next();
          return performance.now() - t0;
        }, sec));
        await sleep(900);
      }
      const chips = [];
      for (let i = 1; i <= 5; i++) {
        chips.push(await app.page.evaluate(async (n) => {
          const next = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const el = document.querySelectorAll('#groups .g')[n];
          const t0 = performance.now();
          if (el) el.click();
          await next();
          return performance.now() - t0;
        }, i));
        await sleep(900);
      }
      out['tab.p50'] = median(tabs);
      out['chip.p50'] = median(chips);
      if (opts.search) {
        // A typing burst, 140 ms between keys: main-thread time of everything it triggers and how many times the list was rebuilt.
        await app.section('vod');
        await sleep(1200);
        await app.page.evaluate(() => { window.__sr = 0; new MutationObserver(() => { window.__sr++; }).observe(document.querySelector('#list'), { childList: true }); });
        const m0 = await app.metrics();
        for (const ch of 'harbo') {
          await app.page.evaluate((c) => { const q = document.querySelector('#q'); q.value += c; q.dispatchEvent(new Event('input', { bubbles: true })); }, ch);
          await sleep(140);
        }
        await sleep(2500);
        const m1 = await app.metrics();
        out['search.busyMs'] = m1.taskMs - m0.taskMs;
        out['search.renders'] = await app.page.evaluate(() => window.__sr);
        await app.clearSearch().catch(() => {});
        await sleep(1000);
      }
      if (opts.profile === 'tv') {
        await app.section('vod');
        await sleep(1200);
        const d = await dpadLatency(app);
        out['dpad.focus.p50'] = median(d.focus);
        out['dpad.paint.p50'] = median(d.paint);
        out['dpad.paint.p95'] = percentile(d.paint, 95);
      }
    }
  } finally {
    await app.close();
  }
  return out;
}

const fmt = (n) => (n == null || Number.isNaN(n) ? '-' : String(Math.round(n * 10) / 10));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const opts = {
    root: path.resolve(args.root || h.config().root),
    profile: args.profile || 'tv',
    cpu: Number(args.cpu) || 6,
    reps: Number(args.reps) || 5,
    interact: args.interact === '1',
    search: args.search === '1',
    file: args.file === '1',
    size: args.size || 'default',
    images: args.images || 'raster',
    label: args.label || 'adhoc',
    variants: (args.variants || 'control').split(',')
  };
  for (const v of opts.variants) if (!VARIANTS[v]) throw new Error(`unknown variant "${v}" (known: ${Object.keys(VARIANTS).join(', ')})`);
  console.log(`experiment ${opts.label}: ${opts.profile} ${opts.cpu}x, ${opts.reps} reps, root ${opts.root}, variants ${opts.variants.join(', ')}`);
  const vroot = prepareVroot(opts.root);
  const base = {};
  for (const v of opts.variants) base[v] = await materializeVariant(v, opts.root, await prepareVariant(v, opts.root));
  const stack = await h.startStack({ size: opts.size, root: vroot, mock: { cacheLists: true, images: opts.images } });
  const browser = await h.launchBrowser();
  const runs = Object.fromEntries(opts.variants.map((v) => [v, []]));
  try {
    for (let rep = 1; rep <= opts.reps; rep++) {
      for (const v of opts.variants) {
        try {
          runs[v].push(await runOnce(browser, stack, opts, v, base[v]));
        } catch (err) {
          console.log(`  rep ${rep} ${v} FAILED: ${String(err && err.message || err).split('\n')[0]}`);
        }
      }
      console.log(`  rep ${rep}/${opts.reps} done`);
    }
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
  const keys = ['cold.firstCards', 'cold.ready', 'cold.styleMs', 'cold.layoutMs', 'cold.scriptMs', 'cold.taskMs', 'warm.firstCards', 'warm.ready', 'warm.styleMs', 'warm.layoutMs', 'warm.scriptMs', 'warm.taskMs', 'warm.styleCount', 'warm.layoutCount', ...(opts.interact ? ['tab.p50', 'chip.p50', ...(opts.search ? ['search.busyMs', 'search.renders'] : []), ...(opts.profile === 'tv' ? ['dpad.focus.p50', 'dpad.paint.p50', 'dpad.paint.p95'] : [])] : [])];
  const med = (v, k) => median(runs[v].map((r) => r[k]).filter((x) => typeof x === 'number'));
  const control = opts.variants[0];
  console.log(`\nmedians of ${opts.reps} reps (delta against ${control})`);
  console.log('metric'.padEnd(18) + opts.variants.map((v) => v.slice(0, 20).padStart(22)).join(''));
  for (const k of keys) {
    console.log(k.padEnd(18) + opts.variants.map((v) => {
      const m = med(v, k);
      const d = v === control ? '' : ` (${m - med(control, k) >= 0 ? '+' : ''}${fmt(m - med(control, k))})`;
      return `${fmt(m)}${d}`.padStart(22);
    }).join(''));
  }
  fs.mkdirSync(REPORTS, { recursive: true });
  fs.writeFileSync(path.join(REPORTS, `exp-${opts.label}.json`), JSON.stringify({ opts, runs }, null, 1));
}

module.exports = { VARIANTS, VROOT, prepareVariant, prepareVroot, materializeVariant };

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });
