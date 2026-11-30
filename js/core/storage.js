/* Storage wrappers that never throw: localStorage JSON store with quota handling, an IndexedDB key/value cache with a
 * bounded in-memory layer, and a tolerant JSON parser. UMD: window.StreamlineCore.Storage / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lru'));
  else (root.StreamlineCore = root.StreamlineCore || {}).Storage = factory(root.StreamlineCore.LRU);
})(typeof self !== 'undefined' ? self : this, function (LRU) {
  'use strict';

  // localStorage keys that can be rebuilt (network refresh); the first one listed is dropped first when the quota is hit.
  const REGENERABLE_KEYS = ['cache', 'cacheV2', 'fastBootV1'];
  // IndexedDB entries that are only caches (subtitle lookups/cues, per-series episode lists).
  const REGENERABLE_IDB = [/^subCues:/, /^subSearch:/, /^subCm:/, /^seriesEps:/];
  // The full catalog lives in `catalog`; keeping the raw payload in memory as well would double its footprint.
  const NO_MEMORY_KEYS = /^catalogV\d+$/;

  function isQuotaError(e) {
    return Boolean(e) && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014 || /quota/i.test(String(e.name || e.message || '')));
  }
  const attempt = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

  /** Tolerant JSON.parse: BOM/whitespace tolerated, anything unparsable gives `fallback`. */
  function parseJson(text, fallback = null) {
    if (typeof text !== 'string') return fallback;
    try { return JSON.parse(text.replace(/^\uFEFF/, '').trim()); } catch { return fallback; }
  }

  const GUARDS = {
    array: Array.isArray,
    object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
    string: v => typeof v === 'string',
    number: v => typeof v === 'number' && Number.isFinite(v),
    boolean: v => typeof v === 'boolean'
  };

  /** Map-backed stand-in with the localStorage surface, used when real storage is unavailable. */
  function memoryBackend() {
    const m = new Map();
    return {
      getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); },
      key: i => Array.from(m.keys())[i] ?? null, get length() { return m.size; }, clear: () => m.clear()
    };
  }
  /** window.localStorage, or an in-memory fallback when it is blocked (privacy modes, sandboxed frames). */
  function safeLocalStorage(g) {
    try {
      const ls = g.localStorage;
      if (!ls) return memoryBackend();
      ls.setItem('__sl_probe', '1');
      ls.removeItem('__sl_probe');
      return ls;
    } catch (e) {
      return isQuotaError(e) ? g.localStorage : memoryBackend(); // a full store still reads fine
    }
  }

  /**
   * JSON store over a localStorage-like backend. get(key, fallback[, guard]) -> value | fallback, set(key, value) -> boolean.
   * Never throws. When the quota is hit, regenerable caches are dropped (in `regenerable` order) before giving up.
   */
  function createStore(backend, options) {
    const o = options || {};
    const regenerable = o.regenerable || REGENERABLE_KEYS;
    const onEvict = o.onEvict;
    const store = {
      get(key, fallback, guard) {
        try {
          const raw = backend.getItem(key);
          if (raw == null) return fallback;
          const v = JSON.parse(raw);
          if (v == null) return fallback;
          const check = typeof guard === 'string' ? GUARDS[guard] : guard;
          return check && !check(v) ? fallback : v;
        } catch { return fallback; }
      },
      set(key, value) {
        let json;
        try { json = JSON.stringify(value); } catch { return false; }
        if (json === undefined) return store.remove(key);
        try { backend.setItem(key, json); return true; } catch (e) { if (!isQuotaError(e)) return false; }
        for (const victim of regenerable) {
          if (victim === key || attempt(() => backend.getItem(victim), null) == null) continue;
          attempt(() => backend.removeItem(victim));
          if (onEvict) attempt(() => onEvict(victim));
          try { backend.setItem(key, json); return true; } catch (e) { if (!isQuotaError(e)) return false; }
        }
        return false;
      },
      remove(key) { try { backend.removeItem(key); return true; } catch { return false; } },
      has(key) { return attempt(() => backend.getItem(key) != null, false); }
    };
    return store;
  }

  /**
   * Promise key/value cache on IndexedDB (get -> value | null, set -> boolean, remove, keys) with a small LRU in front.
   * Every failure resolves instead of rejecting; without IndexedDB it behaves as an in-memory cache.
   */
  function createKv(options) {
    const o = options || {};
    const idb = o.indexedDB === undefined ? (typeof indexedDB !== 'undefined' ? indexedDB : null) : o.indexedDB;
    const dbName = o.dbName || 'streamline_cache_db', storeName = o.storeName || 'kv';
    const regenerable = o.regenerable || REGENERABLE_IDB;
    const noMemory = o.noMemory === undefined ? NO_MEMORY_KEYS : o.noMemory;
    const openTimeoutMs = o.openTimeoutMs == null ? 8000 : o.openTimeoutMs;
    const sizeOf = v => (Array.isArray(v) ? v.length : v && typeof v === 'object' ? ((v.episodes && v.episodes.length) || (v.cues && v.cues.length) || 1) : 1);
    const mem = o.mem || new LRU({ max: 64, maxCost: 20000, cost: sizeOf });
    const skipMem = key => Boolean(noMemory) && noMemory.test(key);
    let db = null, dbProm = null;

    function reset() { db = null; dbProm = null; }
    function openDb() {
      if (db) return Promise.resolve(db);
      if (dbProm) return dbProm;
      dbProm = new Promise(resolve => {
        let settled = false, timer = null;
        const done = handle => { if (handle) { db = handle; handle.onversionchange = () => { attempt(() => handle.close()); reset(); }; } if (!settled) { settled = true; clearTimeout(timer); resolve(handle); } };
        try {
          if (!idb) return done(null);
          timer = setTimeout(() => done(null), openTimeoutMs); // a hung open must not block start-up forever
          const req = idb.open(dbName, 1);
          req.onupgradeneeded = () => { const d = req.result; if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName); };
          req.onsuccess = () => done(req.result);
          req.onerror = () => done(null);
          req.onblocked = () => done(null);
        } catch { done(null); }
      });
      return dbProm;
    }
    const run = (fn, fallback) => openDb().then(handle => (handle ? new Promise(resolve => { try { fn(handle, resolve); } catch (e) { if (e && e.name === 'InvalidStateError') reset(); resolve(fallback); } }) : fallback));

    function read(key) {
      return run((handle, resolve) => {
        const r = handle.transaction(storeName, 'readonly').objectStore(storeName).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(undefined);
      }, undefined);
    }
    function write(key, value) {
      return run((handle, resolve) => {
        const tx = handle.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value, key);
        tx.oncomplete = () => resolve({ ok: true });
        const fail = () => resolve({ ok: false, quota: isQuotaError(tx.error) });
        tx.onerror = fail;
        tx.onabort = fail;
      }, { ok: false, quota: false });
    }
    function allKeys() {
      return run((handle, resolve) => {
        const s = handle.transaction(storeName, 'readonly').objectStore(storeName);
        if (typeof s.getAllKeys !== 'function') return resolve([]);
        const r = s.getAllKeys();
        r.onsuccess = () => resolve(Array.from(r.result || []));
        r.onerror = () => resolve([]);
      }, []);
    }
    function removeKeys(keys) {
      if (!keys.length) return Promise.resolve(true);
      return run((handle, resolve) => {
        const tx = handle.transaction(storeName, 'readwrite'), s = tx.objectStore(storeName);
        keys.forEach(k => s.delete(k));
        tx.oncomplete = () => resolve(true);
        tx.onerror = tx.onabort = () => resolve(false);
      }, false);
    }
    async function evictRegenerable(except) {
      const victims = (await allKeys()).filter(k => k !== except && typeof k === 'string' && regenerable.some(re => re.test(k)));
      victims.forEach(k => mem.delete(k));
      return removeKeys(victims);
    }

    return {
      mem,
      async get(key) {
        if (mem.has(key)) return mem.get(key);
        const value = await read(key);
        if (value !== undefined && !skipMem(key)) mem.set(key, value);
        return value === undefined ? null : value;
      },
      async set(key, value) {
        if (skipMem(key)) mem.delete(key); else mem.set(key, value);
        let res = await write(key, value);
        if (!res.ok && res.quota) {
          await evictRegenerable(key);
          res = await write(key, value);
        }
        return res.ok;
      },
      async remove(key) { mem.delete(key); return removeKeys([key]); },
      keys: allKeys,
      evictRegenerable
    };
  }

  /** Wires both stores to a global object (window). */
  function create(g) {
    const scope = g || (typeof self !== 'undefined' ? self : {});
    let idb = null;
    try { idb = scope.indexedDB || null; } catch { idb = null; }
    return { store: createStore(safeLocalStorage(scope)), kv: createKv({ indexedDB: idb }) };
  }

  return { isQuotaError, parseJson, memoryBackend, safeLocalStorage, createStore, createKv, create, REGENERABLE_KEYS, REGENERABLE_IDB, NO_MEMORY_KEYS };
});
