'use strict';
/* Poster / backdrop / logo images for the mock provider, drawn as SVG gradients carrying the title so screenshots look
 * like a populated catalog. Pure functions of (kind, id, title): the same image comes back on every run. */

const { hash32 } = require('./catalog');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const hasArabic = (s) => /[\u0600-\u06ff]/.test(s);

/** Greedy word wrap of one segment. */
function wrapSegment(text, maxChars) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const chunks = word.length > maxChars ? word.match(new RegExp(`.{1,${maxChars}}`, 'gu')) : [word];
    for (const chunk of chunks) {
      if (line && (line + ' ' + chunk).length > maxChars) {
        lines.push(line);
        line = chunk;
      } else line = line ? `${line} ${chunk}` : chunk;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Titles like "Cairo Nights | ليالي القاهرة" put each script on its own line so bidi never scrambles a line. */
function wrap(text, maxChars, maxLines) {
  const lines = String(text).split(/\s[|\-–]\s/).flatMap((segment) => wrapSegment(segment, maxChars));
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return lines;
}

const TAGS = { vod: 'MOVIE', series: 'SERIES', live: 'LIVE', backdrop: 'SERIES', episode: 'EPISODE' };

function shapes(h, w, hgt) {
  const a = h % 360;
  const x = (h >>> 5) % w;
  const y = (h >>> 11) % hgt;
  return `<circle cx="${x}" cy="${y}" r="${Math.round(w * 0.42)}" fill="hsl(${(a + 40) % 360},70%,60%)" fill-opacity=".16"/>`
    + `<circle cx="${w - x}" cy="${hgt - y}" r="${Math.round(w * 0.3)}" fill="hsl(${(a + 200) % 360},70%,55%)" fill-opacity=".14"/>`
    + `<path d="M0 ${Math.round(hgt * 0.72)} L${w} ${Math.round(hgt * 0.55)} L${w} ${hgt} L0 ${hgt} Z" fill="#000" fill-opacity=".22"/>`;
}

function svg({ kind, id, title }) {
  const h = hash32(7, Number(id) || 0, kind.length);
  const hue = h % 360;
  const live = kind === 'live';
  const wide = kind === 'backdrop' || kind === 'episode';
  const w = live ? 200 : wide ? 480 : 300;
  const hgt = live ? 200 : wide ? 270 : 450;
  const initials = String(title).replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => Array.from(x)[0]).join('');
  const shown = live ? initials || '?' : title;
  const size = live ? 64 : shown.length > 60 ? 20 : shown.length > 26 ? 26 : 32;
  const lines = live ? [shown] : wrap(shown, Math.floor((w - 40) / (size * 0.52)), 6);
  const lineH = Math.round(size * 1.3);
  const top = Math.round(hgt / 2 - (lines.length * lineH) / 2 + size * 0.8);
  const text = lines
    .map((l, k) => `<text x="${w / 2}" y="${top + k * lineH}"${hasArabic(l) ? ' direction="rtl" unicode-bidi="plaintext"' : ''}>${esc(l)}</text>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},62%,40%)"/><stop offset="1" stop-color="hsl(${(hue + 55) % 360},66%,17%)"/></linearGradient></defs>`
    + `<rect width="${w}" height="${hgt}" fill="url(#g)"/>${shapes(h, w, hgt)}`
    + `<g font-family="Segoe UI,Tahoma,Arial,sans-serif" font-weight="700" font-size="${size}" fill="#fff" text-anchor="middle">${text}</g>`
    + `<text x="${live ? 12 : 14}" y="${hgt - 14}" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="13" letter-spacing="1.5" fill="#fff" fill-opacity=".72">${TAGS[kind] || 'MOCK'} · ${id}</text>`
    + '</svg>';
}

/** A multi-megabyte image: an ordinary poster followed by a long comment, to exercise bandwidth and decode paths. */
function* hugeChunks(markup, bytes = 3 * 1024 * 1024) {
  const cut = markup.lastIndexOf('</svg>');
  yield markup.slice(0, cut);
  const filler = '<!--' + 'x'.repeat(64 * 1024 - 7) + '-->';
  for (let sent = 0; sent < bytes; sent += filler.length) yield filler;
  yield markup.slice(cut);
}

module.exports = { svg, hugeChunks };
