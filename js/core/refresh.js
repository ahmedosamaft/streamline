/* Refresh policy: what a catalog refresh may do, decided without touching the network or the screen (the app asks, then acts).
 *
 * Where the saved catalog came from is its "source": 'xtream' (the provider's player_api lists) or 'm3u' (a playlist: link, file,
 * paste or /get.php). Item ids, kinds and links differ between the two, so favourites, history and progress keyed by id stop matching
 * when one silently replaces the other. Only the viewer may switch. A background refresh (start-up, a stale or incomplete cache, the
 * connection coming back) therefore
 *   - never falls back to /get.php while something is saved (the fallback is for the first load; on a weak TV that download is huge),
 *   - never replaces a saved catalog with one of the other source,
 *   - never asks again for a section that failed less than BACKOFF_MS ago, across starts (the failures are kept in a small record).
 * An explicit action of the viewer (Load, a changed playlist) ignores all of this and may replace what is saved.
 * UMD: window.StreamlineCore.Refresh / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).Refresh = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SECTIONS = ['live', 'vod', 'series'];
  const STALE_MS = 4 * 3600 * 1000; // a saved catalog older than this is asked for again at start-up
  const BACKOFF_MS = 10 * 60 * 1000; // a section that failed is not requested again sooner than this

  const isSource = v => v === 'xtream' || v === 'm3u';
  const known = list => (Array.isArray(list) ? SECTIONS.filter(s => list.includes(s)) : []);

  /**
   * The source of a saved catalog (a payload as persistPayload() writes it, a fast-start snapshot, a disk copy). Caches written before
   * the field existed are told apart by their session: only the player_api lists come with one. null when there is nothing.
   */
  function sourceOf(saved) {
    if (!saved || typeof saved !== 'object') return null;
    if (isSource(saved.source)) return saved.source;
    const xs = saved.xtSession;
    return xs && typeof xs === 'object' && xs.base ? 'xtream' : 'm3u';
  }
  /** The source of what a load just delivered: the Xtream session exists for player_api lists only (an M3U catalog has none). */
  const sourceOfLoad = xtSession => (xtSession ? 'xtream' : 'm3u');

  /** True while `section` failed less than BACKOFF_MS ago. A timestamp in the future (the clock was set back) counts for nothing. */
  function cooling(failedAt, section, now) {
    const at = failedAt && typeof failedAt === 'object' ? Number(failedAt[section]) : 0;
    return at > 0 && now >= at && now - at < BACKOFF_MS;
  }

  /**
   * What a refresh may do right now.
   * @param {object} o
   * @param {'user'|'start'|'online'} [o.trigger] user: the viewer pressed Load / changed the playlist; start: start-up; online: the connection came back
   * @param {null|{source:string,savedAt:number,partial?:string[],incomplete?:boolean}} o.cache the saved catalog, null when there is none.
   *   partial: sections the last refresh could not deliver (missing, or kept from an older refresh); incomplete: only a snapshot is saved.
   * @param {Record<string,number>} [o.failedAt] when each section last failed, ms
   * @param {number} [o.now]
   * @param {boolean} [o.hasLogin] the Xtream login to refresh with is known
   * @returns {{run:boolean, why:string, sections:string[], m3uFallback:boolean, waitMs?:number, cooling?:string[]}}
   *   why: user | first-load | stale | partial | incomplete (run) / fresh | source | backoff | no-login (do not run);
   *   source: a refresh is due but the saved catalog is a playlist, which only the viewer's Load may refresh;
   *   sections: what to ask the provider for; m3uFallback: whether /get.php may be tried when player_api gives nothing.
   */
  function plan(o) {
    const opt = o || {};
    const trigger = opt.trigger || 'start';
    const now = Number.isFinite(opt.now) ? opt.now : Date.now();
    const none = why => ({ run: false, why, sections: [], m3uFallback: false });
    if (trigger === 'user') return { run: true, why: 'user', sections: SECTIONS.slice(), m3uFallback: true };
    if (opt.hasLogin === false) return none('no-login');
    const cache = opt.cache;
    if (!cache) return { run: true, why: 'first-load', sections: SECTIONS.slice(), m3uFallback: true };

    const partial = known(cache.partial);
    const stale = Number(cache.savedAt) > 0 && now - Number(cache.savedAt) > STALE_MS;
    let why, due;
    if (cache.incomplete) { why = 'incomplete'; due = SECTIONS.slice(); }
    else if (stale) { why = 'stale'; due = SECTIONS.slice(); }
    else if (partial.length) { why = 'partial'; due = partial; }
    else return none('fresh');
    // Refreshing a saved M3U playlist with the Xtream login would swap one source for the other.
    if (cache.source !== 'xtream') return none('source');
    const waiting = due.filter(s => cooling(opt.failedAt, s, now));
    const ready = due.filter(s => !waiting.includes(s));
    if (!ready.length) {
      const waitMs = Math.min(...waiting.map(s => BACKOFF_MS - (now - Number(opt.failedAt[s])))); // until the first of them may be asked again
      return { ...none('backoff'), waitMs, cooling: waiting };
    }
    return { run: true, why, sections: ready, m3uFallback: false };
  }

  /**
   * May a refresh started by `trigger` replace what is saved with what it delivered? saved / result: { source, user } (user: the Xtream
   * user name, when there is one). A background refresh keeps the saved catalog when it would swap the source or the login, and when it
   * delivered only some sections (opts.partialOnly) that cannot be merged into a list from another server (opts.mergeable === false).
   * @returns {{ok:boolean, why?:'source'|'account'|'server'}}
   */
  function mayReplace(trigger, saved, result, opts) {
    if (trigger === 'user' || !saved || !isSource(saved.source)) return { ok: true };
    const r = result || {}, o = opts || {};
    if (r.source !== saved.source) return { ok: false, why: 'source' };
    if (saved.user && r.user && saved.user !== r.user) return { ok: false, why: 'account' };
    if (o.partialOnly && o.mergeable === false) return { ok: false, why: 'server' };
    return { ok: true };
  }

  /**
   * The failure record after a refresh: the sections asked for that failed get `now`, the ones asked for that arrived are cleared,
   * entries of sections not asked for stay until they expire. Never mutates `record`; {} means there is nothing to remember.
   */
  function settleFailures(record, o) {
    const opt = o || {};
    const now = Number.isFinite(opt.now) ? opt.now : Date.now();
    const asked = Array.isArray(opt.requested) ? known(opt.requested) : SECTIONS;
    const failed = known(Array.isArray(opt.failed) ? opt.failed : Object.keys(opt.failed || {}));
    const out = {};
    for (const s of SECTIONS) {
      if (asked.includes(s)) {
        if (failed.includes(s)) out[s] = now;
      } else if (cooling(record, s, now)) out[s] = Number(record[s]);
    }
    return out;
  }

  /** "a minute", "7 minutes": for the log. */
  function describeWait(ms) {
    const minutes = Math.ceil(Math.max(0, Number(ms) || 0) / 60000);
    return minutes <= 1 ? 'a minute' : `${minutes} minutes`;
  }

  return { SECTIONS, STALE_MS, BACKOFF_MS, sourceOf, sourceOfLoad, cooling, plan, mayReplace, settleFailures, describeWait };
});
