'use strict';
/* Evaluates the app's classic scripts (no modules, they hang their API off `window`) in a vm context with just
 * enough browser stubs, so Node tests can exercise them without a browser.
 *
 *   const { loadScripts } = require('../helpers/load-script');
 *   const win = loadScripts(['js/platform.js', 'js/events.js'], { navigator: { userAgent: '...' } });
 *   win.Events.emit('x');
 *
 * Files resolve against the checkout under test (SL_ROOT, default: this checkout). */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.SL_ROOT ? path.resolve(process.env.SL_ROOT) : path.resolve(__dirname, '..', '..');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  };
}

/** A fresh window-like global. `overrides` replace or extend the stubs (navigator, location, document, Capacitor...). */
function createWindow(overrides = {}) {
  const logs = { error: [], warn: [], log: [] };
  const win = {
    navigator: { userAgent: 'node-test' },
    location: { search: '', protocol: 'http:', href: 'http://localhost/', pathname: '/' },
    document: { getElementById: () => null, createElement: () => ({}), addEventListener() {}, removeEventListener() {} },
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    console: { error: (...a) => logs.error.push(a), warn: (...a) => logs.warn.push(a), log: (...a) => logs.log.push(a) },
    URLSearchParams,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    __logs: logs
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  for (const [k, v] of Object.entries(overrides)) {
    // Merge plain objects (navigator, location, ...) so a test only states what differs.
    win[k] = v && typeof v === 'object' && !Array.isArray(v) && win[k] && typeof win[k] === 'object' && !(v instanceof Promise) ? { ...win[k], ...v } : v;
  }
  return win;
}

function loadScripts(files, overrides = {}) {
  const win = overrides.__context ? overrides.__context : createWindow(overrides);
  if (!vm.isContext(win)) vm.createContext(win);
  for (const file of [].concat(files)) {
    const full = path.isAbsolute(file) ? file : path.join(ROOT, file);
    vm.runInContext(fs.readFileSync(full, 'utf8'), win, { filename: full });
  }
  return win;
}

const loadScript = (file, overrides) => loadScripts([file], overrides);

module.exports = { loadScript, loadScripts, createWindow, memoryStorage, ROOT };
