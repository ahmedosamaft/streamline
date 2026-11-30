'use strict';
/* Glob-based test runner shared by the e2e and robust suites: every *.test.js under a directory runs through
 * node:test, one file per child process, one at a time (a single browser on this machine), then a compact table.
 *
 *   node tests/e2e/run.js [--profile mobile,tv,desktop] [--grep text] [--file part-of-path] [--root DIR]
 *                         [--size tiny|small|default|huge] [--timeout ms] [--headed] [--verbose] [--todo] [--list]
 * Settings reach the test files through SL_* environment variables (see tests/helpers/stack.js config()).
 * Tests marked { todo: 'why' } record known app bugs: they are listed with --todo, and a todo test that starts passing
 * is reported under FIXED so the flag can be dropped. */

const fs = require('fs');
const path = require('path');
const { run } = require('node:test');

const BOOLEAN = new Set(['headed', 'verbose', 'list', 'help', 'json', 'todo']);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { (out._ = out._ || []).push(a); continue; }
    const key = a.slice(2);
    if (BOOLEAN.has(key)) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

function findTests(dir, filter) {
  const found = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.js')) found.push(full);
    }
  };
  walk(dir);
  return found
    .filter((f) => !filter || path.relative(dir, f).toLowerCase().includes(filter.toLowerCase()))
    .sort();
}

const pad = (s, n) => String(s).padEnd(n);
const padL = (s, n) => String(s).padStart(n);
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;

function firstLines(error, n = 6) {
  const text = String((error && (error.stack || error.message)) || error || '');
  const cause = error && error.cause && error.cause !== error ? String(error.cause.stack || error.cause.message || error.cause) : '';
  return (cause || text).split('\n').slice(0, n).map((l) => `      ${l}`).join('\n');
}

async function main({ name, dir, argv = process.argv.slice(2), timeout = 180000 }) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(`Usage: node tests/${name}/run.js [--profile mobile,tv,desktop] [--grep text] [--file path-part] [--root DIR] [--size tiny|small|default|huge] [--timeout ms] [--headed] [--verbose] [--list]`);
    return 0;
  }
  const files = findTests(dir, args.file);
  if (args.list) {
    for (const f of files) console.log(path.relative(process.cwd(), f));
    return 0;
  }
  if (!files.length) { console.error(`No *.test.js files found in ${dir}${args.file ? ` matching "${args.file}"` : ''}`); return 1; }

  if (args.profile) process.env.SL_PROFILE = args.profile;
  if (args.root) process.env.SL_ROOT = path.resolve(args.root);
  if (args.size) process.env.SL_SIZE = args.size;
  if (args.headed) process.env.SL_HEADED = '1';
  process.env.SL_SUITE = name;

  const started = Date.now();
  console.log(`${name}: ${files.length} file(s)  profile=${process.env.SL_PROFILE || 'all'}  size=${process.env.SL_SIZE || 'small'}  root=${process.env.SL_ROOT || 'this checkout'}`);

  const rows = new Map(files.map((f) => [f, { pass: 0, fail: 0, skip: 0, todo: 0, fixed: 0, ms: 0, failures: [], fixedNames: [], todoNames: [], notes: [], output: [] }]));
  let dots = 0;
  const mark = (c) => { process.stdout.write(c); if (++dots % 80 === 0) process.stdout.write('\n'); };

  // One run() per file: node:test attributes a test to the file that *called* test(), which for helpers like
  // suite() is not the test file, so the file is known from the loop rather than from the events.
  const runFile = (file) => new Promise((resolve) => {
    const row = rows.get(file);
    const stream = run({
      files: [file],
      concurrency: 1,
      timeout: Number(args.timeout) || timeout,
      testNamePatterns: args.grep ? [new RegExp(args.grep, 'i')] : undefined
    });
    stream.on('test:pass', (e) => {
      const isSuite = e.details && e.details.type === 'suite';
      if (e.nesting === 0) row.ms += (e.details && e.details.duration_ms) || 0;
      if (isSuite) return;
      if (e.skip) { row.skip++; mark('s'); }
      else if (e.todo) { row.fixed++; row.fixedNames.push(e.name); mark('T'); } // a todo that passes: the bug is gone
      else { row.pass++; mark('.'); }
      if (args.verbose) console.log(`\n  ok   ${secs((e.details && e.details.duration_ms) || 0).padStart(7)}  ${e.name}`);
    });
    stream.on('test:fail', (e) => {
      const isSuite = e.details && e.details.type === 'suite';
      if (e.nesting === 0) row.ms += (e.details && e.details.duration_ms) || 0;
      if (e.todo) { row.todo++; row.todoNames.push({ name: e.name, why: typeof e.todo === 'string' ? e.todo : '' }); mark('t'); return; }
      if (isSuite && e.details.error && /subtests? failed/i.test(String(e.details.error.message || ''))) return; // already counted per test
      row.fail++;
      row.failures.push({ name: e.name, error: e.details && e.details.error });
      mark('F');
      if (args.verbose) console.log(`\n  FAIL ${secs((e.details && e.details.duration_ms) || 0).padStart(7)}  ${e.name}`);
    });
    stream.on('test:diagnostic', (e) => { if (e.nesting > 0 && e.message) row.notes.push(e.message); }); // t.diagnostic() lines (measurements); nesting 0 is node's own summary
    stream.on('test:stdout', (e) => row.output.push(e.message));
    stream.on('test:stderr', (e) => row.output.push(e.message));
    stream.on('end', resolve);
    stream.on('close', resolve);
    stream.resume?.();
  });
  for (const file of files) await runFile(file);
  process.stdout.write('\n\n');

  const total = { pass: 0, fail: 0, skip: 0, todo: 0, fixed: 0 };
  const nameWidth = Math.max(24, ...[...rows.keys()].map((f) => path.relative(dir, f).length));
  const header = (label) => `${pad(label, nameWidth)}  ${padL('pass', 5)} ${padL('fail', 5)} ${padL('skip', 5)} ${padL('todo', 5)} ${padL('fixed', 5)}  ${padL('time', 8)}`;
  const line = (label, r, ms) => `${pad(label, nameWidth)}  ${padL(r.pass, 5)} ${padL(r.fail, 5)} ${padL(r.skip, 5)} ${padL(r.todo, 5)} ${padL(r.fixed, 5)}  ${padL(secs(ms), 8)}`;
  console.log(header('file'));
  console.log('-'.repeat(nameWidth + 42));
  for (const [file, row] of rows) {
    for (const k of Object.keys(total)) total[k] += row[k];
    console.log(line(path.relative(dir, file), row, row.ms));
  }
  console.log('-'.repeat(nameWidth + 42));
  console.log(line('TOTAL', total, Date.now() - started));
  if (total.todo || total.fixed) console.log('todo = known app bug, test still failing (marked { todo }); fixed = a todo test that now passes: drop its todo flag');

  const failed = [...rows.entries()].filter(([, r]) => r.failures.length);
  if (failed.length) {
    console.log('\nFAILURES');
    for (const [file, row] of failed) {
      for (const f of row.failures) console.log(`  x ${f.name}  (${path.relative(dir, file)})\n${firstLines(f.error)}`);
    }
  }
  const fixed = [...rows.entries()].filter(([, r]) => r.fixedNames.length);
  if (fixed.length) {
    console.log('\nFIXED (todo tests that pass now)');
    for (const [file, row] of fixed) for (const n of row.fixedNames) console.log(`  + ${n}  (${path.relative(dir, file)})`);
  }
  const noted = [...rows.entries()].filter(([, r]) => r.notes.length);
  if (noted.length) {
    console.log('\nNOTES (measurements reported by the tests)');
    for (const [file, row] of noted) for (const n of row.notes) console.log(`  ${path.relative(dir, file)}: ${n}`);
  }
  if (args.verbose || args.todo) {
    const open = [...rows.entries()].filter(([, r]) => r.todoNames.length);
    if (open.length) {
      console.log('\nSTILL TODO (known bugs)');
      for (const [file, row] of open) for (const n of row.todoNames) console.log(`  ~ ${n.name}  (${path.relative(dir, file)})${n.why ? `\n      ${n.why}` : ''}`);
    }
  }
  if (args.json) {
    const out = path.join(__dirname, '..', 'reports', `${name}-results.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ name, total, files: Object.fromEntries([...rows].map(([f, r]) => [path.relative(dir, f), { ...r, failures: r.failures.map((x) => ({ name: x.name, error: String(x.error && (x.error.stack || x.error.message || x.error)) })), output: undefined }])) }, null, 1));
  }
  return total.fail ? 1 : 0;
}

module.exports = { main, parseArgs, findTests };
