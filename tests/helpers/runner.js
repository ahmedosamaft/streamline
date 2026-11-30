'use strict';
/* Glob-based test runner shared by the e2e and robust suites: every *.test.js under a directory runs through
 * node:test, one file per child process, one at a time (a single browser on this machine), then a compact table.
 *
 *   node tests/e2e/run.js [--profile mobile,tv,desktop] [--grep text] [--file part-of-path] [--root DIR]
 *                         [--size tiny|small|default|huge] [--timeout ms] [--headed] [--verbose] [--list]
 * Settings reach the test files through SL_* environment variables (see tests/helpers/stack.js config()). */

const fs = require('fs');
const path = require('path');
const { run } = require('node:test');

const BOOLEAN = new Set(['headed', 'verbose', 'list', 'help', 'json']);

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

  const rows = new Map(files.map((f) => [f, { pass: 0, fail: 0, skip: 0, todo: 0, ms: 0, failures: [], output: [] }]));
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
      else if (e.todo) { row.todo++; mark('t'); }
      else { row.pass++; mark('.'); }
      if (args.verbose) console.log(`\n  ok   ${secs((e.details && e.details.duration_ms) || 0).padStart(7)}  ${e.name}`);
    });
    stream.on('test:fail', (e) => {
      const isSuite = e.details && e.details.type === 'suite';
      if (e.nesting === 0) row.ms += (e.details && e.details.duration_ms) || 0;
      if (e.todo) { row.todo++; mark('t'); return; }
      if (isSuite && e.details.error && /subtests? failed/i.test(String(e.details.error.message || ''))) return; // already counted per test
      row.fail++;
      row.failures.push({ name: e.name, error: e.details && e.details.error });
      mark('F');
      if (args.verbose) console.log(`\n  FAIL ${secs((e.details && e.details.duration_ms) || 0).padStart(7)}  ${e.name}`);
    });
    stream.on('test:stdout', (e) => row.output.push(e.message));
    stream.on('test:stderr', (e) => row.output.push(e.message));
    stream.on('end', resolve);
    stream.on('close', resolve);
    stream.resume?.();
  });
  for (const file of files) await runFile(file);
  process.stdout.write('\n\n');

  const total = { pass: 0, fail: 0, skip: 0, todo: 0 };
  const nameWidth = Math.max(24, ...[...rows.keys()].map((f) => path.relative(dir, f).length));
  console.log(`${pad('file', nameWidth)}  ${padL('pass', 5)} ${padL('fail', 5)} ${padL('skip', 5)} ${padL('todo', 5)}  ${padL('time', 8)}`);
  console.log('-'.repeat(nameWidth + 36));
  for (const [file, row] of rows) {
    for (const k of Object.keys(total)) total[k] += row[k];
    console.log(`${pad(path.relative(dir, file), nameWidth)}  ${padL(row.pass, 5)} ${padL(row.fail, 5)} ${padL(row.skip, 5)} ${padL(row.todo, 5)}  ${padL(secs(row.ms), 8)}`);
  }
  console.log('-'.repeat(nameWidth + 36));
  console.log(`${pad('TOTAL', nameWidth)}  ${padL(total.pass, 5)} ${padL(total.fail, 5)} ${padL(total.skip, 5)} ${padL(total.todo, 5)}  ${padL(secs(Date.now() - started), 8)}`);

  const failed = [...rows.entries()].filter(([, r]) => r.failures.length);
  if (failed.length) {
    console.log('\nFAILURES');
    for (const [file, row] of failed) {
      for (const f of row.failures) console.log(`  x ${f.name}  (${path.relative(dir, file)})\n${firstLines(f.error)}`);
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
