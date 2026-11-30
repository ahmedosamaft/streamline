'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CORE = path.join(__dirname, '..', '..', 'js', 'core');
// The order of the <script> tags in index.html (redact first: the safety net, which loads right after it, uses it).
const ORDER = ['redact', 'text', 'lru', 'storage', 'm3u', 'catalog', 'refresh', 'library', 'search', 'subtitles', 'memory'];

function loadAsClassicScripts(files = ORDER) {
  const g = {};
  g.self = g;
  g.window = g;
  const ctx = vm.createContext(g);
  for (const name of files) vm.runInContext(fs.readFileSync(path.join(CORE, `${name}.js`), 'utf8'), ctx, { filename: `${name}.js` });
  return g;
}

test('as classic scripts the core modules add exactly one global: StreamlineCore', () => {
  const g = loadAsClassicScripts();
  assert.deepEqual(Object.keys(g).sort(), ['StreamlineCore', 'self', 'window']);
  assert.deepEqual(Object.keys(g.StreamlineCore).sort(), ['Catalog', 'LRU', 'Library', 'M3U', 'Memory', 'Redact', 'Refresh', 'Search', 'Storage', 'Subtitles', 'Text']);
});

test('the browser build behaves like the require() build', () => {
  const g = loadAsClassicScripts();
  const C = g.StreamlineCore;
  assert.equal(C.Text.fold('Café ٢٠٢٣'), 'cafe 2023');
  assert.equal(C.Redact.text('http://h:8080/live/USERX/PW-S3cr3t/1.ts?password=PW-S3cr3t'), 'http://h:8080/live/***/***/1.ts?password=***');
  const pool = [{ id: '1', name: 'Dark Knight' }, { id: '2', name: 'Darkness' }];
  assert.deepEqual([...C.Search.search(pool, 'dark').items.map(i => i.id)], ['1', '2']);
  assert.equal(C.Catalog.fromM3U('#EXTINF:-1,A\nhttp://x/y.m3u8').live.length, 1);
  assert.equal(new C.LRU(2).max, 2);
  const { store } = C.Storage.create(g); // no localStorage in the sandbox: falls back to memory
  assert.equal(store.set('k', 1), true);
  assert.equal(store.get('k', 0), 1);
});

test('every module only needs the modules listed before it in index.html', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const tags = [...html.matchAll(/<script src="js\/core\/([a-z0-9]+)\.js"><\/script>/g)].map(m => m[1]);
  assert.deepEqual(tags, ORDER);
  assert.ok(html.indexOf('js/core/memory.js') < html.indexOf('js/app.js'), 'core modules load before app.js');
  assert.ok(html.indexOf('js/core/redact.js') < html.indexOf('js/safety-net.js'), 'the redactor is there before the safety net logs anything');
  assert.ok(html.indexOf('js/navigation.js') < html.indexOf('js/core/text.js'), 'platform, events, native-bridge, dialogs, navigation come first');
  assert.ok(html.indexOf('js/app.js') < html.indexOf('js/mobile.js') && html.indexOf('js/mobile.js') < html.indexOf('js/mobile-player.js'));
  for (let i = 0; i < ORDER.length; i++) assert.doesNotThrow(() => loadAsClassicScripts(ORDER.slice(0, i + 1)), `${ORDER[i]} loads after its predecessors`);
});

test('modules are strict-mode safe and free of module-level side effects beyond their namespace', () => {
  for (const name of ORDER) {
    const src = fs.readFileSync(path.join(CORE, `${name}.js`), 'utf8');
    assert.ok(/'use strict'/.test(src), `${name} uses strict mode`);
    assert.ok(!/\bimport\s|\bexport\s/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), `${name} is a classic script, not an ES module`);
  }
});
