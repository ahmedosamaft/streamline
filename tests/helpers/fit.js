'use strict';
/* Layout-fit probes for the design tests (tests/e2e/design-fit.test.js).
 *
 *  stress(app, { factor })   draws text the way a TV does: the real LG panel renders wider text than desktop Chrome (webOS system
 *                            fonts, Arabic and Latin fallbacks), so the harness alone never shows an overflow the TV shows. A wide
 *                            font stack, a little tracking and a text-size factor are applied to everything under the player.
 *  fit(app, spec)            measures a control bar: every control inside its container, inside the overscan-safe area of the
 *                            window and inside every clipping ancestor, no label spilling out of its button, no box scrolling
 *                            sideways, and the focus ring of each focusable control unclipped. Returns the list of problems.
 *  fitRows(app)              the boxes of the parts of the list rows (row, thumbnail, text block, heart, remove button). */

const WIDE_FONTS = "Verdana,'DejaVu Sans',Tahoma,'Segoe UI',sans-serif";

const stress = (app, { factor = 1, tracking = 0.02, roots = ['#stage', 'main>.info'] } = {}) => app.evaluate(({ factor, tracking, roots, fonts }) => {
  let style = document.getElementById('sl-stress');
  if (!style) { style = document.createElement('style'); style.id = 'sl-stress'; document.head.appendChild(style); }
  style.textContent = `*{font-family:${fonts}!important;letter-spacing:${tracking}em!important}`;
  const els = [...document.querySelectorAll(roots.flatMap((r) => [r, `${r} *`]).join(','))];
  // read every natural size first: an element sized in em would otherwise be scaled twice, by itself and by its parent
  const bases = els.map((el) => (el.hasAttribute('data-sl-fs') ? Number(el.getAttribute('data-sl-fs')) : parseFloat(getComputedStyle(el).fontSize)));
  els.forEach((el, i) => {
    el.setAttribute('data-sl-fs', String(bases[i]));
    if (bases[i] > 0) el.style.setProperty('font-size', `${(bases[i] * factor).toFixed(2)}px`, 'important');
  });
}, { factor, tracking, roots, fonts: WIDE_FONTS });

const unstress = (app) => app.evaluate(() => {
  document.getElementById('sl-stress')?.remove();
  document.querySelectorAll('[data-sl-fs]').forEach((el) => { el.style.removeProperty('font-size'); el.removeAttribute('data-sl-fs'); });
});

/**
 * spec: { container, boxes, controls, texts, safe, ring }
 *   container  selector of the box that must hold everything (a control may not leave it)
 *   boxes      selectors whose scrollWidth must not exceed their clientWidth
 *   controls   selectors of focusable controls: must be inside the container and the safe area, unclipped, with their focus ring
 *   texts      selectors of other visible parts (title, time, hint): must be inside the container and the safe area
 *   safe       share of the window kept free on every edge (default 5 %); ring: reach of the focus ring in px (default 12)
 */
const fit = (app, spec) => app.evaluate(({ container, boxes = [], controls = [], texts = [], safe = 0.05, ring = 12 }) => {
  const problems = [];
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const area = { l: vw * safe, r: vw * (1 - safe), t: vh * safe, b: vh * (1 - safe) };
  const rect = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const name = (el) => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).trim().split(/\s+/)[0]}` : ''}`;
  // how far box `b` sticks out of box `a` on each side (px, 0 when it does not)
  const out = (a, b, tol = 0.5) => ({ l: Math.max(0, Math.ceil(a.l - b.l - tol)), r: Math.max(0, Math.ceil(b.r - a.r - tol)), t: Math.max(0, Math.ceil(a.t - b.t - tol)), b: Math.max(0, Math.ceil(b.b - a.b - tol)) });
  const sides = (o) => Object.entries(o).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}px`).join(' ');
  const clipAncestors = (el) => {
    const list = [];
    for (let n = el.parentElement; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const r = n.getBoundingClientRect();
      list.push({ n, x: cs.overflowX !== 'visible', y: cs.overflowY !== 'visible', box: { l: r.left + n.clientLeft, r: r.left + n.clientLeft + n.clientWidth, t: r.top + n.clientTop, b: r.top + n.clientTop + n.clientHeight } });
    }
    return list;
  };
  const cont = document.querySelector(container);
  if (!cont || !shown(cont)) return [`${container} is not on screen`];
  const cbox = rect(cont);
  for (const sel of boxes) {
    for (const el of document.querySelectorAll(sel)) {
      if (!shown(el)) continue;
      if (el.scrollWidth > el.clientWidth + 1) problems.push(`${sel} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`);
    }
  }
  const check = (el, sel, focusable) => {
    const r = rect(el);
    const lost = sides(out(cbox, r));
    if (lost) problems.push(`${name(el)} leaves ${container} by ${lost}`);
    const unsafe = sides(out(area, r));
    if (unsafe) problems.push(`${name(el)} is outside the ${Math.round(safe * 100)}% safe area by ${unsafe}`);
    for (const a of clipAncestors(el)) {
      const cut = out(a.box, r);
      if ((a.x && (cut.l || cut.r)) || (a.y && (cut.t || cut.b))) problems.push(`${name(el)} is clipped by ${name(a.n)} (${sides(cut)})`);
    }
    if (focusable) {
      const grown = { l: r.l - ring, r: r.r + ring, t: r.t - ring, b: r.b + ring };
      const view = out({ l: 0, r: vw, t: 0, b: vh }, grown);
      if (sides(view)) problems.push(`the focus ring of ${name(el)} leaves the window (${sides(view)})`);
      for (const a of clipAncestors(el)) {
        const cut = out(a.box, grown);
        if ((a.x && (cut.l || cut.r)) || (a.y && (cut.t || cut.b))) problems.push(`the focus ring of ${name(el)} is clipped by ${name(a.n)} (${sides(cut)})`);
      }
      const cs = getComputedStyle(el);
      if (cs.overflowX === 'visible' && el.scrollWidth > el.clientWidth + 1) problems.push(`the label of ${name(el)} spills out of its button (${el.scrollWidth} > ${el.clientWidth})`);
    }
  };
  for (const sel of controls) for (const el of document.querySelectorAll(sel)) if (shown(el)) check(el, sel, true);
  for (const sel of texts) for (const el of document.querySelectorAll(sel)) if (shown(el)) check(el, sel, false);
  return problems;
}, spec);

/** The boxes of the parts of each list row (px, one decimal: centre, size and sides) and the row's right padding. */
const fitRows = (app, { selector = '#list .ch', limit = 12 } = {}) => app.evaluate(({ selector, limit }) => [...document.querySelectorAll(selector)].slice(0, limit).map((row) => {
  const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { cy: +(b.top + b.height / 2).toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), l: +b.left.toFixed(1), r: +b.right.toFixed(1) }; };
  return { cls: row.className.replace(/\s+/g, ' ').trim(), dir: row.querySelector('.tx')?.getAttribute('dir') || '', pad: parseFloat(getComputedStyle(row).paddingRight), row: box(row), thumb: box(row.querySelector('.thumb')), tx: box(row.querySelector('.tx')), title: box(row.querySelector('.tx b')), star: box(row.querySelector('.star')), del: box(row.querySelector('.del-h')) };
}), { selector, limit });

module.exports = { stress, unstress, fit, fitRows, WIDE_FONTS };
