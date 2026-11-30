'use strict';
/* Formatting and comparison helpers for perf reports (tests/reports/<label>.json). */

const COLUMNS = [
  { key: 'cold.fcp', title: 'cold FCP', unit: 'ms' },
  { key: 'cold.firstCards', title: 'cold cards', unit: 'ms' },
  { key: 'cold.catalogReady', title: 'cold ready', unit: 'ms' },
  { key: 'warm.catalogReady', title: 'warm ready', unit: 'ms' },
  { key: 'search.first.paint', title: 'search #1', unit: 'ms' },
  { key: 'search.next.paint.p50', title: 'search p50', unit: 'ms' },
  { key: 'search.next.render.p50', title: 'search render', unit: 'ms' },
  { key: 'tab.paint.p50', title: 'tab p50', unit: 'ms' },
  { key: 'tab.paint.p95', title: 'tab p95', unit: 'ms' },
  { key: 'tab.render.p50', title: 'tab render', unit: 'ms' },
  { key: 'chip.paint.p50', title: 'chip p50', unit: 'ms' },
  { key: 'scroll.over50', title: 'jank>50', unit: '' },
  { key: 'scroll.fps', title: 'scroll fps', unit: '', better: 'higher' },
  { key: 'dpad.paint.p95', title: 'dpad p95', unit: 'ms' },
  { key: 'cold.heapMB', title: 'heap boot', unit: 'MB' },
  { key: 'after.heapMB', title: 'heap after', unit: 'MB' },
  { key: 'after.nodes', title: 'nodes', unit: '' },
  { key: 'cold.longTaskMs', title: 'LT cold', unit: 'ms' },
  { key: 'cold.bytesTotal', title: 'bytes cold', unit: 'kB', scale: 1 / 1024 },
  { key: 'play.startMs', title: 'play start', unit: 'ms' }
];

const HIGHER_IS_BETTER = new Set(['scroll.fps', 'dpad.moved', 'scroll.frames', 'interactions']);
const NEUTRAL = new Set(['interactions', 'scroll.frames', 'cold.requests', 'warm.requests', 'cold.layoutCount', 'warm.layoutCount']);

const cellKey = (c) => `${c.profile}/${c.size}/${c.cpu}x${c.net && c.net !== 'none' ? `/${c.net}` : ''}`;

function value(cell, key, scale = 1) {
  const m = cell.metrics && cell.metrics[key];
  if (!m || !Number.isFinite(m.median)) return null;
  return m.median * scale;
}

function fmt(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '-';
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString('en-US');
  if (Math.abs(v) >= 100) return String(Math.round(v));
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join('  ');
  return [line(headers), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

/** One table per profile: a row per cell, the headline numbers as columns (medians). */
function summaryTables(cells) {
  const byProfile = new Map();
  for (const c of cells) (byProfile.get(c.profile) || byProfile.set(c.profile, []).get(c.profile)).push(c);
  const out = [];
  for (const [profile, list] of byProfile) {
    const cols = COLUMNS.filter((col) => profile === 'tv' || col.key !== 'dpad.paint.p95');
    const rows = list.map((c) => [cellKey(c).replace(`${profile}/`, ''), ...cols.map((col) => (c.error ? 'ERR' : fmt(value(c, col.key, col.scale || 1))))]);
    out.push(`${profile.toUpperCase()}\n${table(['size/cpu', ...cols.map((col) => `${col.title}${col.unit ? ` ${col.unit}` : ''}`)], rows)}`);
  }
  return out.join('\n\n');
}

function delta(a, b, key) {
  if (a === null || b === null) return { text: '-', pct: null };
  if (a === 0 && b === 0) return { text: '=', pct: 0 };
  const pct = a === 0 ? Infinity : ((b - a) / Math.abs(a)) * 100;
  const better = HIGHER_IS_BETTER.has(key) ? b > a : b < a;
  const tag = NEUTRAL.has(key) || Math.abs(pct) < 5 ? '=' : better ? 'better' : 'WORSE';
  return { text: `${pct > 0 ? '+' : ''}${Number.isFinite(pct) ? pct.toFixed(0) : 'inf'}% ${tag}`, pct, tag };
}

/** Rows of { cell, metric, a, b, text } for the cells both reports have. all: every metric, otherwise the headline ones. */
function compareReports(A, B, { all = false } = {}) {
  const rows = [];
  const index = new Map(B.cells.map((c) => [cellKey(c), c]));
  for (const ca of A.cells) {
    const cb = index.get(cellKey(ca));
    if (!cb || ca.error || cb.error) continue;
    const keys = all ? Object.keys({ ...ca.metrics, ...cb.metrics }) : COLUMNS.map((c) => c.key);
    for (const key of keys) {
      const col = COLUMNS.find((c) => c.key === key);
      const scale = (col && col.scale) || 1;
      const a = value(ca, key, scale);
      const b = value(cb, key, scale);
      if (a === null && b === null) continue;
      rows.push({ cell: cellKey(ca), metric: key, a, b, ...delta(a, b, key) });
    }
  }
  return rows;
}

module.exports = { COLUMNS, cellKey, value, fmt, table, summaryTables, compareReports, delta };
