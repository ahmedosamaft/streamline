'use strict';
/* Layout-fit probes for the design tests (tests/e2e/design-fit.test.js, tests/e2e/design-fit-screens.test.js).
 *
 *  stress(app, { factor, roots })  draws text the way a TV does: the real LG panel renders wider text than desktop Chrome (webOS system
 *                            fonts, Arabic and Latin fallbacks), so the harness alone never shows an overflow the TV shows. A wide
 *                            font stack, a little tracking and a text-size factor are applied to everything under `roots` (the
 *                            player by default, 'body' for a whole screen: call it again after the screen redraws).
 *  fit(app, spec)            measures a control bar: every control inside its container, inside the overscan-safe area of the
 *                            window and inside every clipping ancestor, no label spilling out of its button, no box scrolling
 *                            sideways, and the focus ring of each focusable control unclipped. Returns the list of problems.
 *  fitRows(app)              the boxes of the parts of the list rows (row, thumbnail, text block, heart, remove button).
 *  scan(app, spec)           looks at a whole screen (the open dialog, else the page) for anything that does not fit: text or controls in
 *                            the safe band of the window, cut off by a clipping box, the app's own text cut with an ellipsis, content
 *                            sticking out of its box, boxes that scroll sideways, controls covering each other, a word broken across
 *                            lines, a placeholder wider than its field. Returns [{ kind, el, text, px }].
 *  rings(app)                puts the D-pad focus on every focusable of the open layer and checks that its ring is never clipped.
 *  idle(app), format(found)  waits for the layout to stand still; one line per problem. */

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
  const check = (el, focusable) => {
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
  for (const sel of controls) for (const el of document.querySelectorAll(sel)) if (shown(el)) check(el, true);
  for (const sel of texts) for (const el of document.querySelectorAll(sel)) if (shown(el)) check(el, false);
  return problems;
}, spec);

/** The boxes of the parts of each list row (px, one decimal: centre, size and sides) and the row's right padding. */
const fitRows = (app, { selector = '#list .ch', limit = 12 } = {}) => app.evaluate(({ selector, limit }) => [...document.querySelectorAll(selector)].slice(0, limit).map((row) => {
  const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { cy: +(b.top + b.height / 2).toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), l: +b.left.toFixed(1), r: +b.right.toFixed(1) }; };
  return { cls: row.className.replace(/\s+/g, ' ').trim(), dir: row.querySelector('.tx')?.getAttribute('dir') || '', pad: parseFloat(getComputedStyle(row).paddingRight), row: box(row), thumb: box(row.querySelector('.thumb')), tx: box(row.querySelector('.tx')), title: box(row.querySelector('.tx b')), star: box(row.querySelector('.star')), del: box(row.querySelector('.del-h')) };
}), { selector, limit });

/* ---------- whole-screen probes ---------- */

/** Text that comes from the provider or the viewer (a title, a category, a subtitle name, a typed query): a very long one is cut with an
 *  ellipsis or a line clamp on purpose. Every other text is the app's own and must show whole. */
const DATA_TEXT = ['.gn', '.row-title', '.stitle', '.smeta', '.tx b', '.tx .gr', '.card b', '.card .gr', '.hero-title', '.hero-chip', '.hero-plot', '#fsTitle', '.fs-btns .lbl', 'main>.info h2', '#sub', '.subname', '.subsrc', '.sublang', '.logline', '.msg', '.state-title', '.state-text', '.hint', '#subActiveInfo', '#vkPreview'];
/** Boxes that scroll sideways by design: their items are reached with the D-pad, which scrolls them. */
const SCROLL_X = ['.groups', '.row-strip', '.vk-quick', '.submatches', '#vkPreview'];
/** Boxes that scroll up and down by design. */
const SCROLL_Y = ['#list', '.tv-opt-list', '.logbox', '.sublist', '.submatches', '#vkPreview'];
/** Boxes that cut what does not fit on purpose, whole phrase by whole phrase: the key hints of the fullscreen bar, of the page and of the keyboard. */
const CUTS = ['.fs-hint', '#tvRemoteBar', '.vk-rm-bar'];
const IGNORE = ['#appLoadingScreen', '.sprite', 'video', '#sl-stress', '.sr', '.fs-ctrl:not(.show)'];

/**
 * Looks at a whole screen (the open dialog, else the page) and returns what does not fit, as { kind, el, text, px }:
 *   outside    a text or control reaches into the safe band of the window: 5 % of the window on every edge (spec.safe), or the margins in
 *              px of spec.margins { l, r, t, b } (the page keeps its own, see --safe-x/--safe-y); spec.exempt lists chrome that sits at
 *              the edge on purpose. A box that scrolls moves what is in it, so inside one that scrolls on an axis that axis is not asked.
 *   cut        a text or control is cut off by an ancestor that clips it (overflow hidden), or a dialog leaves the window
 *   ellipsis   the app's own text is cut with an ellipsis or a line clamp (data text, see DATA_TEXT, may be)
 *   spills     in-flow content sticks out of a box that does not clip it; scrolls: a box scrolls sideways, or the page chrome up and down
 *   overlap    two controls cover each other
 *   wrap       the app's own text breaks a word, or a label runs over three lines
 *   field      a placeholder, a short value or the chosen option of a select is wider than its field
 *   page       the page itself is wider or taller than the window
 * spec: { scope ('auto' = the open dialog, else the whole page; or a selector), safe, margins, exempt, data, ignore, scrollX, scrollY,
 *         cuts } (the selector lists add to the defaults above)
 */
const scan = (app, spec = {}) => app.evaluate(({ scope, safe, margins, exempt, data, ignore, scrollX, scrollY, cuts }) => {
  const found = [];
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const area = margins ? { l: margins.l, r: vw - margins.r, t: margins.t, b: vh - margins.b } : { l: vw * safe, r: vw * (1 - safe), t: vh * safe, b: vh * (1 - safe) };
  const TOL = 0.75;
  const styles = new Map();
  const cs = (el) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
  const active = typeof getActiveModalDialog === 'function' ? getActiveModalDialog() : null;
  const root = scope === 'auto' ? active || document.body : document.querySelector(scope);
  if (!root) return [{ kind: 'scope', el: scope, text: `${scope} is not on screen`, px: 0 }];
  const dataSel = data.join(',');
  const ignoreSel = ignore.join(',');
  const isMatch = (el, list) => list.some((s) => el.closest(s) && el.closest(s).matches(s));
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter((c) => c && c !== 'on' && !c.startsWith('tv-'))[0] : '';
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : cls ? `.${cls}` : ''}${text ? ` "${text.slice(0, 26)}${text.length > 26 ? '...' : ''}"` : ''}`;
  };
  const add = (kind, el, text, px = 0) => found.push({ kind, el: label(el), text, px: Math.round(px) });
  // what is drawn: a card below the fold that skips its contents (content-visibility:auto) has no layout of its own to measure
  const shown = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true });
  const axis = (v) => (v === 'visible' ? '' : v === 'hidden' || v === 'clip' ? 'cut' : 'scroll');
  // the ancestors (and the element itself) that clip what is outside their padding box, with that box
  const chainOf = (el) => {
    const list = [];
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const c = cs(n);
      if (c.display === 'inline' || c.display === 'contents') continue;
      const x = axis(c.overflowX);
      const y = axis(c.overflowY);
      if (!x && !y) continue;
      const r = n.getBoundingClientRect();
      list.push({ n, c, x, y, box: { l: r.left + n.clientLeft, r: r.left + n.clientLeft + n.clientWidth, t: r.top + n.clientTop, b: r.top + n.clientTop + n.clientHeight } });
    }
    return list;
  };
  const union = (rects) => rects.reduce((u, r) => ({ l: Math.min(u.l, r.left), r: Math.max(u.r, r.right), t: Math.min(u.t, r.top), b: Math.max(u.b, r.bottom) }), { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity });
  // Walks a rect out through the boxes that clip it, innermost first. `v` is the part still on screen; a box that scrolls simply hides
  // what is scrolled away, a box that cuts (overflow hidden) is a problem when it takes some of what is still showing. `dynX`/`dynY`:
  // inside a box that really scrolls on that axis, where the rect sits depends on the scroll offset, so no safe band can be asked of it.
  const trace = (r, chain) => {
    const v = { ...r };
    const cuts = [];
    let dynX = false;
    let dynY = false;
    for (const a of chain) {
      if (v.r <= v.l || v.b <= v.t) break;
      const dx = a.x === 'cut' ? Math.max(a.box.l - v.l, v.r - a.box.r) : 0;
      const dy = a.y === 'cut' ? Math.max(a.box.t - v.t, v.b - a.box.b) : 0;
      if (dx > TOL || dy > TOL) cuts.push({ a, dx: Math.max(0, dx), dy: Math.max(0, dy) });
      if (a.x) { v.l = Math.max(v.l, a.box.l); v.r = Math.min(v.r, a.box.r); }
      if (a.y) { v.t = Math.max(v.t, a.box.t); v.b = Math.min(v.b, a.box.b); }
      if (a.x === 'scroll' && a.n.scrollWidth > a.n.clientWidth + 1) dynX = true;
      if (a.y === 'scroll' && a.n.scrollHeight > a.n.clientHeight + 1) dynY = true;
    }
    return { v, cuts, dynX, dynY, seen: v.r > v.l && v.b > v.t, whole: v.l >= r.l - TOL && v.r <= r.r + TOL && v.t >= r.t - TOL && v.b <= r.b + TOL };
  };
  const beyond = (v, a) => Math.max(0, a.l - v.l, v.r - a.r, a.t - v.t, v.b - a.b);
  const intoBand = (t) => Math.max(0, t.dynX ? 0 : Math.max(area.l - t.v.l, t.v.r - area.r), t.dynY ? 0 : Math.max(area.t - t.v.t, t.v.b - area.b));
  const exemptSel = exempt.join(',');
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
  // A grid card pads its box with the room of its focus ring and takes the room back with a negative margin, so the boxes of two
  // neighbours overlap by design: what a card takes in the layout (its margin box) is what is compared.
  const footprintOf = (el) => {
    const r = el.getBoundingClientRect();
    const c = cs(el);
    const m = (side) => Math.min(0, parseFloat(c[`margin${side}`]) || 0);
    return { l: r.left - m('Left'), r: r.right + m('Right'), t: r.top - m('Top'), b: r.bottom + m('Bottom') };
  };
  const elements = [root, ...root.querySelectorAll('*')].filter((el) => (!(el instanceof SVGElement) || el.tagName === 'svg') && !['SCRIPT', 'STYLE', 'OPTION', 'BR', 'WBR'].includes(el.tagName) && shown(el) && !el.closest(ignoreSel));
  const rootBox = rectOf(root);
  const canvas = document.createElement('canvas').getContext('2d');
  const widthOf = (text, c) => { canvas.font = `${c.fontStyle} ${c.fontWeight} ${c.fontSize} ${c.fontFamily}`; canvas.letterSpacing = c.letterSpacing === 'normal' ? '0px' : c.letterSpacing; return canvas.measureText(text).width; };
  const room = (el, c) => el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight);

  if (root.tagName === 'DIALOG' && (rootBox.l < -TOL || rootBox.t < -TOL || rootBox.r > vw + TOL || rootBox.b > vh + TOL)) add('cut', root, 'the dialog leaves the window', beyond(rootBox, { l: 0, r: vw, t: 0, b: vh }));
  if (document.documentElement.scrollWidth > vw + 1 || document.documentElement.scrollHeight > vh + 1) add('page', document.documentElement, `the page is ${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight} in a ${vw}x${vh} window`, Math.max(document.documentElement.scrollWidth - vw, document.documentElement.scrollHeight - vh));

  // ---- texts ----
  const range = document.createRange();
  const texts = [];
  for (const el of elements) {
    if (el.matches('textarea,select,input,svg')) continue;
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.nodeValue.replace(/[\s\u200e\u200f]/g, '')) continue;
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (rects.length) texts.push({ el, node, rects, tr: union(rects) });
    }
  }
  for (const { el, node, rects, tr } of texts) {
    const isData = isMatch(el, data);
    // a text's rect is its font's content area, which may be a pixel taller than a tight line box: not a cut
    const t = trace({ ...tr, t: tr.t + 1, b: tr.b - 1 }, chainOf(el));
    let cutBy = false;
    for (const { a, dx, dy } of t.cuts) {
      cutBy = true;
      if (isMatch(a.n, cuts)) continue;
      const clamp = dy > TOL && a.c.getPropertyValue('-webkit-line-clamp') !== 'none';
      const ellipsis = dx > TOL && a.c.textOverflow === 'ellipsis';
      if (clamp || ellipsis) { if (!isData) add('ellipsis', el, `cut with ${clamp ? 'a line clamp' : 'an ellipsis'} by ${label(a.n)}`, Math.max(dx, dy)); } else add('cut', el, `cut off by ${label(a.n)}`, Math.max(dx, dy));
    }
    if (!t.seen) continue;
    // inside the safe band of the window? Only a text that is wholly on screen counts: a card half way out of a strip is a peek
    if (!cutBy && t.whole && !el.closest(exemptSel || '#none-exempt')) {
      const px = intoBand(t);
      if (px > TOL) add('outside', el, `text reaches ${Math.round(px)}px into the safe band (${Math.round(t.v.l)},${Math.round(t.v.t)} to ${Math.round(t.v.r)},${Math.round(t.v.b)})`, px);
    }
    if (isData || cutBy) continue;
    // the app's own text: no word broken across lines, no label run over three lines
    const lines = new Set(rects.map((r) => Math.round(r.top / 3))).size;
    if (lines > 1) {
      let broken = '';
      // a word breaks across lines where it has no hyphen or slash to break at; the first matching part is reported
      for (const m of node.nodeValue.matchAll(/[^\s\-/|+&.,:;()]{3,}/g)) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        if (new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top / 3))).size > 1) { broken = m[0]; break; }
      }
      if (broken) add('wrap', el, `the word "${broken}" is broken across lines`, 0);
      else if (lines > 2 && node.nodeValue.trim().length <= 40 && cs(el).display !== 'inline') add('wrap', el, `runs over ${lines} lines`, lines);
    }
  }

  // ---- boxes: content sticking out, boxes that scroll ----
  for (const el of elements) {
    const c = cs(el);
    if (c.display === 'inline' || c.display === 'contents' || el.tagName === 'svg' || el.tagName === 'CANVAS' || el.tagName === 'TEXTAREA') continue;
    const sx = el.scrollWidth - el.clientWidth;
    const sy = el.scrollHeight - el.clientHeight;
    const ox = axis(c.overflowX);
    const oy = axis(c.overflowY);
    if (ox === 'scroll' && sx > 1 && !isMatch(el, scrollX)) add('scrolls', el, `scrolls sideways (${el.scrollWidth} in ${el.clientWidth})`, sx);
    if (oy === 'scroll' && sy > 1 && !isMatch(el, scrollY) && el.tagName !== 'DIALOG') add('scrolls', el, `scrolls up and down (${el.scrollHeight} in ${el.clientHeight})`, sy);
    if ((!ox && sx > 1) || (!oy && sy > 4)) {
      // a box that does not clip: its text, its controls and the parts that carry text may not stick out of it (a wrapper that
      // reaches past its parent on purpose, like the strips that make room for the focus ring, has no text of its own)
      const own = el.getBoundingClientRect();
      const box = { l: own.left + el.clientLeft, r: own.left + el.clientLeft + el.clientWidth, t: own.top + el.clientTop, b: own.top + el.clientTop + el.clientHeight };
      let worst = 0;
      let who = null;
      const reach = (r) => Math.max(!ox ? Math.max(box.l - r.l, r.r - box.r) : 0, !oy ? Math.max(box.t - r.t, r.b - box.b) : 0);
      const carries = (ch) => ch.matches('button,a,input,select,textarea,svg,img') || [...ch.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
      // a part that paints nothing (no background, border or shadow) shows only its text: its line box or its padding may reach
      // out of the parent (a title with a negative margin, a label with a tall line-height) without anything showing
      const bare = (ch, c) => !ch.matches('button,a,input,select,textarea,svg,img') && c.backgroundImage === 'none' && c.boxShadow === 'none' && (c.backgroundColor === 'rgba(0, 0, 0, 0)' || c.backgroundColor === 'transparent') && ['Top', 'Right', 'Bottom', 'Left'].every((s) => !parseFloat(c[`border${s}Width`]));
      const inkOf = (ch) => texts.filter((t) => ch.contains(t.el)).reduce((u, t) => ({ l: Math.min(u.l, t.tr.l), r: Math.max(u.r, t.tr.r), t: Math.min(u.t, t.tr.t), b: Math.max(u.b, t.tr.b) }), { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity });
      for (const ch of el.children) {
        const cc = cs(ch);
        if (cc.position === 'absolute' || cc.position === 'fixed' || cc.display === 'none' || !carries(ch) || !shown(ch)) continue;
        const ink = bare(ch, cc) ? inkOf(ch) : null;
        const d = reach(ink && ink.r > ink.l ? ink : rectOf(ch));
        if (d > worst) { worst = d; who = ch; }
      }
      for (const t of texts) {
        if (t.el !== el) continue;
        const d = reach(t.tr);
        if (d > worst) { worst = d; who = el; }
      }
      if (worst > (oy ? 4 : 1.5)) add('spills', el, `${who === el ? 'its text' : label(who)} sticks out of the box`, worst);
    }
  }

  // ---- controls: contained, inside the safe band, not clipped, not covering each other ----
  const controls = elements.filter((el) => el.matches('button,a[href],input:not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"]),.ch,.subitem,.tv-opt,#logBox') && !el.matches('#stage,#v'));
  const parts = [];
  for (const el of controls) {
    const r = footprintOf(el);
    const t = trace(r, chainOf(el.parentElement));
    for (const { a, dx, dy } of t.cuts) if (!isMatch(a.n, cuts)) add('cut', el, `cut off by ${label(a.n)}`, Math.max(dx, dy));
    if (!t.seen) continue;
    if (root !== document.body) {
      const d = beyond(t.v, rootBox);
      if (d > TOL) add('cut', el, `leaves ${label(root)}`, d);
    }
    if (t.whole && !el.closest(exemptSel || '#none-exempt')) {
      const px = intoBand(t);
      if (px > TOL) add('outside', el, `control reaches ${Math.round(px)}px into the safe band (${Math.round(t.v.l)},${Math.round(t.v.t)} to ${Math.round(t.v.r)},${Math.round(t.v.b)})`, px);
    }
    const c = cs(el);
    if (!el.matches('input,select,textarea,.ch,#logBox') && axis(c.overflowX) === '' && el.scrollWidth > el.clientWidth + 1) add('spills', el, `the label spills out of its button (${el.scrollWidth} in ${el.clientWidth})`, el.scrollWidth - el.clientWidth);
    if (el.matches('button,.pill,.g,.sec,.tv-opt') && el.scrollHeight > el.clientHeight + 4) add('spills', el, `the label is taller than its button (${el.scrollHeight} in ${el.clientHeight})`, el.scrollHeight - el.clientHeight);
    parts.push({ el, v: t.v });
  }
  // controls that cover each other: one entry for each control that is covered, with how many it is covered by
  const covered = new Map();
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i];
      const b = parts[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.v.r, b.v.r) - Math.max(a.v.l, b.v.l);
      const h = Math.min(a.v.b, b.v.b) - Math.max(a.v.t, b.v.t);
      if (w > 3 && h > 3) {
        const hit = covered.get(a.el) || { n: 0, px: 0, with: b.el };
        hit.n++;
        hit.px = Math.max(hit.px, Math.min(w, h));
        covered.set(a.el, hit);
      }
    }
  }
  for (const [el, hit] of covered) add('overlap', el, `covers ${label(hit.with)}${hit.n > 1 ? ` and ${hit.n - 1} more` : ''}`, hit.px);

  // ---- fields: a placeholder, a short value or the chosen option wider than its field ----
  for (const el of elements) {
    if (!el.matches('input:not([type=hidden]):not([type=file]):not([type=color]):not([type=checkbox]):not([type=radio]),select')) continue;
    const c = cs(el);
    const avail = room(el, c) - (el.tagName === 'SELECT' ? 20 : 0);
    // what the viewer reads in the field: the chosen option, a short typed value, the placeholder of an empty field (a long value scrolls)
    const text = el.tagName === 'SELECT' ? (el.selectedOptions[0]?.textContent || '') : (el.value || el.placeholder || '');
    if (el.type === 'password' || !text || (el.value && el.value.length > 60)) continue;
    const w = widthOf(text, c);
    if (w > avail + 2) add('field', el, `${el.tagName === 'SELECT' ? 'the chosen option' : el.value ? 'the value' : 'the placeholder'} "${text.slice(0, 30)}" is ${Math.round(w)}px in a ${Math.round(avail)}px field`, w - avail);
  }
  return found;
}, { scope: spec.scope || 'auto', safe: spec.safe ?? 0.05, margins: spec.margins || null, exempt: spec.exempt || [], data: [...DATA_TEXT, ...(spec.data || [])], ignore: [...IGNORE, ...(spec.ignore || [])], scrollX: [...SCROLL_X, ...(spec.scrollX || [])], scrollY: [...SCROLL_Y, ...(spec.scrollY || [])], cuts: [...CUTS, ...(spec.cuts || [])] });

/** One line per problem of `scan` or `rings`. */
const format = (found) => found.map((p) => `${p.kind}: ${p.el} ${p.text}${p.px ? ` [${p.px}px]` : ''}`);

/**
 * Puts the D-pad focus on every focusable of the open layer (the page or the dialog; of a long list only the first and the last few
 * rows) and checks its ring: the 12 px the ring reaches around the element (around the poster of a card, the banner of the hero
 * swapper) must be inside the window and inside every ancestor that clips or scrolls it, with the element scrolled into view the way
 * the app does it. Returns { kind: 'ring', el, text, px } like `scan`; `walked` is the number of elements it tried.
 */
const rings = (app, { reach = 12, edge = 4 } = {}) => app.evaluate(({ reach, edge }) => {
  const found = [];
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter((c) => c && c !== 'on' && !c.startsWith('tv-'))[0] : '';
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : cls ? `.${cls}` : ''}${text ? ` "${text.slice(0, 26)}"` : ''}`;
  };
  const { els } = collectFocusables();
  const rows = els.filter((e) => e.matches('#list .ch,#list .star,#list .del-h,.tv-opt,.subitem'));
  const pick = els.filter((e) => {
    const i = rows.indexOf(e);
    return i < 0 || i < edge || i >= rows.length - edge;
  });
  let walked = 0;
  const prevFocus = tvFocusedEl;
  const scrolled = [...document.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollTop, e.scrollLeft]);
  for (const el of pick) {
    if (el.matches('#stage')) continue;
    // the remote reaches the hero banner from the cards below it by scrolling the list back to the top first
    if (el.matches('[data-hero]')) document.getElementById('list').scrollTop = 0;
    if (!setTvFocus(el)) continue;
    walked++;
    const subject = el.matches('#list .ch.card') ? el.querySelector('.thumb') || el : el.matches('[data-hero="swap"]') ? el.closest('.hero-banner') || el : el;
    const r = subject.getBoundingClientRect();
    const grown = { l: r.left - reach, r: r.right + reach, t: r.top - reach, b: r.bottom + reach };
    const sides = (box) => Object.entries({ l: box.l - grown.l, r: grown.r - box.r, t: box.t - grown.t, b: grown.b - box.b }).filter(([, v]) => v > 0.5).map(([k, v]) => `${k}:${Math.ceil(v)}px`);
    const view = sides({ l: 0, r: vw, t: 0, b: vh });
    if (view.length) found.push({ kind: 'ring', el: label(el), text: `the focus ring leaves the window (${view.join(' ')})`, px: Math.max(...view.map((s) => parseInt(s.slice(2), 10))) });
    for (let n = subject.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (c.display === 'inline' || c.display === 'contents' || (c.overflowX === 'visible' && c.overflowY === 'visible')) continue;
      const b = n.getBoundingClientRect();
      const box = { l: b.left + n.clientLeft, r: b.left + n.clientLeft + n.clientWidth, t: b.top + n.clientTop, b: b.top + n.clientTop + n.clientHeight };
      const cut = sides(box).filter((s) => (c.overflowX !== 'visible' && /^[lr]/.test(s)) || (c.overflowY !== 'visible' && /^[tb]/.test(s)));
      if (cut.length) found.push({ kind: 'ring', el: label(el), text: `the focus ring is clipped by ${label(n).split(' ')[0]} (${cut.join(' ')}; it is at ${Math.round(r.left)}-${Math.round(r.right)} x ${Math.round(r.top)}-${Math.round(r.bottom)}, the box at ${Math.round(box.l)}-${Math.round(box.r)} x ${Math.round(box.t)}-${Math.round(box.b)})`, px: Math.max(...cut.map((s) => parseInt(s.slice(2), 10))) });
    }
  }
  // leave the screen as it was found: the same scroll offsets, the ring on the same element
  for (const e of document.querySelectorAll('*')) if (e.scrollTop || e.scrollLeft) { e.scrollTop = 0; e.scrollLeft = 0; }
  for (const [e, top, left] of scrolled) { e.scrollTop = top; e.scrollLeft = left; }
  if (prevFocus && prevFocus.isConnected) setTvFocus(prevFocus);
  else { for (const e of [...document.getElementsByClassName('tv-focus')]) e.classList.remove('tv-focus'); tvFocusedEl = null; }
  return { found, walked };
}, { reach, edge }).then(({ found, walked }) => Object.assign(found, { walked }));

/** Waits until the layout stands still: two animation frames and no running transition or animation that ends (a looping one may go on). */
const idle = (app) => app.page.waitForFunction(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(document.getAnimations().every((a) => a.effect && a.effect.getComputedTiming().iterations === Infinity))))), null, { timeout: 5000, polling: 50 });

module.exports = { stress, unstress, fit, fitRows, scan, rings, idle, format, WIDE_FONTS, DATA_TEXT };
