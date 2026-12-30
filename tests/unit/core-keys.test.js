'use strict';
// Drift guard for everything the app persists. It reads the scripts (it never runs them) and checks that
//  - every key that is written is read somewhere (no dead writes such as the old lastSec / last / src),
//  - every key the code touches is listed in Core.Storage.KEYS and every listed key is still used (same backend, real owner),
//  - nothing refers to a retired key, and the start-up cleanup of the retired keys is still there,
//  - the scanner understands every way the code names a key (anything else fails loudly instead of being skipped).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../../js/core/storage.js');

const ROOT = path.join(__dirname, '..', '..');
const rel = p => p.split(path.sep).join('/');
const listJs = dir => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? listJs(path.join(dir, e.name)) : e.name.endsWith('.js') ? [rel(path.join(dir, e.name))] : []));
// storage.js declares the registry itself, so its own strings are not "usage".
const FILES = [...listJs('js').filter(f => f !== 'js/core/storage.js'), 'main.js', 'preload.js', 'server.js'].filter(f => fs.existsSync(path.join(ROOT, f)));

// ---- the scanner ----------------------------------------------------------------------------------------------------------
const ACCESS = /\b(store|idbCache|localStorage|sessionStorage)\s*\.\s*(get|set|remove|has|getItem|setItem|removeItem)\s*\(/g;
const ROLE = { get: 'read', has: 'read', getItem: 'read', set: 'write', setItem: 'write', remove: 'remove', removeItem: 'remove' };
const BACKEND = { store: 'localStorage', localStorage: 'localStorage', idbCache: 'indexedDB', sessionStorage: 'sessionStorage' };
// const dropStored = key => () => { localStorage.removeItem(key) }: a helper that removes whichever key it is called with
const WRAPPER = /(?:const|let|var)\s+([\w$]+)\s*=\s*([\w$]+)\s*=>[^;]*?\b(?:localStorage|store)\s*\.\s*(?:removeItem|remove)\s*\(\s*\2\s*\)/g;
// LIST.forEach(k => store.remove(k)): removes every key of a constant list
const EACH = /([\w$]+)\s*\.forEach\(\s*([\w$]+)\s*=>\s*[\w$.]*?\b(?:localStorage|store)\s*\.\s*(?:removeItem|remove)\s*\(\s*\2\s*\)\s*\)/g;

const blank = m => m.replace(/[^\n]/g, ' ');

function readQuoted(src, i) {
  const q = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== q && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
  return { kind: 'str', value: src.slice(i + 1, j), end: j + 1 };
}
function skipInterpolation(src, j) {
  let depth = 1;
  while (j < src.length && depth) {
    const c = src[j];
    if (c === "'" || c === '"') { j = readQuoted(src, j).end; continue; }
    if (c === '`') { j = readTemplate(src, j).end; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    j++;
  }
  return j;
}
/** A template literal: `str` when it has no ${}, else `tpl` with the literal text before the first ${}. */
function readTemplate(src, i) {
  let j = i + 1, prefix = '', dynamic = false;
  while (j < src.length && src[j] !== '`') {
    if (src[j] === '\\') { if (!dynamic) prefix += src[j + 1]; j += 2; continue; }
    if (src[j] === '$' && src[j + 1] === '{') { dynamic = true; j = skipInterpolation(src, j + 2); continue; }
    if (!dynamic) prefix += src[j];
    j++;
  }
  return { kind: dynamic ? 'tpl' : 'str', value: prefix, end: j + 1 };
}
/** End of the regex literal starting at i (a "/"), or -1 when it is not one. */
function regexEnd(src, i) {
  let j = i + 1, inClass = false;
  for (; j < src.length && src[j] !== '\n'; j++) {
    const c = src[j];
    if (c === '\\') j++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) { j++; while (/[a-z]/.test(src[j] || '')) j++; return j; }
  }
  return -1;
}
const KEYWORD_BEFORE_REGEX = /(?:^|[^\w$.])(?:return|typeof|case|do|else|in|of|instanceof|delete|void|throw|new|yield|await)$/;
/** Source without comments; strings, templates and regex literals are copied untouched (a "//" or "/*" inside them is not a comment). */
function stripComments(src) {
  let out = '', sig = '', i = 0; // sig: the last few characters of code, whitespace collapsed
  const emit = text => {
    out += text;
    sig = (sig + text.replace(/\s+/g, ' ')).slice(-16);
  };
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; emit(' '); continue; }
    if (c === "'" || c === '"') { const j = readQuoted(src, i).end; emit(src.slice(i, j)); i = j; continue; }
    if (c === '`') { const j = readTemplate(src, i).end; emit(src.slice(i, j)); i = j; continue; }
    if (c === '/') {
      const last = sig.trimEnd().slice(-1);
      if (!last || '(,=:[!&|?{};+-*%<>~^'.includes(last) || KEYWORD_BEFORE_REGEX.test(sig.trimEnd())) {
        const j = regexEnd(src, i);
        if (j > 0) { emit(src.slice(i, j)); i = j; continue; }
      }
    }
    emit(c);
    i++;
  }
  return out;
}
/** First argument / initialiser at i: a string, a template, a plain identifier, or something the scanner does not follow. */
function readExpr(src, i) {
  while (/\s/.test(src[i] || '')) i++;
  const c = src[i];
  if (c === "'" || c === '"') return readQuoted(src, i);
  if (c === '`') return readTemplate(src, i);
  const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 80));
  if (id && /^\s*[,);]/.test(src.slice(i + id[0].length, i + id[0].length + 10))) return { kind: 'id', value: id[0], end: i + id[0].length };
  return { kind: 'other', value: src.slice(i, i + 40).split('\n')[0], end: i };
}
/** The text after a key argument up to the closing paren, split at the commas that are not inside brackets or strings. */
function readRest(src, i) {
  const parts = [];
  let depth = 0, start = i;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === "'" || c === '"') { j = readQuoted(src, j).end - 1; continue; }
    if (c === '`') { j = readTemplate(src, j).end - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) { parts.push(src.slice(start, j)); return parts; }
      depth--;
    } else if (c === ',' && depth === 0) { parts.push(src.slice(start, j)); start = j + 1; }
  }
  return parts;
}
/** store.get(key, fallback, guard): the guard's text when it is a string literal, 'custom' for any other expression, null when absent. */
function readGuard(src, i) {
  const guard = (readRest(src, i)[2] || '').trim();
  if (!guard) return null;
  const literal = /^(['"])(.*)\1$/.exec(guard);
  return literal ? literal[2] : 'custom';
}
const escapeRe = s => s.replace(/[$.*+?^${}()|[\]\\]/g, '\\$&');
function constantValue(src, name) {
  const m = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*=(?!=)\\s*`).exec(src);
  if (!m) return null;
  const v = readExpr(src, m.index + m[0].length);
  return v.kind === 'str' || v.kind === 'tpl' ? v : null;
}
function constantList(src, name) {
  const m = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*=\\s*\\[([^\\]]*)\\]`).exec(src);
  return m ? [...m[1].matchAll(/(['"])(.*?)\1/g)].map(x => x[2]) : null;
}

/** Everything a script does with persisted keys: { events: [{file, role, backend, key, how}], unresolved: string[], cleanups: string[] } */
function scanSource(file, raw) {
  const events = [], unresolved = [], cleanups = [];
  const clean = stripComments(raw);
  let src = clean;
  const add = (role, backend, key, how, guard) => events.push({ file, role, backend, key, how, guard });
  const fromExpr = (expr, what) => {
    if (expr.kind === 'str') return { key: expr.value };
    if (expr.kind === 'tpl' && expr.value) return { key: `${expr.value}*` };
    if (expr.kind === 'id') {
      const v = constantValue(clean, expr.value);
      if (v) return fromExpr(v, what);
    }
    unresolved.push(`${file}: ${what}`);
    return null;
  };
  const wrappers = new Set();
  src = src.replace(WRAPPER, (m, name) => { wrappers.add(name); return blank(m); });
  src = src.replace(EACH, (m, list) => {
    if (list === 'RETIRED_KEYS') { cleanups.push(file); return blank(m); }
    const keys = constantList(clean, list);
    if (keys) keys.forEach(k => add('remove', 'localStorage', k, `${list}.forEach`));
    else unresolved.push(`${file}: ${list}.forEach(... remove ...) over a list the scanner cannot read`);
    return blank(m);
  });
  for (const m of src.matchAll(ACCESS)) {
    const expr = readExpr(src, m.index + m[0].length);
    const k = fromExpr(expr, `${m[1]}.${m[2]}(${expr.value})`);
    if (k) add(ROLE[m[2]], BACKEND[m[1]], k.key, `${m[1]}.${m[2]}`, m[1] === 'store' && m[2] === 'get' ? readGuard(src, expr.end) : undefined);
  }
  for (const name of wrappers) {
    for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*\\(`, 'g'))) {
      const expr = readExpr(src, m.index + m[0].length);
      const k = fromExpr(expr, `${name}(${expr.value})`);
      if (k) add('remove', 'localStorage', k.key, name);
    }
  }
  // Aliasing (const ls = localStorage), enumeration (localStorage.key(i), Object.keys(localStorage)): keys the scanner cannot see.
  const mentions = (src.match(/\blocalStorage\b/g) || []).length;
  const followed = (src.match(/\blocalStorage\s*\.\s*(?:getItem|setItem|removeItem)\s*\(/g) || []).length;
  if (mentions !== followed) unresolved.push(`${file}: localStorage is used in a way the scanner cannot follow (alias, enumeration or clear)`);
  return { events, unresolved, cleanups };
}

// ---- scanner self-tests ---------------------------------------------------------------------------------------------------
test('comments never hide code: "/*" inside a line comment, quotes inside regex literals, URLs, division', () => {
  const src = [
    "// the modules live in js/core/* (unit-tested)",
    "store.get('one');",
    "const quotes = /['\"]/g, url = 'http://x//y'; store.get('two');",
    "const half = (a + b) / 2, other = a / b; store.get('three');",
    "function f(s) { return /'/.test(s); } store.get('four');",
    "const t = `a // not a comment /* nor this`; store.get('five');",
    "/* block",
    "   store.get('hidden') */ store.get('six'); // store.get('hidden2')",
    "x = y.replace(/\\/\\//g, ''); store.get('seven');"
  ].join('\n');
  const r = scanSource('x.js', src);
  assert.deepEqual(r.unresolved, []);
  assert.deepEqual(r.events.map(e => e.key), ['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
});

test('the scanner understands literals, templates, constants, helpers, lists and ignores comments', () => {
  const src = `
    // store.set('commented', 1)
    /* localStorage.setItem('block', 1) */
    const KEY='fx', OTHER = \`tpl:\${a||'none'}:\${b}\`;
    store.set('a',{x:1}); store.get("b", null); store.remove('c'); store.has('d');
    idbCache.get(\`fam:\${id}\`); idbCache.set(OTHER, 1); idbCache.get('plain');
    localStorage.getItem(KEY); window.localStorage.setItem('ls', 1);
    const dropIt=key=>()=>{try{localStorage.removeItem(key)}catch{}};
    run(dropIt('gone'));
    const CACHE=['one','two'];
    try{CACHE.forEach(k=>global.localStorage.removeItem(k))}catch{}
    Core.Storage.RETIRED_KEYS.forEach(k=>store.remove(k));
    const url='http://x//y'; store.set('after', 1);`;
  const r = scanSource('x.js', src);
  assert.deepEqual(r.unresolved, []);
  assert.deepEqual(r.cleanups, ['x.js']);
  const seen = r.events.map(e => `${e.role}:${e.backend}:${e.key}`).sort();
  assert.deepEqual(seen, [
    'read:indexedDB:fam:*', 'read:indexedDB:plain', 'read:localStorage:b', 'read:localStorage:d', 'read:localStorage:fx',
    'remove:localStorage:c', 'remove:localStorage:gone', 'remove:localStorage:one', 'remove:localStorage:two',
    'write:indexedDB:tpl:*', 'write:localStorage:a', 'write:localStorage:after', 'write:localStorage:ls'
  ]);
});

test('the scanner reads the guard argument of store.get(), through nested brackets, strings and templates', () => {
  const src = [
    "store.get('a', 1, 'number'); store.get('b', f(1, 2)); store.get(\"c\", { x: [1, 2], y: ')' }, \"obj\");",
    "store.get('d', null, guardFn); store.get('e', `a,b${1}`, 'string'); store.get('f'); store.set('g', 1, 'ignored');",
    "store.get('h', [], 'array')?.length;"
  ].join('\n');
  const reads = scanSource('x.js', src).events.filter(e => e.how === 'store.get');
  assert.deepEqual(reads.map(e => [e.key, e.guard]), [['a', 'number'], ['b', null], ['c', 'obj'], ['d', 'custom'], ['e', 'string'], ['f', null], ['h', 'array']]);
});

test('the scanner fails loudly on key expressions it cannot follow', () => {
  const bad = [
    "store.get(someFunction(x))", "store.set(name, 1)", "idbCache.get(`${prefix}:x`)", "store.get(a + b)",
    'const ls = localStorage; ls.getItem("x")', 'Object.keys(localStorage)', 'localStorage.clear()', 'localStorage.key(0)',
    'LIST.forEach(k => store.remove(k))'
  ];
  for (const code of bad) assert.ok(scanSource('x.js', code).unresolved.length > 0, code);
  assert.deepEqual(scanSource('x.js', "store.get(OBJ.key)").unresolved.length, 1);
});

// ---- the real scripts -----------------------------------------------------------------------------------------------------
const scans = FILES.map(f => scanSource(f, fs.readFileSync(path.join(ROOT, f), 'utf8')));
const events = scans.flatMap(s => s.events);
const byKey = new Map();
for (const e of events) {
  if (!byKey.has(e.key)) byKey.set(e.key, { read: new Set(), write: new Set(), remove: new Set(), files: new Set(), backends: new Set() });
  const k = byKey.get(e.key);
  k[e.role].add(e.file);
  k.files.add(e.file);
  k.backends.add(e.backend);
}
const list = set => [...set].join(', ');

test('every storage access in the scripts names a key the scanner can resolve', () => {
  assert.deepEqual(scans.flatMap(s => s.unresolved), [], 'teach scanSource() the new pattern, or use a literal key');
  assert.ok(events.length > 60, `only ${events.length} storage accesses found: the scanner has lost track of the code`);
});

test('no key is written without being read: dead writes are gone', () => {
  const dead = [...byKey].filter(([, u]) => u.write.size && !u.read.size).map(([key, u]) => `${key} (written in ${list(u.write)})`);
  assert.deepEqual(dead, []);
});

test('a key that is only read is a documented legacy key that an older build wrote', () => {
  const orphans = [...byKey].filter(([key, u]) => u.read.size && !u.write.size && !(S.KEYS[key] && S.KEYS[key].legacy)).map(([key, u]) => `${key} (read in ${list(u.read)})`);
  assert.deepEqual(orphans, []);
});

test('the registry lists exactly the keys the code uses, on the backend it uses them on', () => {
  const used = [...byKey.keys()].sort(), listed = Object.keys(S.KEYS).sort();
  assert.deepEqual(used.filter(k => !listed.includes(k)), [], 'used but missing from Core.Storage.KEYS');
  assert.deepEqual(listed.filter(k => !used.includes(k)), [], 'listed in Core.Storage.KEYS but no longer used');
  for (const [key, u] of byKey) assert.deepEqual([...u.backends], [S.KEYS[key].where], `${key} is stored on a different backend than the registry says`);
});

test('the registry names a script that really touches each key', () => {
  for (const [key, u] of byKey) {
    const info = S.KEYS[key];
    if (info) assert.ok(u.files.has(`js/${info.owner}`), `${key}: owner ${info.owner} does not use it (used in ${list(u.files)})`);
  }
});

test('retired keys are not used anywhere, and start-up still removes their leftovers', () => {
  for (const key of S.RETIRED_KEYS) assert.ok(!byKey.has(key), `${key} is retired but still used in ${list((byKey.get(key) || { files: [] }).files)}`);
  assert.deepEqual(scans.flatMap(s => s.cleanups), ['js/app.js'], 'app.js removes the retired keys once at start-up');
});

test('every store.get() passes the guard the registry names: a wrong-typed saved value can never reach start-up code', () => {
  const reads = events.filter(e => e.how === 'store.get');
  assert.ok(reads.length > 20, `only ${reads.length} store.get() calls found: the scanner has lost track of the code`);
  const wrong = reads.filter(e => e.guard !== S.KEYS[e.key].guard).map(e => `${e.file}: store.get('${e.key}', ...) uses ${e.guard === null ? 'no guard' : `"${e.guard}"`}, the registry says "${S.KEYS[e.key].guard}"`);
  assert.deepEqual(wrong, []);
  const unguarded = Object.entries(S.KEYS).filter(([key, info]) => info.where === 'localStorage' && info.guard === undefined && reads.some(e => e.key === key)).map(([key]) => key);
  assert.deepEqual(unguarded, [], 'a key read through store.get() needs a guard in the registry');
  // Read straight from localStorage, so they check the type themselves (a whitelist of known values).
  const direct = Object.entries(S.KEYS).filter(([key, info]) => info.where === 'localStorage' && !reads.some(e => e.key === key)).map(([key]) => key).sort();
  assert.deepEqual(direct, ['fx', 'glassSlow', 'style', 'theme']);
});

test('"Reset settings" on the boot-failure card removes exactly the registry settings, and never user data', () => {
  const card = constantList(stripComments(fs.readFileSync(path.join(ROOT, 'js', 'safety-net.js'), 'utf8')), 'SETTING_KEYS');
  const settings = Object.keys(S.KEYS).filter(k => S.KEYS[k].setting);
  assert.deepEqual([...card].sort(), settings.sort(), 'js/safety-net.js SETTING_KEYS and the registry disagree');
  for (const key of ['xtMeta', 'fav', 'watchHistory', 'watchProg', 'seriesLast']) assert.ok(!S.KEYS[key].setting, `${key} is user data, not a setting`);
  for (const key of ['fastBootV1', 'cacheV2', 'cache']) assert.ok(!S.KEYS[key].setting, `${key} is a cache`);
});
