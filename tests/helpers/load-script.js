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

/** Gives `target` a working addEventListener / removeEventListener / dispatchEvent (once-listeners included). */
function makeEventTarget(target, logs) {
  const listeners = new Map();
  const remove = (type, fn) => {
    const list = listeners.get(type);
    if (list) listeners.set(type, list.filter((l) => l.fn !== fn));
  };
  target.addEventListener = (type, fn, options) => {
    if (!fn) return;
    const list = listeners.get(type) || [];
    if (!list.some((l) => l.fn === fn)) list.push({ fn, once: Boolean(options && typeof options === 'object' && options.once) });
    listeners.set(type, list);
  };
  target.removeEventListener = (type, fn) => remove(type, fn);
  target.dispatchEvent = (event) => {
    for (const l of [...(listeners.get(event && event.type) || [])]) {
      if (l.once) remove(event.type, l.fn);
      try {
        if (typeof l.fn === 'function') l.fn.call(target, event);
        else l.fn.handleEvent(event);
      } catch (err) {
        logs.error.push([err]);
      }
    }
    return true;
  };
  return target;
}

/** An element-ish object for scripts that poke at <html>/<body>: classes, attributes, style, dataset, listeners. */
function stubElement(logs, tag = 'div') {
  const classes = new Set();
  const attrs = {};
  const el = makeEventTarget({
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    textContent: '',
    innerHTML: '',
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : Boolean(force); if (on) classes.add(c); else classes.delete(c); return on; },
      contains: (c) => classes.has(c)
    },
    setAttribute: (n, v) => { attrs[n] = String(v); },
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    hasAttribute: (n) => n in attrs,
    removeAttribute: (n) => { delete attrs[n]; },
    appendChild(child) { el.children.push(child); return child; },
    append(...nodes) { el.children.push(...nodes); },
    prepend(...nodes) { el.children.unshift(...nodes); },
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 })
  }, logs);
  return el;
}

/** A document with no <body> yet and readyState "loading": scripts that wait for DOMContentLoaded register a listener
 *  (dispatch the event on win.document to run them) instead of touching a DOM that is not there. */
function createDocument(logs) {
  return makeEventTarget({
    readyState: 'loading',
    hidden: false,
    visibilityState: 'visible',
    title: '',
    body: null,
    head: stubElement(logs, 'head'),
    documentElement: stubElement(logs, 'html'),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementsByClassName: () => [],
    getElementsByTagName: () => [],
    createElement: (tag) => stubElement(logs, tag),
    createTextNode: (text) => ({ textContent: String(text) }),
    createEvent: () => ({ initEvent() {} }),
    activeElement: null,
    fullscreenElement: null,
    exitFullscreen: () => Promise.resolve()
  }, logs);
}

const inertObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };

/**
 * A fresh window-like global. `overrides` replace or extend the stubs (navigator, location, document, Capacitor...);
 * plain objects are merged one level deep. The defaults are inert and tolerant on purpose, so scripts that probe
 * the environment at load time (matchMedia, addEventListener, observers, history...) do not need a browser.
 */
function createWindow(overrides = {}) {
  const logs = { error: [], warn: [], log: [] };
  const win = {
    navigator: { userAgent: 'node-test', onLine: true, language: 'en-US', languages: ['en-US'], hardwareConcurrency: 8, platform: '' },
    location: { search: '', hash: '', protocol: 'http:', host: 'localhost', hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/', pathname: '/', reload() {}, assign() {}, replace() {} },
    history: { state: null, length: 1, pushState() {}, replaceState() {}, back() {}, forward() {}, go() {} },
    document: createDocument(logs),
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    console: { error: (...a) => logs.error.push(a), warn: (...a) => logs.warn.push(a), log: (...a) => logs.log.push(a), info() {}, debug() {} },
    matchMedia: (media) => makeEventTarget({ media, matches: false, addListener() {}, removeListener() {} }, logs),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (cb) => { const timer = setTimeout(() => cb(performance.now()), 0); timer.unref?.(); return timer; },
    cancelAnimationFrame: (timer) => clearTimeout(timer),
    requestIdleCallback: (cb) => { const timer = setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0); timer.unref?.(); return timer; },
    performance,
    innerWidth: 1024,
    innerHeight: 768,
    devicePixelRatio: 1,
    screen: { width: 1024, height: 768 },
    CSS: { supports: () => false, escape: (s) => String(s) },
    MutationObserver: inertObserver,
    ResizeObserver: inertObserver,
    IntersectionObserver: inertObserver,
    Event,
    CustomEvent,
    EventTarget,
    URLSearchParams,
    URL,
    AbortController,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    structuredClone,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    alert() {},
    confirm: () => false,
    open() {},
    scrollTo() {},
    __logs: logs
  };
  makeEventTarget(win, logs);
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
