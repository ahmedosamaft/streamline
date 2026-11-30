#!/usr/bin/env node
'use strict';
/* Builds the shrunk release APK (R8: minify + shrinkResources), signs it with the DEBUG key so it installs over a debug
 * build for a local test, and reports its size. The debug key is for local testing only; a published APK needs its own key.
 *
 *   node tests/android/release.js [--install] [--inspectable] [--out=dir]
 *
 * --inspectable builds the very same release (R8 optimisation and renaming included) with web-contents debugging switched
 * on in the generated Capacitor config, so the scenarios can drive the WebView over CDP; a real release keeps it closed.
 * (A debuggable build would not do: R8 skips optimisation and renaming for those.) The generated config is put back after
 * the build. The plain build is what ships.
 * Needs JAVA_HOME (JDK 21) and ANDROID_HOME (build-tools with zipalign and apksigner), like the Gradle build itself.
 * The output is <out>/streamline-release-debugkey.apk, or -inspectable.apk (default %TEMP%\sl-android). */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dev = require('./device');

const ROOT = path.join(__dirname, '..', '..');
const args = Object.fromEntries(process.argv.slice(2).map((item) => item.replace(/^--/, '').split('=')).map(([key, value]) => [key, value === undefined ? true : value]));
const outDir = args.out || dev.OUT_DIR;
const exe = process.platform === 'win32' ? { gradle: 'gradlew.bat', zipalign: 'zipalign.exe', apksigner: 'apksigner.bat' } : { gradle: 'gradlew', zipalign: 'zipalign', apksigner: 'apksigner' };

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', shell: process.platform === 'win32' && /\.(bat|cmd)$/i.test(command), ...options });
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${commandArgs.join(' ')} failed (${result.status})`);
}

const buildTools = () => {
  const dir = path.join(dev.SDK, 'build-tools');
  const latest = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  return path.join(dir, latest);
};

fs.mkdirSync(outDir, { recursive: true });
console.log('staging the web app and syncing Capacitor');
run('node', ['build-android.js'], { cwd: ROOT });

console.log('\nbuilding the release APK');
const generatedConfig = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'capacitor.config.json'); // written by cap sync, not tracked
const syncedConfig = fs.readFileSync(generatedConfig, 'utf8');
if (args.inspectable) {
  const config = JSON.parse(syncedConfig);
  fs.writeFileSync(generatedConfig, JSON.stringify({ ...config, android: { ...config.android, webContentsDebuggingEnabled: true } }, null, 2));
}
try {
  run(path.join(ROOT, 'android', exe.gradle), ['assembleRelease', '--console=plain'], { cwd: path.join(ROOT, 'android') });
} finally {
  fs.writeFileSync(generatedConfig, syncedConfig);
}

const unsigned = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release-unsigned.apk');
const aligned = path.join(outDir, 'streamline-release-aligned.apk');
const signed = path.join(outDir, args.inspectable ? 'streamline-release-inspectable.apk' : 'streamline-release-debugkey.apk');
fs.rmSync(aligned, { force: true });
run(path.join(buildTools(), exe.zipalign), ['-p', '-f', '4', unsigned, aligned]);
const keystore = path.join(os.homedir(), '.android', 'debug.keystore');
run(path.join(buildTools(), exe.apksigner), ['sign', '--ks', keystore, '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--ks-key-alias', 'androiddebugkey', '--out', signed, aligned]);
fs.rmSync(aligned, { force: true });

const kb = (file) => `${(fs.statSync(file).size / 1024).toFixed(0)} KB`;
const debugApk = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
console.log(`\nrelease (R8, debug-signed): ${kb(signed)}  ${signed}`);
if (fs.existsSync(debugApk)) console.log(`debug build for comparison: ${kb(debugApk)}`);
if (args.install) {
  dev.install(signed);
  console.log('installed');
}
