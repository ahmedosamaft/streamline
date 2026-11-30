/* Memory-pressure policy. The OS asking for memory back (Android onTrimMemory, forwarded by js/native-bridge.js) arrives as the
 * app event Events.emit('memory:low', { level: 'moderate' | 'low' | 'critical', background: boolean, trim: number }). This module
 * decides what goes at which level; the app registers its caches once (js/app.js, data layer) and subscribes once.
 *
 * Contract
 *   - Only things that can be rebuilt are registered: the search index, the query memo and the typo word lists, series episode
 *     lists (IndexedDB or the provider serve them again), in-memory copies of IndexedDB entries, list lookups.
 *   - Never dropped: the catalog behind the visible list, favourites, history, watch progress, the playing item and the series
 *     on screen. Nothing here may touch them.
 *   - Levels are cumulative and cheapest first: 'moderate' runs the moderate drops, 'low' those plus the low ones, 'critical' all.
 *   - A drop returns what it freed (a string, a count or true) or a falsy value when there was nothing to free. It must be safe
 *     to repeat. If one throws, it is logged and the others still run.
 *   - One log line per drop that freed something: "Low memory (low, app in background): dropped the search index" + details.
 *   - After a 'low' or 'critical' event the app is under pressure for a while (underPressure()): idle warm-ups must not
 *     rebuild what was just freed; whatever is needed again is rebuilt lazily by the next use.
 * UMD: window.StreamlineCore.Memory / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).Memory = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LEVELS = { moderate: 1, low: 2, critical: 3 };
  const COOLDOWN_MS = 120000;

  /** 1..3 for 'moderate' | 'low' | 'critical' (as a name or as the event payload), 0 for anything else. */
  function levelOf(info) {
    const name = info !== null && typeof info === 'object' ? info.level : info;
    return typeof name === 'string' && Object.prototype.hasOwnProperty.call(LEVELS, name) ? LEVELS[name] : 0;
  }

  /**
   * @param {{log?:(message:string,details:string)=>void, now?:()=>number, cooldownMs?:number}} [options]
   * @returns {{add:Function,handle:Function,underPressure:()=>boolean,releases:()=>{level:string,name:string}[]}}
   */
  function create(options) {
    const o = options || {};
    const now = typeof o.now === 'function' ? o.now : Date.now;
    const cooldownMs = o.cooldownMs == null ? COOLDOWN_MS : Math.max(0, Number(o.cooldownMs) || 0);
    const say = (message, details) => { if (typeof o.log === 'function') { try { o.log(message, details || ''); } catch { /* the log must not stop the release */ } } };
    const releases = [];
    let pressureUntil = 0;
    const names = Object.keys(LEVELS);

    const api = {
      /** Registers a drop that runs from `level` upwards. Drops of the same level run in the order they were added. */
      add(level, name, drop) {
        if (!levelOf(level) || typeof drop !== 'function') throw new TypeError(`Memory.add: a level (${names.join(' | ')}), a name and a function are required`);
        releases.push({ level: LEVELS[level], name: String(name), drop });
        releases.sort((a, b) => a.level - b.level);
        return api;
      },
      /**
       * The 'memory:low' handler. Runs every drop up to the event's level, logs one line for each that freed something.
       * @returns {{level:string,background:boolean,dropped:{name:string,level:string,freed:string}[],failed:string[]}|null} null for an unknown level
       */
      handle(info) {
        const lv = levelOf(info);
        if (!lv) return null;
        const background = Boolean(info && typeof info === 'object' && info.background);
        const level = names[lv - 1];
        if (lv >= LEVELS.low) pressureUntil = now() + cooldownMs;
        const where = `Low memory (${level}${background ? ', app in background' : ''})`;
        const dropped = [], failed = [];
        for (const r of releases) {
          if (r.level > lv) break;
          let result;
          try { result = r.drop(info); } catch (err) {
            failed.push(r.name);
            say(`${where}: could not drop ${r.name}`, err && err.message ? err.message : String(err));
            continue;
          }
          if (!result) continue;
          const freed = typeof result === 'string' ? result : typeof result === 'number' ? String(result) : '';
          dropped.push({ name: r.name, level: names[r.level - 1], freed });
          say(`${where}: dropped ${r.name}`, freed);
        }
        return { level, background, dropped, failed };
      },
      /** True for a while after a 'low' or 'critical' event: do not rebuild idle-time caches now. */
      underPressure() { return now() < pressureUntil; },
      /** What is registered, in the order it runs. */
      releases() { return releases.map(r => ({ level: names[r.level - 1], name: r.name })); }
    };
    return api;
  }

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // A drop's report: nothing held -> '' (no log line); a count -> its text; null (not countable on this engine) -> a line without numbers.
  const freed = (n, text) => (n === 0 || n === undefined ? '' : n === null ? 'amount unknown' : text(n));
  /**
   * The data layer's caches at the levels of the contract above. Everything is passed in, so this module stays independent
   * and the app, the unit tests and the e2e test run the very same policy.
   * @param {ReturnType<typeof create>} governor
   * @param {{search:object,library:object,kv:object,episodes:object,fmtSize:(n:number)=>string}} parts
   *   search: Core.Search (dropVocabulary, clearMemo, dropIndexes); library: Core.Library (dropViews); kv: Core.Storage kv (dropMemory);
   *   episodes: the series-episode LRU (size, trimTo); fmtSize: Core.Text.fmtSize
   */
  function registerDataLayer(governor, parts) {
    const { search, library, kv, episodes, fmtSize } = parts;
    return governor
      .add('moderate', 'the typo word lists', () => { const r = search.dropVocabulary(); return freed(r.lists, n => `${plural(n, 'list', 'lists')}, ${r.words} words`); })
      .add('moderate', 'the remembered search results', () => freed(search.clearMemo(), n => plural(n, 'result', 'results')))
      .add('moderate', 'half of the cached series episode lists', () => freed(episodes.trimTo(Math.floor(episodes.size / 2)), n => plural(n, 'series', 'series')))
      .add('low', 'the search index', () => { const r = search.dropIndexes(); return freed(r.indexes, n => `${plural(n, 'catalog', 'catalogs')}, about ${fmtSize(r.bytes)}`); })
      .add('low', 'the in-memory copies of cached lookups', () => freed(kv.dropMemory(), n => plural(n, 'entry', 'entries')))
      .add('critical', 'the rest of the cached series episode lists', () => freed(episodes.trimTo(0), n => plural(n, 'series', 'series')))
      .add('critical', 'the list lookups (favourites, continue watching, categories)', () => freed(library.dropViews(), n => plural(n, 'list', 'lists')));
  }

  return { LEVELS, COOLDOWN_MS, levelOf, create, registerDataLayer };
});
