'use strict';
/* Interleaved A/B/C series: one collect.js run per root per rep, round-robin, so drifting host load reaches every root alike
 * (the machine is shared; sequential series differ by +-200 ms in boot time). Prints each root against the first one.
 *
 *   node tests/perf/forensics/series.js --roots base=DIR,head=DIR,new=. --prefix NAME [--reps 4] [--first 1] [--profile tv] [--cpu 6]
 *        [--phases cold,warm,tab,chip,search,dpad,play] [--section phases] [any other collect.js flag, passed through]
 *
 * Recordings land in tests/reports/forensics/<prefix>-<name>/<profile>-<cpu>x/rep<N>. */

const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
if (!args.roots || !args.prefix) { console.error('usage: series.js --roots name=DIR,name=DIR --prefix NAME [--reps N] [collect flags]'); process.exit(2); }

const roots = args.roots.split(',').map((s) => { const k = s.indexOf('='); return { name: s.slice(0, k), dir: path.resolve(s.slice(k + 1)) }; });
const reps = Number(args.reps) || 4;
const first = Number(args.first) || 1;
const profile = args.profile || 'tv';
const cpu = Number(args.cpu) || (profile === 'tv' ? 6 : 4);
const section = args.section || 'phases';
const own = new Set(['roots', 'prefix', 'reps', 'first', 'section']);
const pass = [];
for (const [k, v] of Object.entries(args)) if (!own.has(k)) pass.push(`--${k}`, v);
if (!('profile' in args)) pass.push('--profile', profile);
if (!('cpu' in args)) pass.push('--cpu', String(cpu));

const node = process.execPath;
for (let rep = first; rep < first + reps; rep++) {
  for (const r of roots) {
    console.log(`\n== rep ${rep}: ${r.name}`);
    const res = spawnSync(node, [path.join(HERE, 'collect.js'), '--root', r.dir, '--label', `${args.prefix}-${r.name}`, '--first', String(rep), '--reps', '1', ...pass], { stdio: 'inherit' });
    if (res.status !== 0) console.log(`   (collect exited with ${res.status}; the rep is skipped)`);
  }
}
const dir = `${profile}-${cpu}x`;
for (const r of roots.slice(1)) {
  console.log(`\n==== ${args.prefix}: ${r.name} vs ${roots[0].name} (${dir}) ====`);
  spawnSync(node, [path.join(HERE, 'report.js'), '--base', `${args.prefix}-${roots[0].name}`, '--head', `${args.prefix}-${r.name}`, '--dir', dir, '--section', section, ...(args.phases ? ['--phases', args.phases] : [])], { stdio: 'inherit' });
}
