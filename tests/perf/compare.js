'use strict';
/* node tests/perf/compare.js A.json B.json [--all] [--cell profile/size/cpu]
 * Prints, per cell, the headline metrics of A and B and the change (B relative to A). */

const fs = require('fs');
const path = require('path');
const { compareReports, fmt, table, COLUMNS } = require('./report');

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--') && a.endsWith('.json'));
const all = args.includes('--all');
const cellArg = args.includes('--cell') ? args[args.indexOf('--cell') + 1] : '';

if (files.length !== 2) {
  console.error('usage: node tests/perf/compare.js A.json B.json [--all] [--cell profile/size/cpu]');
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
