'use strict';
/* In-page timing probes for the perf suite. Each function is serialised by Playwright and runs inside the page, so
 * timings are taken with performance.now() next to the code under test (no CDP round trips in the numbers), which is
 * also why none of them may use anything from this module's scope.
 * "paint" means two animation frames after the DOM change, i.e. the change has been presented. */

/** Wraps the app's global render() so each call's cost is recorded in __sl.renders (no-op when it is not a global). */
function installRenderProbe() {
  const sl = window.__sl;
  sl.renders = [];
  if (typeof window.render !== 'function' || window.render.__probe) return false;
  const original = window.render;
  const wrapped = function () {
    const start = performance.now();
    try { return original.apply(this, arguments); } finally { sl.renders.push({ start, ms: performance.now() - start }); }
  };
  wrapped.__probe = true;
  window.render = wrapped;
  return true;
}

/** Click an element: { script: ms the click handlers took, paint: ms until the result was painted, render: ms in render() }. */
async function probeClick(sel) {
  const el = document.querySelector(sel);
  if (!el) return null;
  const t0 = performance.now();
  el.click();
  const t1 = performance.now();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const renders = (window.__sl.renders || []).filter((r) => r.start >= t0);
  return { script: t1 - t0, paint: performance.now() - t0, render: renders.reduce((n, r) => n + r.ms, 0) };
}

/** Type into the search box and wait for the list to re-render: { dom, paint, render, results } in ms from the input event. */
async function probeSearch({ value, input, list, card }) {
  const listEl = document.querySelector(list);
  const q = document.querySelector(input);
  let observer;
  const changed = new Promise((resolve) => {
    observer = new MutationObserver(() => resolve(performance.now()));
    observer.observe(listEl, { childList: true });
    setTimeout(() => resolve(-1), 30000);
  });
  const t0 = performance.now();
  q.value = value;
  q.dispatchEvent(new Event('input', { bubbles: true }));
  const tDom = await changed;
  observer.disconnect();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const renders = (window.__sl.renders || []).filter((r) => r.start >= t0);
  return { dom: tDom < 0 ? -1 : tDom - t0, paint: performance.now() - t0, render: renders.reduce((n, r) => n + r.ms, 0), results: document.querySelectorAll(card).length };
}

/** Open the series at card index `index`, wait for its episode rows, then (optionally) go back. */
async function probeSeries({ index, back }) {
  const cards = document.querySelectorAll('#list .ch');
  const card = cards[index] || cards[0];
  if (!card) return null;
  const t0 = performance.now();
  card.click();
  const ready = () => {
    const nav = document.getElementById('seriesNav');
    return nav && !nav.hidden && document.querySelectorAll('#list .ch').length > 0 && !document.querySelector('#list .empty, #list .list-loader');
  };
  const deadline = t0 + 20000;
  while (!ready() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  const ok = ready();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const ms = performance.now() - t0;
  const episodes = document.querySelectorAll('#list .ch').length;
  let backMs = 0;
  if (back) {
    const b0 = performance.now();
    const btn = document.getElementById('backSeries');
    if (btn) btn.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    backMs = performance.now() - b0;
  }
  return { ok, ms, episodes, backMs };
}

/** Start recording d-pad latency: keydown (stamped by the harness before the app's handlers run) -> a .tv-focus class
 *  appears -> painted. Focus changes without a key press just before them (initial focus, restores) are not counted. */
function installDpadProbe() {
  const sl = window.__sl;
  sl.dpad = { used: 0, samples: [] };
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.attributeName === 'class' && r.target.classList.contains('tv-focus') && !(r.oldValue || '').includes('tv-focus')) {
        const t1 = performance.now();
        const t0 = sl.lastKey || 0;
        if (!t0 || t0 === sl.dpad.used || t1 - t0 > 1000) break;
        sl.dpad.used = t0;
        requestAnimationFrame(() => requestAnimationFrame(() => sl.dpad.samples.push({ focus: t1 - t0, paint: performance.now() - t0 })));
        break;
      }
    }
  });
  mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
}

const readDpad = () => window.__sl.dpad.samples.length;

module.exports = { probeClick, probeSearch, probeSeries, installDpadProbe, installRenderProbe, readDpad };
