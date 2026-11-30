/* Subtitles (pure): everything the player knows about subtitle files that needs no DOM, network or storage.
 *  - parse(): SRT, WebVTT, ASS/SSA and MicroDVD text -> sorted cues { start, end, text } (seconds). Never throws; bounded work
 *    for any input (size caps, no backtracking-prone patterns), so a hostile or broken download cannot freeze the player.
 *  - decodeText(): bytes -> string (BOM, UTF-16LE, UTF-8, legacy code pages chosen by the language hint).
 *  - activeAt(), shiftWindow(), nextDelay(), formatDelay(): which lines show at a playback time, and the +/- delay.
 *  - language codes (ISO 639-2 <-> BCP-47 tags, display names), title clean-up for the online search, result mapping for the
 *    three sources (IPTV server, OpenSubtitles v3 and REST, HLS tracks), de-duplication, ranking and the language filter.
 *  - helpers for the machine translation batches.
 * UMD: window.StreamlineCore.Subtitles / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./text'));
  else (root.StreamlineCore = root.StreamlineCore || {}).Subtitles = factory(root.StreamlineCore.Text);
})(typeof self !== 'undefined' ? self : this, function (Text) {
  'use strict';

  const { norm, urlBaseName } = Text;
  const asList = v => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);
  const isObject = v => v !== null && typeof v === 'object';

  // Limits: no real subtitle file comes near them, a hostile one must not be able to use them up.
  const MAX_TEXT = 4 * 1024 * 1024; // characters parsed from one file (real ones are a few hundred KB)
  const MAX_CUES = 50000;
  const MAX_CUE_TEXT = 2000; // characters kept per cue
  const MAX_RESULTS = 500; // results taken from one source

  // ---- Languages -------------------------------------------------------------------------------------------------
  /** [ISO 639-2 code, BCP-47 / OpenSubtitles tag, label for the pickers]. */
  const LANGUAGES = Object.freeze([
    ['ara', 'ar', 'Arabic (العربية)'],
    ['eng', 'en', 'English'],
    ['fre', 'fr', 'French (Français)'],
    ['spa', 'es', 'Spanish (Español)'],
    ['tur', 'tr', 'Turkish (Türkçe)'],
    ['ger', 'de', 'German (Deutsch)'],
    ['ita', 'it', 'Italian (Italiano)'],
    ['pob', 'pt-BR', 'Portuguese - Brazil'],
    ['por', 'pt', 'Portuguese'],
    ['rus', 'ru', 'Russian (Русский)'],
    ['per', 'fa', 'Persian / Farsi (فارسی)'],
    ['hin', 'hi', 'Hindi (हिन्दी)'],
    ['urd', 'ur', 'Urdu (اردو)'],
    ['kur', 'ku', 'Kurdish (Kurdî)'],
    ['heb', 'iw', 'Hebrew (עברית)'],
    ['jpn', 'ja', 'Japanese (日本語)'],
    ['kor', 'ko', 'Korean (한국어)'],
    ['chi', 'zh-CN', 'Chinese Simplified (简体)'],
    ['zht', 'zh-TW', 'Chinese Traditional (繁體)'],
    ['ind', 'id', 'Indonesian'],
    ['may', 'ms', 'Malay'],
    ['vie', 'vi', 'Vietnamese'],
    ['tha', 'th', 'Thai'],
    ['tgl', 'tl', 'Filipino / Tagalog'],
    ['nld', 'nl', 'Dutch'],
    ['pol', 'pl', 'Polish'],
    ['ron', 'ro', 'Romanian'],
    ['ell', 'el', 'Greek'],
    ['swe', 'sv', 'Swedish'],
    ['nor', 'no', 'Norwegian'],
    ['dan', 'da', 'Danish'],
    ['fin', 'fi', 'Finnish'],
    ['ice', 'is', 'Icelandic'],
    ['cze', 'cs', 'Czech'],
    ['slo', 'sk', 'Slovak'],
    ['hun', 'hu', 'Hungarian'],
    ['hrv', 'hr', 'Croatian'],
    ['srp', 'sr', 'Serbian'],
    ['bos', 'bs', 'Bosnian'],
    ['slv', 'sl', 'Slovenian'],
    ['bul', 'bg', 'Bulgarian'],
    ['ukr', 'uk', 'Ukrainian'],
    ['alb', 'sq', 'Albanian'],
    ['lit', 'lt', 'Lithuanian'],
    ['lav', 'lv', 'Latvian'],
    ['est', 'et', 'Estonian'],
    ['cat', 'ca', 'Catalan'],
    ['glg', 'gl', 'Galician'],
    ['baq', 'eu', 'Basque'],
    ['ben', 'bn', 'Bengali'],
    ['tam', 'ta', 'Tamil'],
    ['tel', 'te', 'Telugu'],
    ['mal', 'ml', 'Malayalam'],
    ['mar', 'mr', 'Marathi'],
    ['sin', 'si', 'Sinhala'],
    ['swa', 'sw', 'Swahili'],
    ['amh', 'am', 'Amharic'],
    ['som', 'so', 'Somali'],
    ['hau', 'ha', 'Hausa'],
    ['aze', 'az', 'Azerbaijani'],
    ['kat', 'ka', 'Georgian'],
    ['hye', 'hy', 'Armenian'],
    ['kaz', 'kk', 'Kazakh'],
    ['uzb', 'uz', 'Uzbek']
  ].map(row => Object.freeze(row)));

  // Alternative spellings of the codes above. No prototype: a "language" called "constructor" must stay a plain string.
  const ALIASES = Object.assign(Object.create(null), {
    fra: 'fre', deu: 'ger', ces: 'cze', slk: 'slo', ron: 'ron', rum: 'ron', ell: 'ell', gre: 'ell', fas: 'per', zho: 'chi', cmn: 'chi',
    sqi: 'alb', hrv: 'hrv', srp: 'srp', nld: 'nld', dut: 'nld', isl: 'ice', eus: 'baq', kat: 'kat', geo: 'kat', hye: 'hye', arm: 'hye',
    msa: 'may', pb: 'pob', pt: 'por', en: 'eng', ar: 'ara', fr: 'fre', es: 'spa', tr: 'tur', de: 'ger', it: 'ita', ru: 'rus'
  });

  /** Any spelling of a language -> the ISO 639-2 code used by the pickers ('und' when there is none). */
  function normLang(code) {
    const k = String(code || '').toLowerCase().trim();
    return ALIASES[k] || k || 'und';
  }
  /** Short display name: 'ara' -> 'Arabic'; an unknown code is shown upper-case. */
  function langName(code) {
    const c = normLang(code);
    const found = LANGUAGES.find(x => x[0] === c || x[1].toLowerCase() === c);
    return found ? found[2].split(' (')[0] : (c.toUpperCase() || 'SUB');
  }

  // ---- Bytes -> text -----------------------------------------------------------------------------------------------
  const bytesOf = data => (data instanceof Uint8Array ? data
    : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(0));

  /** Text of a downloaded file: UTF-8 (BOM dropped) or UTF-16LE with a BOM; anything else is read as the legacy code page of the language hint. */
  function decodeText(data, hint = '') {
    const u8 = bytesOf(data);
    if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return new TextDecoder('utf-8').decode(u8.subarray(3));
    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch {
      const h = String(hint || '').toLowerCase();
      const enc = (h.includes('1256') || h === 'ara' || h === 'per' || h === 'urd') ? 'windows-1256'
        : (h.includes('1254') || h === 'tur' ? 'windows-1254' : (h.includes('1251') || h === 'rus' ? 'windows-1251' : 'windows-1252'));
      try { return new TextDecoder(enc).decode(u8); } catch { return new TextDecoder('utf-8').decode(u8); }
    }
  }

  // ---- Cue text ----------------------------------------------------------------------------------------------------
  /** Removes {...} blocks (ASS overrides). Same result as replace(/\{[^}]*\}/g, '') without its quadratic worst case. */
  function stripBraces(s) {
    let out = '', from = 0;
    for (;;) {
      const open = s.indexOf('{', from);
      if (open < 0) break;
      const close = s.indexOf('}', open + 1);
      if (close < 0) break;
      out += s.slice(from, open);
      from = close + 1;
    }
    return out + s.slice(from);
  }
  const TAG_OPEN = /^<\/?(?:font|b|i|u|s|c|v|ruby|rt)/i;
  /** Removes <font>, <b>, <i>, <u>, <s>, <c>, <v>, <ruby>, <rt> tags. Same result as the regex <\/?(?:...)[^>]*> without its quadratic worst case. */
  function stripTags(s) {
    let out = '', copyFrom = 0, scan = 0;
    for (;;) {
      const lt = s.indexOf('<', scan);
      if (lt < 0) break;
      const open = TAG_OPEN.exec(s.slice(lt, lt + 8));
      if (!open) { scan = lt + 1; continue; }
      const gt = s.indexOf('>', lt + open[0].length);
      if (gt < 0) break;
      out += s.slice(copyFrom, lt);
      copyFrom = scan = gt + 1;
    }
    return out + s.slice(copyFrom);
  }

  /** Visible text of a cue: direction marks, ASS escapes and overrides, simple tags and HTML entities removed; one trimmed line per row. */
  function cleanCueText(raw) {
    const s = String(raw || '').slice(0, MAX_CUE_TEXT)
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ');
    return stripTags(stripBraces(s))
      .replace(/&nbsp;/gi, ' ').replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
      .split('\n').map(l => l.trim()).filter(Boolean).join('\n').trim();
  }

  /** Seconds from the parts of a timestamp; `fraction` is the digits after the separator ('5' = 500 ms, '25' = 250 ms). */
  function parseTime(h, m, s, fraction) {
    const hh = Number(h || 0), mm = Number(m || 0), ss = Number(s || 0);
    const frac = Number(String(fraction || '0').padEnd(3, '0').slice(0, 3));
    return hh * 3600 + mm * 60 + ss + frac / 1000;
  }

  // ---- Parsing -----------------------------------------------------------------------------------------------------
  const ASS_TIME = /^(\d+):(\d{2}):(\d{2})[.](\d{1,3})$/;
  const SRT_TIMES = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
  const byStart = (a, b) => a.start - b.start;

  /** The nine fields before the text of an ASS "Dialogue:" line, then the text (which may contain commas); null when the line is too short. */
  function assFields(line) {
    const fields = [];
    let from = 0;
    for (let n = 0; n < 9; n++) {
      const at = line.indexOf(',', from);
      if (at < 0) return null;
      fields.push(line.slice(from, at));
      from = at + 1;
    }
    fields.push(line.slice(from));
    return fields;
  }

  function parseAss(text) {
    const cues = [];
    for (const line of text.split('\n')) {
      if (cues.length >= MAX_CUES) break;
      if (!line.startsWith('Dialogue:')) continue;
      const parts = assFields(line.slice(9));
      if (!parts) continue;
      const sm = parts[1].trim().match(ASS_TIME);
      const em = parts[2].trim().match(ASS_TIME);
      if (!sm || !em) continue;
      const start = parseTime(sm[1], sm[2], sm[3], sm[4].length === 2 ? sm[4] + '0' : sm[4]);
      const end = parseTime(em[1], em[2], em[3], em[4].length === 2 ? em[4] + '0' : em[4]);
      const body = cleanCueText(parts[9]);
      if (body && end > start) cues.push({ start, end, text: body });
    }
    return cues.sort(byStart);
  }

  /** MicroDVD: {startFrame}{endFrame}Text, | is a line break. The frame rate is not in the file: 23.976 fps. */
  function parseMicroDvd(text) {
    const cues = [];
    const fps = 23.976;
    for (const line of text.split('\n')) {
      if (cues.length >= MAX_CUES) break;
      const m = line.trim().match(/^\{(\d+)\}\{(\d+)\}(.+)$/);
      if (!m) continue;
      const start = Number(m[1]) / fps, end = Number(m[2]) / fps;
      const body = cleanCueText(m[3].replace(/\|/g, '\n'));
      if (body && end > start) cues.push({ start, end, text: body });
    }
    return cues.sort(byStart);
  }

  /** Line scanner for SRT and WebVTT: tolerates missing blank lines, 1-2 digit hours, cue settings after the times, numeric cue ids. */
  function parseSrtVtt(text) {
    const cues = [];
    const lines = text.split('\n');
    let i = 0;
    while (i < lines.length && cues.length < MAX_CUES) {
      const m = lines[i].match(SRT_TIMES);
      if (!m) { i++; continue; }
      const start = parseTime(m[1], m[2], m[3], m[4]);
      const end = parseTime(m[5], m[6], m[7], m[8]);
      i++;
      const bodyLines = [];
      let chars = 0;
      while (i < lines.length) {
        const line = lines[i].trim();
        if (!line) { i++; break; }
        if (SRT_TIMES.test(line)) break;
        // a bare number right before a timestamp is the next cue's index, not dialogue
        if (/^\d+$/.test(line) && i + 1 < lines.length && SRT_TIMES.test(lines[i + 1])) break;
        if (chars < MAX_CUE_TEXT) bodyLines.push(line);
        chars += line.length + 1;
        i++;
      }
      const body = cleanCueText(bodyLines.join('\n'));
      if (body && end > start) cues.push({ start, end, text: body });
    }
    return cues.sort(byStart);
  }

  /** Subtitle file text -> cues sorted by start. Handles ASS/SSA, MicroDVD, SRT and WebVTT; [] for anything unreadable; never throws. */
  function parse(rawText) {
    try {
      let text = String(rawText || '');
      if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
      text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      if (!text.trim()) return [];
      if (/\[Events\]/i.test(text) && /^Dialogue:/m.test(text)) return parseAss(text);
      if (/^\{\d+\}\{\d+\}/m.test(text)) {
        const cues = parseMicroDvd(text);
        if (cues.length) return cues;
      }
      return parseSrtVtt(text);
    } catch {
      return [];
    }
  }

  // ---- Which lines show now ----------------------------------------------------------------------------------------
  const isCue = c => isObject(c) && Number.isFinite(c.start) && Number.isFinite(c.end) && typeof c.text === 'string';
  // Running maximum of the end times: monotone even when cues overlap, so a binary search finds where the candidates start.
  const endsCache = new WeakMap();
  function runningEnds(cues) {
    let hit = endsCache.get(cues);
    if (!hit || hit.length !== cues.length) {
      const ends = new Float64Array(cues.length);
      let max = -Infinity;
      for (let i = 0; i < cues.length; i++) {
        const c = cues[i];
        if (isObject(c) && Number.isFinite(c.end) && c.end > max) max = c.end;
        ends[i] = max;
      }
      hit = { length: cues.length, ends };
      endsCache.set(cues, hit);
    }
    return hit.ends;
  }

  /** Texts of the cues that are showing at `time` (seconds of playback) when the subtitles are `delay` seconds late. `cues` sorted by start, as parse() returns them. */
  function activeAt(cues, time, delay = 0) {
    if (!Array.isArray(cues) || !cues.length) return [];
    const t = (Number(time) || 0) - (Number(delay) || 0);
    const ends = runningEnds(cues);
    let lo = 0, hi = cues.length - 1, first = cues.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] >= t) { first = mid; hi = mid - 1; } else lo = mid + 1;
    }
    const out = [];
    for (let i = first; i < cues.length; i++) {
      const c = cues[i];
      if (!isCue(c)) continue;
      if (c.start > t) break;
      if (c.end >= t) out.push(c.text);
    }
    return out;
  }

  /** The cue's window on the playback clock for a native text track: shifted by `delay`, never before 0 and at least 0.2 s long; null for a damaged cue. */
  function shiftWindow(cue, delay = 0) {
    if (!isCue(cue)) return null;
    const d = Number(delay) || 0;
    const start = Math.max(0, cue.start + d);
    return { start, end: Math.max(start + 0.2, cue.end + d) };
  }
  /** The delay after a +/- step (tenths of a second, no float drift); null resets it to 0. */
  function nextDelay(current, step) {
    if (step === null) return 0;
    const base = Number.isFinite(current) ? current : 0;
    return Number.isFinite(step) ? Math.round((base + step) * 10) / 10 : base;
  }
  /** 0.5 -> '+0.5s', -1 -> '-1.0s', 0 -> '0.0s'. */
  function formatDelay(delay) {
    const d = Number.isFinite(delay) ? delay : 0;
    return `${d > 0 ? '+' : ''}${d.toFixed(1)}s`;
  }

  // ---- Online search -----------------------------------------------------------------------------------------------
  /** Playing item -> the title to search for: release tags, quality, year, S01E02 and channel prefixes removed. */
  function cleanTitle(item) {
    if (!isObject(item)) return '';
    const original = String(item.seriesName || item.name || '').trim();
    let s = original.slice(0, 300);
    s = s.replace(/\.[a-z0-9]{2,4}$/i, '');
    s = s.replace(/^(?:\[[^\]]+\]|\([^)]+\)|[A-Z]{2,5}\s*[-|:•|]+\s*|\b(?:VIP|4K|UHD|FHD|HD|SD|HEVC|RAW|MULTI|AR|EN|FR|TR|DE|ES|IT|NL|PT|RU|NF|OSN|SHAHID|DISNEY|APPLE|HBO|AMZ)\b\s*[-|:•]+\s*)+/gi, '');
    s = s.replace(/\bS\d{1,2}[\s._\-]*E\d{1,3}\b.*$/i, '');
    s = s.replace(/[\s._\-|(\[]*(?:19\d{2}|20\d{2})\b.*$/, '');
    s = s.replace(/\b(?:2160p|1080p|720p|480p|4k|uhd|fhd|hd|hevc|x264|x265|h264|h265|bluray|web-?dl|webrip|hdrip|dvdrip|cam|ts|sub|dub|dubbed|multi|مترجم|مدبلج)\b.*$/gi, '');
    s = s.replace(/[._]+/g, ' ').replace(/\s*[-|:•]+\s*$/, '').replace(/\s+/g, ' ').trim();
    return s || original;
  }

  const CLIP_WORDS = /\b(trailer|teaser|special[\s._\-]*look|featurette|promo|clip|sample)\b/i;
  /** True for names of trailers, teasers, samples and the like: their subtitles cover a few minutes, not the film. */
  const isClipName = text => CLIP_WORDS.test(String(text || ''));

  // Result item: { id, url, lang, langLabel, fileName, source, encoding, isClip?, subBytes?, fallbackUrl?, hlsIdx? }
  const CLIP_TAG = '[Trailer/Clip] ';

  /** Subtitles an IPTV provider lists with a VOD (get_vod_info -> info.subtitles): URLs or { url|file|src, lang, label, title }. */
  function fromServer(list) {
    const out = [];
    asList(list).slice(0, MAX_RESULTS).forEach((s, i) => {
      const u = typeof s === 'string' ? s : (isObject(s) ? (s.url || s.file || s.src) : '');
      if (!u || typeof u !== 'string') return;
      const lang = normLang((isObject(s) && (s.lang || s.language)) || 'und');
      out.push({
        id: `srv:${i}:${u}`, url: u, lang,
        langLabel: (isObject(s) && s.label) || langName(lang),
        fileName: (isObject(s) && s.title) || urlBaseName(u) || `Server Subtitle ${i + 1}`,
        source: 'IPTV Server', encoding: lang
      });
    });
    return out;
  }

  /** Answer of the OpenSubtitles v3 add-on ({ subtitles: [...] }). */
  function fromOpenSubtitles(data, imdbId) {
    const out = [];
    asList(isObject(data) ? data.subtitles : null).slice(0, MAX_RESULTS).forEach(s => {
      if (!isObject(s) || !s.url || typeof s.url !== 'string') return;
      const lang = normLang(s.lang);
      const fileName = s.subtitleFileName || s.movieReleaseName || `${imdbId}.${lang}.srt`;
      const isClip = isClipName(`${fileName} ${s.movieReleaseName || ''}`);
      out.push({
        id: `osv3:${s.id || s.url}`, url: s.url, lang, langLabel: langName(lang),
        fileName: (isClip ? CLIP_TAG : '') + fileName, isClip,
        encoding: s.SubEncoding || lang, source: 'OpenSubtitles'
      });
    });
    return out;
  }

  /** Answer of the OpenSubtitles REST search (an array): deeper results for one language; `type` is 'movie' or 'series'. */
  function fromOpenSubtitlesRest(list, { imdbId = '', langFilter = '', type = 'movie' } = {}) {
    const out = [];
    asList(list).slice(0, MAX_RESULTS).forEach(s => {
      if (!isObject(s)) return;
      const fileId = s.IDSubtitleFile;
      if (!fileId && !s.SubDownloadLink) return;
      const lang = normLang(s.SubLanguageID || langFilter);
      const url = fileId ? `https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/${fileId}` : s.SubDownloadLink;
      if (!url || typeof url !== 'string') return;
      const fileName = s.SubFileName || s.MovieReleaseName || `${imdbId}.${lang}.srt`;
      const subBytes = Number(s.SubSize) || 0;
      const isClip = (subBytes > 0 && subBytes < 12000 && type === 'movie') || isClipName(`${fileName} ${s.MovieReleaseName || ''}`);
      out.push({
        id: `osv3:${fileId || s.IDSubtitle}`, url, fallbackUrl: s.SubDownloadLink || '', lang,
        langLabel: s.LanguageName || langName(lang),
        fileName: (isClip ? CLIP_TAG : '') + fileName + (subBytes ? ` (${Math.round(subBytes / 1024)} KB)` : ''),
        subBytes, isClip, encoding: s.SubEncoding || lang, source: 'OpenSubtitles+'
      });
    });
    return out;
  }

  /** Subtitle tracks announced inside an HLS stream (hls.subtitleTracks). */
  function fromHlsTracks(tracks) {
    return asList(tracks).slice(0, MAX_RESULTS).map((t, i) => {
      const track = isObject(t) ? t : {};
      return {
        id: `hls:${i}`, hlsIdx: i, lang: normLang(track.lang || 'und'),
        langLabel: track.name || langName(track.lang || 'Embedded'),
        fileName: `Embedded Stream Track #${i + 1}${track.name ? ' (' + track.name + ')' : ''}`,
        source: 'Stream'
      };
    });
  }

  /** Result list that drops duplicates (same url, else same id); a duplicate that knows the file size completes the first entry. */
  function createCollector() {
    const items = [];
    const byKey = new Map();
    return {
      items,
      add(item) {
        if (!isObject(item)) return false;
        const key = item.url || item.id;
        const prev = byKey.get(key);
        if (prev) {
          if (item.subBytes && !prev.subBytes) {
            prev.subBytes = item.subBytes;
            prev.fileName = item.fileName;
            prev.isClip = prev.isClip || item.isClip;
          }
          return false;
        }
        byKey.set(key, item);
        items.push(item);
        return true;
      }
    };
  }

  const priority = (r, pref) => (r.source === 'IPTV Server' ? 3 : (r.lang === pref ? 2 : (r.lang === 'ara' || r.lang === 'eng' ? 1 : 0)));
  /** Best first: the provider's own subtitles, then the preferred language, then Arabic and English; trailers/clips last; then the release name closest to `reference`. */
  function rank(results, { pref = 'ara', reference = '' } = {}) {
    const refTokens = norm(reference).split(' ').filter(t => t.length > 2);
    const name = r => String(r.fileName || '').toLowerCase();
    const similarity = r => { const n = name(r); return refTokens.reduce((sum, t) => sum + (n.includes(t) ? 1 : 0), 0); };
    return asList(results).filter(isObject).sort((a, b) => {
      const pa = priority(a, pref), pb = priority(b, pref);
      if (pa !== pb) return pb - pa;
      if (Boolean(a.isClip) !== Boolean(b.isClip)) return a.isClip ? 1 : -1;
      const sa = similarity(a), sb = similarity(b);
      if (sa !== sb) return sb - sa;
      return String(a.langLabel || '').localeCompare(String(b.langLabel || ''));
    });
  }

  /** What the picker shows for a language: everything for 'all', else that language plus the stream's own tracks and the provider's files. */
  function filterByLanguage(results, lang) {
    const all = asList(results).filter(isObject);
    return lang === 'all' ? all : all.filter(r => r.lang === lang || r.source === 'Stream' || r.source === 'IPTV Server');
  }

  // ---- Machine translation batches ---------------------------------------------------------------------------------
  /** Cues in slices of `size`: one request per slice. */
  function translationBatches(cues, size = 35) {
    const list = asList(cues);
    const step = Math.max(1, Math.floor(size) || 35);
    const out = [];
    for (let i = 0; i < list.length; i += step) out.push(list.slice(i, i + step));
    return out;
  }
  const textOf = c => (isObject(c) && typeof c.text === 'string' ? c.text : '');
  /** One line per cue (a break inside a cue travels as ' ⏎ ') so the service answers line for line. */
  const packBatch = batch => asList(batch).map(c => textOf(c).replace(/\n/g, ' ⏎ ')).join('\n');
  /** Texts for the cues of `batch` from the service's joined answer; a missing line keeps the cue's own text. */
  function unpackBatch(batch, joined) {
    const lines = String(joined || '').split('\n');
    return asList(batch).map((c, i) => (lines[i] ? lines[i].replace(/\s*⏎\s*/g, '\n').trim() : textOf(c)));
  }
  /** The translated text out of the service's JSON ([[ [translated, original], ... ], ...]). */
  const translatedText = json => asList(isObject(json) ? json[0] : null).map(seg => (seg && seg[0]) || '').join('');

  return {
    LANGUAGES, normLang, langName,
    decodeText, cleanCueText, parseTime, parse,
    activeAt, shiftWindow, nextDelay, formatDelay,
    cleanTitle, isClipName, fromServer, fromOpenSubtitles, fromOpenSubtitlesRest, fromHlsTracks, createCollector, rank, filterByLanguage,
    translationBatches, packBatch, unpackBatch, translatedText,
    MAX_TEXT, MAX_CUES, MAX_CUE_TEXT, MAX_RESULTS
  };
});
