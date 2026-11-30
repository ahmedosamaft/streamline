'use strict';
/* Lists the style recalculations (UpdateLayoutTree) and layouts of a trace in time order with their size, cost and what triggered
 * them (the scripting ancestor, or "frame" when the browser's own lifecycle ran them).
 *   node tests/perf/forensics/recalcs.js TRACE.json.gz [--kind style|layout|both] [--min 1] [--from 0] [--to 99999] */

const { loadTrace, pickMainThread, withSelfTime, ancestors } = require('./analyze');

const short = (u) => String(u || '').split('/').slice(-2).join('/');

async function recalcs(file, { kind = 'both', min = 1, from = 0, to = Infinity } = {}) {
  const trace = await loadTrace(file);
  const key = pickMainThread(trace);
  const [pid, tid] = key.split(':').map(Number);
  const main = withSelfTime(trace.events.filter((e) => e.pid === pid && e.tid === tid));
  const fcp = trace.fcps.filter((f) => f.pid === pid).pop();
  const navs = trace.navStarts.filter((n) => n.pid === pid && n.url).sort((a, b) => a.ts - b.ts);
  const nav = (fcp && navs.find((n) => n.navigationId === fcp.navigationId)) || navs[0] || null;
  const t0 = nav ? nav.ts : main[0].ts;
  const rows = [];
  for (const e of main) {
    const isStyle = e.name === 'UpdateLayoutTree';
    const isLayout = e.name === 'Layout';
    if (!(isStyle && kind !== 'layout') && !(isLayout && kind !== 'style')) continue;
    const at = (e.ts - t0) / 1000;
    if (at < from || at > to || e.dur / 1000 < min) continue;
    const anc = ancestors(e);
    const script = anc.find((p) => ['FunctionCall', 'EvaluateScript', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'RunMicrotasks'].includes(p.name));
    const who = script ? `${script.name}${script.a && (script.a.fn || script.a.url) ? ` ${script.a.fn || ''} ${short(script.a.url)}` : ''}` : 'frame';
    rows.push({ at: Math.round(at * 10) / 10, kind: isStyle ? 'style ' : 'layout', ms: Math.round((e.dur / 1000) * 10) / 10, size: isStyle ? `${e.a.elements} el` : `${e.a.dirty}/${e.a.total}`, who });
  }
  return rows;
}

module.exports = { recalcs };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : d; };
  recalcs(argv[0], { kind: opt('kind', 'both'), min: Number(opt('min', 1)), from: Number(opt('from', 0)), to: Number(opt('to', Infinity)) }).then((rows) => {
    for (const r of rows) console.log(`${String(r.at).padStart(8)} ms  ${r.kind} ${String(r.ms).padStart(6)} ms  ${r.size.padEnd(12)} ${r.who}`);
  }).catch((err) => { console.error(err); process.exit(1); });
}
