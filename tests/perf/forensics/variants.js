'use strict';
/* Compact comparison of experiment variants recorded by collect.js --variants: one row per variant, medians over reps, delta
 * against the first (control). Boot phases use the "until catalog ready" window.
 *
 *   node tests/perf/forensics/variants.js --label B1 --variants control,literal-vars,... [--dir tv-6x] */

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

function loadReps(label, variant, dir) {
  const base = path.join(REPORTS, `${label}-${variant}`, dir);
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base).filter((d) => /^rep\d+$/.test(d)).sort().map((d) => JSON.parse(fs.readFileSync(path.join(base, d, 'summary.json'), 'utf8')).phases);
}

const WIN = (p, phase) => (phase === 'cold' || phase === 'warm' ? p.trace.toReady : p.trace.whole);

const METRICS = [
  ['cold ready', (ph) => ph.cold && ph.cold.extra.readyMs],
  ['cold 1st cards', (ph) => ph.cold && ph.cold.extra.firstCardsMs],
  ['cold busy', (ph) => ph.cold && WIN(ph.cold, 'cold').busyMs],
  ['cold style', (ph) => ph.cold && WIN(ph.cold, 'cold').buckets.style],
  ['cold layout', (ph) => ph.cold && WIN(ph.cold, 'cold').buckets.layout],
  ['cold paint', (ph) => ph.cold && WIN(ph.cold, 'cold').buckets.paint],
  ['cold script', (ph) => ph.cold && WIN(ph.cold, 'cold').buckets.script],
  ['warm ready', (ph) => ph.warm && ph.warm.extra.readyMs],
  ['warm 1st cards', (ph) => ph.warm && ph.warm.extra.firstCardsMs],
  ['warm busy', (ph) => ph.warm && WIN(ph.warm, 'warm').busyMs],
  ['warm style', (ph) => ph.warm && WIN(ph.warm, 'warm').buckets.style],
  ['warm style elems', (ph) => ph.warm && WIN(ph.warm, 'warm').style.elements],
  ['warm layout', (ph) => ph.warm && WIN(ph.warm, 'warm').buckets.layout],
  ['warm paint', (ph) => ph.warm && WIN(ph.warm, 'warm').buckets.paint],
  ['warm script', (ph) => ph.warm && WIN(ph.warm, 'warm').buckets.script],
  ['tab p50', (ph) => ph.tab && median(ph.tab.extra.latencies.map((l) => l.ms))],
  ['chip p50', (ph) => ph.chip && median(ph.chip.extra.latencies.map((l) => l.ms))],
  ['tab busy', (ph) => ph.tab && ph.tab.trace.whole.busyMs],
  ['chip busy', (ph) => ph.chip && ph.chip.trace.whole.busyMs],
  ['dpad busy', (ph) => ph.dpad && ph.dpad.trace.whole.busyMs],
  ['search busy', (ph) => ph.search && ph.search.trace.whole.busyMs]
];

const args = parseArgs(process.argv.slice(2));
const dir = args.dir || 'tv-6x';
const variants = String(args.variants || '').split(',').filter(Boolean);
const data = Object.fromEntries(variants.map((v) => [v, loadReps(args.label, v, dir)]));
const control = variants[0];
const val = (ph, f) => { try { return f(ph); } catch { return null; } };
const med = (v, f) => median(data[v].map((ph) => val(ph, f)));
/** Median of per-repetition differences against the control (runs of the same repetition are seconds apart, so drift cancels). */
const paired = (v, f) => {
  const d = [];
  data[v].forEach((ph, i) => { const a = val(ph, f); const b = data[control][i] && val(data[control][i], f); if (typeof a === 'number' && typeof b === 'number') d.push(a - b); });
  return { delta: median(d), wins: d.filter((x) => x < 0).length, n: d.length };
};
const r = (n) => (n == null ? '-' : String(Math.round(n * 10) / 10));
console.log(`${args.label} (${dir}); medians of ${variants.map((v) => `${v}:${data[v].length}`).join(' ')} reps; in brackets: median paired delta vs ${control} (and how many reps were faster)`);
console.log('metric'.padEnd(18) + variants.map((v) => v.slice(0, 19).padStart(24)).join(''));
for (const [name, f] of METRICS) {
  if (variants.every((v) => med(v, f) == null)) continue;
  console.log(name.padEnd(18) + variants.map((v) => {
    const m = med(v, f);
    if (v === control || m == null) return r(m).padStart(24);
    const p = paired(v, f);
    return `${r(m)} (${p.delta >= 0 ? '+' : ''}${r(p.delta)}; ${p.wins}/${p.n})`.padStart(24);
  }).join(''));
}
