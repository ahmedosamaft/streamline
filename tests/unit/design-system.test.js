'use strict';
/* Design system pure logic: theme registry + legacy-key migration (js/theme.js), the UI kit helpers (js/ui-kit.js) and the
 * rendering profile switch (Platform.fx in js/platform.js). Also keeps tokens.css, the theme registry and index.html in sync. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadScripts, memoryStorage, ROOT } = require('../helpers/load-script');

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const Theme = require(path.join(ROOT, 'js/theme.js'));
const UI = require(path.join(ROOT, 'js/ui-kit.js'));

describe('Theme registry', () => {
  test('every theme has a unique key, a name, three gradient stops and swatch colours', () => {
    const keys = Theme.list.map((t) => t.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const t of Theme.list) {
      assert.ok(t.name && /^[A-Z]/.test(t.name), `${t.key} has a display name`);
      assert.equal(t.g.length, 3, `${t.key} gradient`);
      for (const c of [...t.g, t.bg, t.surf]) assert.match(c, /^#[0-9A-F]{6}$/i, `${t.key} colour ${c}`);
    }
    assert.equal(Theme.list.filter((t) => t.light).length, 1, 'exactly one light theme');
  });

  test('themes are named after the product, not after other products', () => {
    const names = Theme.list.map((t) => t.name.toLowerCase());
    for (const banned of ['youtube', 'netflix', 'twitch', 'spotify', 'ocean', 'yt']) assert.equal(names.some((n) => n.includes(banned)), false, banned);
    assert.equal(Theme.defaultKey, 'ember');
  });

  test('keys stored by earlier versions resolve to the closest current theme', () => {
    assert.deepEqual(
      Object.fromEntries(['yt-dark', 'yt-light', 'netflix', 'twitch', 'spotify', 'ocean'].map((k) => [k, Theme.resolve(k)])),
      { 'yt-dark': 'ember', 'yt-light': 'daylight', netflix: 'noir', twitch: 'orchid', spotify: 'jade', ocean: 'tide' }
    );
    for (const target of Object.values(Theme.legacy)) assert.ok(Theme.get(target), `${target} exists`);
  });

  test('current keys resolve to themselves; anything else, including prototype names, resolves to nothing', () => {
    for (const t of Theme.list) assert.equal(Theme.resolve(t.key), t.key);
    for (const bad of ['', 'nope', null, undefined, 5, {}, 'constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(Theme.resolve(bad), null, String(bad));
  });

  test('tokens.css declares exactly the registered themes', () => {
    const css = read('styles/tokens.css');
    const declared = [...css.matchAll(/\[data-theme="([a-z-]+)"\]/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(declared)].sort(), Theme.list.map((t) => t.key).sort());
  });
});

describe('Theme at startup (browser-like environment)', () => {
  const boot = ({ stored, search = '', light = false } = {}) => {
    const localStorage = memoryStorage();
    if (stored !== undefined) localStorage.setItem('theme', stored);
    const dataset = {};
    const meta = { content: '', setAttribute(k, v) { if (k === 'content') this.content = v; } };
    const win = loadScripts(['js/theme.js'], {
      localStorage,
      location: { search },
      matchMedia: () => ({ matches: light }),
      document: { documentElement: { dataset }, querySelector: () => meta, getElementById: () => null, createElement: () => ({}) }
    });
    return { Theme: win.Theme, dataset, meta, localStorage };
  };

  test('first run follows the OS colour scheme', () => {
    assert.equal(boot().dataset.theme, 'ember');
    assert.equal(boot({ light: true }).dataset.theme, 'daylight');
  });

  test('a stored legacy key is migrated and written back under the new key (JSON or bare string)', () => {
    const a = boot({ stored: JSON.stringify('netflix') });
    assert.equal(a.dataset.theme, 'noir');
    assert.equal(JSON.parse(a.localStorage.getItem('theme')), 'noir');
    assert.equal(boot({ stored: 'twitch' }).dataset.theme, 'orchid');
  });

  test('an unknown stored value falls back to the OS-based default', () => {
    assert.equal(boot({ stored: JSON.stringify('mystery') }).dataset.theme, 'ember');
  });

  test('?theme= overrides what is stored, and the browser theme-color follows the applied theme', () => {
    const b = boot({ stored: JSON.stringify('noir'), search: '?theme=jade' });
    assert.equal(b.dataset.theme, 'jade');
    assert.equal(b.meta.content, '#071310');
    assert.equal(boot({ stored: JSON.stringify('noir'), search: '?theme=bogus' }).dataset.theme, 'noir');
  });

  test('apply() rejects junk and survives storage that throws', () => {
    const win = loadScripts(['js/theme.js'], { localStorage: { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } }, location: { search: '' } });
    assert.equal(win.Theme.apply('???'), 'ember');
    assert.equal(win.Theme.apply('tide'), 'tide');
  });
});

describe('UI kit text helpers', () => {
  test('hue is stable, case/space-insensitive and within the colour wheel', () => {
    assert.equal(UI.hue('The Last Horizon'), UI.hue('  the last horizon '));
    for (const n of ['a', 'ظل القمر', '', null, undefined, 'x'.repeat(500)]) { const h = UI.hue(n); assert.ok(h >= 0 && h < 360 && Number.isInteger(h), String(n)); }
    assert.notEqual(UI.hue('Alpha'), UI.hue('Omega'));
  });

  test('hueClass buckets the hue into the 24 static classes the stylesheet defines', () => {
    for (const n of ['a', 'ظل القمر', '', null, undefined, 'x'.repeat(500), 'The Last Horizon']) assert.match(UI.hueClass(n), /^hu(\d|1\d|2[0-3])$/, String(n));
    assert.equal(UI.hueClass('The Last Horizon'), UI.hueClass('  the last horizon '));
    const css = read('styles/app.css');
    for (let i = 0; i < 24; i++) assert.ok(css.includes(`.hu${i}{background:linear-gradient(`), `.hu${i} is defined`);
    assert.equal(new Set(Array.from({ length: 600 }, (_, i) => UI.hueClass(`Title ${i}`))).size, 24, 'every bucket gets used');
  });

  test('dir follows the first letter, ignoring digits, punctuation and brackets', () => {
    const cases = [['The Last Horizon', 'ltr'], ['ظل القمر', 'rtl'], ['(2024) ليلة', 'rtl'], ['123 ظل', 'rtl'], ['Ahlan | أهلا', 'ltr'], ['שלום', 'rtl'], ['', 'ltr'], [null, 'ltr'], ['2024', 'ltr'], ['—  — ', 'ltr']];
    for (const [text, want] of cases) assert.equal(UI.dir(text), want, JSON.stringify(text));
  });

  test('initials: acronyms stay whole, articles are skipped, Arabic uses the first letters without "ال"', () => {
    assert.equal(UI.initials('The Last Horizon'), 'LH');
    assert.equal(UI.initials('MBC 1'), 'MBC');
    assert.equal(UI.initials('Up'), 'Up');
    assert.equal(UI.initials('ظل القمر'), 'ظق');
    assert.equal(UI.initials('Midnight   in    Cairo'), 'MC');
    assert.equal(UI.initials('Supercalifragilistic'), 'S');
    for (const empty of ['', '   ', '...', null, undefined]) assert.equal(UI.initials(empty), '?', JSON.stringify(empty));
  });

  test('initials: provider country tags and leading flags/emoji are not part of the monogram, Arabic stays whole', () => {
    const cases = [
      ['AR| قناة الجزيرة', 'قج'], ['|AR| MBC 1', 'MBC'], ['EG | مسلسلات مصرية', 'مم'], ['UK: BBC One', 'BBC'], ['US - CNN International', 'CNN'],
      ['AR|الجزيرة', 'ج'], ['★ AR| ★ الجزيرة', 'ج'],           // a tag without a space, a tag behind a symbol; a single Arabic word without its article
      ['🇪🇬 Nile TV', 'NT'], ['Nile 📺 TV', 'NT'], ['📺 Sports 1', 'S1'], ['⚽ beIN Sports', 'BS'], // flags and emoji never become letters
      ['الْجَزِيرَة', 'ج'],                                      // diacritics after the article do not leave a floating mark
      ['MBC-1', 'MBC'], ['HBO-2', 'HBO'], ['24/7 Cinema', '24'], // a hyphen inside a name is not a tag
      ['AR|', '?'], ['🇪🇬', '?'], ['|||', '?'],
      ['The Last Horizon', 'LH'], ['ظل القمر', 'ظق']             // unchanged
    ];
    for (const [name, want] of cases) {
      const got = UI.initials(name);
      assert.equal(got, want, JSON.stringify(name));
      assert.ok(!/[\u{1F1E6}-\u{1F1FF}]|\p{Extended_Pictographic}|\p{M}/u.test(got[0] || '') && !/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(got), `${JSON.stringify(name)} -> ${got}: no symbol glyph and no mark first`);
    }
    // two channels of one country get different monograms (the tag used to turn both into "AR")
    assert.notEqual(UI.initials('AR| قناة الجزيرة'), UI.initials('AR| MBC 1'));
  });

  test('esc neutralises markup and tolerates null', () => {
    assert.equal(UI.esc('<img src=x onerror="a()">&\''), '&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;');
    assert.equal(UI.esc(null), '');
    assert.equal(UI.esc(0), '0');
  });

  test('ratingValue shows one decimal for real ratings and nothing otherwise', () => {
    assert.deepEqual(['7.3', '7', 7.25, ' 8.0 '].map(UI.ratingValue), ['7.3', '7.0', '7.3', '8.0']);
    for (const none of ['', '0', 0, 'abc', null, undefined, '-1']) assert.equal(UI.ratingValue(none), '', String(none));
  });
});

describe('UI kit image hooks', () => {
  const setup = ({ bodyClasses = [] } = {}) => {
    const handlers = {};
    const frames = [];
    UI.watchImages({
      body: { classList: { contains: (c) => bodyClasses.includes(c) } },
      defaultView: { requestAnimationFrame: (fn) => frames.push(fn) },
      addEventListener: (type, fn) => { handlers[type] = fn; }
    });
    const make = (inThumb = true) => {
      const classes = new Set(), parentClasses = new Set();
      const img = { tagName: 'IMG', classes, parentClasses, removed: false, remove() { this.removed = true; }, classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) } };
      img.parentElement = { classList: { contains: (c) => inThumb && c === 'thumb', add: (c) => parentClasses.add(c) } };
      return img;
    };
    return { handlers, make, frames };
  };

  test('a picture that failed falls back to the generated placeholder', () => {
    const { handlers, make } = setup();
    const img = make();
    handlers.error({ target: img });
    assert.ok(img.parentClasses.has('nop') && img.removed);
    const other = make(false);
    handlers.error({ target: other });
    assert.ok(!other.removed && other.parentClasses.size === 0, 'images outside a thumbnail are left alone');
  });

  test('a card whose thumbnail carries no monogram gets one made from its title when the picture fails; a thumbnail that has one keeps it', () => {
    const { handlers } = setup();
    const fail = (dataset, title) => {
      const classes = new Set();
      const card = { querySelector: (sel) => (sel === 'b' ? { textContent: title } : null) };
      const thumb = { dataset, classList: { contains: (c) => c === 'thumb', add: (c) => classes.add(c) }, closest: (sel) => (sel === '.ch' ? card : null) };
      const img = { tagName: 'IMG', parentElement: thumb, removed: false, remove() { this.removed = true; }, classList: { contains: () => false } };
      handlers.error({ target: img });
      return { classes, img };
    };
    const lazy = {};
    const { classes, img } = fail(lazy, 'The Last Horizon');
    assert.equal(lazy.ini, 'LH');
    assert.ok(classes.has('nop') && img.removed, 'and the placeholder takes over as before');
    const arabic = {};
    fail(arabic, 'AR| قناة الجزيرة');
    assert.equal(arabic.ini, UI.initials('AR| قناة الجزيرة'), 'the same monogram the markup used to carry');
    const kept = { ini: 'E12' };
    fail(kept, 'An episode title');
    assert.equal(kept.ini, 'E12');
    // a fake without a card around it (or without a dataset) still falls back, whatever it lacks
    const alone = { dataset: {}, classList: { contains: (c) => c === 'thumb', add() {} }, closest: () => null };
    assert.doesNotThrow(() => handlers.error({ target: { tagName: 'IMG', parentElement: alone, remove() {}, classList: { contains: () => false } } }));
    assert.equal(alone.dataset.ini, UI.initials(''));
  });

  test('a hero poster that failed is dropped, so the hero shows its gradient instead of a broken-image box', () => {
    const { handlers, make } = setup();
    const poster = make(false);
    poster.classes.add('hero-poster');
    handlers.error({ target: poster });
    assert.equal(poster.removed, true);
  });

  test('a desktop with full effects fades only the first pictures of a burst in, all of them in one animation frame', () => {
    const { handlers, make, frames } = setup();
    const burst = (t0, n) => Array.from({ length: n }, (_, i) => { const img = make(); handlers.load({ target: img, timeStamp: t0 + i }); return img; });
    const first = burst(1000, 20);
    assert.ok(first.every((img) => img.classes.size === 0), 'nothing is touched while the pictures arrive');
    assert.equal(frames.length, 1, 'one frame for the whole burst');
    frames.shift()();
    assert.equal(first.filter((img) => img.classes.has('fi')).length, 8, 'the 8 first fade; the other 12 simply appear');
    const later = burst(5000, 3);
    frames.shift()();
    assert.ok(later.every((img) => img.classes.has('fi')), 'a late picture (a new burst) fades in again');
    const stray = make(false);
    handlers.load({ target: stray, timeStamp: 6000 });
    assert.equal(frames.length, 0);
    assert.equal(stray.classes.size, 0);
  });

  test('a phone, a TV or a lite desktop never touches a loaded picture (it is visible as soon as it loads)', () => {
    for (const bodyClasses of [['mobile'], ['fx-lite'], ['tv-mode', 'fx-lite']]) {
      const { handlers, make, frames } = setup({ bodyClasses });
      const img = make();
      handlers.load({ target: img, timeStamp: 1000 });
      assert.equal(frames.length, 0, bodyClasses.join(' '));
      assert.equal(img.classes.size, 0, bodyClasses.join(' '));
    }
  });
});

describe('UI kit badges', () => {
  const NOW = Date.UTC(2026, 5, 1);
  const secs = (daysAgo) => NOW / 1000 - daysAgo * 86400;

  test('4K is detected as a word, in the name or the group, never inside another word', () => {
    for (const t of ['Movie 4K', 'Movie UHD', 'Movie 2160p', '4K | Premieres', 'movie (4k)']) assert.equal(UI.flags({ name: t }, NOW).k4, true, t);
    assert.equal(UI.flags({ name: 'x', group: '4K | Premieres' }, NOW).k4, true);
    for (const t of ['4Kids Club', 'Super4K', 'Room 14K', 'Plain']) assert.equal(UI.flags({ name: t }, NOW).k4, false, t);
  });

  test('NEW needs a recent provider timestamp (3 weeks), never a future or missing one', () => {
    assert.equal(UI.flags({ added: secs(3) }, NOW).isNew, true);
    assert.equal(UI.flags({ added: secs(20) }, NOW).isNew, true);
    assert.equal(UI.flags({ added: secs(22) }, NOW).isNew, false);
    assert.equal(UI.flags({ added: secs(-5) }, NOW).isNew, false);
    assert.equal(UI.flags({}, NOW).isNew, false);
    assert.equal(UI.flags(null, NOW).isNew, false);
  });

  test('badges are for movies and series only', () => {
    assert.match(UI.badgesHtml({ kind: 'vod', name: 'X 4K', added: secs(1) }, NOW), /bdg new.*bdg k4/);
    assert.equal(UI.badgesHtml({ kind: 'vod', name: 'Plain' }, NOW), '');
    assert.equal(UI.badgesHtml({ kind: 'live', name: 'CH 4K' }, NOW), '');
    assert.equal(UI.badgesHtml({ kind: 'episode', name: 'S01 4K' }, NOW), '');
    assert.equal(UI.badgesHtml(null, NOW), '');
  });
});

describe('UI kit markup builders', () => {
  test('state() escapes text, keeps action markup, and the root keeps .empty for D-pad focus', () => {
    const html = UI.state({ icon: 'search', title: '<b>x</b>', text: 'a & b', actions: ['<button class="pill" data-jump="vod">Go</button>'], tone: 'error' });
    assert.match(html, /^<div class="empty state error">/);
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.match(html, /a &amp; b/);
    assert.match(html, /<button class="pill" data-jump="vod">Go<\/button>/);
    assert.match(html, /href="#i-search"/);
  });

  test('state() can draw the animated brand streamlines instead of an icon', () => {
    const html = UI.state({ art: 'streams', title: 'Welcome' });
    assert.equal((html.match(/<rect /g) || []).length, 7);
    assert.equal(html.includes('state-text'), false);
    assert.equal(html.includes('state-actions'), false);
  });

  test('the streamline mark has seven bars growing to a tip, each with a stagger index', () => {
    const svg = UI.streams('big');
    const widths = [...svg.matchAll(/width="(\d+)" height="30"/g)].map((m) => Number(m[1]));
    assert.deepEqual(widths, [76, 148, 220, 262, 220, 148, 76]);
    assert.deepEqual([...svg.matchAll(/--i:(\d)/g)].map((m) => Number(m[1])), [0, 1, 2, 3, 4, 5, 6]);
    assert.match(svg, /class="streams big"/);
  });

  test('chips: the name sits in its own bidi-isolated element (clipped by CSS), the count stays a separate span, long names get a tooltip', () => {
    assert.equal(UI.chip('data-g="All"', 'All', 119, { on: true }), '<button class="g on" data-g="All"><bdi class="gn" dir="auto">All</bdi><span>119</span></button>');
    assert.equal(UI.chip('data-sn="Season 1"', 'Season 1', 0, { zero: true }), '<button class="g zero" data-sn="Season 1"><bdi class="gn" dir="auto">Season 1</bdi><span>0</span></button>');
    const long = UI.chip('data-g="x"', 'x'.repeat(40), 3);
    assert.ok(long.includes(` title="${'x'.repeat(40)}"`), 'a long name is available in full as a tooltip');
    const nasty = UI.chip('data-g="a"', '<b>"&</b>', 0);
    assert.ok(!nasty.includes('<b>') && nasty.includes('&lt;b&gt;&quot;&amp;&lt;/b&gt;'), nasty);
    assert.equal(UI.chip('data-g="n"', null, 1), '<button class="g" data-g="n"><bdi class="gn" dir="auto"></bdi><span>1</span></button>');
  });

  test('the corrected-search hint isolates the term (any script), escapes it, and is empty without a correction', () => {
    const withTerm = (term) => Object.defineProperty([], 'corrected', { value: term });
    const html = UI.correctedHint(withTerm('ليل <القاهرة>'));
    assert.match(html, /^<p class="hint" role="status">/);
    assert.ok(html.includes('Showing results for <bdi dir="auto">ليل &lt;القاهرة&gt;</bdi>'), html);
    for (const none of [[], null, undefined, withTerm('')]) assert.equal(UI.correctedHint(none), '');
  });

  test('skeletons announce themselves to screen readers and match the layout they stand for', () => {
    assert.match(UI.skeleton('home', 'Loading <movies>'), /role="status"><span class="sr">Loading &lt;movies&gt;<\/span>/);
    assert.equal((UI.skeleton('grid').match(/sk-card/g) || []).length, 14);
    assert.ok(UI.skeleton('home').includes('sk-hero'));
    assert.equal(UI.skeleton('live').includes('sk-hero'), false);
    assert.ok(UI.skeleton('live').includes('sk-card wide'));
    assert.equal((UI.skeleton('list').match(/sk-line/g) || []).length, 7);
  });
});

describe('Platform.fx (visual effects profile)', () => {
  const desktopUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const webosUA = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.129 Safari/537.36 WebAppManager';
  const androidUA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const boot = ({ ua = desktopUA, memory, cores, search = '', stored, tvMode } = {}) => {
    const localStorage = memoryStorage();
    if (stored !== undefined) localStorage.setItem('fx', JSON.stringify(stored));
    if (tvMode !== undefined) localStorage.setItem('tvMode', tvMode);
    const toggles = [];
    const body = { classList: { toggle: (name, on) => toggles.push([name, on]) } };
    const win = loadScripts(['js/events.js', 'js/platform.js'], {
      navigator: { userAgent: ua, deviceMemory: memory, hardwareConcurrency: cores },
      location: { search },
      localStorage,
      document: { body, getElementById: () => null, createElement: () => ({}) }
    });
    return { win, fx: win.Platform.fx, toggles, localStorage };
  };
  const classesAfterBoot = (opts) => Object.fromEntries(boot(opts).toggles.filter(([name]) => name !== 'fx-lite'));

  test('the platform classes are on <body> from the first line of the page (TV, phone, desktop; stored TV-mode choice; default on)', () => {
    assert.deepEqual(classesAfterBoot({ ua: webosUA }), { mobile: false, 'tv-mode': true });
    assert.deepEqual(classesAfterBoot({ ua: androidUA }), { mobile: true, 'tv-mode': false });
    assert.deepEqual(classesAfterBoot({}), { mobile: false, 'tv-mode': true }, 'TV mode is on by default, as app.js reads it');
    assert.deepEqual(classesAfterBoot({ tvMode: 'false' }), { mobile: false, 'tv-mode': false }, 'the stored choice wins on a desktop');
    assert.deepEqual(classesAfterBoot({ tvMode: 'false', search: '?tv=1' }), { mobile: false, 'tv-mode': true }, '?tv=1 forces it');
    assert.deepEqual(classesAfterBoot({ ua: webosUA, tvMode: 'false' }), { mobile: false, 'tv-mode': true }, 'a real TV is always in TV mode');
    assert.deepEqual(classesAfterBoot({ ua: androidUA, tvMode: 'true' }), { mobile: true, 'tv-mode': false }, 'a phone never is');
    assert.deepEqual(classesAfterBoot({ tvMode: '{broken' }), { mobile: false, 'tv-mode': true }, 'a damaged value falls back to the default');
    assert.equal(boot({ ua: webosUA }).toggles.at(-1)[0], 'fx-lite', 'the effects class is applied last');
  });

  test('without a <body> yet (script in <head>, or a bare test document) nothing throws', () => {
    for (const document of [{}, { body: null, addEventListener() {} }, { body: {} }]) assert.doesNotThrow(() => loadScripts(['js/platform.js'], { document }));
  });

  test('auto: TVs, small-memory and few-core devices get lite; capable machines get full', () => {
    assert.equal(boot({ ua: webosUA, memory: 8, cores: 8 }).fx.lite, true);
    assert.equal(boot({ memory: 2, cores: 8 }).fx.lite, true);
    assert.equal(boot({ memory: 8, cores: 4 }).fx.lite, true);
    assert.equal(boot({ memory: 8, cores: 8 }).fx.lite, false);
    assert.equal(boot({}).fx.lite, false, 'unknown hardware is treated as capable');
  });

  test('the user choice beats auto detection, and ?lite= beats the user choice', () => {
    assert.equal(boot({ ua: webosUA, stored: 'full' }).fx.lite, false);
    assert.equal(boot({ memory: 1, stored: 'full' }).fx.lite, false);
    assert.equal(boot({ memory: 8, cores: 8, stored: 'lite' }).fx.lite, true);
    assert.equal(boot({ memory: 8, cores: 8, stored: 'full', search: '?lite=1' }).fx.lite, true);
    assert.equal(boot({ ua: webosUA, stored: 'lite', search: '?lite=0' }).fx.lite, false);
  });

  test('wantsLite is a pure function of its inputs', () => {
    const { wantsLite } = boot().fx;
    assert.equal(wantsLite({ mode: 'auto', profileId: 'tv' }), true);
    assert.equal(wantsLite({ mode: 'auto', profileId: 'mobile', memory: 4, cores: 8 }), false);
    assert.equal(wantsLite({ mode: 'lite', profileId: 'desktop' }), true);
    assert.equal(wantsLite({ mode: 'full', profileId: 'tv', memory: 1 }), false);
    assert.equal(wantsLite({ query: '1', mode: 'full' }), true);
    assert.equal(wantsLite({ query: '0', mode: 'lite' }), false);
    assert.equal(wantsLite(), false);
  });

  test('the fx-lite class is applied to <body> at startup and whenever the mode changes', () => {
    const { fx, toggles, win } = boot({ memory: 8, cores: 8 });
    assert.deepEqual(toggles.at(-1), ['fx-lite', false]);
    const events = [];
    win.Events.on('fx:change', (e) => events.push(e));
    fx.set('lite');
    assert.deepEqual(toggles.at(-1), ['fx-lite', true]);
    assert.deepEqual(JSON.parse(JSON.stringify(events)), [{ mode: 'lite', lite: true }]);
    fx.set('full');
    assert.deepEqual(toggles.at(-1), ['fx-lite', false]);
  });

  test('the choice is remembered; junk and unknown modes are ignored; broken storage does not throw', () => {
    const { fx, localStorage } = boot();
    fx.set('lite');
    assert.equal(JSON.parse(localStorage.getItem('fx')), 'lite');
    fx.set('turbo');
    assert.equal(fx.mode, 'lite');
    assert.equal(boot({ stored: 'turbo' }).fx.mode, 'auto');
    const win = loadScripts(['js/platform.js'], { localStorage: { getItem() { throw new Error('x'); }, setItem() { throw new Error('y'); } } });
    assert.equal(win.Platform.fx.mode, 'auto');
    assert.doesNotThrow(() => win.Platform.fx.set('lite'));
  });

  test('every profile caps the cards of one grid at 500; only the TV caps search results lower (each letter redraws them)', () => {
    const { PROFILES } = boot().win.Platform;
    for (const [id, profile] of Object.entries(PROFILES)) assert.equal(profile.gridCap, 500, `${id} grid cap`);
    assert.equal(PROFILES.desktop.searchCap, 500);
    assert.equal(PROFILES.mobile.searchCap, 500);
    assert.ok(PROFILES.tv.searchCap < 500 && PROFILES.tv.searchCap >= 60, `tv search cap ${PROFILES.tv.searchCap}`);
  });
});

describe('Theme contrast (WCAG)', () => {
  const css = read('styles/tokens.css');
  const hex = (h) => { const s = h.replace('#', ''); const full = s.length === 3 ? s.replace(/./g, (c) => c + c) : s; return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)); };
  const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const ratio = (a, b) => { const [hi, lo] = [lum(hex(a)), lum(hex(b))].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };

  // Theme variables: the shared :root block first, then each [data-theme] block on top of it.
  const grab = (block) => Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):(#[0-9A-Fa-f]{3,6})/g)].map((m) => [m[1], m[2]]));
  const base = grab(css.match(/:root\{([\s\S]*?)\n\}/)[1]);
  const themes = Object.fromEntries([...css.matchAll(/(?::root,)?\[data-theme="([a-z]+)"\](?:,[^{]*)?\{([\s\S]*?)\n\}/g)].map((m) => {
    const vars = { ...base, ...grab(m[2]) };
    vars.ring = /--ring-base:var\(--acc\)/.test(m[2]) ? vars.acc : vars.g2;
    return [m[1], vars];
  }));

  const PAIRS = [
    // [label, foreground, background, minimum ratio]
    ['text on the page', 'text', 'bg', 7], ['text on cards and panels', 'text', 'surf', 7], ['text on hover', 'text', 'hover', 4.5],
    ['muted text on the page', 'mute', 'bg', 4.5], ['muted text on panels', 'mute', 'surf', 4.5], ['muted text on raised panels', 'mute', 'surf-2', 4.5], ['muted text on hover', 'mute', 'hover', 4.5],
    ['placeholder text', 'faint', 'bg', 3],
    ['accent text on the page', 'acc-text', 'bg', 4.5], ['accent text on panels', 'acc-text', 'surf', 4.5], ['accent text on raised panels', 'acc-text', 'surf-2', 4.5],
    ['button label on the gradient start', 'acct', 'g1', 4.5], ['button label on the gradient middle', 'acct', 'g2', 4.5], ['button label on the gradient end', 'acct', 'g3', 4.5], ['button label on the accent', 'acct', 'acc', 4.5],
    ['error text', 'danger', 'bg', 4.5], ['success text on panels', 'ok', 'surf', 4.5],
    ['LIVE badge text', null, 'live', 4.5, '#FFFFFF'],
    ['focus ring against the page', 'ring', 'bg', 3]
  ];

  test('there are six themes to check, parsed from tokens.css', () => {
    assert.deepEqual(Object.keys(themes).sort(), Theme.list.map((t) => t.key).sort());
  });

  // body.tv-mode may restate --ring; the ring has to pass on the TV too (it is the only thing that says where the remote is).
  const tvBlock = (css.match(/body\.tv-mode\{([\s\S]*?)\n\}/) || [])[1] || '';
  const tvRingExpr = ((tvBlock.match(/--ring:([^;}\n]+)/) || [])[1] || '').trim();
  const ringOnTv = (v) => {
    if (!tvRingExpr) return v.ring; // the TV scale leaves the theme's own ring alone
    if (tvRingExpr === 'var(--g2)') return v.g2;
    if (tvRingExpr === 'var(--acc)') return v.acc;
    if (tvRingExpr === 'var(--ring-base,var(--g2))') return v.ring;
    throw new Error(`the TV ring "${tvRingExpr}" is not understood by this test`);
  };

  for (const key of Theme.list.map((t) => t.key)) {
    test(`${key}: every text, badge and focus pair meets its WCAG ratio`, () => {
      const v = themes[key];
      const failing = [];
      for (const [label, fg, bg, min, fixedFg] of PAIRS) {
        const r = ratio(fixedFg || v[fg], v[bg]);
        if (!(r >= min)) failing.push(`${label}: ${r.toFixed(2)} < ${min} (${fixedFg || v[fg]} on ${v[bg]})`);
      }
      assert.deepEqual(failing, []);
    });
    test(`${key}: the TV focus ring meets 3:1 against the page too (the TV scale must not swap it for a weaker colour)`, () => {
      const v = themes[key];
      const colour = ringOnTv(v);
      const r = ratio(colour, v.bg);
      assert.ok(r >= 3, `TV ring ${colour} on ${v.bg}: ${r.toFixed(2)} < 3`);
    });
  }
});

describe('Stylesheets and markup stay consistent', () => {
  const css = ['tokens', 'app', 'player', 'mobile', 'glass', 'glass-mobile', 'glass-desktop'].map((n) => [n, read(`styles/${n}.css`)]);
  const all = css.map(([, text]) => text).join('\n');

  test('every var(--x) without a fallback is defined by a stylesheet, or set by the scripts that own it', () => {
    const SET_BY_SCRIPTS = new Set(['h', 'p', 'i', 'a', 'a2', 'b', 's', 'sub-bg', 'sub-fg', 'sub-sz', 'sub-shadow']);
    const defined = new Set([...all.matchAll(/(?:^|[{;\s])--([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    const used = [...all.matchAll(/var\(--([a-z0-9-]+)\s*(,)?/g)].filter((m) => !m[2]).map((m) => m[1]);
    const missing = [...new Set(used)].filter((n) => !defined.has(n) && !SET_BY_SCRIPTS.has(n));
    assert.deepEqual(missing, [], `undefined custom properties: ${missing.join(', ')}`);
  });

  test('no stylesheet hard-codes a competitor-style red/black palette for text or surfaces', () => {
    assert.equal(/#ff0000|#e50914|#0f0f0f/i.test(all), false);
  });

  // Before Chromium 122 (webOS 25 ships 120) ::backdrop does not inherit custom properties from :root: a var() in its rule is invalid
  // there and the scrim is transparent. So every variable a ::backdrop rule uses has to be declared on ::backdrop itself.
  const rulesOf = (text) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
  const backdropGaps = (text) => {
    const rules = rulesOf(text).filter((r) => /::backdrop/.test(r.selector));
    const declared = new Set(rules.flatMap((r) => [...r.body.matchAll(/(?:^|;)\s*--([a-z0-9-]+)\s*:/g)].map((m) => m[1])));
    return [...new Set(rules.flatMap((r) => [...r.body.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1])))].filter((n) => !declared.has(n));
  };

  test('::backdrop rules only use custom properties that are declared on ::backdrop (it sees no :root variables on webOS 25)', () => {
    assert.deepEqual(backdropGaps('dialog::backdrop{background:rgba(var(--ink-rgb),.5)}'), ['ink-rgb'], 'the check reports an undeclared variable');
    assert.deepEqual(backdropGaps('::backdrop{--ink-rgb:1,2,3}dialog::backdrop{background:rgba(var(--ink-rgb),.5)}'), []);
    assert.deepEqual(backdropGaps(all), [], 'a ::backdrop rule uses a variable that is not declared on ::backdrop');
    assert.ok(rulesOf(all).filter((r) => /::backdrop/.test(r.selector) && /var\(--/.test(r.body)).length >= 2, 'the dialog scrim and the phone page backdrop are checked');
  });

  test('every theme declares its page colour on ::backdrop too, so the phone page backdrop and each scrim follow the theme', () => {
    const rules = rulesOf(read('styles/tokens.css'));
    for (const t of Theme.list) {
      const block = rules.find((r) => r.selector.includes(`[data-theme="${t.key}"]`) && /::backdrop/.test(r.selector));
      assert.ok(block && /(?:^|;)\s*--bg:/.test(block.body), `${t.key}: no --bg declared on ::backdrop`);
    }
  });

  test('stylesheets are linked tokens-first, then mobile, then Glass, and the theme/ui scripts load in the head', () => {
    const html = read('index.html');
    const order = ['tokens', 'app', 'player', 'mobile', 'glass', 'glass-mobile', 'glass-desktop'].map((n) => html.indexOf(`styles/${n}.css`));
    assert.ok(order.every((i) => i > 0), 'every stylesheet is linked');
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'tokens < app < player < mobile < glass');
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.includes('js/theme.js') && head.includes('js/ui-kit.js'));
    assert.ok(head.indexOf('js/theme.js') > head.indexOf('styles/mobile.css'), 'theme.js runs after the CSS is linked, before first paint');
  });

  test('every selector in mobile.css is scoped to body.mobile (plus the one default-hidden page bar)', () => {
    // Brace-aware: @media blocks are searched, @keyframes bodies are skipped.
    const selectorsOf = (text) => {
      const found = [];
      let i = 0;
      while (i < text.length) {
        const open = text.indexOf('{', i);
        if (open < 0) break;
        const header = text.slice(i, open).trim();
        let depth = 1, j = open + 1;
        while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
        const body = text.slice(open + 1, j - 1);
        if (header.startsWith('@media') || header.startsWith('@supports')) found.push(...selectorsOf(body));
        else if (!header.startsWith('@')) found.push(...header.split(',').map((s) => s.trim()).filter(Boolean));
        i = j;
      }
      return found;
    };
    const selectors = selectorsOf(read('styles/mobile.css').replace(/\/\*[\s\S]*?\*\//g, ''));
    assert.ok(selectors.length > 100, `parsed ${selectors.length} selectors`);
    assert.deepEqual(selectors.filter((s) => !s.startsWith('body.mobile') && s !== '.page-bar'), []);
  });

  test('thumbnail rules stay cheap to resolve: no per-element custom properties, pseudo-elements only on .nop', () => {
    const text = all.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/--tw\b|--k-ic\b/.test(text), false, 'card widths and kind icons are plain declarations');
    const preludes = [...text.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
    const pseudo = preludes.filter((s) => /\.thumb\b/.test(s) && /::(before|after)/.test(s));
    assert.ok(pseudo.length >= 4, `found ${pseudo.length} thumbnail pseudo-element rules`);
    assert.deepEqual(pseudo.filter((s) => !s.includes('.nop')), [], 'a picture that loaded never resolves ::before/::after');
  });

  test('a card that skips its contents keeps more room around its poster than the focus ring takes, and only skips where its estimate is calibrated', () => {
    const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
    const app = strip(read('styles/app.css')), mobile = strip(read('styles/mobile.css')), tokens = strip(read('styles/tokens.css'));
    // the ring is drawn as stacked box-shadows around the poster: its reach is the largest spread
    const ring = app.match(/#list \.ch\.card\.tv-focus \.thumb\{[^}]*box-shadow:([^};]*)/)[1];
    const reach = Math.max(...[...ring.matchAll(/0 0 0 (\d+)px/g)].map((m) => Number(m[1])));
    assert.ok(reach >= 8, `the ring reaches ${reach}px`);
    const pad = Number(tokens.match(/body\.tv-mode\{[^}]*--card-cv-pad:(\d+)px/)[1]);
    assert.ok(pad >= reach, `a card keeps ${pad}px around its poster, the focus ring reaches ${reach}px`);
    // content-visibility on cards: the TV rule is for lite effects at 1080p, the phone rule lives in mobile.css (the scoping test checks its selectors)
    const skipping = (text) => [...text.matchAll(/([^{}]+)\{[^{}]*content-visibility:auto[^{}]*\}/g)].map((m) => m[1].trim()).filter((s) => /\.ch\.card/.test(s));
    assert.deepEqual(skipping(app), ['body.tv-mode.fx-lite #list .card-grid .ch.card'], 'the TV skips grid cards, and only with lite effects (the glow of the ring would be cut)');
    assert.deepEqual(skipping(mobile), ['body.mobile #list .card-grid .ch.card'], 'the cards of a strip are not skipped: a strip is as tall as its tallest card');
    assert.match(app, /@media \(min-width:1900px\) and \(max-width:1940px\)\{\s*@supports \(contain-intrinsic-block-size:auto 1px\)\{\s*body\.tv-mode\.fx-lite #list \.card-grid \.ch\.card\{/, 'the TV estimates are calibrated for the 1080p window');
  });

  test('<body> starts as "no media" and platform.js is its first child, so the platform classes land before any markup is laid out', () => {
    const html = read('index.html');
    assert.match(html, /<body class="no-media">\s*<script src="js\/platform\.js"><\/script>/);
    assert.equal((html.match(/js\/platform\.js/g) || []).length, 1, 'loaded once');
  });

  test('long unbroken provider text is contained: chips, the now-playing title and group, hero chips and empty-state text', () => {
    // [selector, declarations] of every plain (non-@) rule, comments removed
    const rules = [...all.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => [m[1].split(',').map((s) => s.trim()), m[2]]);
    const decl = (selector) => rules.filter(([sels]) => sels.includes(selector)).map(([, body]) => body).join(';');
    const wraps = (selector) => assert.match(decl(selector), /overflow-wrap:\s*anywhere/, `${selector} wraps anywhere`);
    assert.match(decl('.g'), /max-width:\s*min\(/, 'a chip has a maximum width');
    assert.match(decl('.gn'), /min-width:\s*0/);
    assert.match(decl('.gn'), /overflow:\s*hidden/);
    assert.match(decl('.gn'), /text-overflow:\s*ellipsis/);
    for (const sel of ['main>.info h2', 'main>.info p']) {
      wraps(sel);
      assert.match(decl(sel), /line-clamp:\s*2/, `${sel} is cut after two lines, so it cannot push the picture out of its column`);
    }
    assert.match(decl('main>.info'), /min-width:\s*0/);
    for (const sel of ['.state-title', '.state-text', '.msg']) wraps(sel);
    assert.match(decl('.hero-chip'), /max-width:\s*100%/);
    assert.match(decl('.hero-chip'), /text-overflow:\s*ellipsis/);
  });

  test('the TV profile is the only place that sets the 28px body size', () => {
    const tv = read('styles/tokens.css').match(/body\.tv-mode\{[\s\S]*?\}/)[0];
    assert.match(tv, /--t-body:28px/);
  });
});
