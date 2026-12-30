'use strict';
/* Performance forensics, comparison: reads the recordings of collect.js for two labels (a baseline and a head) and prints
 * side-by-side, median-of-reps tables of where main-thread time went.
 *
 *   node tests/perf/forensics/report.js --base LABEL --head LABEL [--dir tv-6x] [--section all|phases|buckets|events|scripts|functions|ranked]
 *        [--top 15] [--out FILE]
 *
 * Boot phases (cold, warm) are split at the moment the catalog was ready ("toReady" is what the viewer waits for, "afterReady"
 * is the deferred work behind it); interaction phases use their whole recorded window. Everything is main-thread milliseconds
 * at the CPU throttle the runs used. Function names are compared without line numbers so code that moved between files
 * (app.js -> js/core/*) still lines up; use the per-script table for the file-level view. */

const fs = require('fs');
const path = require('path');

const REPORTS = path.join(__dirname, '..', '..', 'reports', 'forensics');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

const median = (list) => {
  const v = list.filter((x) => typeof x === 'number' && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

function load(label, dir) {
  const base = path.join(REPORTS, label, dir);
  if (!fs.existsSync(base)) throw new Error(`no recordings in ${base}`);
  const reps = fs.readdirSync(base).filter((d) => /^rep\d+$/.test(d)).sort();
  const phases = {};
  for (const rep of reps) {
    const file = path.join(base, rep, 'summary.json');
    if (!fs.existsSync(file)) continue;
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [name, p] of Object.entries(s.phases)) if (p && !p.error) (phases[name] = phases[name] || []).push(p);
  }
  return phases;
}

/** The windows a phase is reported over: boots are split at "ready", the rest is one window. */
const WINDOWS = {
  cold: ['toReady', 'afterReady'],
  warm: ['toReady', 'afterReady'],
  tab: ['whole'], chip: ['whole'], search: ['whole'], dpad: ['whole'], play: ['whole']
};
const winOf = (p, w) => p.trace[w] || p.trace.whole;

const nameKey = (k) => k.replace(/:\d+$/, '').replace(/^(\S+)\s+(.*)$/, (m, fn, file) => `${fn} ${file}`);
const fileOf = (url) => String(url).replace(/^https?:\/\/[^/]+\//, '').replace(/^file:\/\/.*\/(js|styles)\//, '$1/');

function metricRows(reps, w) {
  const get = (f) => median(reps.map((p) => f(winOf(p, w), p)));
  return {
    'window ms': get((x) => x.windowMs),
    'busy ms': get((x) => x.busyMs),
    'tasks > 50 ms': get((x) => x.tasksOver50),
    'longest task': get((x) => x.longestTaskMs),
    script: get((x) => x.buckets.script),
    compile: get((x) => x.buckets.compile),
    'parse html/css': get((x) => x.buckets.parse),
    'style (UpdateLayoutTree)': get((x) => x.style.ms),
    'style recalcs': get((x) => x.style.count),
    'style elements': get((x) => x.style.elements),
    'style forced by script': get((x) => x.style.forcedMs),
    'layout': get((x) => x.layout.ms),
    'layouts': get((x) => x.layout.count),
    'layout forced by script': get((x) => x.layout.forcedMs),
    'worst layout': get((x) => x.layout.worst),
    'paint': get((x) => x.paint.ms),
    'paints': get((x) => x.paint.count),
    'image paint': get((x) => x.paintImage.ms),
    gc: get((x) => x.buckets.gc),
    'task overhead': get((x) => x.buckets['task overhead']),
    ipc: get((x) => x.buckets.ipc)
  };
}

const pad = (v, n) => String(v == null ? '-' : v).padStart(n);
const delta = (a, b) => (a == null || b == null ? '' : `${b - a >= 0 ? '+' : ''}${r1(b - a)}`);
const pct = (a, b) => (a == null || b == null || a === 0 ? '' : `${b - a >= 0 ? '+' : ''}${Math.round(((b - a) / a) * 100)}%`);

function table(title, rows, head, width = 34) {
  const out = [`\n${title}`, `${head.map((h, i) => (i === 0 ? h.padEnd(width) : h.padStart(10))).join('')}`];
  for (const r of rows) out.push(r.map((c, i) => (i === 0 ? String(c).slice(0, width - 1).padEnd(width) : pad(c, 10))).join(''));
  return out.join('\n');
}

function sectionPhases(A, B) {
  const rows = [];
  for (const [phase, wins] of Object.entries(WINDOWS)) {
    if (!A[phase] || !B[phase]) continue;
    for (const w of wins) {
      const a = metricRows(A[phase], w);
      const b = metricRows(B[phase], w);
      rows.push([`${phase}${w === 'whole' ? '' : ` ${w}`}  busy ms`, r1(a['busy ms']), r1(b['busy ms']), delta(a['busy ms'], b['busy ms']), pct(a['busy ms'], b['busy ms'])]);
    }
    const ready = (S) => median(S[phase].map((p) => p.extra.readyMs));
    if (WINDOWS[phase].length === 2) rows.push([`${phase}  catalog ready (ms since nav)`, r1(ready(A)), r1(ready(B)), delta(ready(A), ready(B)), pct(ready(A), ready(B))]);
    const first = (S) => median(S[phase].map((p) => p.extra.firstCardsMs));
    if (WINDOWS[phase].length === 2) rows.push([`${phase}  first cards painted`, r1(first(A)), r1(first(B)), delta(first(A), first(B)), pct(first(A), first(B))]);
    const lat = (S) => median(S[phase].flatMap((p) => (p.extra.latencies || []).map((l) => l.ms)));
    if (A[phase][0].extra.latencies) rows.push([`${phase}  interaction latency p50`, r1(lat(A)), r1(lat(B)), delta(lat(A), lat(B)), pct(lat(A), lat(B))]);
  }
  return table('PHASES (median over reps)', rows, ['', 'base', 'head', 'delta', '%']);
}

function sectionBuckets(A, B) {
  const out = [];
  for (const [phase, wins] of Object.entries(WINDOWS)) {
    if (!A[phase] || !B[phase]) continue;
    for (const w of wins) {
      const a = metricRows(A[phase], w);
      const b = metricRows(B[phase], w);
      const rows = Object.keys(a).map((k) => [k, r1(a[k]), r1(b[k]), delta(a[k], b[k]), pct(a[k], b[k])]);
      out.push(table(`${phase.toUpperCase()}${w === 'whole' ? '' : ` ${w}`} - main thread buckets (n=${A[phase].length}/${B[phase].length} reps)`, rows, ['', 'base', 'head', 'delta', '%']));
    }
  }
  return out.join('\n');
}

/** Event names that are the same work under two names in different Chrome code paths (or wrappers with a few ms of self time). */
const ALIAS = {
  Layerize: 'PaintArtifactCompositor::Update (+Layerize)',
  'PaintArtifactCompositor::Update': 'PaintArtifactCompositor::Update (+Layerize)',
  Layout: 'LocalFrameView::performLayout (+Layout)',
  'LocalFrameView::performLayout': 'LocalFrameView::performLayout (+Layout)',
  'Blink.Paint.UpdateTime': 'Paint (+paint lifecycle)',
  'LocalFrameView::RunPaintLifecyclePhase': 'Paint (+paint lifecycle)',
  Paint: 'Paint (+paint lifecycle)',
  UpdateLayoutTree: 'Document::recalcStyle (+UpdateLayoutTree)',
  'Document::recalcStyle': 'Document::recalcStyle (+UpdateLayoutTree)'
};

/** Top self-time events (names from the trace) per window, compared by name. */
function eventDeltas(A, B, phase, w) {
  const collect = (reps) => {
    const m = new Map();
    for (const p of reps) {
      const perRep = new Map();
      for (const [n, c, ms] of winOf(p, w).top || []) {
        const key = ALIAS[n] || n;
        const v = perRep.get(key) || { ms: 0, c: 0 };
        v.ms += ms;
        v.c += c;
        perRep.set(key, v);
      }
      for (const [key, v] of perRep) { const e = m.get(key) || { ms: [], c: [] }; e.ms.push(v.ms); e.c.push(v.c); m.set(key, e); }
    }
    return m;
  };
  const a = collect(A[phase]);
  const b = collect(B[phase]);
  const rows = [];
  for (const n of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(n);
    const y = b.get(n);
    // An event listed in only some reps' top-30 counts as 0 in the others.
    const pad0 = (v, reps) => (v ? [...v.ms, ...new Array(Math.max(0, reps - v.ms.length)).fill(0)] : new Array(reps).fill(0));
    rows.push({ name: n, a: median(pad0(x, A[phase].length)), b: median(pad0(y, B[phase].length)), ca: x ? median(x.c) : 0, cb: y ? median(y.c) : 0 });
  }
  return rows;
}

function sectionEvents(A, B, top) {
  const out = [];
  for (const [phase, wins] of Object.entries(WINDOWS)) {
    if (!A[phase] || !B[phase]) continue;
    for (const w of wins) {
      const rows = eventDeltas(A, B, phase, w).sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a)).slice(0, top);
      out.push(table(`${phase.toUpperCase()}${w === 'whole' ? '' : ` ${w}`} - trace events by self time, biggest changes`, rows.map((r) => [r.name, r1(r.a), r1(r.b), delta(r.a, r.b), `${r.ca}>${r.cb}`]), ['event (self ms)', 'base', 'head', 'delta', 'count']));
    }
  }
  return out.join('\n');
}

function sectionScripts(A, B) {
  const out = [];
  for (const phase of ['cold', 'warm']) {
    if (!A[phase] || !B[phase]) continue;
    const collect = (reps) => {
      const m = new Map();
      for (const p of reps) for (const [u, v] of Object.entries(winOf(p, 'toReady').scripts || {})) { const f = fileOf(u); const e = m.get(f) || { eval: [], compile: [], run: [] }; e.eval.push(v.evalMs); e.compile.push(v.compileMs); e.run.push(v.runMs); m.set(f, e); }
      return m;
    };
    const a = collect(A[phase]);
    const b = collect(B[phase]);
    const names = [...new Set([...a.keys(), ...b.keys()])].filter((n) => /\.js$/.test(n) && !/vendor|hls|mpegts/.test(n));
    const rows = names.map((n) => [n, r1(median(a.get(n)?.eval || [])), r1(median(b.get(n)?.eval || [])), r1((median(b.get(n)?.eval || [0]) || 0) - (median(a.get(n)?.eval || [0]) || 0)), r1(median(b.get(n)?.compile || [])), r1(median(b.get(n)?.run || []))]).sort((x, y) => (y[2] || 0) - (x[2] || 0));
    const sum = (m, key) => [...m.values()].reduce((s, e) => s + (median(e[key]) || 0), 0);
    rows.push(['TOTAL (all scripts)', r1(sum(a, 'eval')), r1(sum(b, 'eval')), r1(sum(b, 'eval') - sum(a, 'eval')), r1(sum(b, 'compile')), r1(sum(b, 'run'))]);
    out.push(table(`${phase.toUpperCase()} - EvaluateScript time per script file (until ready)`, rows, ['script', 'base eval', 'head eval', 'delta', 'head cmpl', 'head run']));
  }
  return out.join('\n');
}

const GROUPS = [
  [/^js\/core\//, 'js/core/*'],
  [/app\.js/, 'js/app.js'],
  [/mobile-player\.js/, 'js/mobile-player.js'],
  [/mobile\.js/, 'js/mobile.js'],
  [/ui-kit/, 'js/ui-kit.js'],
  [/safety-net/, 'js/safety-net.js'],
  [/theme\.js/, 'js/theme.js'],
  [/lib-loader/, 'js/lib-loader.js'],
  [/platform|events|native-bridge|dialogs|navigation/, 'js/shell (platform, events, native-bridge, dialogs, navigation)']
];
const groupOf = (key) => {
  const file = key.replace(/^\S+\s+/, '');
  if (!/\.js/.test(file)) return `(native) ${key.split(' ')[0]}`;
  for (const [re, name] of GROUPS) if (re.test(file)) return name;
  return file;
};

function functionMaps(reps, phase) {
  const selfBy = new Map();
  const totalBy = new Map();
  const groups = new Map();
  for (const p of reps[phase] || []) {
    if (!p.profile) continue;
    const seenSelf = new Map();
    for (const [k, ms] of Object.entries(p.profile.all.self)) {
      const nk = nameKey(k);
      seenSelf.set(nk, (seenSelf.get(nk) || 0) + ms);
      const g = groupOf(k);
      groups.set(g, groups.get(g) || []);
    }
    for (const [nk, ms] of seenSelf) (selfBy.get(nk) || selfBy.set(nk, []).get(nk)).push(ms);
    const gsum = new Map();
    for (const [k, ms] of Object.entries(p.profile.all.self)) { const g = groupOf(k); gsum.set(g, (gsum.get(g) || 0) + ms); }
    for (const [g, ms] of gsum) groups.get(g).push(ms);
    const seenTotal = new Map();
    for (const [k, ms] of Object.entries(p.profile.all.total)) seenTotal.set(nameKey(k), Math.max(seenTotal.get(nameKey(k)) || 0, ms));
    for (const [nk, ms] of seenTotal) (totalBy.get(nk) || totalBy.set(nk, []).get(nk)).push(ms);
  }
  return { self: selfBy, total: totalBy, groups };
}

function sectionFunctions(A, B, top) {
  const out = [];
  for (const phase of Object.keys(WINDOWS)) {
    if (!A[phase] || !B[phase]) continue;
    const fa = functionMaps(A, phase);
    const fb = functionMaps(B, phase);
    const reps = (S) => S[phase].filter((p) => p.profile).length;
    const rowsFor = (ma, mb, na, nb) => [...new Set([...ma.keys(), ...mb.keys()])].map((k) => {
      const a = median([...(ma.get(k) || []), ...new Array(Math.max(0, na - (ma.get(k) || []).length)).fill(0)]);
      const b = median([...(mb.get(k) || []), ...new Array(Math.max(0, nb - (mb.get(k) || []).length)).fill(0)]);
      return [k, r1(a), r1(b), delta(a, b), pct(a, b)];
    }).filter((r) => !/^\((idle|root|program|garbage collector)\)/.test(r[0]));
    const byDelta = (rows) => rows.sort((x, y) => Math.abs((y[2] || 0) - (y[1] || 0)) - Math.abs((x[2] || 0) - (x[1] || 0))).slice(0, top);
    out.push(table(`${phase.toUpperCase()} - CPU profile, self time per script group (whole recorded window)`, byDelta(rowsFor(fa.groups, fb.groups, reps(A), reps(B))), ['group', 'base', 'head', 'delta', '%']));
    out.push(table(`${phase.toUpperCase()} - CPU profile, functions by SELF time (biggest changes)`, byDelta(rowsFor(fa.self, fb.self, reps(A), reps(B))), ['function', 'base', 'head', 'delta', '%']));
    out.push(table(`${phase.toUpperCase()} - CPU profile, functions by INCLUSIVE time (biggest changes)`, byDelta(rowsFor(fa.total, fb.total, reps(A), reps(B))), ['function', 'base', 'head', 'delta', '%']));
  }
  return out.join('\n');
}

/** Every (phase, event) and (phase, function) pair ranked by how much slower the head is, and the head's own biggest costs. */
function sectionRanked(A, B, top) {
  const items = [];
  const hot = [];
  for (const [phase, wins] of Object.entries(WINDOWS)) {
    if (!A[phase] || !B[phase]) continue;
    for (const w of wins) {
      const label = `${phase}${w === 'whole' ? '' : `/${w}`}`;
      for (const r of eventDeltas(A, B, phase, w)) {
        if (/^(RunTask|ThreadControllerImpl::RunTask)$/.test(r.name)) continue;
        items.push({ kind: 'event', phase: label, name: r.name, a: r.a, b: r.b, d: r.b - r.a });
        hot.push({ kind: 'event', phase: label, name: r.name, ms: r.b, count: r.cb });
      }
    }
    const fa = functionMaps(A, phase);
    const fb = functionMaps(B, phase);
    for (const k of new Set([...fa.self.keys(), ...fb.self.keys()])) {
      if (/^\((idle|root|program|garbage collector)\)/.test(k)) continue;
      const a = median(fa.self.get(k) || [0]);
      const b = median(fb.self.get(k) || [0]);
      items.push({ kind: 'function', phase, name: k, a, b, d: b - a });
      hot.push({ kind: 'function', phase, name: k, ms: b });
    }
  }
  const worst = items.filter((i) => i.d > 1).sort((x, y) => y.d - x.d).slice(0, top);
  const hottest = hot.sort((x, y) => y.ms - x.ms).slice(0, 10);
  return [
    table(`TOP ${top} REGRESSIONS (head slower than base), by main-thread ms`, worst.map((i, n) => [`${n + 1}. [${i.kind}] ${i.name} (${i.phase})`, r1(i.a), r1(i.b), delta(i.a, i.b), pct(i.a, i.b)]), ['', 'base', 'head', 'delta', '%'], 92),
    table('TOP 10 ABSOLUTE HOT SPOTS ON THE HEAD', hottest.map((i, n) => [`${n + 1}. [${i.kind}] ${i.name} (${i.phase})`, r1(i.ms), i.count ? `x${i.count}` : '']), ['', 'head ms', 'count'], 92)
  ].join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.base || !args.head) {
    console.log('node tests/perf/forensics/report.js --base LABEL --head LABEL [--dir tv-6x] [--phases cold,warm,tab,chip,search,dpad,play] [--section all|phases|buckets|events|scripts|functions|ranked] [--top 15] [--out FILE]');
    return;
  }
  if (args.phases) { const only = new Set(args.phases.split(',')); for (const k of Object.keys(WINDOWS)) if (!only.has(k)) delete WINDOWS[k]; }
  const dir = args.dir || 'tv-6x';
  const top = Number(args.top) || 15;
  const A = load(args.base, dir);
  const B = load(args.head, dir);
  const want = new Set(String(args.section || 'all').split(','));
  const has = (s) => want.has('all') || want.has(s);
  const parts = [];
  const reps = (S) => Math.max(0, ...Object.values(S).map((r) => r.length));
  parts.push(`forensics ${args.head} vs ${args.base} (${dir}): reps ${reps(B)} vs ${reps(A)}; times are main-thread ms at the run's CPU throttle, medians`);
  if (has('phases')) parts.push(sectionPhases(A, B));
  if (has('buckets')) parts.push(sectionBuckets(A, B));
  if (has('events')) parts.push(sectionEvents(A, B, top));
  if (has('scripts')) parts.push(sectionScripts(A, B));
  if (has('functions')) parts.push(sectionFunctions(A, B, top));
  if (has('ranked')) parts.push(sectionRanked(A, B, top));
  const text = parts.join('\n');
  console.log(text);
  if (args.out) fs.writeFileSync(path.resolve(args.out), text);
}

main();
