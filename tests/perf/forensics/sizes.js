'use strict';
/* Static size table of the app's scripts and stylesheets: raw, gzip, minified (terser / a safe CSS minifier) bytes, per file and in total.
 *   node tests/perf/forensics/sizes.js [--root DIR] [--compare DIR]   (terser is read from tests/.cache/minify) */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TERSER = path.join(__dirname, '..', '..', '.cache', 'minify', 'node_modules', 'terser');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

const minCss = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*([{};,])\s*/g, '$1').replace(/\s+/g, ' ').replace(/;}/g, '}').trim();

async function measure(root) {
  const { minify } = require(TERSER);
  const files = [];
  const walk = (dir, exts) => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => exts.test(f)).map((f) => path.join(dir, f)) : [];
  for (const f of [...walk(path.join(root, 'js'), /\.js$/), ...walk(path.join(root, 'styles'), /\.css$/), path.join(root, 'index.html')]) if (fs.existsSync(f) && fs.statSync(f).isFile()) files.push(f);
  const rows = [];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const rel = path.relative(root, f).replace(/\\/g, '/');
    let min = text;
    if (/\.js$/.test(f)) min = (await minify(text, { compress: { passes: 1 }, mangle: true, ecma: 2020, format: { comments: false } })).code;
    else if (/\.css$/.test(f)) min = minCss(text);
    rows.push({ rel, raw: Buffer.byteLength(text), gz: zlib.gzipSync(text).length, min: Buffer.byteLength(min), minGz: zlib.gzipSync(min).length });
  }
  return rows;
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const head = await measure(path.resolve(args.root || '.'));
  const base = args.compare ? await measure(path.resolve(args.compare)) : [];
  const names = [...new Set([...base.map((r) => r.rel), ...head.map((r) => r.rel)])];
  const kb = (n) => (n == null ? '-' : (n / 1024).toFixed(1));
  console.log('file'.padEnd(26) + ['base raw', 'base min', 'head raw', 'head gz', 'head min', 'head min.gz', 'delta raw'].map((h) => h.padStart(12)).join(''));
  const sum = { b: { raw: 0, min: 0 }, h: { raw: 0, gz: 0, min: 0, minGz: 0 } };
  for (const n of names) {
    const b = base.find((r) => r.rel === n);
    const h = head.find((r) => r.rel === n);
    if (b) { sum.b.raw += b.raw; sum.b.min += b.min; }
    if (h) { sum.h.raw += h.raw; sum.h.gz += h.gz; sum.h.min += h.min; sum.h.minGz += h.minGz; }
    console.log(n.padEnd(26) + [b && b.raw, b && b.min, h && h.raw, h && h.gz, h && h.min, h && h.minGz].map((v) => kb(v).padStart(12)).join('') + (b && h ? `${((h.raw - b.raw) / 1024 >= 0 ? '+' : '')}${((h.raw - b.raw) / 1024).toFixed(1)}`.padStart(12) : ''.padStart(12)));
  }
  console.log('TOTAL (kB)'.padEnd(26) + [sum.b.raw, sum.b.min, sum.h.raw, sum.h.gz, sum.h.min, sum.h.minGz].map((v) => kb(v).padStart(12)).join('') + `${((sum.h.raw - sum.b.raw) / 1024).toFixed(1)}`.padStart(12));
})().catch((e) => { console.error(e); process.exit(1); });
