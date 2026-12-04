/* Catalog building blocks (pure): hydrate raw/cached payloads into playable items, serialise for the disk caches,
 * classify M3U entries into live / movies / series, group index with per-group counts, de-duplication.
 * UMD: window.StreamlineCore.Catalog / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./text'), require('./m3u'));
  else (root.StreamlineCore = root.StreamlineCore || {}).Catalog = factory(root.StreamlineCore.Text, root.StreamlineCore.M3U);
})(typeof self !== 'undefined' ? self : this, function (Text, M3U) {
  'use strict';

  const { norm, urlBaseName } = Text;
  const isItem = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  /** A provider timestamp (seconds since 1970, as a number or numeric text; milliseconds are scaled down) -> whole seconds, 0 when there is none or it is nonsense. */
  const epochSeconds = v => {
    const n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n > 1e11 ? n / 1000 : n) : 0;
  };
  /** Sets the item's `added` (when the provider listed one): items without it keep their old shape, so caches and payloads do not grow. */
  const withAdded = (item, v) => { const t = epochSeconds(v); if (t > 0) item.added = t; return item; };

  // ---- Hydrate: raw Xtream/M3U/cached payload -> items with playable urls ----------------------------------------
  /**
   * @param {{live?:object[],vod?:object[],series?:object[],xtSession?:object}} raw
   * @param {{base:string,user:string,pass:string,primaryExt?:string,altExt?:string}|null} [sessionObj] Xtream session
   * @returns {{live:object[],vod:object[],series:object[],xtSession:object|null,skipped?:{live:number,vod:number,series:number,episodes:number,sections:string[]}}}
   * Xtream entries only carry ids; their stream urls are rebuilt here from the session.
   * A damaged cache is handled in two ways: entries that are not objects are skipped and counted in `skipped` (present only
   * when something was skipped, so the app can log it); when nothing usable is left, or the saved login has no server
   * address, it throws - the start-up guard then drops that cache and loads from the provider.
   */
  function hydrate(raw, sessionObj) {
    const xs = sessionObj || (raw && raw.xtSession) || null;
    if (xs && !(typeof xs.base === 'string' && xs.base)) throw new Error('Catalog data is damaged: the saved login has no server address');
    const eu = xs ? encodeURIComponent(xs.user) : '', ep = xs ? encodeURIComponent(xs.pass) : '';
    const base = xs ? xs.base.replace(/\/+$/, '') : '';
    const pExt = (xs && xs.primaryExt) || 'm3u8', aExt = (xs && xs.altExt) || '';
    const damage = { live: 0, vod: 0, series: 0, episodes: 0, sections: [] };
    const listOf = key => {
      const v = raw && raw[key];
      if (v == null) return [];
      if (Array.isArray(v)) return v;
      damage.sections.push(key);
      return [];
    };
    const liveIn = listOf('live'), vodIn = listOf('vod'), seriesIn = listOf('series');

    const live = [];
    for (let idx = 0; idx < liveIn.length; idx++) {
      const c = liveIn[idx];
      if (!isItem(c)) { damage.live++; continue; }
      const url = c.url || (xs && c.sId ? `${base}/live/${eu}/${ep}/${c.sId}.${pExt}` : '');
      const altUrl = c.altUrl !== undefined ? c.altUrl : (xs && c.sId && aExt ? `${base}/live/${eu}/${ep}/${c.sId}.${aExt}` : '');
      live.push({
        id: c.id || (c.sId ? `live:${c.sId}` : url || `live:${idx}`),
        sId: c.sId,
        kind: 'live',
        name: c.name || 'Channel',
        logo: c.logo || '',
        group: c.group || 'Live TV',
        file: c.file || (c.sId ? `${c.sId}.${pExt}` : urlBaseName(url)),
        ext: c.ext || pExt,
        url,
        altUrl
      });
    }
    const vod = [];
    for (let idx = 0; idx < vodIn.length; idx++) {
      const m = vodIn[idx];
      if (!isItem(m)) { damage.vod++; continue; }
      const ext = String(m.ext || 'mp4').replace(/^\./, '');
      const altExt = ext === 'mp4' ? 'mkv' : 'mp4';
      const url = m.url || (xs && m.sId ? `${base}/movie/${eu}/${ep}/${m.sId}.${ext}` : '');
      const altUrl = m.altUrl !== undefined ? m.altUrl : (xs && m.sId ? `${base}/movie/${eu}/${ep}/${m.sId}.${altExt}` : '');
      vod.push(withAdded({
        id: m.id || (m.sId ? `vod:${m.sId}` : url || `vod:${idx}`),
        sId: m.sId,
        kind: 'vod',
        isVod: true,
        name: m.name || 'Movie',
        logo: m.logo || '',
        group: m.group || 'Movies',
        ext,
        file: m.file || (m.sId ? `${m.name}.${ext} ${m.sId}.${ext}` : urlBaseName(url)),
        rating: m.rating || '',
        year: m.year || '',
        url,
        altUrl
      }, m.added));
    }
    const series = [];
    for (let idx = 0; idx < seriesIn.length; idx++) {
      const s = seriesIn[idx];
      if (!isItem(s)) { damage.series++; continue; }
      let episodes = null;
      if (Array.isArray(s.episodes)) {
        const good = s.episodes.filter(isItem);
        damage.episodes += s.episodes.length - good.length;
        episodes = good.map(e => ({ ...e, isVod: true, seriesName: s.name }));
      }
      series.push(withAdded({
        id: s.id || (s.seriesId ? `series:${s.seriesId}` : `m3u-series:${idx}`),
        seriesId: s.seriesId,
        kind: 'series',
        name: s.name || 'Series',
        logo: s.logo || '',
        group: s.group || 'Series',
        genre: s.genre || '',
        rating: s.rating || '',
        year: s.year || '',
        file: s.file || s.name || '',
        episodes
      }, s.added));
    }
    const out = { live, vod, series, xtSession: xs };
    if (damage.live || damage.vod || damage.series || damage.episodes || damage.sections.length) {
      if (!live.length && !vod.length && !series.length) throw new Error(`Catalog data is damaged: no usable entries (${damageText(damage)})`);
      out.skipped = damage;
    }
    return out;
  }
  /** "3 channels, 120 movies, 2 episodes, unreadable list(s): series" for log lines. */
  function damageText(d) {
    const parts = [];
    if (d.live) parts.push(`${d.live} channel${d.live === 1 ? '' : 's'}`);
    if (d.vod) parts.push(`${d.vod} movie${d.vod === 1 ? '' : 's'}`);
    if (d.series) parts.push(`${d.series} series`);
    if (d.episodes) parts.push(`${d.episodes} episode${d.episodes === 1 ? '' : 's'}`);
    if (d.sections.length) parts.push(`unreadable list${d.sections.length === 1 ? '' : 's'}: ${d.sections.join(', ')}`);
    return parts.join(', ');
  }

  // ---- Serialise for the disk caches -----------------------------------------------------------------------------
  /** Xtream items shrink to their ids (urls are rebuilt by hydrate); M3U items are stored whole. `added` (movies, series) is kept when there is one. */
  function serialize(cat, xs) {
    if (!xs) return { live: cat.live, vod: cat.vod, series: cat.series, xtSession: null };
    return {
      xtSession: xs,
      live: cat.live.map(c => (c.sId ? { id: c.id, sId: c.sId, name: c.name, logo: c.logo, group: c.group } : c)),
      vod: cat.vod.map(m => (m.sId ? withAdded({ id: m.id, sId: m.sId, name: m.name, logo: m.logo, group: m.group, ext: m.ext, file: m.file, rating: m.rating, year: m.year }, m.added) : m)),
      series: cat.series.map(s => (s.seriesId ? withAdded({ id: s.id, seriesId: s.seriesId, name: s.name, logo: s.logo, group: s.group, genre: s.genre, rating: s.rating, year: s.year }, s.added) : { ...s }))
    };
  }
  // The three catalog sections, in the order a refresh reports them.
  const SECTIONS = ['live', 'vod', 'series'];
  /**
   * What the full disk caches (IndexedDB / Electron / localStorage fallback) receive: the catalog, when it was saved, and where it
   * came from (meta.source, else the session decides: only player_api lists have one; see js/core/refresh.js). meta.partial names the
   * sections the refresh could not deliver (kept from an older refresh, or empty because nothing was saved): the catalog is still
   * stamped `now` for what did arrive, and the next start asks again for the sections listed, and only for those.
   */
  function persistPayload(cat, xs, now = Date.now(), meta) {
    const m = meta || {};
    const partial = Array.isArray(m.partial) ? m.partial.filter(s => SECTIONS.includes(s)) : [];
    const out = { ...serialize(cat, xs), savedAt: now, source: m.source === 'xtream' || m.source === 'm3u' ? m.source : (xs ? 'xtream' : 'm3u') };
    if (partial.length) out.partial = partial;
    return out;
  }
  /** The sections a cached payload says it is missing (see persistPayload); [] for anything else. */
  function partialOf(payload) {
    const p = payload && payload.partial;
    return Array.isArray(p) ? p.filter(s => SECTIONS.includes(s)) : [];
  }

  const IMDB_GROUP = /top\s*100\s*imdb|افضل\s*100\s*فيلم/i;
  const AR2026_GROUP = /(?:2026.*(?:arabic|عربي))|(?:(?:arabic|عربي).*2026)/i;
  /** The Movies group opened by default: "2026 Arabic" first, then an IMDb list, otherwise 'All'. */
  function findPreferredVodGroup(vodList) {
    if (!Array.isArray(vodList) || !vodList.length) return 'All';
    const ar2026 = vodList.find(m => AR2026_GROUP.test(m.group || ''));
    if (ar2026) return ar2026.group;
    const imdb = vodList.find(m => IMDB_GROUP.test(m.group || '')) || vodList.find(m => /\bimdb\b/i.test(m.group || ''));
    return (imdb && imdb.group) || 'All';
  }
  /** Small first screen for the instant start-up render: the preferred group (about 200 movies), no series/live. */
  function fastBootSnapshot(cat, xs) {
    const pref = findPreferredVodGroup(cat.vod);
    const fast = [];
    for (let i = 0; i < cat.vod.length && fast.length < 220; i++) {
      const m = cat.vod[i];
      if (m.group === pref || IMDB_GROUP.test(m.group || '')) fast.push(m);
    }
    return { ...serialize({ live: [], vod: fast.length ? fast : cat.vod.slice(0, 160), series: [] }, xs), source: xs ? 'xtream' : 'm3u' };
  }

  // ---- Group index (counts per group, computed once per catalog) -------------------------------------------------
  // Pinned series groups, in order. The first one doubles as the default group of the Series section.
  const SERIES_PIN_RES = [/(^|[^a-z])eg([^a-z]|$)|مصر/i, /مسلسلات\s*عربي[ةه]?\s*تعرض/];
  const SERIES_PIN_EXCLUDE = /اجنب|أجنب|foreign|english|turk|تركي/i;
  const VOD_IMDB_PIN = /top\s*100\s*imdb|افضل\s*100\s*فيلم|\bimdb\b/i;

  function groupSection(arr, isVod, isSeries) {
    const gs = Object.create(null);
    for (let i = 0; i < arr.length; i++) {
      const g = arr[i].group || 'Other';
      gs[g] = (gs[g] || 0) + 1;
    }
    const names = Object.keys(gs);
    const pinned = [];
    if (isSeries) {
      const used = new Set();
      for (const re of SERIES_PIN_RES) {
        const k = names.find(x => !used.has(x) && re.test(x) && !SERIES_PIN_EXCLUDE.test(x));
        if (k) { used.add(k); pinned.push([k, gs[k]]); }
      }
    }
    if (isVod) {
      const ar2026Key = names.find(k => AR2026_GROUP.test(k));
      if (ar2026Key) pinned.push([ar2026Key, gs[ar2026Key]]);
      const imdbKey = names.find(k => k !== ar2026Key && VOD_IMDB_PIN.test(k));
      if (imdbKey) pinned.push([imdbKey, gs[imdbKey]]);
    }
    const pinnedSet = new Set(pinned.map(x => x[0]));
    const sorted = names.filter(k => !pinnedSet.has(k)).map(k => [k, gs[k]]).sort((a, b) => a[0].localeCompare(b[0]));
    return { gs, pinned, sorted, total: arr.length };
  }
  /** { live, vod, series: { gs: {group:count}, pinned: [[group,count]], sorted: [[group,count]], total }, totals } */
  function buildGroupIndex(cat) {
    const live = groupSection(cat.live || [], false, false), vod = groupSection(cat.vod || [], true, false), series = groupSection(cat.series || [], false, true);
    return { live, vod, series, totals: { live: live.total, vod: vod.total, series: series.total, all: live.total + vod.total + series.total } };
  }

  // ---- De-duplication --------------------------------------------------------------------------------------------
  const defaultKey = it => `${it.id}\u0001${it.group}\u0001${it.name}`;
  /** Drops later items with the same key (first wins, order kept). Returns the input array itself when nothing was dropped. */
  function dedupe(items, keyOf = defaultKey) {
    const seen = new Set();
    let out = null;
    for (let i = 0; i < items.length; i++) {
      const k = keyOf(items[i]);
      if (seen.has(k)) { if (!out) out = items.slice(0, i); continue; }
      seen.add(k);
      if (out) out.push(items[i]);
    }
    return out || items;
  }

  // ---- M3U entries -> live / movies / series ---------------------------------------------------------------------
  const RE_SXXEYY = /^(.*?)[.\s_\-|]*\bS(\d{1,2})[\s._\-]*E(\d{1,3})\b[.\s_\-|]*(.*)$/i;
  const RE_NXNN = /^(.*?)[.\s_\-|]*\b(\d{1,2})x(\d{1,3})\b[.\s_\-|]*(.*)$/i;
  const RE_EP_ONLY = /^(.*?)\s*(?:[-|·]\s*)?(?:\b(?:Episode|Ep\.?)|الحلقة|حلقة)\s*(\d{1,4})\b(.*)$/i;
  const RE_SERIES_URL = /\/series\//i, RE_LIVE_URL = /\/live\//i, RE_MOVIE_URL = /\/movie\//i;
  const RE_SERIES_GROUP = /(?:\bseries\b|مسلسلات)/i;
  const VIDEO_EXT = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'wmv', 'flv', 'webm']);
  const RE_VOD_GROUP = /(?:\b(?:vod|movies?|films?|cinema)\b|افلام|أفلام)/i;

  /** "Show S02E05 - Title", "Show 2x05" or "Show - Episode 5" (also الحلقة/حلقة) -> { show, season, episode, sub }, else null. */
  function parseEpisodeName(name) {
    let m = RE_SXXEYY.exec(name) || RE_NXNN.exec(name);
    if (m) return { show: m[1].replace(/[._]+/g, ' ').trim(), season: Number(m[2]) || 1, episode: Number(m[3]) || 1, sub: m[4].trim() };
    m = RE_EP_ONLY.exec(name);
    return m ? { show: m[1].replace(/[._]+/g, ' ').trim(), season: 1, episode: Number(m[2]) || 1, sub: m[3].trim() } : null;
  }
  /**
   * Series: an episode-style name, a /series/ url, or a series group (unless the url is /live/).
   * Movies: a /movie/ url, or a video file or a movie-like group name (unless the url is /live/). Everything else is live TV.
   * Two deliberate differences from the old parser: its extension rule tested the extension against a pattern that required
   * a leading dot and never matched, and its movie-group rule had no /live/ guard, so channels in a group called "Movies"
   * ended up in the movie list. The movie-group rule still accepts any other extension.
   * @param {{group:string,url:string}} entry parsed M3U entry
   * @param {string} ext lower-case file extension of the url, without the dot
   * @param {object|null} episode parseEpisodeName() result for the entry name
   * @returns {'series'|'vod'|'live'}
   */
  function classifyEntry(entry, ext, episode) {
    const url = entry.url, live = RE_LIVE_URL.test(url);
    if (episode || RE_SERIES_URL.test(url) || (RE_SERIES_GROUP.test(entry.group) && !live)) return 'series';
    if (RE_MOVIE_URL.test(url) || (!live && (VIDEO_EXT.has(ext) || RE_VOD_GROUP.test(entry.group)))) return 'vod';
    return 'live';
  }

  /** M3U text -> { live, vod, series } (series carry their episodes, sorted by season/episode). */
  function fromM3U(text) {
    const live = [], vod = [], seriesMap = new Map();
    M3U.parse(text, entry => {
      const url = entry.url, file = urlBaseName(url);
      const name = entry.name || file;
      const group = entry.group || 'Other';
      const dot = file.lastIndexOf('.');
      const extRaw = dot >= 0 ? file.slice(dot + 1) : '';
      const ext = extRaw.length >= 2 && extRaw.length <= 4 && /^[a-z0-9]+$/i.test(extRaw) ? extRaw.toLowerCase() : '';
      const episode = parseEpisodeName(name);
      const kind = classifyEntry({ name, group, url }, ext, episode);
      if (kind === 'series') {
        let sName, sNum = 1, eNum = 1, epSub = '';
        if (episode) { sName = episode.show || group; sNum = episode.season; eNum = episode.episode; epSub = episode.sub; }
        else sName = name.replace(/\s+\d+$/, '').trim() || name;
        const key = `${norm(sName)}::${group}`;
        let s = seriesMap.get(key);
        if (!s) {
          s = { id: `m3u-series:${norm(sName)}:${seriesMap.size}`, kind: 'series', name: sName, logo: entry.logo || '', group, file: sName, episodes: [] };
          seriesMap.set(key, s);
        }
        if (!s.logo && entry.logo) s.logo = entry.logo;
        const label = `S${String(sNum).padStart(2, '0')}E${String(eNum).padStart(2, '0')}${epSub ? ' · ' + epSub : ''}`;
        s.episodes.push({
          id: url, kind: 'episode', isVod: true, seriesKey: s.id, seriesName: sName, seasonNum: sNum, season: `Season ${sNum}`, epNum: eNum,
          name: episode ? label : name, file: `${name} ${file}`, ext, logo: entry.logo || s.logo || '', group: `${sName} · Season ${sNum}`, url
        });
      } else if (kind === 'vod') {
        vod.push({ id: url, kind: 'vod', isVod: true, name, file: `${name} ${file}`, ext, logo: entry.logo, group, url });
      } else {
        live.push({ id: url, kind: 'live', name, file: `${name} ${file}`, ext, logo: entry.logo, group, url });
      }
    });
    const series = Array.from(seriesMap.values());
    for (let i = 0; i < series.length; i++) {
      const eps = dedupe(series[i].episodes, e => e.id);
      eps.sort((a, b) => (a.seasonNum - b.seasonNum) || (a.epNum - b.epNum));
      series[i].episodes = eps;
    }
    return { live: dedupe(live), vod: dedupe(vod), series };
  }

  // ---- Provider lists (Xtream player_api) -> catalog sections ------------------------------------------------------
  // A refresh must tell a provider that has nothing to list (a healthy empty answer: accepted) from one that failed to
  // answer (HTTP error, an HTML page, truncated JSON, a bare false: the section keeps what the cache had), and one junk
  // row must not take the whole list down.
  const SECTION_LABEL = { live: 'Live TV', vod: 'Movies', series: 'Series' };
  const str = v => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
  const hasId = v => (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && Number.isFinite(v));
  const textOnly = v => (typeof v === 'string' ? v : '');
  const ratingText = v => { const n = Number(v); return v && Number.isFinite(n) && n > 0 ? String(n.toFixed(1)).replace(/\.0$/, '') : ''; };
  const XTREAM = {
    vod: {
      action: 'get_vod_streams', catAction: 'get_vod_categories', idKey: 'stream_id', fallbackGroup: 'Movies',
      map(s, groups) {
        const ext = (str(s.container_extension) || 'mp4').replace(/^\./, '');
        const name = (str(s.name) || str(s.title) || `Movie ${s.stream_id}`).trim();
        const yrMatch = name.match(/\b(19\d{2}|20\d{2})\b/);
        const year = typeof s.year === 'string' || typeof s.year === 'number' ? s.year : '';
        return withAdded({
          id: `vod:${s.stream_id}`, sId: s.stream_id, name, logo: textOnly(s.stream_icon), group: groups.get(String(s.category_id)) || 'Movies', ext,
          file: `${name}.${ext} ${s.stream_id}.${ext}`, rating: ratingText(s.rating), year: year || (yrMatch ? yrMatch[1] : '')
        }, s.added);
      }
    },
    live: {
      action: 'get_live_streams', catAction: 'get_live_categories', idKey: 'stream_id', fallbackGroup: 'Live TV',
      map(s, groups) {
        return { id: `live:${s.stream_id}`, sId: s.stream_id, name: (str(s.name) || `Channel ${s.stream_id}`).trim(), logo: textOnly(s.stream_icon), group: groups.get(String(s.category_id)) || 'Live TV' };
      }
    },
    series: {
      action: 'get_series', catAction: 'get_series_categories', idKey: 'series_id', fallbackGroup: 'Series',
      map(s, groups) {
        const name = (str(s.name) || str(s.title) || `Series ${s.series_id}`).trim();
        const yr = (str(s.releaseDate) || str(s.year)).slice(0, 4);
        // get_series lists `last_modified` (when it last got something new), not `added`; a panel that sends `added` wins.
        return withAdded({
          id: `series:${s.series_id}`, seriesId: s.series_id, name, logo: textOnly(s.cover) || textOnly(s.stream_icon), group: groups.get(String(s.category_id)) || 'Series',
          genre: textOnly(s.genre), rating: ratingText(s.rating), year: /^\d{4}$/.test(yr) ? yr : '', file: name
        }, epochSeconds(s.added) || epochSeconds(s.last_modified));
      }
    }
  };

  /**
   * One provider answer -> list rows. answer = { ok, value, why }: ok = the request succeeded, value = the parsed JSON
   * (undefined or null when the body was not JSON), why = what to say when it failed.
   * state 'ok': rows may be empty (a healthy provider with nothing to list); 'failed': an HTTP error, a body that is not
   * JSON, or JSON that is not a list (false, a number, an error message). PHP arrays with gaps arrive as objects keyed by id.
   */
  function readAnswer(answer) {
    const a = answer || {};
    if (!a.ok) return { state: 'failed', rows: [], why: a.why || 'no answer' };
    const v = a.value;
    if (Array.isArray(v)) return { state: 'ok', rows: v, why: '' };
    if (v === undefined || v === null) return { state: 'failed', rows: [], why: 'not JSON' };
    if (typeof v === 'object') {
      const values = Object.keys(v).map(k => v[k]);
      if (!values.length) return { state: 'ok', rows: [], why: '' };
      if (values.some(isItem)) return { state: 'ok', rows: values, why: '' };
    }
    return { state: 'failed', rows: [], why: 'unexpected answer' };
  }

  /**
   * The streams + categories answers of one section -> its items.
   * @param {'live'|'vod'|'series'} kind
   * @param {{ok:boolean,value:any,why:string}} streams  answer of get_live_streams / get_vod_streams / get_series
   * @param {{ok:boolean,value:any,why:string}} cats     answer of the matching ..._categories request
   * @returns {{items:object[],failed:string,degraded:string,skipped:number,skippedCats:number}}
   *   failed: why the list cannot be trusted ('' when it is fine, an empty list included); degraded: why the group names are
   *   missing (the items are fine, their groups fall back to the default); skipped / skippedCats: junk rows left out.
   */
  function xtreamSection(kind, streams, cats) {
    const spec = XTREAM[kind];
    const groups = new Map();
    let skippedCats = 0;
    const catList = readAnswer(cats);
    for (const c of catList.rows) {
      const name = isItem(c) && hasId(c.category_id) ? str(c.category_name) : '';
      if (name) groups.set(String(c.category_id), name); else skippedCats++;
    }
    const list = readAnswer(streams);
    const items = [];
    let skipped = 0;
    for (const row of list.rows) {
      if (isItem(row) && hasId(row[spec.idKey])) items.push(spec.map(row, groups)); else skipped++;
    }
    let failed = list.state === 'failed' ? list.why : '';
    if (!failed && list.rows.length && !items.length) failed = 'no usable rows';
    return { items, failed, degraded: catList.state === 'failed' ? catList.why : '', skipped, skippedCats };
  }

  /** "get_live_streams: HTTP 503" for log lines (with `categories`: the request for the group names). */
  function describeFailure(kind, why, categories) { return `${categories ? XTREAM[kind].catAction : XTREAM[kind].action}: ${why}`; }

  /** Same server and the same user: what was cached for one belongs to the other (the password may have changed). */
  function sameAccount(a, b) {
    const host = s => String(s).trim().replace(/\/+$/, '').toLowerCase();
    return Boolean(a && b && typeof a.base === 'string' && a.base && typeof b.base === 'string' && host(a.base) === host(b.base) && typeof a.user === 'string' && a.user !== '' && a.user === b.user);
  }

  /** New items whose category could not be read keep the group the same item had before (matched by id). Does not touch its input. */
  function inheritGroups(items, prevItems, fallback) {
    const before = new Map();
    for (const p of prevItems || []) if (p && p.id && p.group && p.group !== fallback) before.set(p.id, p.group);
    return before.size ? items.map(it => (it.group === fallback && before.has(it.id) ? { ...it, group: before.get(it.id) } : it)) : items;
  }

  /**
   * What a refresh may replace. A section whose list the provider did not deliver (failed: { live: 'HTTP 503' }) keeps what
   * the catalog had - for the same account only - and is reported in `missing` so the caller marks the cache incomplete;
   * a healthy empty answer is accepted as it is. A section whose categories could not be read (degraded) takes the new
   * items and keeps the old group names by id. A section that was not asked for at all (opts.skipped: a refresh of only the
   * sections that are due) keeps what the catalog had, and is not reported.
   * @param {{live?:object[],vod?:object[],series?:object[]}|null} prev what the app has now (serialised: urls are rebuilt with the new login)
   * @param {{live?:object[],vod?:object[],series?:object[]}} next what the provider delivered (a failed or skipped section arrives empty)
   * @param {Record<string,string>} [failed]
   * @param {{sameAccount?:boolean,degraded?:Record<string,string>,skipped?:string[]}} [opts]
   * @returns {{catalog:{live:object[],vod:object[],series:object[]},kept:string[],missing:string[]}}
   *   kept: failed sections taken from prev; missing: every failed section (kept, or left empty because nothing was saved)
   */
  function mergeSections(prev, next, failed, opts) {
    const o = opts || {}, same = o.sameAccount !== false;
    const skipped = Array.isArray(o.skipped) ? o.skipped : [];
    const has = (m, k) => Boolean(m) && Object.prototype.hasOwnProperty.call(m, k) && Boolean(m[k]);
    const catalog = {}, kept = [], missing = [];
    for (const s of SECTIONS) {
      const fresh = (next && Array.isArray(next[s])) ? next[s] : [];
      const old = prev && Array.isArray(prev[s]) ? prev[s] : [];
      if (skipped.includes(s)) {
        // Another account's saved list is of no use here: the section is simply not there (and says so).
        if (same) catalog[s] = old; else { catalog[s] = []; missing.push(s); }
      } else if (has(failed, s)) {
        missing.push(s);
        if (same && old.length) { catalog[s] = old; kept.push(s); } else catalog[s] = fresh;
      } else catalog[s] = same && has(o.degraded, s) ? inheritGroups(fresh, old, XTREAM[s].fallbackGroup) : fresh;
    }
    return { catalog, kept, missing };
  }

  /** "Live TV", "Live TV and Series", "Live TV, Movies and Series" for log lines and toasts. */
  function sectionLabels(list) {
    const names = list.map(s => SECTION_LABEL[s] || s);
    return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  // ---- Xtream series info -> episodes ----------------------------------------------------------------------------
  const toArray = v => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);
  const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /**
   * Episode list of an Xtream get_series_info answer. `episodes` may be an object keyed by season, an array of
   * seasons or a flat array; titles lose the series-name / SxxEyy prefix, urls are built from the session.
   * @param {object} data parsed get_series_info JSON
   * @param {{id:string,seriesId:any,name:string,logo?:string}} series catalog series item
   * @param {{base:string,user:string,pass:string}} xs
   * @returns {{episodes:object[],plot:string}} episodes sorted by season/episode
   */
  function seriesEpisodes(data, series, xs) {
    const eu = encodeURIComponent(xs.user), ep = encodeURIComponent(xs.pass);
    const seasonNames = new Map();
    toArray(data && data.seasons).forEach(sn => {
      if (sn && sn.season_number != null && sn.name) seasonNames.set(String(sn.season_number), String(sn.name));
    });
    const namePrefix = new RegExp('^' + escapeRegExp(String(series.name == null ? '' : series.name)) + '[\\s._\\-|]*', 'i');
    const episodes = [];
    const push = (e, fallbackSeason, idx) => {
      if (!e) return;
      const epId = e.id ?? e.stream_id;
      if (!epId) return;
      const sNum = Number(e.season ?? fallbackSeason) || 1;
      const eNum = Number(e.episode_num) || (idx + 1);
      const ext = String(e.container_extension || 'mp4').replace(/^\./, '');
      const altExt = ext === 'mp4' ? 'mkv' : 'mp4';
      const rawTitle = String(e.title || '').trim();
      const code = `S${String(sNum).padStart(2, '0')}E${String(eNum).padStart(2, '0')}`;
      const cleanSub = rawTitle.replace(namePrefix, '').replace(/\bS\d{1,2}[\s._\-]*E\d{1,3}\b[\s._\-|:]*/i, '').trim();
      const name = cleanSub ? `${code} · ${cleanSub}` : (rawTitle || `${code} · Episode ${eNum}`);
      const sLabel = seasonNames.get(String(sNum)) || `Season ${sNum}`;
      const dur = (e.info && e.info.duration) || '';
      episodes.push({
        id: `ep:${epId}`,
        epId: String(epId),
        seriesId: series.seriesId,
        seriesKey: series.id,
        kind: 'episode',
        isVod: true,
        seriesName: series.name,
        seasonNum: sNum,
        season: sLabel,
        epNum: eNum,
        name,
        file: `${rawTitle} ${series.name}.${code}.${ext} ${epId}.${ext}`,
        ext,
        duration: dur,
        logo: (e.info && e.info.movie_image) || (data && data.info && data.info.cover) || series.logo || '',
        group: `${series.name} · ${sLabel}${dur ? ' · ' + dur : ''}`,
        url: `${xs.base}/series/${eu}/${ep}/${epId}.${ext}`,
        altUrl: `${xs.base}/series/${eu}/${ep}/${epId}.${altExt}`
      });
    };
    const rawEps = data && data.episodes;
    if (Array.isArray(rawEps)) {
      rawEps.forEach((entry, i) => {
        if (Array.isArray(entry)) entry.forEach((e, j) => push(e, i + 1, j));
        else push(entry, (entry && entry.season) || 1, i);
      });
    } else if (rawEps && typeof rawEps === 'object') {
      Object.entries(rawEps).sort((a, b) => Number(a[0]) - Number(b[0])).forEach(([sKey, arr]) => {
        toArray(arr).forEach((e, j) => push(e, sKey, j));
      });
    }
    episodes.sort((a, b) => (a.seasonNum - b.seasonNum) || (a.epNum - b.epNum));
    return { episodes, plot: (data && data.info && data.info.plot) || '' };
  }

  /**
   * The series item an episode belongs to: by series key, then by the provider's series id, then by name.
   * @param {object[]} seriesList catalog.series
   * @param {{kind?:string,seriesKey?:string,seriesId?:any,seriesName?:string}} ep an episode (also one rebuilt from the history)
   * @returns {object|null}
   */
  function seriesOfEpisode(seriesList, ep) {
    if (!ep || ep.kind !== 'episode' || !Array.isArray(seriesList)) return null;
    return seriesList.find(s => (ep.seriesKey && s.id === ep.seriesKey) || (ep.seriesId && String(s.seriesId) === String(ep.seriesId)) || (ep.seriesName && s.name === ep.seriesName)) || null;
  }

  /**
   * The episode that plays after `ep` (a series keeps its episodes in season/episode order, so the first of the next season follows the
   * last of this one). Null when `ep` is the last one, is not in the list, or the series has no loaded episode list yet.
   * @param {{episodes?:object[]}|null} series
   * @param {{id:string}} ep
   * @returns {object|null}
   */
  function nextEpisode(series, ep) {
    const list = series && series.episodes;
    if (!ep || !Array.isArray(list)) return null;
    const i = list.findIndex(e => e.id === ep.id);
    return i >= 0 ? list[i + 1] || null : null;
  }

  return {
    hydrate, damageText, serialize, persistPayload, partialOf, fastBootSnapshot, findPreferredVodGroup, buildGroupIndex, dedupe,
    parseEpisodeName, classifyEntry, fromM3U, seriesEpisodes, seriesOfEpisode, nextEpisode, SERIES_PIN_RES, SERIES_PIN_EXCLUDE,
    SECTIONS, SECTION_LABEL, readAnswer, xtreamSection, describeFailure, sameAccount, mergeSections, sectionLabels
  };
});
