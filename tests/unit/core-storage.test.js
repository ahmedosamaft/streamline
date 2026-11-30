'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../js/core/storage.js');

// ---- fakes ------------------------------------------------------------------------------------------------------------
class QuotaError extends Error { constructor() { super('quota'); this.name = 'QuotaExceededError'; this.code = 22; } }

/** localStorage-like object whose total size (keys + values) is capped. */
function fakeLocalStorage({ limit = Infinity, throwOn = null } = {}) {
  const m = new Map();
  const used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    m,
    getItem(k) { if (throwOn === 'get') throw new Error('SecurityError'); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) {
      if (throwOn === 'set') { const e = new Error('denied'); e.name = 'SecurityError'; throw e; }
      v = String(v);
      const next = used() - (m.has(k) ? k.length + m.get(k).length : 0) + k.length + v.length;
      if (next > limit) throw new QuotaError();
      m.set(k, v);
    },
    removeItem(k) { if (throwOn === 'remove') throw new Error('nope'); m.delete(k); }
  };
}

/** Minimal asynchronous IndexedDB double: one object store, optional byte quota, injectable failures. */
function fakeIndexedDB({ quota = Infinity, failOpen = false, hangOpen = false, failRead = false } = {}) {
  const data = new Map();
  let opened = 0;
  const size = v => JSON.stringify(v).length;
  const usedBytes = () => [...data.values()].reduce((n, v) => n + size(v), 0);
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore() {},
    close() {},
    transaction() {
      const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
      const ops = [];
      tx.objectStore = () => ({
        get(key) {
          const req = { result: undefined, error: null, onsuccess: null, onerror: null };
          ops.push(() => {
            if (failRead) { req.error = Object.assign(new Error('read failed'), { name: 'UnknownError' }); if (req.onerror) req.onerror(); return; }
            req.result = data.get(key);
            if (req.onsuccess) req.onsuccess();
          });
          return req;
        },
        getAllKeys() { const req = { result: undefined, onsuccess: null, onerror: null }; ops.push(() => { req.result = [...data.keys()]; if (req.onsuccess) req.onsuccess(); }); return req; },
        put(value, key) {
          if (value && value.__unclonable) { const e = new Error('clone'); e.name = 'DataCloneError'; throw e; }
          ops.push(() => {
            if (usedBytes() - (data.has(key) ? size(data.get(key)) : 0) + size(value) > quota) { tx.error = new QuotaError(); return false; }
            data.set(key, value);
          });
        },
        delete(key) { ops.push(() => { data.delete(key); }); }
      });
      setImmediate(() => {
        for (const op of ops) if (op() === false) { if (tx.onerror) tx.onerror(); if (tx.onabort) tx.onabort(); return; }
        if (tx.oncomplete) tx.oncomplete();
      });
      return tx;
    }
  };
  return {
    data,
    get opened() { return opened; },
    open() {
      opened++;
      const req = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      if (hangOpen) return req;
      setImmediate(() => { if (failOpen) { if (req.onerror) req.onerror(); } else { if (req.onupgradeneeded) req.onupgradeneeded(); req.onsuccess(); } });
      return req;
    }
  };
}

// ---- store -------------------------------------------------------------------------------------------------------------
test('store round-trips JSON values and keeps falsy-but-valid values', () => {
  const st = S.createStore(fakeLocalStorage());
  for (const v of [{ a: [1, 2], b: 'x' }, [1, 2, 3], 'text', 42, true, 0, false, '']) {
    assert.equal(st.set('k', v), true);
    assert.deepEqual(st.get('k', 'FALLBACK'), v);
  }
});

test('store.get falls back for missing, corrupt, null and guard-failing values', () => {
  const ls = fakeLocalStorage();
  const st = S.createStore(ls);
  assert.equal(st.get('missing', 7), 7);
  ls.setItem('bad', '{not json');
  assert.equal(st.get('bad', 'd'), 'd');
  ls.setItem('nul', 'null');
  assert.equal(st.get('nul', 'd'), 'd');
  ls.setItem('obj', '{"a":1}');
  assert.deepEqual(st.get('obj', [], 'array'), []);
  assert.deepEqual(st.get('obj', [], Array.isArray), []);
  assert.deepEqual(st.get('obj', [], 'object'), { a: 1 });
  ls.setItem('arr', '[1]');
  assert.deepEqual(st.get('arr', {}, 'array'), [1]);
  assert.equal(st.get('arr', 'x', 'string'), 'x');
  ls.setItem('num', '5');
  assert.equal(st.get('num', 0, 'number'), 5);
  assert.equal(st.get('num', 0, 'boolean'), 0);
  ls.setItem('s', '"hi"');
  assert.equal(st.get('s', '', 'string'), 'hi');
});

test('the named guards accept what the app writes and refuse everything else, for every JSON type', () => {
  const table = {
    unit: { ok: [0, 1, 0.5, 0.75], bad: [-0.1, 1.01, 7, -3, 1e9, 'x', '0.5', true, null, [], {}, [0.5]] },
    fontSize: { ok: [8, 24, 48, 120], bad: [0, 7.9, 121, 200, 1e9, -5, '24', true, [], {}, [24]] },
    hexColor: { ok: ['#fff', '#FFFFFF', '#1a2B3c', '#000'], bad: ['', 'fff', '#ffff', '#12', '#gggggg', 'red', 'rgb(1,2,3)', '#fff;}body{display:none', 42, true, [], {}, ['#fff']] },
    urlOrEmpty: { ok: ['', 'http://h:8080', 'https://proxy.example.com/base'], bad: ['not a url', 'javascript:alert(1)', 'ftp://h', 'http://', 'http://a b', `http://${'x'.repeat(3000)}`, 42, true, [], {}, ['http://h']] },
    number: { ok: [0, -1, 2.5], bad: [NaN, Infinity, '1', true, [], {}] },
    boolean: { ok: [true, false], bad: [0, 1, 'true', 'false', [], {}] },
    string: { ok: ['', 'x'], bad: [0, true, [], {}, ['x']] },
    array: { ok: [[], [1]], bad: ['x', 1, true, {}] },
    object: { ok: [{}, { a: 1 }], bad: [[], 'x', 1, true] }
  };
  for (const [name, { ok, bad }] of Object.entries(table)) {
    const guard = S.GUARDS[name];
    for (const v of ok) assert.equal(guard(v), true, `${name} accepts ${JSON.stringify(v)}`);
    for (const v of bad) assert.equal(guard(v), false, `${name} refuses ${JSON.stringify(v)}`);
    const ls = fakeLocalStorage();
    const st = S.createStore(ls);
    for (const v of bad) {
      ls.setItem('k', JSON.stringify(v));
      assert.equal(st.get('k', 'DEFAULT', name), 'DEFAULT', `${name}: ${JSON.stringify(v)} gives the default`);
    }
    for (const v of ok) {
      ls.setItem('k', JSON.stringify(v));
      assert.deepEqual(st.get('k', 'DEFAULT', name), v, `${name}: ${JSON.stringify(v)} is kept`);
    }
  }
  assert.deepEqual(Object.keys(S.GUARDS).sort(), Object.keys(table).sort(), 'every guard is covered by this table');
});

test('store.set(undefined) removes the key; unserialisable values return false', () => {
  const ls = fakeLocalStorage();
  const st = S.createStore(ls);
  st.set('k', 1);
  assert.equal(st.set('k', undefined), true);
  assert.equal(st.has('k'), false);
  const circular = {};
  circular.self = circular;
  assert.equal(st.set('c', circular), false);
  assert.equal(st.set('b', 10n), false);
  assert.equal(st.set('f', () => 1), true); // functions serialise to nothing -> removed
  assert.equal(st.has('f'), false);
});

test('store never throws when the backend does', () => {
  const st = S.createStore(fakeLocalStorage({ throwOn: 'get' }));
  assert.equal(st.get('k', 'd'), 'd');
  assert.equal(st.has('k'), false);
  const st2 = S.createStore(fakeLocalStorage({ throwOn: 'set' }));
  assert.equal(st2.set('k', 1), false);
  const st3 = S.createStore(fakeLocalStorage({ throwOn: 'remove' }));
  assert.equal(st3.remove('k'), false);
});

test('quota: regenerable caches are evicted first, in order, and only as much as needed', () => {
  const ls = fakeLocalStorage({ limit: 400 });
  const evicted = [];
  const st = S.createStore(ls, { onEvict: k => evicted.push(k) });
  st.set('fav', ['a', 'b']);
  st.set('cache', 'x'.repeat(100));
  st.set('cacheV2', 'y'.repeat(100));
  st.set('fastBootV1', 'z'.repeat(60));
  assert.equal(st.has('cache') && st.has('cacheV2') && st.has('fastBootV1'), true);
  assert.equal(st.set('watchHistory', 'h'.repeat(100)), true); // needs ~100 free bytes: dropping 'cache' frees enough
  assert.deepEqual(evicted, ['cache']);
  assert.equal(st.has('cacheV2'), true);
  assert.equal(st.set('watchProg', 'p'.repeat(150)), true); // needs more: cacheV2 goes next
  assert.deepEqual(evicted, ['cache', 'cacheV2']);
  assert.deepEqual(st.get('fav', null), ['a', 'b']); // user data is never evicted
  assert.equal(st.get('watchHistory', null).length, 100);
});

test('quota: the key being written is never evicted, and a hopeless write fails cleanly', () => {
  const ls = fakeLocalStorage({ limit: 300 });
  const st = S.createStore(ls);
  st.set('fav', ['keep']);
  st.set('fastBootV1', 'a'.repeat(100));
  assert.equal(st.set('cacheV2', 'b'.repeat(1000)), false); // cannot fit even after clearing everything regenerable
  assert.equal(st.has('fastBootV1'), false); // it was sacrificed trying
  assert.deepEqual(st.get('fav', null), ['keep']);
  st.set('fastBootV1', 'c'.repeat(100));
  assert.equal(st.set('fastBootV1', 'd'.repeat(120)), true); // rewriting a cache replaces it, no self-eviction needed
  assert.equal(st.get('fastBootV1', '').length, 120);
});

test('non-quota write errors do not evict anything', () => {
  const ls = fakeLocalStorage();
  const st = S.createStore(ls);
  st.set('cache', 'x');
  ls.setItem = () => { const e = new Error('denied'); e.name = 'SecurityError'; throw e; };
  assert.equal(st.set('k', 1), false);
  assert.equal(ls.m.has('cache'), true);
});

test('isQuotaError recognises browser variants', () => {
  assert.equal(S.isQuotaError({ name: 'QuotaExceededError' }), true);
  assert.equal(S.isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' }), true);
  assert.equal(S.isQuotaError({ code: 22 }), true);
  assert.equal(S.isQuotaError({ code: 1014 }), true);
  assert.equal(S.isQuotaError(new Error('The quota has been exceeded')), true);
  assert.equal(S.isQuotaError(new Error('nope')), false);
  assert.equal(S.isQuotaError(null), false);
});

test('safeLocalStorage returns the real storage, or an in-memory stand-in when it is blocked', () => {
  const real = fakeLocalStorage();
  assert.equal(S.safeLocalStorage({ localStorage: real }), real);
  assert.equal(real.m.size, 0, 'the probe key is cleaned up');

  const blocked = { get localStorage() { const e = new Error('blocked'); e.name = 'SecurityError'; throw e; } };
  const fallback = S.safeLocalStorage(blocked);
  const st = S.createStore(fallback);
  assert.equal(st.set('k', { a: 1 }), true);
  assert.deepEqual(st.get('k', null), { a: 1 });

  assert.doesNotThrow(() => S.safeLocalStorage({}));
  const fullButReadable = fakeLocalStorage({ limit: 5 });
  fullButReadable.m.set('existing', '123');
  assert.equal(S.safeLocalStorage({ localStorage: fullButReadable }), fullButReadable, 'a full store is still used');
});

test('memoryBackend behaves like localStorage', () => {
  const b = S.memoryBackend();
  assert.equal(b.getItem('x'), null);
  b.setItem('x', 1);
  assert.equal(b.getItem('x'), '1');
  assert.equal(b.length, 1);
  assert.equal(b.key(0), 'x');
  b.removeItem('x');
  assert.equal(b.length, 0);
});

test('parseJson tolerates BOM, whitespace and garbage', () => {
  assert.deepEqual(S.parseJson('\uFEFF  {"a":[1]} \n'), { a: [1] });
  assert.equal(S.parseJson('{oops', 'fb'), 'fb');
  assert.equal(S.parseJson('', 'fb'), 'fb');
  assert.equal(S.parseJson(undefined, 'fb'), 'fb');
  assert.equal(S.parseJson({}, 'fb'), 'fb');
  assert.equal(S.parseJson('null', 'fb'), null);
  assert.equal(S.parseJson('[]', 'fb').length, 0);
});

// ---- kv (IndexedDB) -----------------------------------------------------------------------------------------------------
test('kv round-trips values, reports missing keys as null, removes and lists keys', async () => {
  const kv = S.createKv({ indexedDB: fakeIndexedDB() });
  assert.equal(await kv.get('nope'), null);
  assert.equal(await kv.set('a', { x: 1 }), true);
  assert.equal(await kv.set('b', [1, 2]), true);
  assert.deepEqual(await kv.get('a'), { x: 1 });
  assert.deepEqual((await kv.keys()).sort(), ['a', 'b']);
  assert.equal(await kv.remove('a'), true);
  assert.equal(await kv.get('a'), null);
});

test('kv serves repeat reads from memory but never keeps the full catalog payload there', async () => {
  const idb = fakeIndexedDB();
  const kv = S.createKv({ indexedDB: idb });
  const payload = { live: [], vod: new Array(1000).fill({ id: 'x' }), series: [] };
  await kv.set('catalogV3', payload);
  assert.equal(kv.mem.has('catalogV3'), false, 'set must not retain the raw payload');
  const read = await kv.get('catalogV3');
  assert.equal(read.vod.length, 1000);
  assert.equal(kv.mem.has('catalogV3'), false, 'get must not retain it either');
  await kv.set('seriesEps:5', { episodes: [{ id: 1 }] });
  assert.equal(kv.mem.has('seriesEps:5'), true);
  idb.data.set('seriesEps:5', 'changed behind our back');
  assert.deepEqual(await kv.get('seriesEps:5'), { episodes: [{ id: 1 }] }, 'memory layer answers');
});

test('kv: overwriting the catalog never serves a stale in-memory copy', async () => {
  const kv = S.createKv({ indexedDB: fakeIndexedDB(), noMemory: null });
  await kv.set('catalogV3', { v: 1 });
  await kv.set('catalogV3', { v: 2 });
  assert.deepEqual(await kv.get('catalogV3'), { v: 2 });
  const kv2 = S.createKv({ indexedDB: fakeIndexedDB() });
  await kv2.set('catalogV3', { v: 1 });
  await kv2.set('catalogV3', { v: 2 });
  assert.deepEqual(await kv2.get('catalogV3'), { v: 2 });
});

test('kv: the memory layer is bounded', async () => {
  const kv = S.createKv({ indexedDB: fakeIndexedDB() });
  for (let i = 0; i < 300; i++) await kv.set(`subCm:${i}`, [i]);
  assert.ok(kv.mem.size <= 64, `memory entries: ${kv.mem.size}`);
  assert.deepEqual(await kv.get('subCm:0'), [0], 'evicted from memory but still on disk');
  const big = S.createKv({ indexedDB: fakeIndexedDB() });
  await big.set('subCues:a', new Array(15000).fill(0));
  await big.set('subCues:b', new Array(15000).fill(0));
  assert.equal(big.mem.has('subCues:a'), false, 'cost-bounded: the older big list left memory');
  assert.equal(big.mem.has('subCues:b'), true);
});

test('kv: quota errors evict regenerable entries (never the written key or other data) and retry', async () => {
  const idb = fakeIndexedDB({ quota: 450 });
  const kv = S.createKv({ indexedDB: idb });
  await kv.set('seriesEps:1', { episodes: ['x'.repeat(100)] });
  await kv.set('subCues:9', ['y'.repeat(100)]);
  await kv.set('settingsBlob', { keep: 'z'.repeat(100) });
  assert.equal(await kv.set('catalogV3', { data: 'c'.repeat(250) }), true);
  assert.equal(idb.data.has('seriesEps:1'), false);
  assert.equal(idb.data.has('subCues:9'), false);
  assert.equal(idb.data.has('settingsBlob'), true);
  assert.equal(idb.data.has('catalogV3'), true);
  assert.equal(await kv.get('seriesEps:1'), null, 'evicted keys are gone from memory too');
  assert.equal(await kv.set('catalogV3', { data: 'c'.repeat(5000) }), false, 'too big even after eviction: false, no throw');
  assert.deepEqual((await kv.get('settingsBlob')).keep.length, 100);
});

test('kv without a working IndexedDB degrades to an in-memory cache and never throws', async () => {
  for (const idb of [null, fakeIndexedDB({ failOpen: true })]) {
    const kv = S.createKv({ indexedDB: idb });
    assert.equal(await kv.get('a'), null);
    assert.equal(await kv.set('a', 1), false);
    assert.equal(await kv.get('a'), 1, 'still readable for this session');
    assert.deepEqual(await kv.keys(), []);
    assert.equal(await kv.remove('a'), false);
  }
});

test('kv gives up on an IndexedDB that never opens', async () => {
  const kv = S.createKv({ indexedDB: fakeIndexedDB({ hangOpen: true }), openTimeoutMs: 20 });
  const t0 = Date.now();
  assert.equal(await kv.get('a'), null);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await kv.set('a', 1), false);
});

test('kv: values that cannot be cloned fail softly', async () => {
  const kv = S.createKv({ indexedDB: fakeIndexedDB() });
  assert.equal(await kv.set('bad', { __unclonable: true }), false);
  assert.equal(await kv.set('good', 1), true);
});

test('kv.dropMemory() forgets the in-memory copies but IndexedDB still serves them', async () => {
  const idb = fakeIndexedDB();
  const kv = S.createKv({ indexedDB: idb });
  await kv.set('seriesEps:1', { episodes: [{ id: 1 }] });
  await kv.set('seriesEps:2', { episodes: [{ id: 2 }] });
  assert.equal(kv.mem.size, 2);
  assert.equal(kv.dropMemory(), 2);
  assert.equal(kv.mem.size, 0);
  assert.equal(kv.dropMemory(), 0);
  assert.deepEqual(await kv.get('seriesEps:2'), { episodes: [{ id: 2 }] }, 'read back from IndexedDB');
  assert.equal(kv.mem.size, 1, 'and cached again');
  const noDb = S.createKv({ indexedDB: null });
  await noDb.set('a', 1);
  assert.equal(noDb.dropMemory(), 1, 'without IndexedDB the memory copy is all there is: dropping it is the caller\'s call');
  assert.equal(await noDb.get('a'), null);
});

test('create() wires both stores to a global object', async () => {
  const g = { localStorage: fakeLocalStorage(), indexedDB: fakeIndexedDB() };
  const { store, kv } = S.create(g);
  store.set('theme', 'dark');
  assert.equal(g.localStorage.getItem('theme'), '"dark"');
  await kv.set('k', 1);
  assert.equal(await kv.get('k'), 1);
  const throwing = { get localStorage() { throw new Error('x'); }, get indexedDB() { throw new Error('y'); } };
  const safe = S.create(throwing);
  assert.equal(safe.store.set('a', 1), true);
  assert.equal(await safe.kv.set('a', 1), false);
});

// ---- diagnostics: every fallback leaves a log line ---------------------------------------------------------------------
const collector = () => { const log = []; const report = (level, message, details) => log.push({ level, message, details }); return { log, report }; };

test('the issue channel buffers until subscribed, replays in order, and keeps flooding bounded', () => {
  const ch = S.createIssues();
  ch.report('WARN', 'a', 'first');
  ch.report('ERROR', 'b');
  const got = [];
  ch.subscribe(e => got.push(e));
  assert.deepEqual(got.map(e => [e.level, e.message, e.details, e.source]), [['WARN', 'a', 'first', 'storage'], ['ERROR', 'b', '', 'storage']]);
  assert.match(got[0].ts, /^\d{4}-\d\d-\d\dT/);
  ch.report('WARN', 'live');
  assert.equal(got.length, 3, 'delivered immediately once subscribed');

  const flood = S.createIssues();
  const seen = [];
  flood.subscribe(e => seen.push(e.message));
  for (let i = 0; i < 120; i++) flood.report('WARN', 'same');
  flood.report('ERROR', 'same');
  assert.deepEqual(seen, ['same', 'same', 'same', 'same (x50)', 'same (x100)', 'same'], 'three times, then every 50th; another level is another message');

  const small = S.createIssues(3);
  for (let i = 0; i < 10; i++) small.report('WARN', `m${i}`);
  const kept = [];
  small.subscribe(e => kept.push(e.message));
  assert.deepEqual(kept, ['m7', 'm8', 'm9'], 'the pre-subscription buffer is bounded');

  const bad = S.createIssues();
  bad.subscribe(() => { throw new Error('sink failed'); });
  assert.doesNotThrow(() => bad.report('WARN', 'x', { toString() { throw new Error('no text'); } }));
  assert.doesNotThrow(() => bad.report('WARN', 'y', Object.create(null)));
  const long = S.createIssues();
  const longSeen = [];
  long.subscribe(e => longSeen.push(e));
  long.report('WARN', 'long', 'z'.repeat(5000));
  assert.equal(longSeen[0].details.length, 300);
  const late = S.createIssues();
  late.report('WARN', 'before');
  assert.doesNotThrow(() => late.subscribe(() => { throw new Error('replay sink failed'); }));
  assert.doesNotThrow(() => late.subscribe(null));
  late.report('WARN', 'nobody listens');
});

test('store reports damaged values, wrong shapes and failed writes without echoing saved values', () => {
  const ls = fakeLocalStorage({ limit: 300 });
  const { log, report } = collector();
  const st = S.createStore(ls, { report });
  ls.setItem('fav', '{"password":"hunter2"');
  assert.deepEqual(st.get('fav', [], 'array'), []);
  assert.equal(log.length, 1);
  assert.equal(log[0].level, 'WARN');
  assert.match(log[0].message, /"fav" is damaged/);
  assert.equal(log[0].details, 'not valid JSON');
  assert.ok(!JSON.stringify(log).includes('hunter2'), 'saved values (logins!) never reach the log');
  ls.setItem('watchProg', '[1]');
  assert.deepEqual(st.get('watchProg', {}, 'object'), {});
  assert.match(log[1].message, /"watchProg" has an unexpected shape/);
  assert.equal(log[1].details, 'expected object');
  st.get('watchProg', 0, v => v === 'never'); // custom guard: no description available
  assert.equal(log[2].details, '');

  log.length = 0;
  st.set('ok', 1);
  st.get('ok', 0);
  st.get('absent', 0);
  ls.setItem('nul', 'null');
  st.get('nul', 0);
  assert.equal(log.length, 0, 'healthy, absent and null values are not damage');

  st.set('fastBootV1', 'a'.repeat(150));
  assert.equal(st.set('watchHistory', 'h'.repeat(200)), true);
  assert.equal(log.length, 1);
  assert.match(log[0].message, /Storage is full: dropped the cached "fastBootV1" to make room for "watchHistory"/);
  log.length = 0;
  assert.equal(st.set('cacheV2', 'b'.repeat(1000)), false);
  assert.match(log[0].message, /Storage is full: "cacheV2" could not be saved/);

  log.length = 0;
  const circular = {};
  circular.self = circular;
  assert.equal(st.set('c', circular), false);
  assert.match(log[0].message, /Could not save "c" \(it cannot be serialised\)/);
  ls.setItem = () => { const e = new Error('denied'); e.name = 'SecurityError'; throw e; };
  assert.equal(st.set('k', 1), false);
  assert.equal(log[1].message, 'Could not save "k"');
  assert.equal(log[1].details, 'SecurityError: denied');
  const unreadable = S.createStore(fakeLocalStorage({ throwOn: 'get' }), { report });
  assert.equal(unreadable.get('x', 'fb'), 'fb');
  assert.match(log[2].message, /Could not read the saved setting "x"/);
  assert.ok(log.every(l => l.level === 'WARN'));
});

test('a reporter that throws never breaks the store', () => {
  const ls = fakeLocalStorage({ limit: 60 });
  const st = S.createStore(ls, { report() { throw new Error('boom'); } });
  ls.setItem('x', '{bad');
  assert.equal(st.get('x', 'fb'), 'fb');
  assert.equal(st.set('y', 'q'.repeat(100)), false);
});

test('safeLocalStorage reports blocked storage, but not a merely full one', () => {
  const { log, report } = collector();
  const blocked = { get localStorage() { const e = new Error('blocked'); e.name = 'SecurityError'; throw e; } };
  S.safeLocalStorage(blocked, report);
  assert.equal(log.length, 1);
  assert.equal(log[0].level, 'WARN');
  assert.match(log[0].message, /Browser storage is blocked/);
  assert.equal(log[0].details, 'SecurityError: blocked');
  S.safeLocalStorage({}, report);
  assert.match(log[1].details, /NotSupported/);
  log.length = 0;
  const full = fakeLocalStorage({ limit: 5 });
  S.safeLocalStorage({ localStorage: full }, report);
  S.safeLocalStorage({ localStorage: fakeLocalStorage() }, report);
  assert.equal(log.length, 0);
  assert.doesNotThrow(() => S.safeLocalStorage({}, () => { throw new Error('boom'); }));
});

test('kv says why IndexedDB is unavailable, once, and keeps the other failures visible', async () => {
  for (const [idb, why] of [[null, /not supported/], [fakeIndexedDB({ failOpen: true }), /open failed/]]) {
    const { log, report } = collector();
    const kv = S.createKv({ indexedDB: idb, report });
    await kv.get('a');
    await kv.set('a', 1);
    await kv.set('b', 2);
    await kv.remove('a');
    assert.equal(log.length, 1, 'reported once, not for every cache write');
    assert.equal(log[0].level, 'WARN');
    assert.match(log[0].message, /IndexedDB is unavailable/);
    assert.match(log[0].details, why);
  }
  const hung = collector();
  const kv = S.createKv({ indexedDB: fakeIndexedDB({ hangOpen: true }), openTimeoutMs: 20, report: hung.report });
  await kv.get('a');
  assert.match(hung.log[0].details, /opening took more than 20 ms/);

  const { log, report } = collector();
  const ok = S.createKv({ indexedDB: fakeIndexedDB({ quota: 450 }), report });
  await ok.set('seriesEps:1', { episodes: ['x'.repeat(100)] });
  await ok.set('subCues:9', ['y'.repeat(100)]);
  assert.equal(await ok.set('catalogV3', { data: 'c'.repeat(300) }), true);
  assert.match(log[0].message, /IndexedDB is full: dropped 2 cached entries/);
  assert.equal(await ok.set('catalogV3', { data: 'c'.repeat(5000) }), false);
  assert.match(log.at(-1).message, /IndexedDB is full: "catalogV3" could not be cached/);
  assert.equal(await ok.set('bad', { __unclonable: true }), false);
  assert.equal(log.at(-1).message, 'Could not cache "bad" in IndexedDB');
  assert.match(log.at(-1).details, /DataCloneError/);

  const rd = collector();
  const failing = S.createKv({ indexedDB: fakeIndexedDB({ failRead: true }), report: rd.report });
  assert.equal(await failing.get('k'), null);
  assert.match(rd.log[0].message, /Could not read "k" from IndexedDB/);
  assert.match(rd.log[0].details, /UnknownError/);
  const crashing = S.createKv({ indexedDB: fakeIndexedDB(), report() { throw new Error('boom'); } });
  assert.equal(await crashing.set('bad', { __unclonable: true }), false);
});

test('create() returns the diagnostics channel: early issues reach a late subscriber', async () => {
  const ls = fakeLocalStorage();
  ls.setItem('fav', '{bad');
  const c = S.create({ localStorage: ls, indexedDB: null });
  assert.deepEqual(Object.keys(c).sort(), ['kv', 'onIssue', 'report', 'store']);
  c.store.get('fav', [], 'array');
  await c.kv.set('x', 1);
  c.report('ERROR', 'custom', 'details');
  const got = [];
  c.onIssue(e => got.push(`${e.level}:${e.message}`));
  assert.equal(got.length, 3);
  assert.match(got[0], /^WARN:The saved setting "fav" is damaged/);
  assert.match(got[1], /^WARN:IndexedDB is unavailable/);
  assert.equal(got[2], 'ERROR:custom');
  const blocked = S.create({ get localStorage() { throw new Error('x'); }, get indexedDB() { throw new Error('y'); } });
  const lines = [];
  blocked.onIssue(e => lines.push(e.message));
  await blocked.kv.get('q');
  assert.ok(lines.some(m => /Browser storage is blocked/.test(m)));
  assert.ok(lines.some(m => /IndexedDB is unavailable/.test(m)));
});

test('the persisted-key registry is well formed and agrees with the eviction lists', () => {
  for (const [key, info] of Object.entries(S.KEYS)) {
    assert.ok(['localStorage', 'indexedDB'].includes(info.where), key);
    assert.ok(info.owner && info.what, `${key} needs an owner and a description`);
    assert.ok(!S.RETIRED_KEYS.includes(key), `${key} is retired`);
    if (info.guard !== undefined) assert.ok(typeof S.GUARDS[info.guard] === 'function', `${key}: "${info.guard}" is not a guard`);
    if (info.setting) assert.ok(info.where === 'localStorage' && !info.cache && !info.legacy, `${key}: a setting is a plain localStorage preference`);
  }
  assert.deepEqual(S.RETIRED_KEYS, ['lastSec', 'last', 'src']);
  const flagged = Object.keys(S.KEYS).filter(k => S.KEYS[k].where === 'localStorage' && S.KEYS[k].cache);
  assert.deepEqual(flagged.sort(), [...S.REGENERABLE_KEYS].sort(), 'localStorage caches are exactly the evictable ones');
  const families = Object.keys(S.KEYS).filter(k => k.endsWith(':*')).map(k => k.slice(0, -1));
  assert.deepEqual(families.sort(), S.REGENERABLE_IDB.map(re => re.source.replace(/^\^/, '')).sort(), 'IndexedDB families are exactly the evictable ones');
  assert.equal(S.NO_MEMORY_KEYS.test('catalogV3'), true);
  assert.ok('catalogV3' in S.KEYS);
});
