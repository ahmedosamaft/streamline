/* Indexed search engine for catalogs of tens of thousands of titles.
 *
 * An index is built once per catalog array (cached by identity): every name is folded (Text.fold: case, Latin
 * diacritics, Arabic alef/hamza/ya/taa-marbuta variants, tashkeel, tatweel, Arabic-Indic digits, punctuation) into one
 * big haystack string. A query is then a handful of native indexOf scans plus an O(n) counting sort - no per-item
 * scoring loop, no comparator sort.
 *
 * Matching (kept from the previous engine): every query token must occur as a substring of the item's name or of its
 * other searchable text (file name, series name, extension, year, genre, episode titles).
 * Ranking tiers on the name, best first (ties: shorter name, then catalog order):
 *   EXACT 1000 | PREFIX_WORD 880 (name starts with the query + space) | PREFIX 840 | WORD 740 (whole words anywhere)
 *   | WORD_START 680 | CONTAINS 620 | ALL_TOKENS 450 (every token in the name, not contiguous) | ANYWHERE 250 (tokens found
 *   in the name or the other fields).
 * Deliberate differences from the old filterAndRankItems:
 *   - Folding is symmetric, so alef/hamza variants match in both directions and at word start (old: only a non-initial
 *     plain alef in the query matched hamza forms); the 960/800/700/580/400/200 "variant" tiers disappear.
 *   - New WORD_START tier (query starts a word in the middle of the name) between whole-word and contains.
 *   - For series cards the phrase tiers use the query without episode markers (s01e02, ep3, season), so "friends s01e02"
 *     ranks the series "Friends" as an exact match.
 *   - Every non-alphanumeric character is a separator (old: a fixed set); apostrophes are dropped ("don't" == "dont").
 *   - The old "raw query inside the raw name" rescue is gone (folding is symmetric, it cannot be needed).
 *   - At most 30 distinct query tokens are used.
 *   - Typo tolerance (new): a query with no match at all is retried with each word that occurs in no catalog replaced by the
 *     most common word one edit away (see "typo tolerance" below); search() reports the searched text as `corrected`.
 *     Queries that match anything are never touched; createEngine({ typos: false }) or { typos: false } per call turns it off.
 * Memory: everything held here can be rebuilt. dropIndexes() / dropVocabulary() / clearMemo() give it back (js/core/memory.js
 * does that when the OS is short of memory); the next query builds what it needs again.
 * Same as before: duplicates (same id/url) are returned once, first matched wins; an empty query returns the pool.
 * UMD: window.StreamlineCore.Search / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./text'), require('./lru'));
  else (root.StreamlineCore = root.StreamlineCore || {}).Search = factory(root.StreamlineCore.Text, root.StreamlineCore.LRU);
})(typeof self !== 'undefined' ? self : this, function (Text, LRU) {
  'use strict';

  const TIER = { EXACT: 1000, PREFIX_WORD: 880, PREFIX: 840, WORD: 740, WORD_START: 680, CONTAINS: 620, ALL_TOKENS: 450, ANYWHERE: 250 };
  const RANK = new Uint8Array(1001); // tier -> 0 (best) .. 7
  [1000, 880, 840, 740, 680, 620, 450, 250].forEach((t, r) => { RANK[t] = r; });
  const LEN_BUCKETS = 1024, BUCKETS = 8 * LEN_BUCKETS, NONE = 0xFFFF, MAX_TOKENS = 30;
  const EPISODE_TOKEN = /^(?:s\d{1,2}(?:e\d{1,3})?|e\d{1,3}|ep\d{1,3}|season|episode)$/;
  const CH_SPACE = 32, CH_NL = 10;

  const grow = (buf, need) => {
    let size = buf.length;
    while (size < need) size = Math.ceil(size * 1.5);
    const next = new Uint16Array(size);
    next.set(buf);
    return next;
  };
  const isAsciiSeparator = c => c < 128 && !((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122));

  const PACE = { base: 140, step: 110, max: 450, renderFactor: 2, fastMs: 300 };
  /**
   * How long to wait after a key before the list is searched and drawn again. The first key of a burst waits `base` ms; while keys keep
   * following each other (less than `fastMs` apart) the wait grows by `step` per key, three steps at most, so a typed word is one or two
   * renders and not one per letter, and inside a burst it is never shorter than `renderFactor` times what the last render cost, so a slow
   * device is not asked to draw again before it has finished drawing; `max` caps it. A lone key (a viewer on the on-screen keyboard) keeps
   * the short wait whatever the last render cost. The gap between two keys does not count the time the renders in between blocked the
   * page (a key typed while it was drawing is handled late, not typed late). `options` is read at every call (a measurement can change it).
   *   const pace = typingPace(options); setTimeout(search, pace.key(performance.now())); ... pace.rendered(msTheRenderTook);
   */
  function typingPace(options) {
    const o = options || {};
    const num = k => (Number.isFinite(o[k]) ? o[k] : PACE[k]);
    let lastAt = -Infinity, streak = 0, renderMs = 0, blocked = 0;
    return {
      /** A key was typed at `now` (ms): the wait before searching for what is typed so far. */
      key(now) {
        streak = now - lastAt - blocked < num('fastMs') ? streak + 1 : 0;
        lastAt = now;
        blocked = 0;
        const grown = num('base') + Math.min(streak, 3) * num('step');
        return Math.min(num('max'), streak > 0 ? Math.max(grown, num('renderFactor') * renderMs) : grown);
      },
      /** The last search render took `ms`. */
      rendered(ms) { renderMs = Number.isFinite(ms) && ms > 0 ? ms : 0; blocked += renderMs; }
    };
  }

  /** Folds a title and returns its search form (see Text.fold). */
  function createEngine(options) {
    const o = options || {};
    const folder = o.folder || { fold: Text.fold, foldInto: Text.foldInto, codesToString: Text.codesToString };
    const fold = folder.fold;
    const MAXE = Text.MAX_EXPANSION, MAXI = Text.MAX_INPUT;
    const SLICE = o.slice || 1024; // items folded per warm-up task: about 7 ms on a 6x throttled CPU, under one frame
    let errorSink = typeof o.onError === 'function' ? o.onError : null;
    const failed = err => { if (errorSink) { try { errorSink(err); } catch { /* a failing logger must not hide the fallback */ } } };
    let indexes = new WeakMap();
    const memo = new LRU({ max: o.memo || 8, maxCost: 150000, cost: r => r.items.length + 1 });
    let nextId = 1;
    let sc = { n: 0, maskN: null, maskX: null, tier: null, bk: null, ids: null, counts: new Int32Array(BUCKETS) };
    // For memory pressure: what is held right now (weak registry of the indexes built since the last drop, for counting
    // and sizing only), the indexes that carry a typo word list, and a counter that stops warm-ups started before a drop.
    const liveIndexes = typeof WeakRef === 'function' ? new Set() : null;
    const vocabHolders = new Set();
    let epoch = 0, builds = 0, drops = 0;

    // ---- query -------------------------------------------------------------------------------------------------
    /** { raw, qNorm, tokens, seriesTokens, phrase, seriesPhrase }: tokens are folded; seriesTokens drop episode markers. */
    function parseQuery(raw) {
      const qNorm = fold(raw == null ? '' : raw);
      const tokens = Text.tokenize(qNorm);
      const kept = tokens.filter(t => !EPISODE_TOKEN.test(t));
      const seriesTokens = kept.length ? kept : tokens;
      return { raw: raw == null ? '' : String(raw), qNorm, tokens, seriesTokens, phrase: qNorm, seriesPhrase: seriesTokens.join(' ') };
    }

    // ---- index -------------------------------------------------------------------------------------------------
    function appendPiece(st, str) {
      if (str == null || str === '') return;
      if (typeof str !== 'string') str = String(str);
      const need = st.p + 3 + (str.length > MAXI ? MAXI : str.length) * MAXE;
      if (need > st.buf.length) st.buf = grow(st.buf, need);
      const q = st.p > st.start ? st.p + 1 : st.p;
      const e = folder.foldInto(str, st.buf, q);
      if (e > q) { if (q > st.p) st.buf[st.p] = CH_SPACE; st.p = e; }
    }
    function appendExtras(st, it, name) {
      const file = it.file;
      if (file) {
        // A file name that starts with the title ("Title.mp4 123.mp4") adds only its tail; the title is searched anyway.
        if (typeof file === 'string' && name && file.length > name.length && file.startsWith(name) && isAsciiSeparator(file.charCodeAt(name.length))) appendPiece(st, file.slice(name.length));
        else if (!(typeof file === 'string' && file === name)) appendPiece(st, file);
      }
      appendPiece(st, it.seriesName);
      appendPiece(st, it.ext);
      appendPiece(st, it.year);
      appendPiece(st, it.genre);
      const eps = it.episodes;
      if (eps && eps.length) {
        for (let k = 0; k < eps.length; k++) {
          const e = eps[k];
          if (e) { appendPiece(st, e.name); appendPiece(st, e.file); }
        }
      }
    }
    /**
     * Resumable index construction: step(count) folds the next `count` items, finish() completes the rest and returns
     * the index. warm() runs it in short slices (a 60k-title catalog is ~60 ms in one go, ~60 slices of ~1 ms).
     */
    function createBuilder(items) {
      const n = items.length, fi = folder.foldInto;
      const offN = new Int32Array(n + 1), offX = new Int32Array(n + 1), nameLen = new Uint16Array(n);
      const st = { buf: new Uint16Array(Math.max(256, n * 24)), p: 0, start: 0 };
      const uidFirst = new Map();
      let bufN = new Uint16Array(Math.max(256, n * 40)), pN = 0, dupGroup = null, next = 0, result = null;
      function step(count) {
        const end = next + count < n ? next + count : n;
        let p = pN, buf = bufN;
        for (let i = next; i < end; i++) {
          const it = items[i] || {};
          let name = it.name;
          if (typeof name !== 'string') name = name == null ? '' : String(name);
          nameLen[i] = name.length > 65535 ? 65535 : name.length;
          offN[i] = p;
          const need = p + (name.length > MAXI ? MAXI : name.length) * MAXE + 2;
          if (need > buf.length) buf = grow(buf, need);
          if (name) p = fi(name, buf, p);
          buf[p++] = CH_NL;
          offX[i] = st.p;
          st.start = st.p;
          appendExtras(st, it, name);
          if (st.p + 2 > st.buf.length) st.buf = grow(st.buf, st.p + 2);
          st.buf[st.p++] = CH_NL;
          const uid = it.id || it.url;
          if (uid) {
            const prev = uidFirst.get(uid);
            if (prev === undefined) uidFirst.set(uid, i);
            else { if (!dupGroup) dupGroup = new Int32Array(n).fill(-1); dupGroup[prev] = prev; dupGroup[i] = prev; }
          }
        }
        bufN = buf; pN = p; next = end;
        return next >= n;
      }
      function finish() {
        if (result) return result;
        step(n);
        offN[n] = pN;
        offX[n] = st.p;
        return (result = {
          id: nextId++, n, items, hayN: folder.codesToString(bufN, 0, pN), offN, hayX: folder.codesToString(st.buf, 0, st.p), offX,
          hasExtras: st.p > n, nameLen, dupGroup, dyn: null, facets: null, vocab: null, vocabTimer: 0, version: 0
        });
      }
      return { n, step, finish };
    }
    let builders = new WeakMap(); // catalog array -> builder still working on it (warm-up in progress)
    /** The (cached) index of a catalog array; rebuilt when the array changed length. */
    function index(pool) {
      if (!Array.isArray(pool)) return null;
      let ix = indexes.get(pool);
      if (!ix || ix.n !== pool.length) {
        let b = builders.get(pool);
        if (!b || b.n !== pool.length) b = createBuilder(pool);
        builders.delete(pool);
        ix = b.finish();
        indexes.set(pool, ix);
        builds++;
        if (liveIndexes) {
          if (liveIndexes.size > 64) for (const ref of liveIndexes) if (!ref.deref()) liveIndexes.delete(ref);
          liveIndexes.add(new WeakRef(ix));
        }
      }
      return ix;
    }
    /** Call after an item gained searchable text in place (series episodes loaded on demand). */
    function refresh(pool, item) {
      const ix = indexes.get(pool);
      if (!ix || !item) return false;
      const at = pool.indexOf(item);
      if (at < 0) return false;
      const st = { buf: new Uint16Array(256), p: 0, start: 0 };
      const eps = item.episodes;
      if (eps && eps.length) for (let k = 0; k < eps.length; k++) { const e = eps[k]; if (e) { appendPiece(st, e.name); appendPiece(st, e.file); } }
      if (!ix.dyn) ix.dyn = new Map();
      ix.dyn.set(at, folder.codesToString(st.buf, 0, st.p));
      ix.version++;
      return true;
    }
    /**
     * Builds the indexes of several catalogs in the background, a few milliseconds per idle task, so the first search
     * neither waits for them nor (on a slow TV) freezes the UI while they are built. A search that arrives earlier simply
     * finishes the work synchronously. getPools() is read again on every task, so a replaced catalog is picked up.
     * It also names the catalogs that belong together: typo fixing leaves a word alone that occurs in any of them.
     */
    function warm(getPools, schedule) {
      if (typeof getPools === 'function') poolsOf = getPools;
      const run = schedule || (cb => (typeof requestIdleCallback === 'function' ? requestIdleCallback(cb, { timeout: 2000 }) : setTimeout(cb, 40)));
      const startedAt = epoch;
      let k = 0;
      const step = () => {
        if (epoch !== startedAt) return; // dropIndexes() ran: whoever wants an index again asks for it with a query
        let pools;
        try { pools = getPools(); } catch { return; }
        if (!pools || k >= pools.length) return;
        const pool = pools[k];
        try {
          const ready = Array.isArray(pool) ? indexes.get(pool) : null;
          if (Array.isArray(pool) && !(ready && ready.n === pool.length)) {
            let b = builders.get(pool);
            if (!b || b.n !== pool.length) { b = createBuilder(pool); builders.set(pool, b); }
            if (!b.step(SLICE)) { run(step); return; }
            index(pool);
          }
        } catch (err) { failed(err); /* indexing is an optimisation; the first query rebuilds it */ }
        k++;
        run(step);
      };
      run(step);
    }

    // ---- scanning ----------------------------------------------------------------------------------------------
    function facetsOf(ix) {
      if (ix.facets) return ix.facets;
      const kinds = new Map(), groups = new Map(), kindId = new Int32Array(ix.n), groupId = new Int32Array(ix.n);
      for (let i = 0; i < ix.n; i++) {
        const it = ix.items[i] || {};
        let k = kinds.get(it.kind);
        if (k === undefined) { k = kinds.size; kinds.set(it.kind, k); }
        kindId[i] = k;
        let g = groups.get(it.group);
        if (g === undefined) { g = groups.size; groups.set(it.group, g); }
        groupId[i] = g;
      }
      return (ix.facets = { kinds, groups, kindId, groupId });
    }
    function scratch(n) {
      if (sc.n < n) sc = { n, maskN: new Int32Array(n), maskX: new Int32Array(n), tier: new Uint16Array(n), bk: new Uint16Array(n), ids: new Int32Array(n), counts: sc.counts };
      sc.maskN.fill(0, 0, n); sc.maskX.fill(0, 0, n); sc.tier.fill(0, 0, n);
      return sc;
    }
    // Sets bit j of mask[item] for every item whose text contains tok; returns the number of items hit.
    function scanBits(hay, off, tok, mask, bit) {
      let hits = 0, pos = 0, i = 0;
      for (;;) {
        const p = hay.indexOf(tok, pos);
        if (p < 0) return hits;
        while (off[i + 1] <= p) i++;
        mask[i] |= bit;
        hits++;
        pos = off[i + 1];
      }
    }
    function scanExtras(ix, tok, mask, bit) {
      let hits = ix.hasExtras ? scanBits(ix.hayX, ix.offX, tok, mask, bit) : 0;
      if (ix.dyn) ix.dyn.forEach((text, at) => { if (text.includes(tok)) { mask[at] |= bit; hits++; } });
      return hits;
    }
    // Best tier of the contiguous phrase in each name.
    function scanPhrase(ix, phrase, tier) {
      const hay = ix.hayN, off = ix.offN, plen = phrase.length;
      let pos = 0, i = 0;
      for (;;) {
        const p = hay.indexOf(phrase, pos);
        if (p < 0) return;
        while (off[i + 1] <= p) i++;
        const atStart = p === off[i], atEnd = p + plen === off[i + 1] - 1;
        let t;
        if (atStart) t = atEnd ? TIER.EXACT : hay.charCodeAt(p + plen) === CH_SPACE ? TIER.PREFIX_WORD : TIER.PREFIX;
        else {
          const wordStart = hay.charCodeAt(p - 1) === CH_SPACE, wordEnd = atEnd || hay.charCodeAt(p + plen) === CH_SPACE;
          t = wordStart && wordEnd ? TIER.WORD : wordStart ? TIER.WORD_START : TIER.CONTAINS;
        }
        if (t > tier[i]) tier[i] = t;
        pos = t >= TIER.WORD ? off[i + 1] : p + 1; // a later occurrence in this name can only upgrade WORD_START/CONTAINS
      }
    }

    // ---- typo tolerance -----------------------------------------------------------------------------------------
    // A query that finds nothing is retried with its words fixed. Only a word that occurs in no catalog at all is touched
    // (so "Delta" typed in the movies tab is not "fixed" into "Delia" while the channels have a Delta), only words of
    // TYPO_MIN+ letters without digits, and only by one edit (swap, replace, insert, delete): the most common word of the
    // names one edit away wins (words that exist only in episode titles or file names are not guessed). Costs nothing for
    // queries that match; the word list is built on the first fix and freed a minute after the last one.
    const TYPO_MIN = 5, TYPO_MAX = 24, TYPO_LETTERS = 160, VOCAB_TTL_MS = 60000;
    const typosEnabled = o.typos !== false;
    let poolsOf = null; // from warm(): the catalogs that belong together

    /** The vocabulary (a few MB for a big catalog) is dropped a minute after its last use; typing a fix needs it only now. */
    function keepVocab(ix) {
      if (ix.vocabTimer) clearTimeout(ix.vocabTimer);
      vocabHolders.add(ix);
      ix.vocabTimer = setTimeout(() => { ix.vocab = null; ix.vocabTimer = 0; vocabHolders.delete(ix); }, VOCAB_TTL_MS);
      if (ix.vocabTimer && typeof ix.vocabTimer.unref === 'function') ix.vocabTimer.unref();
    }
    /** Frees every typo word list now (they are rebuilt on the next fix). Returns { lists, words } as it was. */
    function dropVocabulary() {
      let lists = 0, words = 0;
      for (const ix of vocabHolders) {
        if (ix.vocab) { lists++; words += ix.vocab.words.size; ix.vocab = null; }
        if (ix.vocabTimer) { clearTimeout(ix.vocabTimer); ix.vocabTimer = 0; }
      }
      vocabHolders.clear();
      return { lists, words };
    }
    /** The words of the names (TYPO_MIN-1 .. TYPO_MAX letters) with the number of names holding them, and the commonest letters. Built on first use. */
    function vocabOf(ix) {
      if (ix.vocab) { keepVocab(ix); return ix.vocab; }
      const hay = ix.hayN, len = hay.length, words = new Map(), freq = new Uint32Array(65536);
      let start = 0;
      for (let i = 0; i <= len; i++) {
        const c = i < len ? hay.charCodeAt(i) : CH_NL;
        if (c !== CH_SPACE && c !== CH_NL) continue;
        const wl = i - start;
        if (wl >= TYPO_MIN - 1 && wl <= TYPO_MAX) { const w = hay.substring(start, i); words.set(w, (words.get(w) || 0) + 1); }
        start = i + 1;
      }
      for (const w of words.keys()) for (let k = 0; k < w.length; k++) freq[w.charCodeAt(k)]++;
      const order = [];
      for (let c = 0; c < 65536; c++) if (freq[c] && c !== CH_SPACE && c !== CH_NL) order.push(c);
      order.sort((a, b) => freq[b] - freq[a]);
      ix.vocab = { words, letters: order.slice(0, TYPO_LETTERS).map(c => String.fromCharCode(c)) };
      keepVocab(ix);
      return ix.vocab;
    }
    const occurs = (ix, tok) => ix.hayN.includes(tok) || (ix.hasExtras && ix.hayX.includes(tok)) || (ix.dyn !== null && Array.from(ix.dyn.values()).some(t => t.includes(tok)));
    /** The most common word one edit away from tok (ties: alphabetical), or null. */
    function nearestWord(tok, vocabs) {
      let best = null, bestCount = 0;
      const consider = w => {
        if (w === tok || w.length < TYPO_MIN - 1) return;
        let count = 0;
        for (let v = 0; v < vocabs.length; v++) count += vocabs[v].words.get(w) || 0;
        if (count > bestCount || (count > 0 && count === bestCount && w < best)) { best = w; bestCount = count; }
      };
      const L = tok.length, letters = new Set();
      vocabs.forEach(v => v.letters.forEach(ch => letters.add(ch)));
      for (let i = 0; i < L; i++) consider(tok.slice(0, i) + tok.slice(i + 1));
      for (let i = 0; i + 1 < L; i++) consider(tok.slice(0, i) + tok[i + 1] + tok[i] + tok.slice(i + 2));
      for (const ch of letters) {
        for (let i = 0; i < L; i++) if (tok[i] !== ch) consider(tok.slice(0, i) + ch + tok.slice(i + 1));
        for (let i = 0; i <= L; i++) consider(tok.slice(0, i) + ch + tok.slice(i));
      }
      return best;
    }
    /** The tokens with every unknown long word replaced by its nearest word, or null when nothing can be fixed. */
    function correctTokens(ix, tokens) {
      try {
        const known = [ix];
        let pools = null;
        if (poolsOf) { try { pools = poolsOf(); } catch { pools = null; } }
        if (Array.isArray(pools)) for (const p of pools) { const x = Array.isArray(p) ? index(p) : null; if (x && known.indexOf(x) < 0) known.push(x); }
        const fixed = tokens.slice();
        let vocabs = null, changed = false;
        for (let j = 0; j < fixed.length; j++) {
          const tok = fixed[j];
          if (tok.length < TYPO_MIN || tok.length > TYPO_MAX || /\d/.test(tok) || known.some(k => occurs(k, tok))) continue;
          if (!vocabs) vocabs = known.map(vocabOf);
          const w = nearestWord(tok, vocabs);
          if (!w) return null;
          fixed[j] = w;
          changed = true;
        }
        return changed ? fixed : null;
      } catch { return null; } // a nicety: the plain answer (no match) stands
    }

    // ---- search ------------------------------------------------------------------------------------------------
    /**
     * @param {object[]} pool catalog array
     * @param {string|object} query text or parseQuery() result
     * @param {{limit?:number,offset?:number,kind?:string,group?:string,series?:boolean,typos?:boolean}} [opts]
     *   limit/offset page the ranked list; kind/group keep only items with that item.kind / item.group;
     *   series: ignore episode markers in the query (series cards); typos:false never retries a query with fixed words.
     * @returns {{items:object[],total:number,corrected?:string}} ranked page and the number of matches. Treat the arrays as
     * read-only. `corrected` is the query that was really searched when a typo was fixed (see "typo tolerance").
     * If the index cannot be built (say, the device is out of memory) a plain substring scan answers instead of failing.
     */
    function search(pool, query, opts) {
      try { return searchIndexed(pool, query, opts); } catch (err) { failed(err); return searchFallback(pool, query, opts); }
    }
    function searchFallback(pool, query, opts) {
      if (!Array.isArray(pool)) return { items: [], total: 0 };
      const op = opts || {};
      let tokens;
      try {
        const qp = typeof query === 'object' && query ? query : parseQuery(query);
        tokens = op.series ? qp.seriesTokens : qp.tokens;
      } catch { tokens = String(query && query.raw != null ? query.raw : query == null ? '' : query).toLowerCase().split(/\s+/).filter(Boolean); }
      const fits = it => (op.kind == null || it.kind === op.kind) && (op.group == null || it.group === op.group);
      const items = [];
      for (let i = 0; i < pool.length; i++) {
        const it = pool[i];
        if (!it || !fits(it)) continue;
        const name = String(it.name == null ? '' : it.name).toLowerCase();
        if (tokens.every(t => name.includes(t))) items.push(it);
      }
      return { items: !tokens.length && !op.kind && !op.group ? pool : items, total: items.length };
    }
    function searchIndexed(pool, query, opts) {
      const ix = index(pool);
      if (!ix) return { items: [], total: 0 };
      const op = opts || {};
      const qp = typeof query === 'object' && query ? query : parseQuery(query);
      const tokens = op.series ? qp.seriesTokens : qp.tokens;
      const lim = op.limit == null ? Infinity : Number(op.limit);
      const limit = Number.isFinite(lim) ? Math.max(0, Math.floor(lim)) : Infinity;
      const off = Number(op.offset);
      const offset = Number.isFinite(off) ? Math.max(0, Math.floor(off)) : 0;
      const n = ix.n;
      let fx = null, kindWant = -1, groupWant = -1;
      if (op.kind != null || op.group != null) {
        fx = facetsOf(ix);
        if (op.kind != null) { kindWant = fx.kinds.has(op.kind) ? fx.kinds.get(op.kind) : -2; }
        if (op.group != null) { groupWant = fx.groups.has(op.group) ? fx.groups.get(op.group) : -2; }
        if (kindWant === -2 || groupWant === -2) return { items: [], total: 0 };
      }
      const hasKind = kindWant >= 0, hasGroup = groupWant >= 0;

      if (!tokens.length) { // no query: catalog order
        if (!fx && !offset && limit === Infinity) return { items: pool, total: n };
        const all = [];
        for (let i = 0; i < n; i++) {
          if (hasKind && fx.kindId[i] !== kindWant) continue;
          if (hasGroup && fx.groupId[i] !== groupWant) continue;
          all.push(pool[i]);
        }
        return { items: all.slice(offset, limit === Infinity ? undefined : offset + limit), total: all.length };
      }

      const phrase = op.series ? qp.seriesPhrase : qp.phrase;
      const memoKey = `${ix.id}:${ix.version}:${op.series ? 's' : 'a'}:${typosEnabled && op.typos !== false ? 't' : 'n'}:${op.kind == null ? '' : op.kind}:${op.group == null ? '' : op.group}:${limit}:${offset}:${qp.qNorm}`;
      const memoHit = memo.get(memoKey);
      if (memoHit) return memoHit;

      const uniq = [];
      for (let i = 0; i < tokens.length && uniq.length < MAX_TOKENS; i++) if (uniq.indexOf(tokens[i]) < 0) uniq.push(tokens[i]);
      const m = uniq.length, full = (1 << m) - 1;
      const s = scratch(n), maskN = s.maskN, maskX = s.maskX, tier = s.tier, bk = s.bk, counts = s.counts;
      let possible = true;
      const single = m === 1 && uniq[0] === phrase;
      if (single) {
        scanPhrase(ix, phrase, tier);
        scanExtras(ix, phrase, maskX, 1);
      } else {
        for (let j = 0; j < m && possible; j++) {
          const bit = 1 << j;
          const hits = scanBits(ix.hayN, ix.offN, uniq[j], maskN, bit) + scanExtras(ix, uniq[j], maskX, bit);
          if (hits === 0) possible = false;
        }
        if (possible) scanPhrase(ix, phrase, tier);
      }

      counts.fill(0);
      let total = 0;
      if (possible) {
        const dup = ix.dupGroup, nameLen = ix.nameLen;
        let seen = null;
        for (let i = 0; i < n; i++) {
          let t = tier[i];
          if (t === 0) {
            const mn = maskN[i], mx = maskX[i];
            if (single ? (mx & 1) === 0 : (mn | mx) !== full) { bk[i] = NONE; continue; }
            t = !single && mn === full ? TIER.ALL_TOKENS : TIER.ANYWHERE;
          }
          if ((hasKind && fx.kindId[i] !== kindWant) || (hasGroup && fx.groupId[i] !== groupWant)) { bk[i] = NONE; continue; }
          if (dup !== null && dup[i] >= 0) {
            if (!seen) seen = new Set();
            if (seen.has(dup[i])) { bk[i] = NONE; continue; }
            seen.add(dup[i]);
          }
          const len = nameLen[i];
          const b = RANK[t] * LEN_BUCKETS + (len < LEN_BUCKETS ? len : LEN_BUCKETS - 1);
          bk[i] = b;
          counts[b]++;
          total++;
        }
      }

      const from = offset, to = Math.min(total, limit === Infinity ? total : offset + limit);
      const items = [];
      if (total > 0 && to > from) {
        let acc = 0;
        for (let b = 0; b < BUCKETS; b++) { const c = counts[b]; counts[b] = acc; acc += c; }
        const ids = s.ids;
        for (let i = 0; i < n; i++) {
          const b = bk[i];
          if (b === NONE) continue;
          const pos = counts[b]++;
          if (pos >= from && pos < to) ids[pos - from] = i;
        }
        for (let k = 0, len = to - from; k < len; k++) items.push(pool[ids[k]]);
      }
      let result = { items, total };
      if (total === 0 && typosEnabled && op.typos !== false) {
        const fixed = correctTokens(ix, uniq);
        if (fixed) {
          const text = fixed.join(' ');
          const again = searchIndexed(pool, { raw: qp.raw, qNorm: text, tokens: fixed, seriesTokens: fixed, phrase: text, seriesPhrase: text }, { ...op, series: false, typos: false });
          if (again.total > 0) result = { items: again.items.slice(), total: again.total, corrected: text }; // own array: the memoised answer to the fixed query stays untouched
        }
      }
      memo.set(memoKey, result);
      return result;
    }

    /**
     * Drop-in for the old filterAndRankItems(pool, qp, forSeriesCard): all matches ranked; the pool itself for an empty query.
     * When a typo was fixed the returned array has a (non-enumerable) `corrected` string: the text that was searched.
     */
    function rank(pool, qp, forSeriesCard) {
      const q = qp || parseQuery('');
      if (!(forSeriesCard ? q.seriesTokens : q.tokens).length) return pool;
      const r = search(pool, q, { series: Boolean(forSeriesCard) });
      if (r.corrected && !('corrected' in r.items)) Object.defineProperty(r.items, 'corrected', { value: r.corrected });
      return r.items;
    }

    /** Forgets remembered result lists; returns how many there were. (A replaced catalog also wants dropVocabulary().) */
    function clearMemo() { const n = memo.size; memo.clear(); return n; }
    /** fn(error) is called whenever indexing or an indexed search failed and the slower fallback answered. */
    function onError(fn) { errorSink = typeof fn === 'function' ? fn : null; }

    const bytesOfIndex = ix => 2 * (ix.hayN.length + ix.hayX.length) + ix.offN.byteLength + ix.offX.byteLength + ix.nameLen.byteLength
      + (ix.dupGroup ? ix.dupGroup.byteLength : 0) + (ix.facets ? ix.facets.kindId.byteLength + ix.facets.groupId.byteLength : 0);
    /**
     * Gives the index memory back: every index, the typo word lists, the remembered results and the scratch buffers go. Nothing
     * breaks: the next query on a catalog builds its index again (about 100 ms for 60k titles). Idle warm-ups that were
     * still running stop. Returns { indexes, bytes } - how many indexes were alive (null where WeakRef is missing, so it is
     * not known) and roughly how big they were (an upper estimate).
     */
    function dropIndexes() {
      let count = 0, bytes = sc.n * 16;
      if (liveIndexes) {
        for (const ref of liveIndexes) { const ix = ref.deref(); if (ix) { count++; bytes += bytesOfIndex(ix); } }
        liveIndexes.clear();
      }
      dropVocabulary();
      memo.clear();
      indexes = new WeakMap();
      builders = new WeakMap();
      sc = { n: 0, maskN: null, maskX: null, tier: null, bk: null, ids: null, counts: sc.counts };
      epoch++;
      drops++;
      return { indexes: liveIndexes ? count : null, bytes };
    }
    /** What the engine holds now: live indexes (null where WeakRef is missing), builds and drops so far, remembered results, word lists. */
    function stats() {
      let alive = 0;
      if (liveIndexes) for (const ref of liveIndexes) if (ref.deref()) alive++;
      return { indexes: liveIndexes ? alive : null, builds, drops, memo: memo.size, vocabularies: vocabHolders.size };
    }

    return { parseQuery, index, refresh, warm, search, rank, clearMemo, dropVocabulary, dropIndexes, stats, onError, fold };
  }

  const engine = createEngine();
  return {
    TIER, createEngine, typingPace, parseQuery: engine.parseQuery, index: engine.index, refresh: engine.refresh, warm: engine.warm,
    search: engine.search, rank: engine.rank, clearMemo: engine.clearMemo, dropVocabulary: engine.dropVocabulary,
    dropIndexes: engine.dropIndexes, stats: engine.stats, onError: engine.onError
  };
});
