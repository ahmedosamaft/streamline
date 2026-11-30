'use strict';
/* Waterfall of a trace: the long main-thread tasks in time order, each with what it was made of (scripts, style recalcs,
 * layouts, paints...), the way one reads the DevTools Performance panel.
 *
 *   node tests/perf/forensics/waterfall.js TRACE.json.gz [--min 12] [--limit 60] [--cpu PROFILE.cpuprofile.json.gz]
 *
 * Time zero is the app's navigation when the trace holds a boot, else the fx:start mark, else the first event. */

const { loadTrace, pickMainThread, withSelfTime, ancestors } = require('./analyze');

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const shortUrl = (u) => String(u || '').split('/').slice(-2).join('/');

const label = (e) => {
  const a = e.a || {};
  switch (e.name) {
    case 'EvaluateScript': return `eval ${shortUrl(a.url)}`;
    case 'v8.compile': case 'v8.compileModule': return `compile ${shortUrl(a.url)}`;
    case 'FunctionCall': return `call ${a.fn || '(anonymous)'} ${shortUrl(a.url)}:${a.line}`;
    case 'UpdateLayoutTree': return `style(${a.elements} el)`;
    case 'Layout': return `layout(${a.dirty}/${a.total})`;
    case 'EventDispatch': return `event ${a.type}`;
    case 'TimerFire': return 'timer';
    case 'FireAnimationFrame': return 'rAF';
    case 'ParseHTML': return 'parseHTML';
    case 'ParseAuthorStyleSheet': return 'parseCSS';
    default: return e.name;
  }
};

const WRAPPERS = new Set(['RunTask', 'ThreadControllerImpl::RunTask', 'BlinkScheduler_PerformMicrotaskCheckpoint', 'ThreadControllerImpl::DoWork', 'AsyncTask Scheduled', 'AsyncTask Run', 'LocalFrameView::ScheduleAnimation']);
const SCRIPTING = new Set(['FunctionCall', 'EvaluateScript', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'RunMicrotasks', 'v8.callFunction']);

async function waterfall(file, { min = 12, limit = 60 } = {}) {
  const trace = await loadTrace(file);
  const key = pickMainThread(trace);
  const [pid, tid] = key.split(':').map(Number);
  const main = withSelfTime(trace.events.filter((e) => e.pid === pid && e.tid === tid));
  const mark = (name) => { const m = trace.marks.filter((x) => x.pid === pid && x.name === name).pop(); return m ? m.ts : null; };
  const fcp = trace.fcps.filter((f) => f.pid === pid).pop();
  const navs = trace.navStarts.filter((n) => n.pid === pid && n.url).sort((a, b) => a.ts - b.ts);
  const nav = (fcp && navs.find((n) => n.navigationId === fcp.navigationId)) || navs[0] || null;
  const t0 = (nav && nav.ts) || mark('fx:start') || (main[0] ? main[0].ts : 0);
  const rows = [];
  for (const task of main) {
    if (task.name !== 'RunTask' || task.ts < t0 || task.dur / 1000 < min) continue;
    const parts = new Map();
    for (const e of main) {
      if (e === task || e.ts < task.ts || e.ts + e.dur > task.ts + task.dur + 0.5 || WRAPPERS.has(e.name) || !(e.self > 0)) continue;
      // Style and layout work that has a scripting ancestor was forced by that script.
      const forced = (e.name === 'Layout' || e.name === 'UpdateLayoutTree') && ancestors(e).some((p) => SCRIPTING.has(p.name));
      const k = `${label(e)}${forced ? ' [forced]' : ''}`;
      const v = parts.get(k) || { ms: 0, n: 0 };
      v.ms += e.self / 1000;
      v.n++;
      parts.set(k, v);
    }
    const detail = [...parts.entries()].filter(([, v]) => v.ms >= 2).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8).map(([k, v]) => `${k}${v.n > 1 ? ` x${v.n}` : ''} ${round(v.ms)}`);
    rows.push({ at: round((task.ts - t0) / 1000), ms: round(task.dur / 1000), detail });
  }
  return rows.slice(0, limit);
}

module.exports = { waterfall };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : d; };
  waterfall(argv[0], { min: Number(opt('min', 12)), limit: Number(opt('limit', 60)) }).then((rows) => {
    for (const r of rows) console.log(`${String(r.at).padStart(8)} ms  +${String(r.ms).padStart(6)}  ${r.detail.join(' | ')}`);
  }).catch((err) => { console.error(err); process.exit(1); });
}
