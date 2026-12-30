/* Storage wrappers that never throw: localStorage JSON store with quota handling, an IndexedDB key/value cache with a
 * bounded in-memory layer, a tolerant JSON parser, the registry of everything the app persists, and a small diagnostics
 * channel: every failure (damaged value, full storage, IndexedDB unavailable) is reported through report()/onIssue() so
 * the app can write it into its log instead of falling back silently. UMD: window.StreamlineCore.Storage / require(). */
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

  /**
   * Everything the app persists. tests/unit/core-keys.test.js scans the scripts and fails when a key is written but never
   * read (or the other way round), or when this list and the code disagree - so it stays true.
   *   where  'localStorage' (JSON text) or 'indexedDB' (structured clones; `name:*` is a family of keys)
   *   guard  the shape store.get() must be given for this key (see GUARDS): a saved value of another type or range is ignored,
   *          so a wrong-typed setting can never stop the start-up; the scanner checks every store.get() call against it
   *   setting true: a preference, not user data: the boot-failure card's "Reset settings" removes exactly these (js/safety-net.js
   *          lists them too; the test keeps both lists equal). Logins, favourites, history and progress are never settings.
   *   cache  true: can be rebuilt (provider refresh, online lookup); the REGENERABLE_* lists name the ones dropped first
   *          when space runs out (the IndexedDB catalog is rebuildable too, but is never sacrificed for a smaller entry)
   *   legacy true: written by an older build only; still read once to migrate, then removed
   */
  const LS = 'localStorage', IDB = 'indexedDB';
  const KEYS = {
    xtMeta: { where: LS, owner: 'app.js', guard: 'object', what: 'saved Xtream login: { s: server, u: user, p: password }' },
    proxyUrl: { where: LS, owner: 'app.js', guard: 'urlOrEmpty', setting: true, what: 'custom proxy base URL (http(s) URL, or empty)' },
    uaChoice: { where: LS, owner: 'app.js', guard: 'string', setting: true, what: 'User-Agent selector value (string)' },
    workingUA: { where: LS, owner: 'app.js', guard: 'string', setting: true, what: 'last User-Agent the provider accepted (string)' },
    fav: { where: LS, owner: 'app.js', guard: 'array', what: 'favourite item ids (string[])' },
    watchHistory: { where: LS, owner: 'app.js', guard: 'array', what: 'played entries, newest first, at most 250 (object[])' },
    watchProg: { where: LS, owner: 'app.js', guard: 'object', what: 'resume positions by item id: { pos, dur, pct, completed } (object)' },
    seriesLast: { where: LS, owner: 'app.js', guard: 'object', what: 'last episode watched per series key (object)' },
    tvMode: { where: LS, owner: 'app.js', guard: 'boolean', setting: true, what: 'TV layout on desktop (boolean)' },
    hideFooter: { where: LS, owner: 'app.js', guard: 'boolean', setting: true, what: 'footer hint bar hidden (boolean)' },
    vol: { where: LS, owner: 'app.js', guard: 'unit', setting: true, what: 'player volume 0..1 (number)' },
    subSize: { where: LS, owner: 'app.js', guard: 'fontSize', setting: true, what: 'subtitle font size in px, 8..120 (number)' },
    subColor: { where: LS, owner: 'app.js', guard: 'hexColor', setting: true, what: 'subtitle text colour (#rgb or #rrggbb)' },
    subBgColor: { where: LS, owner: 'app.js', guard: 'hexColor', setting: true, what: 'subtitle background colour (#rgb or #rrggbb)' },
    subBgAlpha: { where: LS, owner: 'app.js', guard: 'unit', setting: true, what: 'subtitle background opacity 0..1 (number)' },
    subLang: { where: LS, owner: 'app.js', guard: 'string', setting: true, what: 'subtitle language filter in the picker (string)' },
    subLangPref: { where: LS, owner: 'app.js', guard: 'string', setting: true, what: 'preferred subtitle language (string)' },
    theme: { where: LS, owner: 'theme.js', setting: true, what: 'theme key (string); theme.js reads it directly and only accepts a known key' },
    fx: { where: LS, owner: 'platform.js', setting: true, what: "visual effects level: 'auto' | 'full' | 'lite'; platform.js reads it directly and only accepts those" },
    style: { where: LS, owner: 'glass.js', setting: true, what: "app style: 'classic' | 'glass'; glass.js reads it directly and only accepts those" },
    glassSlow: { where: LS, owner: 'glass.js', setting: true, what: 'full glass was measured as not smooth on this device (true): Auto uses simple glass; cleared when the viewer changes Visual effects' },
    fastBootV1: { where: LS, owner: 'app.js', guard: 'object', cache: true, what: 'small first-screen catalog snapshot for an instant start' },
    cacheV2: { where: LS, owner: 'app.js', guard: 'object', cache: true, what: 'full catalog, only when neither IndexedDB nor the disk cache took it' },
    refreshFailedAt: { where: LS, owner: 'app.js', guard: 'object', what: 'when each catalog section (live, vod, series) last failed to refresh, in ms: a failed section is not asked for again within 10 minutes, across starts (js/core/refresh.js)' },
    cache: { where: LS, owner: 'app.js', guard: 'array', cache: true, legacy: true, what: 'legacy M3U list of version 1, read once to migrate it' },
    catalogV3: { where: IDB, owner: 'app.js', cache: true, what: "full catalog { live, vod, series, xtSession, savedAt, source: 'xtream'|'m3u', partial? }; source is where it came from (a refresh never replaces one with the other), partial names the sections the last refresh could not deliver (kept from an older refresh, or empty): the next start asks again for those only" },
    'seriesEps:*': { where: IDB, owner: 'app.js', cache: true, what: 'episodes of one Xtream series, by series id' },
    'subSearch:*': { where: IDB, owner: 'app.js', cache: true, what: 'online subtitle search results' },
    'subCm:*': { where: IDB, owner: 'app.js', cache: true, what: 'online subtitle title matches' },
    'subCues:*': { where: IDB, owner: 'app.js', cache: true, what: 'parsed cues of the chosen subtitle, by item id' }
  };
  // Written by older builds but never read by anything; start-up removes the leftovers.
  const RETIRED_KEYS = ['lastSec', 'last', 'src'];

  function isQuotaError(e) {
    return Boolean(e) && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014 || /quota/i.test(`${e.name} ${e.message}`));
  }
  const attempt = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const errorText = e => (e ? `${e.name || 'Error'}${e.message ? `: ${e.message}` : ''}` : '');

  /** Tolerant JSON.parse: BOM/whitespace tolerated, anything unparsable gives `fallback`. */
  function parseJson(text, fallback = null) {
    if (typeof text !== 'string') return fallback;
    try { return JSON.parse(text.replace(/^\uFEFF/, '').trim()); } catch { return fallback; }
  }

  // Shapes a saved value must have to be used: the names go into store.get(key, fallback, guard) and KEYS[key].guard.
  // The named ones describe what the app itself writes (a colour picker gives #rrggbb, a volume is 0..1), so anything else is a
  // damaged or foreign value: it is ignored with a log line and the default applies.
  const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  const GUARDS = {
    array: Array.isArray,
    object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
    string: v => typeof v === 'string',
    number: v => typeof v === 'number' && Number.isFinite(v),
    boolean: v => typeof v === 'boolean',
    unit: v => typeof v === 'number' && v >= 0 && v <= 1,
    fontSize: v => typeof v === 'number' && v >= 8 && v <= 120,
    hexColor: v => typeof v === 'string' && HEX_COLOR.test(v),
    urlOrEmpty: v => typeof v === 'string' && (v === '' || (v.length <= 2048 && /^https?:\/\/\S+$/i.test(v)))
  };

  /**
   * Diagnostics channel. report(level, message, details) buffers entries until subscribe(fn) attaches the log (the app's
   * log does not exist yet while the first settings are read); the buffer is replayed to the subscriber. The same message
   * is logged three times and then only every 50th time, so a failing periodic save cannot flood the log.
   */
  function createIssues(max = 80) {
    const pending = [], counts = new Map();
    let sink = null;
    function emit(entry) {
      if (sink) attempt(() => sink(entry));
      else { pending.push(entry); if (pending.length > max) pending.shift(); }
    }
    return {
      report(level, message, details) {
        const key = `${level}|${message}`;
        const n = (counts.get(key) || 0) + 1;
        counts.set(key, n);
        if (counts.size > 200) counts.delete(counts.keys().next().value);
        if (n > 3 && n % 50 !== 0) return;
        const text = details == null ? '' : attempt(() => String(details), '');
        emit({ ts: new Date().toISOString(), level, source: 'storage', message: n > 3 ? `${message} (x${n})` : message, details: text.slice(0, 300) });
      },
      subscribe(fn) {
        sink = typeof fn === 'function' ? fn : null;
        if (sink) pending.splice(0).forEach(e => attempt(() => sink(e)));
      }
    };
  }

  /** Map-backed stand-in with the localStorage surface, used when real storage is unavailable. */
  function memoryBackend() {
    const m = new Map();
    return {
      getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); },
      key: i => Array.from(m.keys())[i] ?? null, get length() { return m.size; }, clear: () => m.clear()
    };
  }
  /** window.localStorage, or an in-memory fallback when it is blocked (privacy modes, sandboxed frames). */
  function safeLocalStorage(g, report) {
    try {
      const ls = g.localStorage;
      if (!ls) throw Object.assign(new Error('no localStorage'), { name: 'NotSupported' });
      ls.setItem('__sl_probe', '1');
      ls.removeItem('__sl_probe');
      return ls;
    } catch (e) {
      if (isQuotaError(e)) return g.localStorage; // a full store still reads fine
      if (report) attempt(() => report('WARN', 'Browser storage is blocked: settings and favourites last for this session only', errorText(e)));
      return memoryBackend();
    }
  }

  /**
   * JSON store over a localStorage-like backend. get(key, fallback[, guard]) -> value | fallback, set(key, value) -> boolean.
   * Never throws. When the quota is hit, regenerable caches are dropped (in `regenerable` order) before giving up.
   * options: regenerable (eviction order), onEvict(key), report(level, message, details) for every damaged value / failed write.
   */
  function createStore(backend, options) {
    const o = options || {};
    const regenerable = o.regenerable || REGENERABLE_KEYS;
    const onEvict = o.onEvict;
    const note = (level, message, details) => { if (o.report) attempt(() => o.report(level, message, details)); };
    const store = {
      get(key, fallback, guard) {
        let raw;
        try { raw = backend.getItem(key); } catch (e) { note('WARN', `Could not read the saved setting "${key}"`, errorText(e)); return fallback; }
        if (raw == null) return fallback;
        let v;
        try { v = JSON.parse(raw); } catch { note('WARN', `The saved setting "${key}" is damaged and was ignored`, 'not valid JSON'); return fallback; }
        if (v == null) return fallback;
        const check = typeof guard === 'string' ? GUARDS[guard] : guard;
        if (check && !check(v)) { note('WARN', `The saved setting "${key}" has an unexpected shape and was ignored`, typeof guard === 'string' ? `expected ${guard}` : ''); return fallback; }
        return v;
      },
      set(key, value) {
        let json;
        try { json = JSON.stringify(value); } catch (e) { note('WARN', `Could not save "${key}" (it cannot be serialised)`, errorText(e)); return false; }
        if (json === undefined) return store.remove(key);
        try { backend.setItem(key, json); return true; } catch (e) {
          if (!isQuotaError(e)) { note('WARN', `Could not save "${key}"`, errorText(e)); return false; }
        }
        for (const victim of regenerable) {
          if (victim === key || attempt(() => backend.getItem(victim), null) == null) continue;
          attempt(() => backend.removeItem(victim));
          if (onEvict) attempt(() => onEvict(victim));
          note('WARN', `Storage is full: dropped the cached "${victim}" to make room for "${key}"`, '');
          try { backend.setItem(key, json); return true; } catch (e) {
            if (!isQuotaError(e)) { note('WARN', `Could not save "${key}"`, errorText(e)); return false; }
          }
        }
        note('WARN', `Storage is full: "${key}" could not be saved`, '');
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
   * options: indexedDB, dbName, storeName, regenerable, noMemory, openTimeoutMs, mem, report(level, message, details).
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
    const note = (message, details) => { if (o.report) attempt(() => o.report('WARN', message, details)); };
    let db = null, dbProm = null;

    function reset() { db = null; dbProm = null; }
    function openDb() {
      if (db) return Promise.resolve(db);
      if (dbProm) return dbProm;
      dbProm = new Promise(resolve => {
        let settled = false, timer = null;
        const done = (handle, why) => {
          if (handle) { db = handle; handle.onversionchange = () => { attempt(() => handle.close()); reset(); }; }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            if (!handle) note('IndexedDB is unavailable: cached catalogs, episodes and subtitles last for this session only', why || '');
            resolve(handle);
          }
        };
        try {
          if (!idb) return done(null, 'not supported here');
          timer = setTimeout(() => done(null, `opening took more than ${openTimeoutMs >= 1000 ? `${Math.round(openTimeoutMs / 1000)} s` : `${openTimeoutMs} ms`}`), openTimeoutMs); // a hung open must not block start-up forever
          const req = idb.open(dbName, 1);
          req.onupgradeneeded = () => { const d = req.result; if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName); };
          req.onsuccess = () => done(req.result);
          req.onerror = () => done(null, errorText(req.error) || 'open failed');
          req.onblocked = () => done(null, 'blocked by another tab');
        } catch (e) { done(null, errorText(e)); }
      });
      return dbProm;
    }
    const run = (fn, fallback) => openDb().then(handle => (handle ? new Promise(resolve => { try { fn(handle, resolve); } catch (e) { if (e && e.name === 'InvalidStateError') reset(); resolve(fallback); } }) : fallback));

    function read(key) {
      return run((handle, resolve) => {
        const r = handle.transaction(storeName, 'readonly').objectStore(storeName).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => { note(`Could not read "${key}" from IndexedDB`, errorText(r.error)); resolve(undefined); };
      }, undefined);
    }
    function write(key, value) {
      return run((handle, resolve) => {
        const tx = handle.transaction(storeName, 'readwrite');
        try { tx.objectStore(storeName).put(value, key); } catch (e) { resolve({ ok: false, quota: isQuotaError(e), error: e }); return; } // e.g. DataCloneError
        tx.oncomplete = () => resolve({ ok: true });
        const fail = () => resolve({ ok: false, quota: isQuotaError(tx.error), error: tx.error });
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
      const ok = await removeKeys(victims);
      if (victims.length) note(`IndexedDB is full: dropped ${victims.length} cached entr${victims.length === 1 ? 'y' : 'ies'} (episodes, subtitles) to make room`, '');
      return ok;
    }

    return {
      mem,
      /** Forgets the in-memory copies (IndexedDB still has every entry); returns how many there were. */
      dropMemory() { const n = mem.size; mem.clear(); return n; },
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
        if (!res.ok && db) note(res.quota ? `IndexedDB is full: "${key}" could not be cached` : `Could not cache "${key}" in IndexedDB`, errorText(res.error));
        return res.ok;
      },
      async remove(key) { mem.delete(key); return removeKeys([key]); },
      keys: allKeys,
      evictRegenerable
    };
  }

  /**
   * Wires the stores to a global object (window). Returns { store, kv, onIssue, report }: onIssue(fn) receives every storage
   * warning (and everything passed to report()) - buffered ones first; the app forwards them to its log.
   */
  function create(g) {
    const scope = g || (typeof self !== 'undefined' ? self : {});
    const issues = createIssues();
    let idb = null;
    try { idb = scope.indexedDB || null; } catch { idb = null; }
    return {
      store: createStore(safeLocalStorage(scope, issues.report), { report: issues.report }),
      kv: createKv({ indexedDB: idb, report: issues.report }),
      onIssue: issues.subscribe,
      report: issues.report
    };
  }

  return {
    isQuotaError, parseJson, memoryBackend, safeLocalStorage, createStore, createKv, createIssues, create,
    REGENERABLE_KEYS, REGENERABLE_IDB, NO_MEMORY_KEYS, KEYS, RETIRED_KEYS, GUARDS
  };
});
