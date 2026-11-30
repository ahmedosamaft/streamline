'use strict';
/* The boot-failure card's recovery buttons (js/safety-net.js), run in a sandbox with a fake localStorage. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('../../js/core/storage.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'safety-net.js'), 'utf8');

function loadSafetyNet(seed, { throwOnRemove = false } = {}) {
  const data = new Map(Object.entries(seed));
  const timers = [];
  const state = { reloads: 0, deletedDatabases: [] };
  const sandbox = {
    document: { readyState: 'complete', body: null, head: null, addEventListener() {}, getElementById: () => null, createElement: () => ({}) },
    navigator: { onLine: true },
    location: { reload() { state.reloads++; } },
    localStorage: {
      getItem: key => (data.has(key) ? data.get(key) : null),
      setItem: (key, value) => { data.set(key, String(value)); },
      removeItem: key => { if (throwOnRemove) throw new Error('blocked'); data.delete(key); }
    },
    indexedDB: { deleteDatabase: name => { state.deletedDatabases.push(name); } },
    addEventListener() {}, requestAnimationFrame() {}, clearTimeout() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: 'safety-net.js' });
  const finishReload = () => timers.filter(t => t.ms === 150).forEach(t => t.fn());
  return { net: sandbox.SafetyNet, keys: () => [...data.keys()].sort(), state, finishReload };
}

const everything = () => Object.fromEntries(Object.keys(S.KEYS).filter(k => S.KEYS[k].where === 'localStorage').map(k => [k, '"x"']));

test('Reset settings removes the preferences, keeps logins, favourites, history, progress and the catalog snapshots, then reloads', () => {
  const { net, keys, state, finishReload } = loadSafetyNet({ ...everything(), unrelated: '1' });
  net.resetSettingsAndReload();
  assert.equal(state.reloads, 0, 'the reload waits a moment');
  finishReload();
  assert.equal(state.reloads, 1);
  const settings = Object.keys(S.KEYS).filter(k => S.KEYS[k].setting);
  assert.ok(settings.length >= 14);
  for (const key of keys()) assert.ok(!settings.includes(key), `${key} should be gone`);
  assert.deepEqual(keys(), ['cache', 'cacheV2', 'fastBootV1', 'fav', 'refreshFailedAt', 'seriesLast', 'unrelated', 'watchHistory', 'watchProg', 'xtMeta']);
  assert.equal(state.deletedDatabases.length, 0, 'the IndexedDB catalog is not touched');
});

test('Clear cached catalog is unchanged: only the snapshots and the IndexedDB catalog go', () => {
  const { net, keys, state, finishReload } = loadSafetyNet(everything());
  net.clearCachesAndReload();
  finishReload();
  assert.equal(state.reloads, 1);
  assert.deepEqual(state.deletedDatabases, ['streamline_cache_db']);
  for (const key of ['fastBootV1', 'cacheV2', 'cache']) assert.ok(!keys().includes(key));
  for (const key of ['xtMeta', 'fav', 'theme', 'subColor']) assert.ok(keys().includes(key), `${key} stays`);
});

test('Reset settings still reloads when the storage refuses to remove anything', () => {
  const { net, state, finishReload } = loadSafetyNet({ theme: '"x"' }, { throwOnRemove: true });
  assert.doesNotThrow(() => net.resetSettingsAndReload());
  finishReload();
  assert.equal(state.reloads, 1);
});
