/* Watch-state helpers (pure): favourites, resume progress, history entries and history -> playable item rebuilding.
 * The app keeps the live state (Set / array / maps); these functions only compute on what they are given.
 * UMD: window.StreamlineCore.Library / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).Library = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HISTORY_LIMIT = 250;

  // ---- Favourites (a Set of item ids; legacy entries may hold the stream url) -----------------------------------
  function favKey(item) { return (item && (item.id || item.url)) || ''; }
  function isFav(favSet, item) { return Boolean(item && (favSet.has(favKey(item)) || (item.url && favSet.has(item.url)))); }
  /** Flips the favourite flag in place; returns whether the item is a favourite afterwards. */
  function toggleFav(favSet, item) {
    if (!item) return false;
    const k = favKey(item);
    if (isFav(favSet, item)) { favSet.delete(k); if (item.url) favSet.delete(item.url); return false; }
    if (k) { favSet.add(k); return true; }
    return false;
  }

  // ---- Progress ---------------------------------------------------------------------------------------------------
  function getProg(watchProg, item) {
    if (!item) return null;
    return watchProg[item.id] || (item.url ? watchProg[item.url] : null) || null;
  }

  // ---- History ------------------------------------------------------------------------------------------------------
  /**
   * @param {object} item played item
   * @param {{hasIds?:boolean,now?:number}} [opts] hasIds: an Xtream session can rebuild the urls, so they are not stored
   */
  function makeHistoryEntry(item, opts) {
    const o = opts || {};
    const hasIds = Boolean(o.hasIds);
    return {
      id: item.id || item.url,
      kind: item.kind || 'live',
      isVod: Boolean(item.isVod),
      sId: item.sId,
      epId: item.epId,
      seriesId: item.seriesId,
      seriesKey: item.seriesKey || (item.seriesId ? `series:${item.seriesId}` : ''),
      seriesName: item.seriesName || '',
      season: item.season || '',
      name: item.name || 'Untitled',
      logo: item.logo || '',
      group: item.group || '',
      ext: item.ext || '',
      file: item.file || '',
      duration: item.duration || '',
      url: hasIds ? '' : (item.url || ''),
      altUrl: hasIds ? '' : (item.altUrl || ''),
      watchedAt: o.now == null ? Date.now() : o.now
    };
  }
  /** New list with `entry` first and any older entry with the same id removed, capped at `limit`. */
  function pushHistory(list, entry, limit = HISTORY_LIMIT) {
    const out = [entry];
    for (let i = 0; i < list.length && out.length < limit; i++) if (list[i].id !== entry.id) out.push(list[i]);
    return out;
  }

  /** Lookup of a catalog series for a history entry: by key/id, then Xtream series id, then name. */
  function createSeriesLookup(seriesList) {
    const map = new Map();
    for (const s of seriesList) {
      if (s.id) map.set(String(s.id), s);
      if (s.seriesId) map.set('sid:' + s.seriesId, s);
      if (s.name && !map.has('n:' + s.name)) map.set('n:' + s.name, s);
    }
    return h => (h.seriesKey && map.get(String(h.seriesKey))) || (h.seriesId && map.get('sid:' + h.seriesId)) || (h.seriesName && map.get('n:' + h.seriesName)) || null;
  }

  /**
   * History entry -> playable item. With an Xtream session the stream urls are rebuilt from the stored ids (so a
   * changed password/server keeps working); episodes borrow the parent series poster.
   * @param {object|null} h history entry
   * @param {{base:string,user:string,pass?:string,primaryExt?:string,altExt?:string}|null} xs
   * @param {(h:object)=>object|null} [findParent]
   */
  function hydrateHistoryItem(h, xs, findParent) {
    if (!h) return null;
    let url = h.url || '', altUrl = h.altUrl || '', logo = h.logo || '';
    if (h.kind === 'episode' && findParent) {
      const parent = findParent(h);
      if (parent && parent.logo) logo = parent.logo;
    }
    if (xs && xs.base && xs.user) {
      const eu = encodeURIComponent(xs.user), ep = encodeURIComponent(xs.pass || '');
      const base = xs.base.replace(/\/+$/, '');
      if (h.kind === 'live' && h.sId) {
        const pExt = xs.primaryExt || 'm3u8', aExt = xs.altExt || '';
        url = `${base}/live/${eu}/${ep}/${h.sId}.${pExt}`;
        altUrl = aExt ? `${base}/live/${eu}/${ep}/${h.sId}.${aExt}` : '';
      } else if (h.kind === 'vod' && h.sId) {
        const ext = String(h.ext || 'mp4').replace(/^\./, '');
        url = `${base}/movie/${eu}/${ep}/${h.sId}.${ext}`;
        altUrl = `${base}/movie/${eu}/${ep}/${h.sId}.${ext === 'mp4' ? 'mkv' : 'mp4'}`;
      } else if (h.kind === 'episode' && h.epId) {
        const ext = String(h.ext || 'mp4').replace(/^\./, '');
        url = `${base}/series/${eu}/${ep}/${h.epId}.${ext}`;
        altUrl = `${base}/series/${eu}/${ep}/${h.epId}.${ext === 'mp4' ? 'mkv' : 'mp4'}`;
      }
    }
    return { ...h, url, altUrl, logo };
  }

  // ---- Sanitising what was read back from storage -----------------------------------------------------------------
  const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  /** Keeps only usable history entries (objects with an id), newest first, capped. */
  function sanitizeHistory(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < HISTORY_LIMIT; i++) if (isPlainObject(list[i]) && list[i].id) out.push(list[i]);
    return out;
  }
  /** Favourite ids: strings only. */
  function sanitizeFavorites(list) { return Array.isArray(list) ? list.filter(x => typeof x === 'string' && x) : []; }
  /** Progress maps: a plain object whose values are plain objects. */
  function sanitizeProgressMap(map) {
    if (!isPlainObject(map)) return {};
    const out = {};
    for (const k of Object.keys(map)) if (k !== '__proto__' && isPlainObject(map[k])) out[k] = map[k];
    return out;
  }

  /**
   * Favourites, history and progress as the app keeps them, read through a store (Storage.createStore): unusable entries
   * are dropped and described in `issues` ({ message, details }) so the caller can write them into its log.
   * @returns {{fav:Set<string>,history:object[],watchProg:object,seriesLast:object,issues:{message:string,details:string}[]}}
   */
  function loadWatchState(store) {
    const issues = [];
    const dropped = (key, n) => { if (n > 0) issues.push({ message: `Dropped ${n} unusable entr${n === 1 ? 'y' : 'ies'} from the saved "${key}"`, details: '' }); };
    const favRaw = store.get('fav', [], 'array'), histRaw = store.get('watchHistory', [], 'array');
    const progRaw = store.get('watchProg', {}, 'object'), lastRaw = store.get('seriesLast', {}, 'object');
    const fav = sanitizeFavorites(favRaw);
    const history = sanitizeHistory(histRaw);
    const watchProg = sanitizeProgressMap(progRaw), seriesLast = sanitizeProgressMap(lastRaw);
    dropped('fav', favRaw.length - fav.length);
    dropped('watchHistory', histRaw.filter(x => !(isPlainObject(x) && x.id)).length);
    dropped('watchProg', Object.keys(progRaw).length - Object.keys(watchProg).length);
    dropped('seriesLast', Object.keys(lastRaw).length - Object.keys(seriesLast).length);
    return { fav: new Set(fav), history, watchProg, seriesLast, issues };
  }

  // ---- Per-section lookups -------------------------------------------------------------------------------------------
  const EMPTY = Object.freeze([]);
  let views = new WeakMap();
  const liveViews = typeof WeakRef === 'function' ? new Set() : null; // WeakRef of every view since the last drop (counting only)
  const addIndex = (map, key, i) => {
    const cur = map.get(key);
    if (cur === undefined) map.set(key, i);
    else if (typeof cur === 'number') map.set(key, [cur, i]);
    else cur.push(i);
  };
  const collect = (map, key, into) => {
    const v = map.get(key);
    if (v === undefined) return;
    if (typeof v === 'number') into.add(v); else for (let k = 0; k < v.length; k++) into.add(v[k]);
  };
  function buildView(pool) {
    let idMap = null, urlMap = null, groups = null;
    const ids = () => {
      if (!idMap) { idMap = new Map(); for (let i = 0; i < pool.length; i++) { const id = pool[i] && pool[i].id; if (id) addIndex(idMap, id, i); } }
      return idMap;
    };
    const urls = () => {
      if (!urlMap) { urlMap = new Map(); for (let i = 0; i < pool.length; i++) { const u = pool[i] && pool[i].url; if (u) addIndex(urlMap, u, i); } }
      return urlMap;
    };
    const inOrder = set => Array.from(set).sort((a, b) => a - b);
    const favoriteSet = fav => {
      const hit = new Set();
      if (fav && fav.size) {
        const idm = ids(), urlm = urls();
        for (const k of fav) { collect(idm, k, hit); collect(urlm, k, hit); }
      }
      return hit;
    };
    const continueIndices = (kind, watchProg, seriesLast) => {
      const cand = new Set(), keep = [];
      if (kind === 'vod' && watchProg) {
        const keys = Object.keys(watchProg);
        if (keys.length) { // the lookup maps are only worth building when something was watched
          const idm = ids(), urlm = urls();
          for (const k of keys) { collect(idm, k, cand); collect(urlm, k, cand); }
        }
        for (const i of inOrder(cand)) {
          const it = pool[i], p = watchProg[it.id] || (it.url ? watchProg[it.url] : null) || null;
          if (p && !p.completed && p.pos >= 5) keep.push(i);
        }
      } else if (kind === 'series' && seriesLast) {
        const keys = Object.keys(seriesLast).filter(k => seriesLast[k]);
        if (keys.length) {
          const idm = ids();
          for (const k of keys) collect(idm, k, cand);
        }
        for (const i of inOrder(cand)) keep.push(i);
      }
      return keep;
    };
    return {
      size: pool.length,
      byGroup(group) {
        if (!groups) { groups = new Map(); for (let i = 0; i < pool.length; i++) { const g = pool[i] && pool[i].group; let a = groups.get(g); if (!a) groups.set(g, a = []); a.push(pool[i]); } }
        return groups.get(group) || EMPTY;
      },
      favoriteCount: fav => favoriteSet(fav).size,
      favoriteItems: fav => inOrder(favoriteSet(fav)).map(i => pool[i]),
      continueCount: (kind, watchProg, seriesLast) => continueIndices(kind, watchProg, seriesLast).length,
      continueItems: (kind, watchProg, seriesLast) => continueIndices(kind, watchProg, seriesLast).map(i => pool[i])
    };
  }
  /**
   * Lookups over one catalog array (live / vod / series), cached for that array (built on first use, ~5 ms for 32k items),
   * so the list view stops rescanning tens of thousands of items on every render. Each call equals the scan it replaces:
   *   byGroup(g)                                        pool.filter(it => it.group === g)
   *   favoriteItems(fav), favoriteCount(fav)            pool.filter(isFav)
   *   continueItems(kind, watchProg, seriesLast), continueCount(...)
   *        the "Continue" category: kind 'vod' = movies with a resume position (getProg), kind 'series' = series with a
   *        remembered episode (seriesLast[id]); nothing for 'live'
   * Item lists are in catalog order; byGroup() returns a shared array - treat every result as read-only.
   */
  function sectionView(pool) {
    if (!Array.isArray(pool)) return buildView([]);
    let v = views.get(pool);
    if (!v || v.size !== pool.length) {
      v = buildView(pool);
      views.set(pool, v);
      if (liveViews) {
        if (liveViews.size > 64) for (const ref of liveViews) if (!ref.deref()) liveViews.delete(ref);
        liveViews.add(new WeakRef(v));
      }
    }
    return v;
  }
  /** Forgets every cached view (the next sectionView() call rebuilds its maps); returns how many were alive (null where WeakRef is missing: not known). */
  function dropViews() {
    let n = 0;
    if (liveViews) { for (const ref of liveViews) if (ref.deref()) n++; liveViews.clear(); }
    views = new WeakMap();
    return liveViews ? n : null;
  }

  return {
    HISTORY_LIMIT, favKey, isFav, toggleFav, getProg, makeHistoryEntry, pushHistory, createSeriesLookup, hydrateHistoryItem,
    sanitizeHistory, sanitizeFavorites, sanitizeProgressMap, loadWatchState, sectionView, dropViews
  };
});
