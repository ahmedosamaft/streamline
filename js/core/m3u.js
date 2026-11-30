/* M3U/M3U8 parser: a tolerant single pass over the text that yields flat playlist entries.
 * Handles BOM, CRLF/LF/CR line ends, #EXTINF attributes (quoted values may contain commas), #EXTGRP, skips #EXTVLCOPT /
 * #KODIPROP / other directives, and ignores malformed lines. No recursion and no spread/apply on big arrays, so a
 * 200k-entry list costs one object per entry. UMD: window.StreamlineCore.M3U / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).M3U = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CH_HASH = 35, CH_COMMA = 44, CH_EQ = 61, CH_DQ = 34, CH_SQ = 39;

  /**
   * Parses the part of an #EXTINF line after the directive name: `-1 tvg-id="a" group-title="B, C",Display, Name`.
   * Returns { name, logo, group, tvgId, tvgName, duration[, attrs] }; `url` is filled in by the caller.
   * The title is everything after the first comma that is outside quotes (so titles may contain commas), falling back
   * to tvg-name when it is empty.
   */
  function parseExtInf(t, from, to, keepAttrs) {
    const entry = { name: '', url: '', logo: '', group: '', tvgId: '', tvgName: '', duration: NaN };
    const attrs = keepAttrs ? {} : null;
    let i = from;
    while (i < to && t.charCodeAt(i) <= 32) i++;
    const ds = i;
    while (i < to) { const c = t.charCodeAt(i); if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) i++; else break; }
    if (i > ds) entry.duration = Number(t.slice(ds, i));
    while (i < to) {
      const c = t.charCodeAt(i);
      if (c <= 32) { i++; continue; }
      if (c === CH_COMMA) { entry.name = t.slice(i + 1, to).trim(); break; }
      const ks = i;
      while (i < to) { const k = t.charCodeAt(i); if (k === CH_EQ || k === CH_COMMA || k <= 32) break; i++; }
      if (t.charCodeAt(i) !== CH_EQ) { // no "key=value": treat what is left as the title ("#EXTINF:-1 Name")
        const comma = t.indexOf(',', ks);
        entry.name = (comma >= 0 && comma < to ? t.slice(comma + 1, to) : t.slice(ks, to)).trim();
        break;
      }
      const key = t.slice(ks, i).toLowerCase();
      i++;
      let value;
      const q = t.charCodeAt(i);
      if (q === CH_DQ || q === CH_SQ) {
        let e = t.indexOf(q === CH_DQ ? '"' : "'", i + 1);
        if (e < 0 || e > to) e = to;
        value = t.slice(i + 1, e);
        i = e + 1;
      } else {
        const vs = i;
        while (i < to) { const k = t.charCodeAt(i); if (k <= 32 || k === CH_COMMA) break; i++; }
        value = t.slice(vs, i);
      }
      if (key === 'tvg-logo') entry.logo = value;
      else if (key === 'group-title') entry.group = value;
      else if (key === 'tvg-id') entry.tvgId = value;
      else if (key === 'tvg-name') entry.tvgName = value;
      if (attrs) attrs[key] = value;
    }
    if (!entry.name) entry.name = entry.tvgName.trim();
    if (attrs) entry.attrs = attrs;
    return entry;
  }

  /**
   * @param {string} text playlist text
   * @param {(entry:object)=>void} [onEntry] streaming callback; without it the entries are returned as an array
   * @param {{attrs?:boolean}} [options] attrs: also keep every EXTINF attribute on entry.attrs
   * @returns {object[]|number} entries, or the entry count when a callback was given
   * An #EXTGRP value applies to the following entries until the next #EXTGRP (players differ; this is VLC's behaviour)
   * and only fills entries without group-title. A URL line without a preceding #EXTINF is ignored.
   */
  function parse(text, onEntry, options) {
    if (typeof text !== 'string') text = text == null ? '' : String(text);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const keepAttrs = Boolean(options && options.attrs);
    const out = typeof onEntry === 'function' ? null : [];
    const eol = text.indexOf('\n') >= 0 ? '\n' : text.indexOf('\r') >= 0 ? '\r' : '\n';
    const len = text.length;
    let pos = 0, count = 0, pending = null, extGroup = '';
    while (pos < len) {
      let end = text.indexOf(eol, pos);
      if (end < 0) end = len;
      let a = pos, b = end;
      pos = end + 1;
      while (a < b && text.charCodeAt(a) <= 32) a++;
      while (b > a && text.charCodeAt(b - 1) <= 32) b--;
      if (a >= b) continue;
      if (text.charCodeAt(a) === CH_HASH) {
        const head = text.slice(a, a + 8).toUpperCase();
        if (head === '#EXTINF:' || head === '#EXTINF ' || (b - a === 7 && head.slice(0, 7) === '#EXTINF')) pending = parseExtInf(text, a + 8, b, keepAttrs);
        else if (head === '#EXTGRP:') extGroup = text.slice(a + 8, b).trim();
        continue;
      }
      if (!pending) continue;
      let url = text.slice(a, b);
      if (url.charCodeAt(0) > 127 || url.charCodeAt(url.length - 1) > 127) url = url.trim();
      const entry = pending;
      pending = null;
      entry.url = url;
      if (!entry.group) entry.group = extGroup;
      count++;
      if (out) out.push(entry); else onEntry(entry);
    }
    return out || count;
  }

  return { parse, parseExtInf };
});
