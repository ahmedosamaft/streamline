'use strict';
/* node tests/perf/compare.js A.json B.json [--all] [--brief] [--cell profile/size/cpu]
 * Prints, per cell, the headline metrics of A and B and the change (B relative to A). --brief prints one line per cell
 * with the metrics a release note needs (cold/warm boot, search, tab switch, D-pad, memory, bytes, play start). */

const fs = require('fs');
const path = require('path');
const { compareReports, fmt, table, COLUMNS, cellKey, value } = require('./report');

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--') && a.endsWith('.json'));
const all = args.includes('--all');
const brief = args.includes('--brief');
const cellArg = args.includes('--cell') ? args[args.indexOf('--cell') + 1] : '';

if (files.length !== 2) {
  console.error('usage: node tests/perf/compare.js A.json B.json [--all] [--brief] [--cell profile/size/cpu]');
  process.exit(2);
}

const load = (f) => {
  const full = fs.existsSync(f) ? f : path.join(__dirname, '..', 'reports', f);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
};
const A = load(files[0]);
const B = load(files[1]);

console.log(`A: ${A.label} (${A.branch || '?'}@${A.commit || '?'}${A.dirty ? '+dirty' : ''}${A.note ? `, ${A.note}` : ''})   B: ${B.label} (${B.branch || '?'}@${B.commit || '?'}${B.dirty ? '+dirty' : ''}${B.note ? `, ${B.note}` : ''})`);
console.log(`chrome ${A.chrome} / ${B.chrome}, runs ${A.runs} / ${B.runs}\n`);

if (brief) {
  const KEYS = [['cold.catalogReady', 'cold ready ms'], ['warm.catalogReady', 'warm ready ms'], ['search.next.paint.p50', 'search p50 ms'], ['tab.paint.p50', 'tab p50 ms'], ['dpad.paint.p95', 'dpad p95 ms'], ['scroll.over50', 'jank>50'], ['after.heapMB', 'heap MB'], ['after.nodes', 'DOM nodes'], ['cold.bytesTotal', 'bytes kB'], ['play.startMs', 'play start ms']];
  const index = new Map(B.cells.map((c) => [cellKey(c), c]));
  const rows = [];
  for (const ca of A.cells) {
    const key = cellKey(ca);
    const cb = index.get(key);
    if (!cb || ca.error || cb.error || (cellArg && !key.startsWith(cellArg))) continue;
    rows.push([key, ...KEYS.map(([k]) => {
      const col = COLUMNS.find((c) => c.key === k);
      const a = value(ca, k, (col && col.scale) || 1);
      const b = value(cb, k, (col && col.scale) || 1);
      if (a === null && b === null) return '-';
      const pct = a ? `${b >= a ? '+' : ''}${(((b - a) / a) * 100).toFixed(0)}%` : '';
      return `${fmt(a)} -> ${fmt(b)} ${pct}`.trim();
    })]);
  }
  console.log(table(['cell (A -> B, change)', ...KEYS.map(([, title]) => title)], rows));
  process.exit(0);
}

const rows = compareReports(A, B, { all }).filter((r) => !cellArg || r.cell.startsWith(cellArg));
const cells = [...new Set(rows.map((r) => r.cell))];
if (!cells.length) console.log('No cells in common.');
const unit = (key) => { const col = COLUMNS.find((c) => c.key === key); return col && col.unit ? ` ${col.unit}` : ''; };
let better = 0;
let worse = 0;

for (const cell of cells) {
  const mine = rows.filter((r) => r.cell === cell);
  console.log(cell);
  console.log(table(['metric', 'A', 'B', 'change'], mine.map((r) => [`${r.metric}${unit(r.metric)}`, fmt(r.a), fmt(r.b), r.text])));
  console.log('');
  for (const r of mine) { if (r.tag === 'better') better++; if (r.tag === 'WORSE') worse++; }
}
console.log(`summary: ${better} metrics better, ${worse} worse (changes under 5% count as unchanged)`);
