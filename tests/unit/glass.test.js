'use strict';
/* The Glass style (js/glass.js, styles/glass*.css): text contrast on every part of the page light, when full glass gives way to simple glass,
 * the frame watch, the lens, and the rules that keep Glass out of the classic style and out of the TV package. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('../helpers/load-script');
const Glass = require(path.join(ROOT, 'js/glass.js'));
const Theme = require(path.join(ROOT, 'js/theme.js'));
const { stageWeb, withoutGlass, GLASS_FILES } = require('../../scripts/stage-web.js');

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
// without the high-contrast overrides: the normal look is what has to pass here
const glassCss = strip(read('styles/glass.css')).split('@media (prefers-contrast:more)')[0];

/* ---------- colours ---------- */
const hex = (h) => { const s = h.replace('#', ''); const f = s.length === 3 ? s.replace(/./g, (c) => c + c) : s; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)); };
const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
const over = (bottom, [r, g, b, a]) => bottom.map((v, i) => v + ([r, g, b][i] - v) * a);
const rgba = (text) => { const found = layers(text); assert.ok(found.length, `no rgba() layer in "${text}"`); return found; };
const layers = (text) => [...text.matchAll(/rgba\((\d+),(\d+),(\d+),([\d.]+)\)/g)].map((m) => m.slice(1).map(Number));

const blockVars = (css, selector) => {
  const out = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(',').some((s) => s.trim() === selector)) continue;
    for (const d of m[2].matchAll(/--([a-z0-9-]+):([^;]+)/g)) out[d[1]] = d[2].trim();
  }
  return out;
};
const themeCss = strip(read('styles/tokens.css'));
const cssOf = (t) => {
  const scheme = t.light ? 'light' : 'dark';
  const vars = { ...blockVars(themeCss, `[data-theme="${t.key}"]`), ...blockVars(glassCss, '[data-glass]'), ...blockVars(glassCss, `[data-glass="${scheme}"]`), ...blockVars(glassCss, `[data-theme="${t.key}"][data-glass="${scheme}"]`) };
  return { scheme, vars, color: (n) => { const v = vars[n], ref = /^var\(--([a-z-]+)\)$/.exec(v || ''); return ref ? hex(vars[ref[1]]) : hex(v); } };
};
const VIEWS = [[412, 915], [915, 412], [1366, 768]];
/** Every page colour of a theme: a 24 x 24 grid over the page, for a phone, a turned phone and a desktop window. */
const pageColours = (scheme, brand) => VIEWS.flatMap(([width, height]) => Array.from({ length: 625 }, (_, i) => Glass.pageColorAt((i % 25) / 24, Math.floor(i / 25) / 24, { scheme, brand, width, height })));
/** The three layers of a slab where its padding lets text begin and end: `inset` is that point's share of the diagonal (the very corner is empty). */
const textLayers = (gradient, inset) => {
  const [start, mid, end] = rgba(gradient);
  const at = (from) => [...mid.slice(0, 3), mid[3] + (from[3] - mid[3]) * (1 - 2 * inset)];
  return [at(start), mid, at(end)];
};
const INSET = { card: 0.08, control: 0.18 }; // a 24 px padding on a 370 x 150 card, an 18 px one on a 110 x 40 button
const worst = (fg, backs) => Math.min(...backs.map((b) => ratio(fg, b)));

describe('Glass contrast (WCAG AA) on the page light', () => {
  for (const t of Theme.list) {
    const { scheme, vars, color } = cssOf(t);
    const page = pageColours(scheme, vars['acc-rgb'].split(',').map(Number));
    const on = (token, inset, backs = page) => backs.flatMap((c) => textLayers(vars[token], inset).map((layer) => over(c, layer)));
    const card = on('surf', INSET.card);
    const surfaces = { page, card, control: on('surf-2', INSET.control), inner: on('surf-2', INSET.control, card), field: on('field', INSET.control), groove: on('field', INSET.control, card), hover: on('hover', INSET.control), solid: [color('solid')] };
    // [colour, where the app writes with it, least ratio]; accent icons and the bin are graphics (3:1)
    const USES = [
      ['text', Object.keys(surfaces), 4.5], ['mute', Object.keys(surfaces), 4.5], ['faint', ['field', 'groove', 'solid'], 4.5],
      ['acc-text', ['page', 'card', 'hover', 'solid'], 4.5], ['acc-text', ['control', 'inner'], 3], ['ok', ['page', 'card', 'hover', 'solid'], 4.5], ['danger', ['page', 'card', 'control', 'solid'], 4.5], ['danger', ['inner'], 3]
    ];

    test(`${t.key} (${scheme}): text, secondary text, placeholders, accent, green and red reach their ratio on the page and on every slab`, () => {
      const failing = [];
      for (const [fg, places, min] of USES) for (const where of places) {
        const r = worst(color(fg), surfaces[where]);
        if (r < min) failing.push(`${fg} on ${where}: ${r.toFixed(2)} < ${min}`);
      }
      assert.deepEqual(failing, []);
    });

    test(`${t.key} (${scheme}): the focus ring reaches 3:1 on the page, and the label of the main button 4.5:1 from its top to its glow`, () => {
      assert.ok(worst(color('ring-base'), page) >= 3, `ring ${worst(color('ring-base'), page).toFixed(2)}`);
      const brand = vars['acc-rgb'].split(',').map(Number);
      const stops = [over(brand, [255, 255, 255, 0.42]), brand, over(brand, [255, 214, 140, 0.75])];
      assert.ok(worst(color('acct'), stops) >= 4.5, `label ${worst(color('acct'), stops).toFixed(2)}`);
      assert.ok(ratio(color('on-danger'), color('danger')) >= 4.5, 'badge');
    });

    test(`${t.key} (${scheme}): floating glass keeps its text readable over the page, and over a black or a white poster`, () => {
      const text = color('float-text'), float = rgba(vars.float)[0], frost = rgba(vars.frost)[0], picked = rgba(vars.picked)[0];
      const glass = [...page, [0, 0, 0], [255, 255, 255]].map((c) => over(c, float));
      assert.ok(worst(text, glass) >= 4.4, `bar ${worst(text, glass).toFixed(2)}`);
      assert.ok(worst(text, page.map((c) => over(over(c, float), picked))) >= 4.5, 'selected tab');
      assert.ok(worst(text, [[0, 0, 0], [255, 255, 255]].map((c) => over(c, frost))) >= 4.5, 'frosted bar');
      // the icon of the selected tab is graphics: 3:1
      assert.ok(worst(color('acc-text'), page.map((c) => over(over(c, float), picked))) >= 3, 'selected icon');
    });
  }
});

describe('Glass page light and lens', () => {
  test('the page follows the given gradient and lights; only the first light leans towards the brand', () => {
    const far = Glass.pageColorAt(0.45, 0, { scheme: 'light', width: 400, height: 400 }).map(Math.round);
    assert.ok(ratio(far, hex('#F6F3FA')) < 1.12, `the page between the lights stays close to its gradient (${far})`);
    assert.deepEqual(Glass.pageColorAt(0.95, 0.04, { scheme: 'light' }).map(Math.round), hex('#FFB79B'));
    const blue = Glass.towardsBrand(hex('#FFB79B'), [56, 189, 248]);
    assert.ok(blue[2] > blue[0], `a blue brand cools the first light (${blue.map(Math.round)})`);
  });

  test('the lens pulls inwards by up to 14 px at the edge, with the square of the closeness, and leaves the middle alone', () => {
    const at = (x, y) => Glass.lensShift(x, y, 396, 68, 34);
    assert.deepEqual(at(198, 34), [0, 0]);
    const top = at(198, 0);
    assert.equal(top[0], 0);
    assert.ok(Math.abs(top[1] - 14) < 1e-9, `at the top edge it takes the colour from 14 px further down (${top})`);
    assert.ok(Math.abs(at(198, 11)[1] - 14 / 4) < 1e-9, 'half way into the bezel: a quarter');
    assert.ok(at(198, 68)[1] < 0 && at(0, 34)[0] > 0 && at(396, 34)[0] < 0, 'every side points inside');
  });
});

describe('Full or simple glass', () => {
  const good = { supported: true, memoryGb: 8, cores: 8, mode: 'auto' };
  const simple = (change) => Boolean(Glass.simpleReason({ ...good, ...change }));

  test('Auto: full on a capable or unknown device, simple below 6 GB, below 6 cores, on low-RAM devices and after slow frames', () => {
    assert.equal(simple({}), false);
    assert.equal(simple({ memoryGb: 0, cores: 0 }), false);
    assert.equal(simple({ memoryGb: 6, cores: 6 }), false);
    for (const weak of [{ memoryGb: 4 }, { cores: 4 }, { lowRam: true }, { slow: true }]) assert.equal(simple(weak), true, JSON.stringify(weak));
  });

  test('the viewer\'s choice wins over the device, but not over battery saver, a missing lens or high contrast', () => {
    assert.equal(simple({ mode: 'full', memoryGb: 2, cores: 2, lowRam: true, slow: true }), false);
    assert.equal(simple({ mode: 'lite' }), true);
    for (const hard of [{ powerSave: true }, { supported: false }, { highContrast: true }]) assert.equal(simple({ mode: 'full', query: '0', ...hard }), true, JSON.stringify(hard));
  });

  test('the frame watch trips after three slow stretches in a row, never for an isolated one, a fast display or a pause', () => {
    const feed = (watch, share, slow, fast = 16.7) => { let hit = false; for (let i = 0; i < 60; i++) hit = watch.push(i < 60 * share ? slow : fast) || hit; return hit; };
    const w = Glass.createFrameWatch();
    assert.deepEqual([feed(w, 0.4, 34), feed(w, 0.4, 34), feed(w, 0.4, 34)], [false, false, true]);
    const broken = Glass.createFrameWatch();
    assert.deepEqual([feed(broken, 0.5, 34), feed(broken, 0.5, 34), feed(broken, 0.1, 34), feed(broken, 0.5, 34), feed(broken, 0.5, 34)], [false, false, false, false, false]);
    const light = Glass.createFrameWatch();
    for (let i = 0; i < 6; i++) assert.equal(feed(light, 0.35, 60), false, 'under 40 %');
    const quick = Glass.createFrameWatch(); // 120 Hz: 17 ms misses two deadlines but is not slow
    for (let i = 0; i < 6; i++) assert.equal(feed(quick, 0.9, 17, 8.3), false);
    const hidden = Glass.createFrameWatch();
    for (let i = 0; i < 400; i++) assert.equal(hidden.push(5000), false);
  });
});

describe('Glass stays where it belongs', () => {
  /** Selectors of a stylesheet, @media and @supports opened. */
  const selectors = (css) => [...strip(css).replace(/@(?:media|supports)[^{]*\{/g, '').matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));

  test('every rule needs the attribute that is only there while Glass is on', () => {
    for (const [file, start] of [['glass', /^(\[data-theme="[a-z]+"\])?\[data-glass(="(light|dark)")?\]/], ['glass-mobile', /^\[data-glass-app="mobile"\]/], ['glass-desktop', /^\[data-glass-app="desktop"\]/]]) {
      const all = selectors(read(`styles/${file}.css`));
      assert.ok(all.length > 10, `${file}: ${all.length} selectors`);
      assert.deepEqual(all.filter((s) => !start.test(s)), [], file);
    }
  });

  test('slabs never blur: a live backdrop-filter exists only on the floating surfaces and the two bands, and simple glass has none', () => {
    const blurred = (css) => [...strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /(?:^|;|\s)backdrop-filter:(?!none)/.test(m[2])).flatMap((m) => m[1].split(',').map((s) => s.trim()));
    assert.deepEqual(blurred(read('styles/glass.css')), []);
    const live = [...blurred(read('styles/glass-mobile.css')), ...blurred(read('styles/glass-desktop.css'))];
    assert.ok(live.length >= 5);
    for (const s of live) {
      assert.match(s, /:not\(\.glass-simple\)/, s);
      assert.match(s, /(\.search|\.m-icon-btn|#rail|::before|::after)$/, s);
    }
  });

  test('the TV package has neither the files nor a reference to them; the phone bundle has both', () => {
    const base = path.join(ROOT, 'tests', '.cache', `glass-stage-${process.pid}`);
    try {
      for (const glass of [true, false]) {
        const out = path.join(base, String(glass));
        stageWeb(out, { glass });
        const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
        for (const file of GLASS_FILES) assert.deepEqual([fs.existsSync(path.join(out, file)), html.includes(file)], [glass, glass], `${file}, glass: ${glass}`);
        assert.equal(html.includes('id="styleSeg"'), glass);
      }
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
    assert.throws(() => withoutGlass('<script src="js/glass.js"></script>'), /outside a glass:start/);
    assert.match(read('build-lg-tv.js'), /stageWeb\(OUT_DIR, \{ glass: false \}\)/);
  });
});
