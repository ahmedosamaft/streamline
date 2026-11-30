'use strict';
/* Runs the on-device checks of the Android app on a connected emulator or phone.
 *
 *   node tests/android/run.js <scenario> [--key=value ...]     one scenario
 *   node tests/android/run.js list                             the scenarios and what they check
 *
 * Common options: --apk=path (install it first), --out=dir (screenshots and JSON reports, default %TEMP%\sl-android).
 * Every scenario runs inside saveState()/restoreState(), so display size, font scale, rotation, theme, animations and
 * navigation mode are always put back, even when the scenario fails. */
const fs = require('fs');
const path = require('path');
const dev = require('./device');

const SCENARIO_DIR = path.join(__dirname, 'scenarios');
const scenarioNames = () => fs.readdirSync(SCENARIO_DIR).filter((file) => file.endsWith('.js')).map((file) => file.slice(0, -3)).sort();
const loadScenario = (name) => require(path.join(SCENARIO_DIR, name));

function parseArgs(argv) {
  const args = { _: [] };
  for (const item of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(item);
    if (match) args[match[1]] = match[2] === undefined ? true : match[2];
    else args._.push(item);
  }
  return args;
}

function table(rows) {
  if (!rows.length) return '';
  const columns = Object.keys(rows[0]);
  const width = columns.map((column) => Math.max(column.length, ...rows.map((row) => String(row[column]).length)));
  const line = (cells) => cells.map((cell, index) => String(cell).padEnd(width[index])).join('  ');
  return [line(columns), line(width.map((w) => '-'.repeat(w))), ...rows.map((row) => line(columns.map((column) => row[column])))].join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const name = args._[0];
  if (!name || name === 'list' || !scenarioNames().includes(name)) {
    console.log('scenarios:');
    for (const key of scenarioNames()) console.log(`  ${key.padEnd(9)} ${loadScenario(key).description}`);
    process.exit(name && name !== 'list' ? 2 : 0);
  }

  fs.mkdirSync(dev.OUT_DIR, { recursive: true });
  dev.waitForBoot();
  dev.wake();
  if (args.apk) {
    console.log(`installing ${args.apk}`);
    dev.install(args.apk);
  }
  if (!dev.isInstalled()) throw new Error(`${dev.PACKAGE} is not installed (pass --apk=path)`);

  const saved = dev.saveState();
  const report = { scenario: name, when: new Date().toISOString(), version: dev.installedVersion(), results: {}, checks: [] };
  const ctx = {
    dev,
    args,
    outDir: dev.OUT_DIR,
    log: (...parts) => console.log(...parts),
    table,
    result: (key, value) => (report.results[key] = value),
    /** A pass/fail assertion that is listed in the report; the process exit code is non-zero if any fails. */
    check(label, ok, detail = '') {
      report.checks.push({ label, ok: Boolean(ok), detail: String(detail) });
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
      return Boolean(ok);
    }
  };

  let failure = null;
  dev.logcatClear();
  try {
    await loadScenario(name).run(ctx);
  } catch (error) {
    failure = error;
    console.error(`scenario error: ${error.stack || error.message}`);
  } finally {
    dev.restoreState(saved);
    dev.unforward();
    report.problems = dev.problems();
  }

  const file = path.join(dev.OUT_DIR, `report-${name}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  const failed = report.checks.filter((entry) => !entry.ok).length;
  console.log(`\n${name}: ${report.checks.length - failed}/${report.checks.length} checks passed, ${report.problems.length} crash/ANR lines  -> ${file}`);
  process.exit(failure || failed || report.problems.length ? 1 : 0);
}

main();
