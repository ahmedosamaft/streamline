'use strict';
/* Android device helpers for the Streamline checks (emulator or phone, over adb). Plain Node, no dependencies, and
 * synchronous except for what talks to the WebView (those return promises).
 *
 *   const dev = require('./device');
 *   dev.install(apk); dev.start();                         // lifecycle
 *   dev.coldStart() -> { totalMs, waitMs, state }         // force-stop + am start -W
 *   dev.memory() -> { app, renderer, system }              // dumpsys meminfo of the app process and its WebView renderer
 *   const page = await dev.page();  await page.eval('...') // the app's WebView through the DevTools protocol
 *   dev.screencap(file); dev.tap(x, y); dev.swipe(...)     // observe and drive the screen (device pixels)
 *   const saved = dev.saveState(); ...; dev.restoreState(saved)   // display / font / rotation / theme settings
 *
 * Environment: ANDROID_HOME (SDK, default %LOCALAPPDATA%\Android\Sdk), ANDROID_SERIAL (pick a device),
 * SL_CDP_PORT (local DevTools port, default 9222), SL_OUT (screenshots and reports, default %TEMP%\sl-android). */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cdp = require('./cdp');

const PACKAGE = 'com.streamline.iptv';
const ACTIVITY = `${PACKAGE}/.MainActivity`;
const CDP_PORT = Number(process.env.SL_CDP_PORT) || 9222;
const OUT_DIR = process.env.SL_OUT || path.join(os.tmpdir(), 'sl-android');

const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Android', 'Sdk');
const EXE = process.platform === 'win32' ? '.exe' : '';
const ADB = fs.existsSync(path.join(SDK, 'platform-tools', `adb${EXE}`)) ? path.join(SDK, 'platform-tools', `adb${EXE}`) : 'adb';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Runs adb; returns stdout (text, or a Buffer with { binary: true }). Throws on a failure unless { check: false }. */
function adb(args, { input, binary = false, check = true, timeoutMs = 180000 } = {}) {
  const run = spawnSync(ADB, args, {
    encoding: binary ? 'buffer' : 'utf8',
    input,
    maxBuffer: 512 * 1024 * 1024,
    timeout: timeoutMs,
    windowsHide: true
  });
  if (run.error) throw run.error;
  if (check && run.status !== 0) {
    throw new Error(`adb ${args.join(' ')} failed (${run.status}): ${String(run.stderr).trim() || String(run.stdout).trim()}`);
  }
  return binary ? run.stdout : String(run.stdout).replace(/\r/g, '');
}

const shell = (command, options) => adb(['shell', command], options);

function waitForBoot(timeoutMs = 120000) {
  adb(['wait-for-device'], { timeoutMs });
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (shell('getprop sys.boot_completed', { check: false }).trim() === '1') return;
    sleepSync(1000);
  }
  throw new Error('device did not finish booting');
}

/** Screen on and unlocked, so input and screenshots work. */
function wake() {
  shell('input keyevent KEYCODE_WAKEUP', { check: false });
  shell('wm dismiss-keyguard', { check: false });
}

/* ---- the app ---- */

const install = (apk) => adb(['install', '-r', '-t', apk]);
const uninstall = () => adb(['uninstall', PACKAGE], { check: false });
const clearData = () => shell(`pm clear ${PACKAGE}`);
const forceStop = () => shell(`am force-stop ${PACKAGE}`);
const start = () => shell(`am start -n ${ACTIVITY}`);
const home = () => shell('input keyevent KEYCODE_HOME');
const back = () => shell('input keyevent KEYCODE_BACK');
const isInstalled = () => /package:/.test(shell(`pm path ${PACKAGE}`, { check: false }));

function installedVersion() {
  const text = shell(`dumpsys package ${PACKAGE}`, { check: false });
  return { name: (text.match(/versionName=(\S+)/) || [])[1] || '', code: Number((text.match(/versionCode=(\d+)/) || [])[1]) || 0 };
}

function pid() {
  return Number(shell(`pidof ${PACKAGE}`, { check: false }).trim().split(/\s+/)[0]) || 0;
}

/** Processes of the WebView renderer(s) that serve the app: sandboxed services started by the app's WebView. */
function rendererPids() {
  const own = pid();
  if (!own) return [];
  const list = shell('ps -A -o PID,NAME', { check: false }).split('\n');
  const sandboxed = list.filter((line) => /sandboxed_process/.test(line)).map((line) => Number(line.trim().split(/\s+/)[0]));
  if (sandboxed.length <= 1) return sandboxed;
  // Several WebView hosts are alive (other apps): keep the renderers that belong to this app's process.
  const owned = shell(`dumpsys activity processes ${PACKAGE}`, { check: false });
  return sandboxed.filter((candidate) => owned.includes(`pid=${candidate}`) || owned.includes(String(candidate)));
}

/** `am start -W` against a freshly stopped app: the system's own cold start numbers. */
function coldStart({ settleMs = 600 } = {}) {
  forceStop();
  sleepSync(settleMs);
  const out = shell(`am start -W -n ${ACTIVITY}`);
  const number = (key) => Number((out.match(new RegExp(`${key}:\\s*(\\d+)`)) || [])[1]);
  return { totalMs: number('TotalTime'), waitMs: number('WaitTime'), state: (out.match(/LaunchState:\s*(\w+)/) || [])[1] || '' };
}

/** `am send-trim-memory` levels: RUNNING_MODERATE, RUNNING_LOW, RUNNING_CRITICAL, HIDDEN, BACKGROUND, MODERATE, COMPLETE. */
function trimMemory(level = 'RUNNING_CRITICAL') {
  return shell(`am send-trim-memory ${PACKAGE} ${level}`);
}

/** Epoch milliseconds when the app process was forked, from /proc (10 ms resolution), on the device's own clock. */
function processStartEpochMs(processId = pid()) {
  const out = shell(`cat /proc/${processId}/stat; cat /proc/uptime; date +%s%3N`).trim().split('\n');
  const stat = out[0];
  const afterName = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const startTicks = Number(afterName[19]); // field 22 of proc(5), counted after "pid (comm) "
  const uptimeSeconds = Number(out[1].split(' ')[0]);
  const nowEpochMs = Number(out[2]);
  return nowEpochMs - (uptimeSeconds - startTicks / 100) * 1000;
}

/* ---- memory ---- */

function parseMeminfo(text) {
  const kb = (label) => Number((text.match(new RegExp(`${label}:\\s+(\\d+)`)) || [])[1]);
  const summary = text.slice(text.indexOf('App Summary'));
  const sum = (label) => Number((summary.match(new RegExp(`${label}:\\s+(\\d+)`)) || [])[1]);
  return {
    pssKb: kb('TOTAL PSS'),
    rssKb: kb('TOTAL RSS'),
    swapPssKb: kb('TOTAL SWAP PSS'),
    javaKb: sum('Java Heap'),
    nativeKb: sum('Native Heap'),
    codeKb: sum('Code'),
    stackKb: sum('Stack'),
    graphicsKb: sum('Graphics'),
    privateOtherKb: sum('Private Other'),
    systemKb: sum('System'),
    views: kb('Views'),
    activities: kb('Activities'),
    webViews: kb('WebViews')
  };
}

const meminfo = (processId) => parseMeminfo(shell(`dumpsys meminfo ${processId}`));

/** Memory of the app process and of the WebView renderer, plus what the whole device has left (MemAvailable). */
function memory() {
  const processId = pid();
  const renderers = rendererPids().map(meminfo);
  const app = processId ? meminfo(processId) : null;
  return {
    app,
    renderer: renderers[0] || null,
    rendererCount: renderers.length,
    totalPssKb: (app?.pssKb || 0) + renderers.reduce((sum, info) => sum + (info.pssKb || 0), 0),
    systemAvailableKb: Number((shell('cat /proc/meminfo').match(/MemAvailable:\s+(\d+)/) || [])[1])
  };
}

/* ---- screen ---- */

function screencap(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, adb(['exec-out', 'screencap', '-p'], { binary: true }));
  return file;
}

const tap = (x, y) => shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
const swipe = (x1, y1, x2, y2, ms = 300) => shell(`input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${ms}`);
const key = (code) => shell(`input keyevent ${code}`);
const typeText = (text) => shell(`input text ${text.replace(/ /g, '%s')}`);

/** Bounds of the first element matching `selector` in device pixels (the page is edge to edge, so CSS px x density).
 *  The element is scrolled into view first, so the rectangle is somewhere a finger can reach. */
async function deviceRect(page, selector) {
  const rect = await page.eval(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const box = element.getBoundingClientRect();
    const dpr = window.devicePixelRatio;
    return { x: box.x * dpr, y: box.y * dpr, width: box.width * dpr, height: box.height * dpr };
  })()`);
  return rect && { ...rect, cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 };
}

/** A real touch (adb input) on the centre of an element: the only kind of tap that counts as a user gesture for autoplay. */
async function tapElement(page, selector) {
  const rect = await deviceRect(page, selector);
  if (!rect) throw new Error(`nothing matches ${selector}`);
  tap(rect.cx, rect.cy);
  return rect;
}

/* ---- display, fonts, theme, rotation, animations ---- */

function displaySize() {
  const text = shell('wm size');
  const physical = (text.match(/Physical size:\s*(\d+)x(\d+)/) || []).slice(1).map(Number);
  const override = (text.match(/Override size:\s*(\d+)x(\d+)/) || []).slice(1).map(Number);
  return { physical, override: override.length ? override : null, current: override.length ? override : physical };
}

function displayDensity() {
  const text = shell('wm density');
  const physical = Number((text.match(/Physical density:\s*(\d+)/) || [])[1]);
  const override = Number((text.match(/Override density:\s*(\d+)/) || [])[1]) || null;
  return { physical, override, current: override || physical };
}

const setSize = (size) => shell(`wm size ${size}`); // "1080x2400" or "reset"
const setDensity = (dpi) => shell(`wm density ${dpi}`); // 420 or "reset"
const setFontScale = (scale) => shell(`settings put system font_scale ${scale}`);
const setNight = (mode) => shell(`cmd uimode night ${mode}`); // yes | no | auto
const getSetting = (namespace, name) => shell(`settings get ${namespace} ${name}`).trim();

function putSetting(namespace, name, value) {
  if (value === 'null' || value === null || value === undefined) shell(`settings delete ${namespace} ${name}`, { check: false });
  else shell(`settings put ${namespace} ${name} ${value}`);
}

/** Locks the screen to a rotation (0 portrait, 1 landscape, 2 upside down, 3 reverse landscape), or frees it ("auto"). */
function rotate(rotation) {
  if (rotation === 'auto') return putSetting('system', 'accelerometer_rotation', 1);
  putSetting('system', 'accelerometer_rotation', 0);
  putSetting('system', 'user_rotation', rotation);
}

function setAnimations(scale) {
  for (const name of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) putSetting('global', name, scale);
}

function currentRotation() {
  const text = shell('dumpsys window displays', { check: false });
  return Number((text.match(/mCurrentRotation=ROTATION_(\d+)/) || text.match(/rotation=(\d)/) || [])[1]) || 0;
}

const OVERLAY_NAVIGATION = {
  gesture: 'com.android.internal.systemui.navbar.gestural',
  threeButton: 'com.android.internal.systemui.navbar.threebutton',
  twoButton: 'com.android.internal.systemui.navbar.twobutton'
};

/** Switches the navigation mode: "gesture" or "threeButton". */
function setNavigation(mode) {
  shell(`cmd overlay enable-exclusive --category ${OVERLAY_NAVIGATION[mode]}`);
}

function navigationMode() {
  const list = shell('cmd overlay list', { check: false });
  for (const [mode, name] of Object.entries(OVERLAY_NAVIGATION)) if (new RegExp(`\\[x\\]\\s+${name.replace(/\./g, '\\.')}`).test(list)) return mode;
  return 'gesture';
}

/** Display cutout emulation: "corner" | "double" | "narrow" | "wide" | "tall" | null (none). */
function setCutout(kind) {
  for (const name of ['corner', 'double', 'narrow', 'wide', 'tall']) {
    shell(`cmd overlay disable com.android.internal.display.cutout.emulation.${name}`, { check: false });
  }
  if (kind) shell(`cmd overlay enable com.android.internal.display.cutout.emulation.${kind}`);
}

const SETTINGS_TO_KEEP = [
  ['system', 'font_scale'],
  ['system', 'accelerometer_rotation'],
  ['system', 'user_rotation'],
  ['global', 'always_finish_activities'],
  ['global', 'window_animation_scale'],
  ['global', 'transition_animation_scale'],
  ['global', 'animator_duration_scale']
];

/** Everything the checks may change, so restoreState() can put the device back exactly as it was. */
function saveState() {
  const size = displaySize();
  const density = displayDensity();
  return {
    sizeOverride: size.override,
    densityOverride: density.override,
    night: (shell('cmd uimode night').match(/Night mode:\s*(\w+)/) || [])[1] || 'auto',
    navigation: navigationMode(),
    settings: SETTINGS_TO_KEEP.map(([namespace, name]) => [namespace, name, getSetting(namespace, name)])
  };
}

function restoreState(state) {
  if (!state) return;
  setCutout(null);
  setSize(state.sizeOverride ? state.sizeOverride.join('x') : 'reset');
  setDensity(state.densityOverride || 'reset');
  for (const [namespace, name, value] of state.settings) putSetting(namespace, name, value);
  setNight(state.night === 'no' || state.night === 'yes' ? state.night : 'auto');
  setNavigation(state.navigation);
}

/* ---- logcat ---- */

const logcatClear = () => shell('logcat -c', { check: false });
const logcat = (args = '') => shell(`logcat -d -v threadtime ${args}`, { check: false });

/** Crashes and ANRs of the app process since the last logcatClear(): Java exceptions that killed it, native crashes
 *  (tombstones, fatal signals) and ANR reports. A crash of the WebView renderer is a separate process and not a crash of
 *  the app (the app is meant to survive it): see rendererCrashes(). */
function problems() {
  const found = [];
  const crash = shell('logcat -d -b crash -v threadtime', { check: false }).split('\n');
  crash.forEach((line, index) => {
    if (/FATAL EXCEPTION/.test(line) && crash.slice(index + 1, index + 3).some((next) => next.includes(`Process: ${PACKAGE}`))) {
      found.push(`${line.trim()} | ${crash.slice(index + 2, index + 4).join(' ').replace(/\s+/g, ' ').slice(0, 200)}`);
    } else if (line.includes(`>>> ${PACKAGE} <<<`) || new RegExp(`Fatal signal .*\\(${PACKAGE.replace(/\./g, '\\.')}\\)`).test(line)) {
      found.push(line.trim());
    }
  });
  for (const line of logcat('-b system,main -s ActivityManager:E').split('\n')) if (line.includes(`ANR in ${PACKAGE}`)) found.push(line.trim());
  return found;
}

/** How many times the WebView renderer process crashed since the last logcatClear(). */
function rendererCrashes() {
  const crash = shell('logcat -d -b crash -v threadtime', { check: false });
  return new Set(crash.split('\n').filter((line) => /DEBUG\s*:.*>>> .*sandboxed_process/.test(line)).map((line) => (line.match(/pid: (\d+)/) || [])[1])).size;
}

/* ---- WebView over the DevTools protocol ---- */

/** Forwards the app's WebView DevTools socket to a local port and returns that port. */
function forwardDevtools(processId = pid()) {
  if (!processId) throw new Error('the app is not running');
  adb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${processId}`]);
  return CDP_PORT;
}

/** Waits for the app's WebView page and connects to it (retries while the app is still starting). */
async function page({ timeoutMs = 30000 } = {}) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    try {
      const processId = pid();
      if (processId) {
        forwardDevtools(processId);
        return await cdp.connect(CDP_PORT);
      }
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`cannot reach the WebView: ${last ? last.message : 'app not running'}`);
}

function unforward() {
  adb(['forward', '--remove', `tcp:${CDP_PORT}`], { check: false });
}

/** First paint, first contentful paint, largest contentful paint and long tasks of the page, from the performance timeline. */
const WEB_TIMINGS = `(async () => {
  const buffered = (type) => new Promise((resolve) => {
    try {
      const seen = [];
      const observer = new PerformanceObserver((list) => seen.push(...list.getEntries()));
      observer.observe({ type, buffered: true });
      setTimeout(() => { observer.disconnect(); resolve(seen); }, 60);
    } catch { resolve([]); }
  });
  const nav = performance.getEntriesByType('navigation')[0] || {};
  const paint = {};
  for (const entry of performance.getEntriesByType('paint')) paint[entry.name] = entry.startTime;
  const lcp = (await buffered('largest-contentful-paint')).pop();
  const tasks = (await buffered('longtask')).map((task) => ({ start: task.startTime, duration: task.duration }));
  const shifts = (await buffered('layout-shift')).filter((shift) => !shift.hadRecentInput)
    .map((shift) => ({
      t: shift.startTime,
      value: shift.value,
      sources: (shift.sources || []).slice(0, 3).map((source) => ({
        node: source.node ? (source.node.id || String(source.node.className).slice(0, 24) || source.node.nodeName) : '?',
        from: [source.previousRect.x, source.previousRect.y, source.previousRect.width, source.previousRect.height].map(Math.round),
        to: [source.currentRect.x, source.currentRect.y, source.currentRect.width, source.currentRect.height].map(Math.round)
      }))
    }));
  const scripts = performance.getEntriesByType('resource')
    .filter((entry) => /\\.(js|css)(\\?|$)/.test(entry.name))
    .map((entry) => ({ name: entry.name.split('/').slice(-2).join('/'), start: entry.startTime, end: entry.responseEnd, size: entry.decodedBodySize }));
  return {
    origin: performance.timeOrigin,
    now: performance.now(),
    dcl: nav.domContentLoadedEventEnd,
    load: nav.loadEventEnd,
    paint,
    lcp: lcp ? { t: lcp.startTime, size: lcp.size, el: (lcp.element ? lcp.element.tagName + '.' + lcp.element.className : ''), url: lcp.url } : null,
    tasks,
    shifts,
    scripts
  };
})()`;

async function webTimings(session) {
  return session.eval(WEB_TIMINGS);
}

module.exports = {
  PACKAGE,
  ACTIVITY,
  OUT_DIR,
  SDK,
  ADB,
  sleep,
  sleepSync,
  median,
  adb,
  shell,
  waitForBoot,
  wake,
  install,
  uninstall,
  clearData,
  forceStop,
  start,
  home,
  back,
  isInstalled,
  installedVersion,
  pid,
  rendererPids,
  coldStart,
  trimMemory,
  processStartEpochMs,
  parseMeminfo,
  meminfo,
  memory,
  screencap,
  tap,
  swipe,
  key,
  typeText,
  deviceRect,
  tapElement,
  displaySize,
  displayDensity,
  setSize,
  setDensity,
  setFontScale,
  setNight,
  getSetting,
  putSetting,
  rotate,
  currentRotation,
  setAnimations,
  setNavigation,
  navigationMode,
  setCutout,
  saveState,
  restoreState,
  logcatClear,
  logcat,
  problems,
  rendererCrashes,
  forwardDevtools,
  page,
  unforward,
  webTimings
};
