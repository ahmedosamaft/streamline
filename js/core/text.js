/* Text helpers: escaping, display titles, formatting and the search folding (Arabic/Latin normalisation).
 * UMD: a classic script in the browser (window.StreamlineCore.Text) and require()-able from Node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).Text = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- HTML escaping -------------------------------------------------------------------------------------------
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const ESC_RE = /[&<>"']/g;
  const escChar = c => ESC_MAP[c];
  /** null/undefined become '' (the old helper printed the word "undefined" into the markup). */
  function esc(s) { return s == null ? '' : String(s).replace(ESC_RE, escChar); }

  // ---- Legacy normaliser ---------------------------------------------------------------------------------------
  /** Lower-case + punctuation to single spaces. Kept bit-for-bit for series keys and subtitle matching; search uses fold(). */
  function norm(s) { return String(s || '').toLowerCase().replace(/[._\-/|()[\]:,'"+]+/g, ' ').replace(/\s+/g, ' ').trim(); }

  // ---- Display titles ------------------------------------------------------------------------------------------
  // The release year is shown as metadata, so it is dropped from movie/series names.
  const TITLE_YEAR = '(?:19\\d{2}|20[0-2]\\d)';
  const TITLE_YEAR_BRACKETED = new RegExp(`\\s*[(\\[{]\\s*${TITLE_YEAR}(?:\\s*[-–—]\\s*${TITLE_YEAR})?\\s*[)\\]}]`, 'g');
  const TITLE_YEAR_BARE = new RegExp(`(^|[\\s\\-–—|·:,،(\\[A-Za-z\\u0600-\\u06FF])${TITLE_YEAR}(?=$|[\\s|·,،)\\]\\u0600-\\u06FF\\u200e\\u200f]|[\\-–—](?!\\d))`, 'g');
  function cleanTitle(name) {
    const raw = String(name == null ? '' : name);
    let out = raw.replace(TITLE_YEAR_BRACKETED, ' ');
    if (out === raw) {
      // No "(2024)" style year: drop the last stand-alone year, which is the release year ("Blade Runner 2049 2017").
      // Dates ("28.11.2026"), ranges ("2023-24") and numbers outside 1900-2029 ("Blade Runner 2049") never match.
      let last = null, m;
      TITLE_YEAR_BARE.lastIndex = 0;
      while ((m = TITLE_YEAR_BARE.exec(raw))) last = m;
      if (!last) return raw;
      const at = last.index + last[1].length;
      out = raw.slice(0, at) + raw.slice(at + 4);
    }
    out = out
      .replace(/([(\[{])\s+/g, '$1').replace(/\s+([)\]}])/g, '$1')
      .replace(/[(\[{]\s*[)\]}]/g, ' ')
      .replace(/([\-–—|·:,،])(?:\s*[\-–—|·])+/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s\-–—|·:,،\u200e\u200f]+|[\s\-–—|·:,،\u200e\u200f]+$/g, '');
    return /[^\s\-–—|·:,،()[\]{}]/.test(out) ? out : raw;
  }
  function dispName(it) { return it.kind === 'live' ? String(it.name || '') : cleanTitle(it.name); }
  function itemTitle(it) { return it.seriesName ? `${cleanTitle(it.seriesName)} — ${it.name}` : dispName(it); }

  // ---- Formatting ----------------------------------------------------------------------------------------------
  function fmtCount(n) { return n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(n); }
  function fmtTime(secVal) {
    const s = Math.max(0, Math.floor(Number(secVal) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), rem = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}` : `${m}:${String(rem).padStart(2, '0')}`;
  }
  function fmtAgo(ts, now = Date.now()) {
    if (!ts) return '';
    const diff = Math.max(0, Math.floor((now - ts) / 1000));
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 172800) return 'Yesterday';
    return `${Math.floor(diff / 86400)}d ago`;
  }
  /** 1536 -> "1.5 KB". Not a number or negative -> ''. */
  function fmtSize(bytes) {
    const b = Number(bytes);
    if (!Number.isFinite(b) || b < 0) return '';
    if (b < 1024) return `${Math.floor(b)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = b / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')} ${units[i]}`;
  }

  // ---- URLs ----------------------------------------------------------------------------------------------------
  const SIMPLE_URL = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;
  /** File name of a URL, percent-decoded: "http://h/a/b%20c.mkv?x=1" -> "b c.mkv". */
  function urlBaseName(u) {
    const str = String(u == null ? '' : u);
    const head = SIMPLE_URL.exec(str);
    if (head) { // fast path for ordinary absolute URLs: the catalog builds one name per entry
      const pathStart = head[0].length;
      let end = str.length;
      for (let i = pathStart; i < end; i++) {
        const c = str.charCodeAt(i);
        if (c === 63 || c === 35) end = i; // ? or #
      }
      const slash = str.lastIndexOf('/', end - 1);
      const base = slash >= pathStart ? str.slice(slash + 1, end) : '';
      if (base.indexOf('%') < 0) return base;
    }
    try {
      const p = new URL(str).pathname;
      return decodeURIComponent(p.slice(p.lastIndexOf('/') + 1));
    } catch {
      const clean = str.split('?')[0];
      return clean.slice(clean.lastIndexOf('/') + 1);
    }
  }

  // ---- Search folding ------------------------------------------------------------------------------------------
  // fold(s) is the canonical form used on BOTH sides of a search: case, Latin diacritics, Arabic letter variants
  // (alef/hamza, ya/alef-maqsura, taa-marbuta), tashkeel, tatweel and digit scripts are unified; everything that is
  // not a letter or digit becomes a single space. A lazily filled 64K table keeps it ~0.2 us per title.
  const UNKNOWN = 0xFFFF, SKIP = 0xFFFE, EXPAND = 0xFFFD, ASTRAL = 0xFFFC, SPACE = 32;
  const MAX_EXPANSION = 24; // longest NFKD expansion of one code unit (U+FDFA is 21 characters)
  const MAX_INPUT = 8192; // longer strings are truncated: no title is that long, and it bounds memory
  const LETTER_OR_NUMBER = /[\p{L}\p{N}\p{M}]/u;

  const ARABIC_MAP = { // single code unit -> single code unit
    0x0622: 0x0627, 0x0623: 0x0627, 0x0625: 0x0627, 0x0671: 0x0627, 0x0672: 0x0627, 0x0673: 0x0627, // alef + hamza/madda/wasla -> alef
    0x0626: 0x064A, 0x0624: 0x0648, // hamza on ya / waw -> carrier
    0x0649: 0x064A, 0x06CC: 0x064A, 0x06D2: 0x064A, // alef maqsura, Farsi/Urdu ye -> ya
    0x06C0: 0x0647, 0x06C1: 0x0647, 0x06BE: 0x0647, 0x06D5: 0x0647, // heh variants -> heh
    0x06A9: 0x0643, 0x06AA: 0x0643, 0x06AF: 0x0643, // kaf variants -> kaf
    0x06A4: 0x0641, 0x067E: 0x0628, 0x0686: 0x062C, 0x0698: 0x0632 // ve, pe, che, zhe -> nearest Arabic letter
  };
  const LATIN_SPECIAL = { 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'đ': 'd', 'ð': 'd', 'ł': 'l', 'ı': 'i', 'þ': 'th', 'ħ': 'h', 'ŧ': 't' };

  function isIgnorable(c) {
    return c === 0x0640 || (c >= 0x064B && c <= 0x065F) || c === 0x0670 || (c >= 0x06D6 && c <= 0x06ED) || // tatweel, tashkeel, Quranic marks
      (c >= 0x0300 && c <= 0x036F) || (c >= 0x200B && c <= 0x200F) || (c >= 0x202A && c <= 0x202E) || (c >= 0x2060 && c <= 0x2064) ||
      (c >= 0x2066 && c <= 0x2069) || c === 0x00AD || c === 0xFEFF || (c >= 0xFE00 && c <= 0xFE0F) || c === 0x061C || c === 0x034F || c === 0x180E;
  }
  function isApostrophe(c) { return c === 0x27 || c === 0x2018 || c === 0x2019 || c === 0x02BC; }

  /** @param {{taaMarbuta?:boolean}} [options] taaMarbuta (default true): fold ة into ه. */
  function createFolder(options) {
    const taa = !options || options.taaMarbuta !== false;
    const table = new Uint16Array(0x10000).fill(UNKNOWN);
    const expansions = new Map(); // code unit -> multi-character result
    const astral = new Map(); // code point -> result string (' ' = separator)
    let scratch = null;

    for (let c = 0; c < 128; c++) {
      table[c] = (c >= 97 && c <= 122) || (c >= 48 && c <= 57) ? c : c >= 65 && c <= 90 ? c + 32 : isApostrophe(c) ? SKIP : SPACE;
    }

    // Slow path, only used while the tables fill up: folds a short string character by character.
    function slow(str, depth) {
      let out = '';
      for (const ch of str) {
        const cp = ch.codePointAt(0);
        if (cp > 0xFFFF) { out += astralFold(cp, depth); continue; }
        const m = classify(cp, depth);
        out += m === SKIP ? '' : m === EXPAND ? expansions.get(cp) : m === ASTRAL ? ' ' : String.fromCharCode(m);
      }
      return out;
    }
    function astralFold(cp, depth) {
      const ch = String.fromCodePoint(cp);
      if (!LETTER_OR_NUMBER.test(ch) || depth > 2) return ' ';
      return slow(ch.toLowerCase().normalize('NFKD'), depth + 1).trim() || ' ';
    }
    function classify(c, depth) {
      if (c < 128) return table[c];
      if (c >= 0xD800 && c <= 0xDFFF) return ASTRAL;
      if (isIgnorable(c) || isApostrophe(c)) return SKIP;
      if (c === 0x0629) return taa ? 0x0647 : 0x0629;
      const arabic = ARABIC_MAP[c];
      if (arabic !== undefined) return arabic;
      if (c >= 0x0660 && c <= 0x0669) return 48 + c - 0x0660; // Arabic-Indic digits
      if (c >= 0x06F0 && c <= 0x06F9) return 48 + c - 0x06F0; // Persian digits
      const ch = String.fromCharCode(c);
      if (!LETTER_OR_NUMBER.test(ch)) return SPACE;
      const lower = ch.toLowerCase();
      let res = LATIN_SPECIAL[lower];
      if (res === undefined) {
        const d = depth > 2 ? lower : lower.normalize('NFKD');
        res = d === lower && lower.length === 1 ? lower : slow(d, depth + 1); // "İ".toLowerCase() is 2 code units
      }
      res = res.trim();
      if (res.length === 0) return SKIP;
      if (res.length === 1) return res.charCodeAt(0);
      expansions.set(c, res);
      return EXPAND;
    }

    /** Appends fold(s) to out at p (out needs s.length * MAX_EXPANSION + 1 free slots); returns the new end offset. */
    function foldInto(s, out, p) {
      const start = p, n = s.length > MAX_INPUT ? MAX_INPUT : s.length;
      let lastSpace = true;
      for (let i = 0; i < n; i++) {
        const c = s.charCodeAt(i);
        let m = table[c];
        if (m === UNKNOWN) { m = classify(c, 0); table[c] = m; }
        if (m < ASTRAL) {
          if (m === SPACE) { if (!lastSpace) { out[p++] = SPACE; lastSpace = true; } }
          else { out[p++] = m; lastSpace = false; }
        } else if (m === EXPAND) {
          const e = expansions.get(c);
          for (let k = 0; k < e.length; k++) out[p++] = e.charCodeAt(k);
          lastSpace = false;
        } else if (m === ASTRAL) {
          let e = ' ';
          const lo = i + 1 < n ? s.charCodeAt(i + 1) : 0;
          if (c <= 0xDBFF && lo >= 0xDC00 && lo <= 0xDFFF) {
            const cp = ((c - 0xD800) << 10) + (lo - 0xDC00) + 0x10000;
            e = astral.get(cp);
            if (e === undefined) { e = astralFold(cp, 0); astral.set(cp, e); }
            i++;
          }
          if (e === ' ') { if (!lastSpace) { out[p++] = SPACE; lastSpace = true; } }
          else { for (let k = 0; k < e.length; k++) out[p++] = e.charCodeAt(k); lastSpace = false; }
        }
      }
      if (p > start && out[p - 1] === SPACE) p--;
      return p;
    }

    function codesToString(buf, from, to) {
      if (to - from <= 4096) return String.fromCharCode.apply(null, buf.subarray(from, to));
      let out = '';
      for (let a = from; a < to; a += 4096) out += String.fromCharCode.apply(null, buf.subarray(a, Math.min(to, a + 4096)));
      return out;
    }
    function fold(s) {
      if (s == null) return '';
      if (typeof s !== 'string') s = String(s);
      if (!s) return '';
      const need = Math.min(s.length, MAX_INPUT) * MAX_EXPANSION + 1;
      if (!scratch || scratch.length < need) scratch = new Uint16Array(Math.max(need, 1024));
      return codesToString(scratch, 0, foldInto(s, scratch, 0));
    }
    return { fold, foldInto, codesToString };
  }

  const defaultFolder = createFolder();
  /** Folded string -> tokens (fold() already collapsed and trimmed the spaces). */
  function tokenize(folded) { return folded ? folded.split(' ') : []; }

  return {
    esc, norm, cleanTitle, dispName, itemTitle, fmtCount, fmtTime, fmtAgo, fmtSize, urlBaseName,
    createFolder, fold: defaultFolder.fold, foldInto: defaultFolder.foldInto, codesToString: defaultFolder.codesToString,
    tokenize, MAX_EXPANSION, MAX_INPUT
  };
});
