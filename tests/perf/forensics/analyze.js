'use strict';
/* Analysis of the recordings made by collect.js: a Chrome trace (gzip JSON, streamed line by line) becomes a per-phase
 * breakdown of the renderer's main thread (scripting, compile, style, layout, paint, images, GC, ...), per-script
 * compile/evaluate time, style/layout counts and invalidation causes; a V8 CPU profile becomes self/inclusive time per
 * function and per script. Everything is milliseconds of main-thread time at whatever CPU throttle the run used. */

const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');

const SCRIPT_EVENTS = new Set(['EvaluateScript', 'v8.run', 'v8.callFunction', 'FunctionCall', 'RunMicrotasks', 'TimerFire', 'FireAnimationFrame', 'FireIdleCallback', 'EventDispatch', 'XHRReadyStateChange', 'XHRLoad', 'MessageEvent', 'FetchResponse', 'ResourceFinish', 'FireIdleCallback']);
const COMPILE_RE = /^(v8\.compile|v8\.compileModule|V8\.Compile|v8\.produceCache|v8\.deserialize|V8\.ParseFunction|v8\.finalizeStreaming|V8\.ScriptCompiler)/;
const GC_RE = /(^|\.)(MinorGC|MajorGC|GCEvent|V8\.GC|BlinkGC|ThreadState::|GC)/;
const PAINT_EVENTS = new Set(['PrePaint', 'Paint', 'Layerize', 'Commit', 'UpdateLayer', 'UpdateLayerTree', 'CompositeLayers', 'Rasterize', 'RasterTask', 'ImageDecodeTask', 'UpdateLayoutTreeForPrint']);
const IMAGE_EVENTS = new Set(['PaintImage', 'Decode Image', 'Decode LazyPixelRef', 'Draw LazyPixelRef', 'Resize Image', 'ImageDecodeTask', 'ImageUriDecode']);
const WRAPPERS = new Set(['RunTask', 'ThreadControllerImpl::RunTask', 'BlinkScheduler_PerformMicrotaskCheckpoint', 'ThreadControllerImpl::DoWork', 'SequenceManager', 'RunMicrotasks_wrapper']);

function bucketOf(name) {
  if (name === 'UpdateLayoutTree' || name === 'RecalculateStyles') return 'style';
  if (name === 'Layout') return 'layout';
  if (COMPILE_RE.test(name)) return 'compile';
  if (name === 'ParseHTML' || name === 'ParseAuthorStyleSheet') return 'parse';
  if (GC_RE.test(name)) return 'gc';
  if (IMAGE_EVENTS.has(name)) return 'image';
  if (PAINT_EVENTS.has(name) || name === 'BeginMainThreadFrame' || name === 'ActivateLayerTree') return 'paint';
  if (SCRIPT_EVENTS.has(name)) return 'script';
  if (WRAPPERS.has(name)) return 'task overhead';
  if (/^Receive mojo|^SimpleWatcher|^Mojo|^ThreadControllerImpl/.test(name)) return 'ipc';
  return 'other';
}
const BUCKETS = ['script', 'compile', 'parse', 'style', 'layout', 'paint', 'image', 'gc', 'ipc', 'task overhead', 'other'];

const argsOf = (e) => {
  const a = e.args || {};
  const d = a.data || {};
  switch (e.name) {
    case 'EvaluateScript': return { url: d.url };
    case 'v8.compile': case 'v8.compileModule': case 'v8.parseOnBackground': return { url: a.fileName || d.url || '', bytes: d.bytes };
    case 'UpdateLayoutTree': return { elements: a.elementCount };
    case 'Layout': return { dirty: a.beginData && a.beginData.dirtyObjects, total: a.beginData && a.beginData.totalObjects, partial: a.beginData && a.beginData.partialLayout };
    case 'PaintImage': return { url: d.url || '', w: d.srcWidth, h: d.srcHeight };
    case 'StyleRecalcInvalidationTracking': case 'StyleInvalidatorInvalidationTracking': case 'LayoutInvalidationTracking': case 'ScheduleStyleRecalculation': case 'LayoutInvalidationTracking_':
      return { reason: d.reason || d.type || '', extra: d.extraData || '', selector: d.selectorPart || '', node: d.nodeName || '', stack: d.stackTrace };
    case 'FunctionCall': return { fn: d.functionName, url: d.url, line: d.lineNumber };
    case 'TimerFire': case 'FireAnimationFrame': case 'EventDispatch': return { type: d.type };
    case 'Layout_': return {};
    default: return null;
  }
};

/** Streams a gzip trace: returns { events (compact, all kept threads), threads, navStarts, fcps, marks }. */
async function loadTrace(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  const threads = new Map();
  const events = [];
  const navStarts = [];
  const fcps = [];
  const marks = [];
  const stacks = new Map();
  for await (let line of rl) {
    line = line.trim();
    if (!line) continue;
    if (line.includes('"traceEvents":[')) line = line.slice(line.indexOf('[') + 1).trim();
    if (!line.startsWith('{')) continue;
    if (line.endsWith(',')) line = line.slice(0, -1);
    if (line.endsWith(']}')) line = line.slice(0, -2);
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.ph === 'M') {
      if (e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args.name);
      continue;
    }
    const data = (e.args && e.args.data) || {};
    // SVG images and iframes also report a navigationStart, with an empty documentLoaderURL: only the app's document has a URL.
    if (e.name === 'navigationStart' && e.ph !== 'e') navStarts.push({ ts: e.ts, pid: e.pid, tid: e.tid, frame: e.args && e.args.frame, url: data.documentLoaderURL || '', navigationId: data.navigationId });
    else if (e.name === 'firstContentfulPaint') fcps.push({ ts: e.ts, pid: e.pid, navigationId: data.navigationId });
    else if (e.name === 'fx:start' || e.name === 'fx:end') marks.push({ name: e.name, ts: e.ts, pid: e.pid });
    const key = `${e.pid}:${e.tid}`;
    if (e.ph === 'B') { (stacks.get(key) || stacks.set(key, []).get(key)).push(e); continue; }
    if (e.ph === 'E') {
      const st = stacks.get(key);
      const b = st && st.pop();
      if (b) events.push({ name: b.name, cat: b.cat, ts: b.ts, dur: e.ts - b.ts, pid: b.pid, tid: b.tid, a: argsOf(b) });
      continue;
    }
    if (e.ph !== 'X' && e.ph !== 'I' && e.ph !== 'R' && e.ph !== 'i') continue;
    const a = argsOf(e);
    events.push({ name: e.name, cat: e.cat, ts: e.ts, dur: e.dur || 0, ph: e.ph, pid: e.pid, tid: e.tid, a });
  }
  return { events, threads, navStarts, fcps, marks };
}

/** The page's renderer main thread: the CrRendererMain with the most task time. */
function pickMainThread(trace) {
  const best = { key: null, dur: -1 };
  const totals = new Map();
  for (const e of trace.events) if (e.name === 'RunTask') { const k = `${e.pid}:${e.tid}`; totals.set(k, (totals.get(k) || 0) + e.dur); }
  for (const [k, name] of trace.threads) if (name === 'CrRendererMain' && (totals.get(k) || 0) > best.dur) { best.key = k; best.dur = totals.get(k) || 0; }
  return best.key;
}

/** Builds the call tree of the complete events on one thread and fills in exclusive (self) time. */
function withSelfTime(list) {
  const sorted = list.filter((e) => e.ph !== 'I' && e.ph !== 'R' && e.ph !== 'i').sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const stack = [];
  for (const e of sorted) {
    e.self = e.dur;
    e.parent = null;
    while (stack.length && stack[stack.length - 1].ts + stack[stack.length - 1].dur <= e.ts + 0.5) stack.pop();
    const top = stack[stack.length - 1];
    if (top && e.ts + e.dur <= top.ts + top.dur + 0.5) { e.parent = top; top.self -= e.dur; e.depth = top.depth + 1; } else e.depth = 0;
    stack.push(e);
  }
  return sorted;
}
const ancestors = (e) => { const out = []; for (let p = e.parent; p; p = p.parent) out.push(p); return out; };

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

/** Summarises one window of the main thread. */
function summariseWindow(mainEvents, t0, t1) {
  const inWin = mainEvents.filter((e) => e.ts >= t0 && e.ts < t1);
  const buckets = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
  let busy = 0;
  let tasks = 0;
  let longest = 0;
  let over50 = 0;
  for (const e of inWin) {
    buckets[bucketOf(e.name)] += Math.max(0, e.self) / 1000;
    if (!e.parent) busy += e.dur / 1000;
    if (e.name === 'RunTask') { tasks++; longest = Math.max(longest, e.dur / 1000); if (e.dur > 50000) over50++; }
  }
  const style = inWin.filter((e) => e.name === 'UpdateLayoutTree');
  const layout = inWin.filter((e) => e.name === 'Layout');
  const forced = (list) => list.filter((e) => ancestors(e).some((p) => SCRIPT_EVENTS.has(p.name)));
  const fs_ = forced(style);
  const fl = forced(layout);
  const sum = (list, f) => list.reduce((n, e) => n + f(e), 0);
  const scripts = new Map();
  const touch = (url) => scripts.get(url) || scripts.set(url, { evalMs: 0, compileMs: 0, runMs: 0, bgParseMs: 0 }).get(url);
  for (const e of inWin) {
    if (e.name === 'EvaluateScript' && e.a && e.a.url) touch(e.a.url).evalMs += e.dur / 1000;
    if ((e.name === 'v8.compile' || e.name === 'v8.compileModule') && e.a && e.a.url) touch(e.a.url).compileMs += e.dur / 1000;
  }
  for (const e of inWin) {
    if (e.name === 'v8.run') {
      const p = ancestors(e).find((x) => x.name === 'EvaluateScript');
      if (p && p.a && p.a.url) touch(p.a.url).runMs += e.dur / 1000;
    }
  }
  const selfBy = new Map();
  for (const e of inWin) {
    if (e.name === 'RunTask' || !(e.self > 0)) continue;
    const v = selfBy.get(e.name) || { count: 0, ms: 0 };
    v.count++;
    v.ms += e.self / 1000;
    selfBy.set(e.name, v);
  }
  const imageEvents = inWin.filter((e) => e.name === 'PaintImage');
  return {
    windowMs: round((t1 - t0) / 1000),
    busyMs: round(busy),
    tasks,
    longestTaskMs: round(longest),
    tasksOver50: over50,
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, round(v)])),
    top: [...selfBy.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 30).map(([name, v]) => [name, v.count, round(v.ms)]),
    style: { count: style.length, ms: round(sum(style, (e) => e.dur) / 1000), elements: sum(style, (e) => (e.a && e.a.elements) || 0), forced: fs_.length, forcedMs: round(sum(fs_, (e) => e.dur) / 1000) },
    layout: { count: layout.length, ms: round(sum(layout, (e) => e.dur) / 1000), dirty: sum(layout, (e) => (e.a && e.a.dirty) || 0), total: sum(layout, (e) => (e.a && e.a.total) || 0), forced: fl.length, forcedMs: round(sum(fl, (e) => e.dur) / 1000), worst: round(Math.max(0, ...layout.map((e) => e.dur)) / 1000) },
    paint: { count: inWin.filter((e) => e.name === 'Paint').length, ms: round(sum(inWin.filter((e) => e.name === 'Paint'), (e) => e.dur) / 1000) },
    paintImage: { count: imageEvents.length, ms: round(sum(imageEvents, (e) => e.dur) / 1000) },
    scripts: Object.fromEntries([...scripts.entries()].map(([u, v]) => [u, { evalMs: round(v.evalMs), compileMs: round(v.compileMs), runMs: round(v.runMs) }]))
  };
}

/** Why styles and layouts were invalidated (needs the invalidation categories): counts per reason / selector. */
function invalidationCauses(trace, t0, t1) {
  const by = new Map();
  const bump = (kind, key, stackFrame) => {
    const k = `${kind} | ${key}`;
    const v = by.get(k) || { count: 0, where: new Map() };
    v.count++;
    if (stackFrame) v.where.set(stackFrame, (v.where.get(stackFrame) || 0) + 1);
    by.set(k, v);
  };
  for (const e of trace.events) {
    if (e.ts < t0 || e.ts >= t1 || !e.a) continue;
    if (e.name === 'StyleRecalcInvalidationTracking' || e.name === 'StyleInvalidatorInvalidationTracking' || e.name === 'LayoutInvalidationTracking' || e.name === 'ScheduleStyleRecalculation') {
      const st = Array.isArray(e.a.stack) && e.a.stack[0] ? `${e.a.stack[0].functionName || '(anonymous)'} ${String(e.a.stack[0].url || '').split('/').pop()}:${e.a.stack[0].lineNumber}` : '';
      bump(e.name.replace('InvalidationTracking', ''), [e.a.reason, e.a.selector, e.a.extra, e.a.node].filter(Boolean).join(' / ').slice(0, 160) || '(unknown)', st);
    }
  }
  return [...by.entries()].map(([k, v]) => ({ cause: k, count: v.count, from: [...v.where.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w, n]) => `${w} x${n}`) })).sort((a, b) => b.count - a.count).slice(0, 25);
}

/** Layout events with a JS stack (forced layouts): which function asked for the layout. */
function forcedLayoutSources(mainEvents, t0, t1) {
  const by = new Map();
  for (const e of mainEvents) {
    if (e.ts < t0 || e.ts >= t1 || (e.name !== 'Layout' && e.name !== 'UpdateLayoutTree')) continue;
    if (!ancestors(e).some((p) => SCRIPT_EVENTS.has(p.name))) continue;
    const root = ancestors(e).find((p) => p.name === 'FunctionCall' || p.name === 'EvaluateScript' || p.name === 'TimerFire' || p.name === 'EventDispatch' || p.name === 'FireAnimationFrame');
    const who = root ? `${root.name}${root.a && (root.a.fn || root.a.url || root.a.type) ? `:${root.a.fn || String(root.a.url || '').split('/').pop() || root.a.type}` : ''}` : 'script';
    const v = by.get(who) || { count: 0, ms: 0 };
    v.count++;
    v.ms += e.dur / 1000;
    by.set(who, v);
  }
  return [...by.entries()].map(([k, v]) => ({ source: k, count: v.count, ms: round(v.ms) })).sort((a, b) => b.ms - a.ms).slice(0, 10);
}

/** Largest single layouts / style recalcs with their size, to see what is expensive per event. */
function worstEvents(mainEvents, name, t0, t1, n = 5) {
  return mainEvents.filter((e) => e.name === name && e.ts >= t0 && e.ts < t1).sort((a, b) => b.dur - a.dur).slice(0, n).map((e) => ({ ms: round(e.dur / 1000), ...(e.a || {}) }));
}

/**
 * Summarises a trace file. opts.readyMs: offset (ms since navigation start) of the moment the catalog was ready, to split a boot
 * into "up to ready" and "after ready". Returns the whole-trace summary (plus the split when readyMs is given).
 */
async function analyzeTrace(file, opts = {}) {
  const trace = await loadTrace(file);
  const key = pickMainThread(trace);
  if (!key) throw new Error(`no renderer main thread in ${file}`);
  const [pid, tid] = key.split(':').map(Number);
  const mainRaw = trace.events.filter((e) => e.pid === pid && e.tid === tid);
  const main = withSelfTime(mainRaw);
  const first = main.length ? main[0].ts : 0;
  const last = main.reduce((m, e) => Math.max(m, e.ts + e.dur), first);
  const mark = (name) => { const m = trace.marks.filter((x) => x.pid === pid && x.name === name).pop(); return m ? m.ts : null; };
  // The app's own navigation: the one the last first-contentful-paint belongs to (else the first with a URL).
  const navs = trace.navStarts.filter((n) => n.pid === pid && n.url).sort((a, b) => a.ts - b.ts);
  const fcp = trace.fcps.filter((f) => f.pid === pid).pop();
  const navEvent = (fcp && navs.find((n) => n.navigationId === fcp.navigationId)) || navs[0] || null;
  const boot = opts.readyMs != null && navEvent;
  const t0 = boot ? navEvent.ts : (mark('fx:start') ?? first);
  const t1 = (mark('fx:end') ?? last) + 1;
  const out = { thread: key, events: trace.events.length, mainEvents: main.length, whole: summariseWindow(main, t0, t1) };
  if (boot) {
    const readyTs = t0 + opts.readyMs * 1000;
    out.toReady = summariseWindow(main, t0, readyTs);
    out.afterReady = summariseWindow(main, readyTs, t1);
    out.causesToReady = invalidationCauses(trace, t0, readyTs);
    out.forcedToReady = forcedLayoutSources(main, t0, readyTs);
    out.worstLayoutToReady = worstEvents(main, 'Layout', t0, readyTs);
    out.worstStyleToReady = worstEvents(main, 'UpdateLayoutTree', t0, readyTs);
  }
  out.causes = invalidationCauses(trace, t0, t1);
  out.forced = forcedLayoutSources(main, t0, t1);
  out.worstLayout = worstEvents(main, 'Layout', t0, t1);
  out.worstStyle = worstEvents(main, 'UpdateLayoutTree', t0, t1);
  // Work on other threads of the renderer (script streaming parse, image decode, raster): not slowed by the CPU throttle.
  const off = new Map();
  for (const e of trace.events) {
    if (e.pid !== pid || e.tid === tid || !e.dur || e.ts < t0 || e.ts >= t1) continue;
    if (!/^(v8\.parseOnBackground|v8\.compile|ImageDecodeTask|Decode Image|RasterTask|Rasterize|GPUTask|DecodeLazyPixelRef)/.test(e.name)) continue;
    const v = off.get(e.name) || { count: 0, ms: 0 };
    v.count++;
    v.ms += e.dur / 1000;
    off.set(e.name, v);
  }
  out.offMainThread = Object.fromEntries([...off.entries()].map(([k, v]) => [k, { count: v.count, ms: round(v.ms) }]));
  return out;
}

/** CPU profile: self and inclusive time per function, self time per script. */
function analyzeProfile(profile, rootUrl = '') {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const self = new Map();
  const dt = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i], (self.get(profile.samples[i]) || 0) + (dt[i] || 0) / 1000);
  const fnKey = (cf) => {
    const url = cf.url ? cf.url.replace(rootUrl, '') : '';
    return cf.url ? `${cf.functionName || '(anonymous)'} ${url.split('/').slice(-2).join('/')}:${cf.lineNumber + 1}` : (cf.functionName || '(native)');
  };
  const selfFn = new Map();
  const totalFn = new Map();
  const selfScript = new Map();
  let idle = 0;
  let program = 0;
  let gc = 0;
  let total = 0;
  for (const [id, ms] of self) {
    const cf = nodes.get(id).callFrame;
    const k = fnKey(cf);
    selfFn.set(k, (selfFn.get(k) || 0) + ms);
    const script = cf.url ? cf.url.replace(rootUrl, '') || '/' : (cf.functionName || '(native)');
    selfScript.set(script, (selfScript.get(script) || 0) + ms);
    if (cf.functionName === '(idle)') idle += ms;
    else if (cf.functionName === '(program)') { program += ms; total += ms; } else if (cf.functionName === '(garbage collector)') { gc += ms; total += ms; } else if (cf.functionName !== '(root)') total += ms;
    // inclusive: once per distinct function in the stack
    const seen = new Set();
    for (let cur = id; cur != null; cur = parent.get(cur)) {
      const kk = fnKey(nodes.get(cur).callFrame);
      if (seen.has(kk)) continue;
      seen.add(kk);
      totalFn.set(kk, (totalFn.get(kk) || 0) + ms);
    }
  }
  const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, ms]) => [name, round(ms)]);
  // Native functions (DOM APIs) with the JS function that called them: forced layouts show up as getBoundingClientRect & co.
  const nativeBy = new Map();
  for (const [id, ms] of self) {
    const cf = nodes.get(id).callFrame;
    if (cf.url || /^\(/.test(cf.functionName || '')) continue;
    const name = cf.functionName || '(native)';
    const caller = parent.has(id) ? fnKey(nodes.get(parent.get(id)).callFrame) : '(root)';
    const v = nativeBy.get(name) || { ms: 0, callers: new Map() };
    v.ms += ms;
    v.callers.set(caller, (v.callers.get(caller) || 0) + ms);
    nativeBy.set(name, v);
  }
  const natives = [...nativeBy.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 25).map(([name, v]) => [name, round(v.ms), top(v.callers, 4)]);
  return {
    totalMs: round(total),
    idleMs: round(idle),
    programMs: round(program),
    gcMs: round(gc),
    jsMs: round(total - program - gc),
    selfFunctions: top(selfFn, 40),
    totalFunctions: top(totalFn, 60),
    selfScripts: top(selfScript, 20),
    natives,
    all: { self: Object.fromEntries([...selfFn.entries()].filter(([, ms]) => ms >= 0.3).map(([k, ms]) => [k, round(ms)])), total: Object.fromEntries([...totalFn.entries()].filter(([, ms]) => ms >= 0.5).map(([k, ms]) => [k, round(ms)])) }
  };
}

module.exports = { BUCKETS, bucketOf, loadTrace, pickMainThread, analyzeTrace, analyzeProfile, withSelfTime, summariseWindow, ancestors };
