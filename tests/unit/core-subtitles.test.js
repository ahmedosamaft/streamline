'use strict';
/* js/core/subtitles.js: parsers (SRT, WebVTT, ASS/SSA, MicroDVD), cue lookup and delay, encodings, language codes, title clean-up,
 * result mapping/ranking, and robustness against damaged, hostile and huge input. The "legacy" functions below are verbatim copies
 * of the inline implementations js/app.js had before the extraction: the new module must give the same answers on everything
 * those handled (differential tests), and only differ where the old code crashed or hung. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('../../js/core/subtitles.js');
const { createRng } = require('../helpers/rng');

const enc = (s) => new TextEncoder().encode(s);
const srt = (...cues) => cues.map(([a, b, text], i) => `${i + 1}\n${a} --> ${b}\n${text}\n`).join('\n');
const plain = (cues) => cues.map(({ start, end, text }) => ({ start, end, text }));

// ---- legacy reference (js/app.js before the extraction) ------------------------------------------------------------------
const legacy = (() => {
  const LANG_ALIASES = { fra: 'fre', deu: 'ger', ces: 'cze', slk: 'slo', ron: 'ron', rum: 'ron', ell: 'ell', gre: 'ell', fas: 'per', zho: 'chi', cmn: 'chi', sqi: 'alb', hrv: 'hrv', srp: 'srp', nld: 'nld', dut: 'nld', isl: 'ice', eus: 'baq', kat: 'kat', geo: 'kat', hye: 'hye', arm: 'hye', msa: 'may', pb: 'pob', pt: 'por', en: 'eng', ar: 'ara', fr: 'fre', es: 'spa', tr: 'tur', de: 'ger', it: 'ita', ru: 'rus' };
  function normLangCode(c) { const k = String(c || '').toLowerCase().trim(); return LANG_ALIASES[k] || k || 'und'; }
  function cleanTitleForSubs(item) {
    if (!item) return '';
    let s = String(item.seriesName || item.name || '').trim();
    s = s.replace(/\.[a-z0-9]{2,4}$/i, '');
    s = s.replace(/^(?:\[[^\]]+\]|\([^)]+\)|[A-Z]{2,5}\s*[-|:•|]+\s*|\b(?:VIP|4K|UHD|FHD|HD|SD|HEVC|RAW|MULTI|AR|EN|FR|TR|DE|ES|IT|NL|PT|RU|NF|OSN|SHAHID|DISNEY|APPLE|HBO|AMZ)\b\s*[-|:•]+\s*)+/gi, '');
    s = s.replace(/\bS\d{1,2}[\s._\-]*E\d{1,3}\b.*$/i, '');
    s = s.replace(/[\s._\-|(\[]*(?:19\d{2}|20\d{2})\b.*$/, '');
    s = s.replace(/\b(?:2160p|1080p|720p|480p|4k|uhd|fhd|hd|hevc|x264|x265|h264|h265|bluray|web-?dl|webrip|hdrip|dvdrip|cam|ts|sub|dub|dubbed|multi|مترجم|مدبلج)\b.*$/gi, '');
    s = s.replace(/[._]+/g, ' ').replace(/\s*[-|:•]+\s*$/, '').replace(/\s+/g, ' ').trim();
    return s || String(item.seriesName || item.name || '').trim();
  }
  function parseSubTime(h, m, s, ms) {
    const hh = Number(h || 0), mm = Number(m || 0), ss = Number(s || 0);
    const frac = Number(String(ms || '0').padEnd(3, '0').slice(0, 3));
    return hh * 3600 + mm * 60 + ss + frac / 1000;
  }
  function cleanCueText(raw) {
    return String(raw || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .replace(/\{[^}]*\}/g, '')
      .replace(/<\/?(?:font|b|i|u|s|c|v|ruby|rt)[^>]*>/gi, '')
      .replace(/&nbsp;/gi, ' ').replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
      .split('\n').map(l => l.trim()).filter(Boolean).join('\n').trim();
  }
  function parseSubtitlesToCues(rawText) {
    const text = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (!text.trim()) return [];
    const cues = [];
    if (/\[Events\]/i.test(text) && /^Dialogue:/m.test(text)) {
      for (const line of text.split('\n')) {
        if (!line.startsWith('Dialogue:')) continue;
        const parts = line.slice(9).split(',');
        if (parts.length < 10) continue;
        const sm = parts[1].trim().match(/^(\d+):(\d{2}):(\d{2})[.](\d{1,3})$/);
        const em = parts[2].trim().match(/^(\d+):(\d{2}):(\d{2})[.](\d{1,3})$/);
        if (!sm || !em) continue;
        const start = parseSubTime(sm[1], sm[2], sm[3], sm[4].length === 2 ? sm[4] + '0' : sm[4]);
        const end = parseSubTime(em[1], em[2], em[3], em[4].length === 2 ? em[4] + '0' : em[4]);
        const body = cleanCueText(parts.slice(9).join(','));
        if (body && end > start) cues.push({ start, end, text: body });
      }
      return cues.sort((a, b) => a.start - b.start);
    }
    if (/^\{\d+\}\{\d+\}/m.test(text)) {
      const fps = 23.976;
      for (const line of text.split('\n')) {
        const m = line.trim().match(/^\{(\d+)\}\{(\d+)\}(.+)$/);
        if (!m) continue;
        const start = Number(m[1]) / fps, end = Number(m[2]) / fps;
        const body = cleanCueText(m[3].replace(/\|/g, '\n'));
        if (body && end > start) cues.push({ start, end, text: body });
      }
      if (cues.length) return cues.sort((a, b) => a.start - b.start);
    }
    const lines = text.split('\n');
    const rx = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
    let i = 0;
    while (i < lines.length) {
      const m = lines[i].match(rx);
      if (!m) { i++; continue; }
      const start = parseSubTime(m[1], m[2], m[3], m[4]);
      const end = parseSubTime(m[5], m[6], m[7], m[8]);
      i++;
      const bodyLines = [];
      while (i < lines.length) {
        const curLine = lines[i].trim();
        if (!curLine) { i++; break; }
        if (rx.test(curLine)) break;
        if (/^\d+$/.test(curLine) && i + 1 < lines.length && rx.test(lines[i + 1])) break;
        bodyLines.push(curLine);
        i++;
      }
      const body = cleanCueText(bodyLines.join('\n'));
      if (body && end > start) cues.push({ start, end, text: body });
    }
    return cues.sort((a, b) => a.start - b.start);
  }
  function decodeClientBuffer(arrayBuf, hint = '') {
    const u8 = new Uint8Array(arrayBuf);
    if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return new TextDecoder('utf-8').decode(u8.subarray(3));
    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch {
      const h = String(hint || '').toLowerCase();
      const e = (h.includes('1256') || h === 'ara' || h === 'per' || h === 'urd') ? 'windows-1256' : (h.includes('1254') || h === 'tur' ? 'windows-1254' : (h.includes('1251') || h === 'rus' ? 'windows-1251' : 'windows-1252'));
      try { return new TextDecoder(e).decode(u8); } catch { return new TextDecoder('utf-8').decode(u8); }
    }
  }
  return { LANG_ALIASES, normLangCode, cleanTitleForSubs, cleanCueText, parseSubtitlesToCues, decodeClientBuffer };
})();

// ---- languages ----------------------------------------------------------------------------------------------------------
test('the language table has unique codes, a tag and a label for each, and cannot be changed', () => {
  assert.ok(S.LANGUAGES.length >= 60);
  assert.equal(new Set(S.LANGUAGES.map((r) => r[0])).size, S.LANGUAGES.length, 'ISO codes are unique');
  for (const [iso, tag, label] of S.LANGUAGES) {
    assert.match(iso, /^[a-z]{3}$/);
    assert.ok(tag && label, iso);
  }
  assert.ok(Object.isFrozen(S.LANGUAGES) && Object.isFrozen(S.LANGUAGES[0]));
  assert.deepEqual(S.LANGUAGES[0], ['ara', 'ar', 'Arabic (العربية)']);
});

test('normLang maps every spelling to the picker code, defaults to und, and always answers with a string', () => {
  for (const [from, to] of Object.entries(legacy.LANG_ALIASES)) assert.equal(S.normLang(from), to, from);
  assert.deepEqual(['ENG', ' en ', 'ar', 'pt', 'pb', 'fra', 'zho'].map(S.normLang), ['eng', 'eng', 'ara', 'por', 'pob', 'fre', 'chi']);
  for (const nothing of ['', '   ', null, undefined, 0, false]) assert.equal(S.normLang(nothing), 'und');
  assert.equal(S.normLang('zh-CN'), 'zh-cn', 'tags the table does not alias are only lower-cased');
  // the old lookup table inherited from Object.prototype: these used to come back as functions
  for (const hostile of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) assert.equal(typeof S.normLang(hostile), 'string', hostile);
  assert.equal(typeof legacy.normLangCode('constructor'), 'function', 'the bug this guards against');
});

test('langName gives the short display name, upper-cases what it does not know, and survives hostile codes', () => {
  assert.equal(S.langName('ara'), 'Arabic');
  assert.equal(S.langName('fr'), 'French');
  assert.equal(S.langName('pt-BR'), 'Portuguese - Brazil');
  assert.equal(S.langName('xx'), 'XX');
  assert.equal(S.langName(''), 'UND');
  assert.equal(S.langName('constructor'), 'CONSTRUCTOR');
  assert.equal(S.langName(null), 'UND');
});

// ---- bytes -> text -----------------------------------------------------------------------------------------------------
test('decodeText reads UTF-8, drops BOMs, reads UTF-16LE and picks the legacy code page from the language hint', () => {
  assert.equal(S.decodeText(enc('héllo مرحبا')), 'héllo مرحبا');
  assert.equal(S.decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61, 0x62])), 'ab');
  assert.equal(S.decodeText(Buffer.from('\uFEFFمرحبا', 'utf16le')), 'مرحبا');
  assert.equal(S.decodeText(Uint8Array.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]), 'ara'), 'مرحبا', 'windows-1256');
  assert.equal(S.decodeText(Uint8Array.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]), 'fas'), 'ãÑÍÈÇ', 'no hint for Persian under "fas": windows-1252');
  assert.equal(S.decodeText(Uint8Array.from([0xf0]), 'tur'), 'ğ', 'windows-1254');
  assert.equal(S.decodeText(Uint8Array.from([0xf0]), ''), 'ð', 'windows-1252 by default');
  assert.equal(S.decodeText(Uint8Array.from([0xef, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), 'rus'), 'привет', 'windows-1251');
  assert.equal(S.decodeText(Uint8Array.from([0xe3]), 'cp1256'), 'م', 'a hint naming the code page works too');
});

test('decodeText accepts ArrayBuffers, views with an offset and Node buffers, and anything else is just empty', () => {
  const bytes = enc('xxabcxx');
  assert.equal(S.decodeText(bytes.buffer), 'xxabcxx');
  assert.equal(S.decodeText(bytes.subarray(2, 5)), 'abc');
  assert.equal(S.decodeText(Buffer.from('xxabcxx').subarray(2, 5)), 'abc');
  assert.equal(S.decodeText(new DataView(bytes.buffer, 2, 3)), 'abc');
  for (const junk of [null, undefined, 'text', 42, {}, [], () => 1]) assert.equal(S.decodeText(junk), '', String(junk));
  assert.equal(S.decodeText(new Uint8Array(0)), '');
});

// ---- cue text ----------------------------------------------------------------------------------------------------------
test('cleanCueText strips direction marks, ASS escapes and overrides, simple tags and entities, one trimmed line per row', () => {
  assert.equal(S.cleanCueText('<i>Hello</i> <b>there</b>'), 'Hello there');
  assert.equal(S.cleanCueText('{\\an8}Top\\Nline two'), 'Top\nline two');
  assert.equal(S.cleanCueText('a\\hb'), 'a b');
  assert.equal(S.cleanCueText('\u200Fمرحبا\u200E'), 'مرحبا');
  assert.equal(S.cleanCueText('Tom &amp; Jerry &lt;3 &quot;hi&quot; it&#39;s&nbsp;ok'), 'Tom & Jerry <3 "hi" it\'s ok');
  assert.equal(S.cleanCueText('<font color="#ff0000">Red</font> <v Bob>Hi</v> <c.yellow>Yo</c> <u>u</u> <s>s</s>'), 'Red Hi Yo u s');
  assert.equal(S.cleanCueText('  one  \n\n   two\t\n'), 'one\ntwo');
  assert.equal(S.cleanCueText('<a href="x">link</a> <em>y</em> <div>z</div>'), '<a href="x">link</a> <em>y</em> <div>z</div>', 'tags that start with another letter stay');
  assert.equal(S.cleanCueText('<span>loose</span> <br> <img src=x>'), 'loose', 'the pattern is loose: <span>, <br> and <img> start with s, b, i');
  assert.equal(S.cleanCueText('1 < 2 and 3 > 2'), '1 < 2 and 3 > 2');
  assert.equal(S.cleanCueText(null), '');
  assert.equal(S.cleanCueText({}), '[object Object]');
});

test('cleanCueText answers exactly like the old regex chain on thousands of random strings', () => {
  const rng = createRng(11);
  const bits = ['Hello', 'مرحبا', '<i>', '</i>', '<b>', '</b>', '<', '</', '<font', '>', '{\\an8}', '{', '}', '\\N', '\\h', '&amp;', '&lt;', '&nbsp;', '&#39;', '\n', ' ', '\u200E', 'x', '<br>', '<rt>', '<ruby>', '<video>', '<script>'];
  for (let i = 0; i < 6000; i++) {
    const s = Array.from({ length: rng.range(0, 14) }, () => rng.pick(bits)).join(rng.pick(['', ' ']));
    assert.equal(S.cleanCueText(s), legacy.cleanCueText(s), JSON.stringify(s));
  }
});

test('cleanCueText is linear: braces and tags that never close cannot stall it', () => {
  for (const evil of ['{'.repeat(2000), '<b'.repeat(1000), '<'.repeat(2000), '{<b'.repeat(700), '<i '.repeat(700)]) {
    const t0 = process.hrtime.bigint();
    S.cleanCueText(evil);
    assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 50, 'one cue is cleaned in well under 50 ms');
  }
  assert.equal(S.cleanCueText('x'.repeat(5000)).length, S.MAX_CUE_TEXT, 'a cue keeps at most MAX_CUE_TEXT characters');
});

test('parseTime pads the fraction on the right, like the old parser', () => {
  assert.equal(S.parseTime('1', '2', '3', '5'), 3723.5);
  assert.equal(S.parseTime(undefined, '0', '1', '250'), 1.25);
  assert.equal(S.parseTime(0, 0, 0, '12'), 0.12);
  assert.equal(S.parseTime(0, 0, 0, ''), 0);
});

// ---- parsing: SRT / WebVTT -----------------------------------------------------------------------------------------------
test('SRT: numbered cues with comma milliseconds, multi-line text and tags', () => {
  const cues = S.parse(srt(['00:00:01,000', '00:00:02,500', 'Hello\nworld'], ['00:00:03,000', '00:00:04,000', '<i>Second</i>']));
  assert.deepEqual(plain(cues), [{ start: 1, end: 2.5, text: 'Hello\nworld' }, { start: 3, end: 4, text: 'Second' }]);
});

test('SRT: CRLF, lone CR, a BOM, no cue numbers, no blank lines between cues, short hours and dot milliseconds', () => {
  const body = '00:00:01,000 --> 00:00:02,000\nOne\n00:00:03,000 --> 00:00:04,000\nTwo\n';
  const want = [{ start: 1, end: 2, text: 'One' }, { start: 3, end: 4, text: 'Two' }];
  assert.deepEqual(plain(S.parse(body)), want, 'cues glued together without blank lines');
  assert.deepEqual(plain(S.parse(body.replace(/\n/g, '\r\n'))), want, 'CRLF');
  assert.deepEqual(plain(S.parse(body.replace(/\n/g, '\r'))), want, 'CR');
  assert.deepEqual(plain(S.parse('\uFEFF' + body)), want, 'BOM');
  assert.deepEqual(plain(S.parse('0:00:01.000 --> 0:00:02.000\nOne\n\n0:00:03.000 --> 0:00:04.000\nTwo')), want, 'one-digit hours, dots');
  assert.deepEqual(plain(S.parse('00:01,000 --> 00:02,000\nOne')), [{ start: 1, end: 2, text: 'One' }], 'no hours at all');
  assert.deepEqual(plain(S.parse('01:00:00,000 --> 01:00:01,500\nLate')), [{ start: 3600, end: 3601.5, text: 'Late' }]);
  assert.deepEqual(plain(S.parse('00:00:01,50 --> 00:00:02,5\nTwo digits')), [{ start: 1.5, end: 2.5, text: 'Two digits' }], '"50" and "5" are read as .500');
});

test('SRT: a number line that belongs to the next cue is not dialogue, but a number inside dialogue is', () => {
  const cues = S.parse('1\n00:00:01,000 --> 00:00:02,000\nHe said\n2024\n2\n00:00:03,000 --> 00:00:04,000\nNext');
  assert.deepEqual(plain(cues), [{ start: 1, end: 2, text: 'He said\n2024' }, { start: 3, end: 4, text: 'Next' }]);
});

test('WebVTT: header, cue ids, settings, notes, styles and voice tags', () => {
  const vtt = [
    'WEBVTT - demo', '', 'NOTE this is a comment', 'spanning lines', '',
    'STYLE', '::cue { color: red }', '',
    'intro', '00:00:01.000 --> 00:00:02.000 align:start position:10%', '<v Bob>Hi <c.yellow>there</c></v>', '',
    '00:00:03.000 --> 00:00:04.000', 'Second', ''
  ].join('\n');
  assert.deepEqual(plain(S.parse(vtt)), [{ start: 1, end: 2, text: 'Hi there' }, { start: 3, end: 4, text: 'Second' }]);
});

test('Arabic and mixed-direction text survives, direction marks do not', () => {
  const cues = S.parse(srt(['00:00:01,000', '00:00:02,000', '\u200Fمرحبا بالعالم\u200E\nHello مرحبا']));
  assert.equal(cues[0].text, 'مرحبا بالعالم\nHello مرحبا');
});

test('cues that make no sense are dropped: empty text, zero or negative length, text without times', () => {
  const cues = S.parse([
    '00:00:01,000 --> 00:00:02,000', '', '',
    '00:00:03,000 --> 00:00:03,000', 'zero length', '',
    '00:00:05,000 --> 00:00:04,000', 'backwards', '',
    '00:00:06,000 --> 00:00:07,000', '{\\an8}', '',
    '00:00:08,000 --> 00:00:09,000', 'kept'
  ].join('\n'));
  assert.deepEqual(plain(cues), [{ start: 8, end: 9, text: 'kept' }]);
  assert.deepEqual(S.parse('just some text\nwith no times'), []);
});

test('overlapping and unsorted cues are kept and ordered by start', () => {
  const cues = S.parse(srt(['00:00:05,000', '00:00:09,000', 'late long'], ['00:00:01,000', '00:00:06,000', 'early long'], ['00:00:02,000', '00:00:03,000', 'inside']));
  assert.deepEqual(cues.map((c) => c.text), ['early long', 'inside', 'late long']);
  assert.deepEqual(cues.map((c) => c.start), [1, 2, 5]);
});

// ---- parsing: ASS/SSA, MicroDVD --------------------------------------------------------------------------------------
test('ASS/SSA: Dialogue lines with commas in the text, centiseconds, overrides, \\N, comments and short lines', () => {
  const ass = [
    '[Script Info]', 'Title: demo', '', '[V4+ Styles]', 'Format: Name', 'Style: Default', '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\an8}Hello, world\\Nsecond line',
    'Comment: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,not shown',
    'Dialogue: 0,0:00:03.5,0:00:04.00,Default,,0,0,0,,{\\i1}tenths{\\i0}',
    'Dialogue: 0,0:00:05.00,0:00:05.00,Default,,0,0,0,,zero length',
    'Dialogue: 0,0:00:06.00',
    'Dialogue: 0,bad,0:00:07.00,Default,,0,0,0,,bad start'
  ].join('\r\n');
  assert.deepEqual(plain(S.parse(ass)), [{ start: 1, end: 2.5, text: 'Hello, world\nsecond line' }, { start: 3.5, end: 4, text: 'tenths' }]);
});

test('MicroDVD: {start}{end}text at 23.976 fps, | breaks the line; a file without usable lines falls through to the SRT reader', () => {
  const cues = S.parse('{24}{48}Hello|World\n{100}{90}backwards\n{240}{480}Last');
  assert.equal(cues.length, 2);
  assert.ok(Math.abs(cues[0].start - 24 / 23.976) < 1e-9 && Math.abs(cues[0].end - 48 / 23.976) < 1e-9);
  assert.equal(cues[0].text, 'Hello\nWorld');
  assert.deepEqual(plain(S.parse('{1}{2}\n00:00:01,000 --> 00:00:02,000\nsrt after all')), [{ start: 1, end: 2, text: 'srt after all' }]);
});

test('nothing readable gives an empty list, never an exception', () => {
  for (const input of ['', '   \n\n', null, undefined, 0, {}, [], 'WEBVTT\n', '[Events]\n', '\u0000\u0001\u0002', '--> -->', '00:00:01,000 -->']) assert.deepEqual(S.parse(input), [], JSON.stringify(input));
  assert.deepEqual(S.parse(Uint8Array.from([1, 2, 3])), [], 'not text');
});

// ---- parsing: differential against the old implementation ----------------------------------------------------------------
test('parse answers exactly like the old inline parser on thousands of generated files', () => {
  const rng = createRng(2024);
  const words = ['Hello', 'world', 'مرحبا', 'بالعالم', '<i>italic</i>', '<b>bold</b>', '{\\an8}top', '{\\i1}x{\\i0}', '&amp;', '&lt;', '&nbsp;', '\\N', '\\h', '<font color="#f00">red</font>', '\u200Fمرحبا\u200E', 'a,b', 'x-->y', '123', '', '  ', '<br>', '<', '>', '{', '}', "it's"];
  const nl = () => rng.pick(['\n', '\r\n', '\r']);
  const body = () => Array.from({ length: rng.range(1, 3) }, () => Array.from({ length: rng.range(1, 5) }, () => rng.pick(words)).join(rng.pick([' ', ''])).replace(/[\r\n]/g, ' ')).join('\n');
  const clock = (sec, sep) => { const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = Math.floor(sec) % 60, ms = Math.floor((sec % 1) * 1000); return `${rng.chance(0.2) ? h : String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`; };
  const gen = {
    srt() {
      let t = rng.range(0, 20);
      const out = [];
      for (let i = 1, n = rng.range(0, 12); i <= n; i++) {
        const start = t + rng.next() * 3;
        const end = start + (rng.chance(0.1) ? -0.5 : rng.next() * 4);
        t += rng.next() * 5 - (rng.chance(0.1) ? 3 : 0);
        const sep = rng.pick([',', '.']);
        out.push(`${rng.chance(0.7) ? i + nl() : ''}${clock(Math.max(0, start), sep)} --> ${clock(Math.max(0, end), sep)}${rng.chance(0.2) ? ' align:start' : ''}${nl()}${body().replace(/\n/g, nl())}${rng.chance(0.9) ? nl() + nl() : nl()}`);
      }
      return (rng.chance(0.2) ? '\uFEFF' : '') + (rng.chance(0.3) ? 'WEBVTT' + nl() + nl() : '') + out.join('');
    },
    ass() {
      const lines = ['[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
      for (let i = 0, n = rng.range(0, 10); i < n; i++) {
        const s = rng.next() * 100, e = s + rng.next() * 5 - (rng.chance(0.1) ? 6 : 0);
        const at = (x) => { const h = Math.floor(x / 3600), m = Math.floor(x / 60) % 60, sec = Math.floor(x) % 60, cs = Math.floor((x % 1) * 100); return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${rng.chance(0.2) ? String(cs).slice(0, 1) : String(cs).padStart(2, '0')}`; };
        lines.push(`Dialogue: 0,${at(Math.max(0, s))},${at(Math.max(0, e))},Default,,0,0,0,,${body().replace(/\n/g, '\\N')}`);
        if (rng.chance(0.1)) lines.push('Dialogue: 0,short');
      }
      return lines.join(nl());
    },
    micro() {
      return Array.from({ length: rng.range(0, 10) }, () => { const s = rng.range(0, 5000); return `{${s}}{${s + rng.range(-20, 200)}}${body().replace(/\n/g, '|')}`; }).join(nl());
    },
    junk() {
      return Array.from({ length: rng.range(0, 40) }, () => rng.pick([...words, '\n', '\r\n', ' --> ', '00:00:01,000 --> 00:00:02,000', '1', '[Events]', 'Dialogue:', '{1}{2}x', 'WEBVTT'])).join('');
    }
  };
  let withCues = 0;
  for (let i = 0; i < 4000; i++) {
    const input = gen[rng.pick(['srt', 'srt', 'srt', 'ass', 'micro', 'junk'])]();
    const want = legacy.parseSubtitlesToCues(input);
    assert.deepEqual(S.parse(input), want, JSON.stringify(input));
    if (want.length) withCues++;
  }
  assert.ok(withCues > 2500, `${withCues} of 4000 generated files had cues: the comparison saw real parses`);
});

test('cleanTitle, decodeText and normLang answer exactly like the old functions on random input', () => {
  const rng = createRng(77);
  const bits = ['[AR]', '(2010)', 'Inception', 'OSN | ', 'S01E02', 'S1 E10', '1080p', 'BluRay', 'x264', 'HD', 'VIP - ', 'مترجم', 'Game of Thrones', '2019', '.mkv', 'AR: ', 'The Dark Knight', '-', '|', '.', '_', 'WEB-DL', '4K', 'Shahid ', 'EN ', '  '];
  for (let i = 0; i < 6000; i++) {
    const join = rng.pick(['', ' ', '.', '_']);
    const item = rng.chance(0.15) ? { seriesName: Array.from({ length: rng.range(1, 6) }, () => rng.pick(bits)).join(join) } : { name: Array.from({ length: rng.range(0, 7) }, () => rng.pick(bits)).join(join) };
    assert.equal(S.cleanTitle(item), legacy.cleanTitleForSubs(item), JSON.stringify(item));
  }
  for (let i = 0; i < 1500; i++) {
    const bytes = Uint8Array.from({ length: rng.range(0, 40) }, () => (rng.chance(0.3) ? rng.pick([0xef, 0xbb, 0xbf, 0xff, 0xfe, 0xc7, 0xe1, 0xe4]) : rng.int(256)));
    const hint = rng.pick(['ara', 'per', 'urd', 'tur', 'rus', 'eng', '', 'windows-1256', 'cp1254', '1251']);
    assert.equal(S.decodeText(bytes.buffer, hint), legacy.decodeClientBuffer(bytes.buffer, hint), `${[...bytes]} ${hint}`);
  }
  for (let i = 0; i < 500; i++) {
    const code = rng.pick([...S.LANGUAGES.map((r) => r[0]), ...S.LANGUAGES.map((r) => r[1]), 'xx', ' ENG ', 'zh-cn', '', 'fra', 'deu']);
    assert.equal(S.normLang(code), legacy.normLangCode(code), code);
  }
});

// ---- parsing: damaged, hostile and huge input ----------------------------------------------------------------------------
test('fuzz: whatever goes in, a sorted list of well-formed cues comes out', () => {
  const rng = createRng(9);
  const pieces = ['00:00:01,000 --> 00:00:02,000', '0:0:1.5 --> 0:0:2', '-->', '\n', '\r\n', '\r', 'text', 'مرحبا', '{', '}', '<b>', '</', '[Events]', 'Dialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,x', '{1}{9}y', 'WEBVTT', '1', '\uFEFF', '\u0000', '😀', '9'.repeat(30), '99:99:99,999 --> 99:99:99,999'];
  for (let i = 0; i < 3000; i++) {
    const input = Array.from({ length: rng.range(0, 60) }, () => rng.pick(pieces)).join(rng.pick(['', '\n', ' ']));
    const cues = S.parse(input);
    assert.ok(Array.isArray(cues));
    for (let k = 0; k < cues.length; k++) {
      const c = cues[k];
      assert.ok(Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start, JSON.stringify(c));
      assert.ok(typeof c.text === 'string' && c.text.length > 0 && c.text.length <= S.MAX_CUE_TEXT);
      if (k) assert.ok(cues[k - 1].start <= c.start, 'sorted by start');
    }
  }
});

test('random bytes decoded as text never break the parser', () => {
  const rng = createRng(5);
  for (let i = 0; i < 300; i++) {
    const bytes = Uint8Array.from({ length: rng.range(0, 4000) }, () => rng.int(256));
    assert.ok(Array.isArray(S.parse(S.decodeText(bytes.buffer, rng.pick(['ara', 'eng', ''])))));
  }
});

test('one cue keeps at most MAX_CUE_TEXT characters however long its lines are', () => {
  const cues = S.parse(`00:00:01,000 --> 00:00:02,000\n${'a'.repeat(100000)}\n${'b'.repeat(100000)}`);
  assert.equal(cues.length, 1);
  assert.ok(cues[0].text.length <= S.MAX_CUE_TEXT);
});

test('a huge file is read in bounded time and memory: at most MAX_CUES cues, nothing past MAX_TEXT characters', () => {
  const cue = (i) => `${i}\n00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')},500\nLine number ${i}\n\n`;
  let big = '';
  for (let i = 0; i < 70000; i++) big += cue(i);
  assert.ok(big.length > S.MAX_TEXT * 0.7);
  const t0 = process.hrtime.bigint();
  const cues = S.parse(big);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(cues.length, S.MAX_CUES);
  assert.ok(ms < 4000, `${Math.round(ms)} ms for ${Math.round(big.length / 1e6)} MB`);
  const late = `${'\n'.repeat(S.MAX_TEXT + 10)}00:00:01,000 --> 00:00:02,000\nbeyond the limit`;
  assert.deepEqual(S.parse(late), [], 'text past the limit is ignored');
});

test('inputs that made the old regexes quadratic are now fast: unclosed braces and tags in thousands of cues', () => {
  for (const filler of ['{'.repeat(1900), '<b'.repeat(950), '{<i '.repeat(480)]) {
    let file = '';
    for (let i = 0; i < 1500; i++) file += `00:00:${String(i % 60).padStart(2, '0')},000 --> 00:00:${String(i % 60).padStart(2, '0')},900\nx${filler}\n\n`;
    const t0 = process.hrtime.bigint();
    const cues = S.parse(file);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(cues.length > 0 && ms < 2500, `${filler.slice(0, 6)}...: ${Math.round(ms)} ms`);
  }
});

test('millions of empty lines and a single enormous line are survivable', () => {
  const t0 = process.hrtime.bigint();
  assert.deepEqual(S.parse('\n'.repeat(3_000_000)), []);
  assert.deepEqual(S.parse(' '.repeat(3_000_000)), []);
  assert.deepEqual(S.parse(','.repeat(3_000_000)), []);
  assert.deepEqual(S.parse(`[Events]\nDialogue:${','.repeat(2_000_000)}`), []);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 4000);
});

// ---- which lines show now ----------------------------------------------------------------------------------------------
const cuesFor = (...rows) => rows.map(([start, end, text]) => ({ start, end, text }));

test('activeAt: the cue is shown from its start to its end, both ends included, and nothing outside', () => {
  const cues = cuesFor([1, 2, 'A'], [3, 4, 'B'], [6, 8, 'C']);
  const at = (t, delay) => S.activeAt(cues, t, delay);
  assert.deepEqual(at(0.99), []);
  assert.deepEqual(at(1), ['A']);
  assert.deepEqual(at(2), ['A']);
  assert.deepEqual(at(2.01), []);
  assert.deepEqual(at(3.5), ['B']);
  assert.deepEqual(at(5), []);
  assert.deepEqual(at(7), ['C']);
  assert.deepEqual(at(8), ['C']);
  assert.deepEqual(at(8.5), []);
  assert.deepEqual(at(1e9), []);
});

test('activeAt: a delay moves every cue later (positive) or earlier (negative)', () => {
  const cues = cuesFor([10, 12, 'A']);
  assert.deepEqual(S.activeAt(cues, 10, 0.5), [], 'late subtitles: not yet');
  assert.deepEqual(S.activeAt(cues, 10.5, 0.5), ['A']);
  assert.deepEqual(S.activeAt(cues, 12.5, 0.5), ['A']);
  assert.deepEqual(S.activeAt(cues, 12.6, 0.5), []);
  assert.deepEqual(S.activeAt(cues, 9.6, -0.5), ['A'], 'early subtitles');
  assert.deepEqual(S.activeAt(cues, 11.6, -0.5), []);
});

test('activeAt: overlapping cues all show, including a long one that started long ago', () => {
  const cues = cuesFor([0, 100, 'long'], [5, 6, 'a'], [5.5, 7, 'b'], [20, 21, 'c'], [50, 51, 'd']);
  assert.deepEqual(S.activeAt(cues, 5.7), ['long', 'a', 'b']);
  assert.deepEqual(S.activeAt(cues, 20.5), ['long', 'c']);
  assert.deepEqual(S.activeAt(cues, 60), ['long']);
  assert.deepEqual(S.activeAt(cues, 101), []);
});

test('activeAt: the old binary search lost a long cue once shorter ones had ended before it; this one does not', () => {
  const cues = cuesFor([0, 1000, 'whole film'], ...Array.from({ length: 200 }, (_, i) => [i * 2 + 1, i * 2 + 1.5, `s${i}`]));
  assert.deepEqual(S.activeAt(cues, 301.2), ['whole film', 's150']);
  assert.deepEqual(S.activeAt(cues, 302), ['whole film']);
});

test('activeAt: large lists are searched, not scanned, and give the same answer as a plain filter', () => {
  const rng = createRng(3);
  let t = 0;
  const cues = Array.from({ length: 20000 }, () => { t += rng.next() * 3; return { start: t, end: t + rng.next() * 6, text: String(Math.round(t * 100)) }; });
  for (let i = 0; i < 500; i++) {
    const at = rng.next() * t;
    assert.deepEqual(S.activeAt(cues, at, 0), cues.filter((c) => c.start <= at && c.end >= at).map((c) => c.text));
  }
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 2000; i++) S.activeAt(cues, rng.next() * t, 0);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 400, '2000 lookups in a 20000-cue list');
});

test('activeAt: damaged entries are skipped, the rest still shows, and bad arguments give an empty list', () => {
  const cues = [null, 5, 'x', { start: 1, end: 2 }, { start: NaN, end: 3, text: 'nan' }, { start: 1, end: 3, text: 'ok' }, undefined, { start: 2, end: 4, text: 42 }, { start: 1.5, end: 2.5, text: 'also ok' }];
  assert.deepEqual(S.activeAt(cues, 2), ['ok', 'also ok']);
  for (const bad of [null, undefined, 'text', 42, {}, [], { length: 3 }]) assert.deepEqual(S.activeAt(bad, 1), []);
  assert.deepEqual(S.activeAt(cuesFor([0, 1, 'A']), NaN), ['A'], 'an unknown time is read as 0');
  assert.deepEqual(S.activeAt(cuesFor([0, 1, 'A']), 0.5, NaN), ['A'], 'an unknown delay is read as 0');
});

test('activeAt: cues replaced or extended in place are picked up (the lookup table follows the list)', () => {
  const cues = cuesFor([1, 2, 'A']);
  assert.deepEqual(S.activeAt(cues, 10), []);
  cues.push({ start: 9, end: 11, text: 'late arrival' });
  assert.deepEqual(S.activeAt(cues, 10), ['late arrival']);
  const other = cuesFor([9.5, 10.5, 'other list']);
  assert.deepEqual(S.activeAt(other, 10), ['other list']);
});

// ---- delay -----------------------------------------------------------------------------------------------------------
test('shiftWindow: the cue on the playback clock, never before 0 and never shorter than 0.2 s', () => {
  assert.deepEqual(S.shiftWindow({ start: 10, end: 12, text: 'x' }, 0.5), { start: 10.5, end: 12.5 });
  assert.deepEqual(S.shiftWindow({ start: 10, end: 12, text: 'x' }, -1), { start: 9, end: 11 });
  assert.deepEqual(S.shiftWindow({ start: 1, end: 3, text: 'x' }, -5), { start: 0, end: 0.2 });
  assert.deepEqual(S.shiftWindow({ start: 5, end: 5.05, text: 'x' }, 0), { start: 5, end: 5.2 });
  assert.deepEqual(S.shiftWindow({ start: 1, end: 2, text: 'x' }), { start: 1, end: 2 });
  for (const bad of [null, undefined, 3, 'x', {}, { start: 1, end: 2 }, { start: NaN, end: 2, text: 'x' }]) assert.equal(S.shiftWindow(bad, 1), null);
  assert.deepEqual(S.shiftWindow({ start: 1, end: 2, text: 'x' }, NaN), { start: 1, end: 2 });
});

test('nextDelay steps in tenths without float drift, null resets, junk changes nothing', () => {
  let d = 0;
  for (let i = 0; i < 100; i++) d = S.nextDelay(d, 0.1);
  assert.equal(d, 10, 'a hundred steps of 0.1 are exactly 10');
  d = 0;
  for (let i = 0; i < 7; i++) d = S.nextDelay(d, 0.5);
  assert.equal(d, 3.5);
  assert.equal(S.nextDelay(3.5, -0.5), 3);
  assert.equal(S.nextDelay(0.3, -0.5), -0.2);
  assert.equal(S.nextDelay(3.5, null), 0);
  assert.equal(S.nextDelay(NaN, 0.5), 0.5);
  assert.equal(S.nextDelay(2, NaN), 2);
  assert.equal(S.nextDelay(2, undefined), 2);
});

test('formatDelay: sign for later, none for zero, one decimal', () => {
  assert.deepEqual([0.5, -1, 0, 12.34, -0.04].map(S.formatDelay), ['+0.5s', '-1.0s', '0.0s', '+12.3s', '-0.0s']);
  assert.equal(S.formatDelay(NaN), '0.0s');
  assert.equal(S.formatDelay(undefined), '0.0s');
});

// ---- online search ---------------------------------------------------------------------------------------------------
test('cleanTitle turns a release or channel name into a search query', () => {
  const clean = (name, extra) => S.cleanTitle({ name, ...extra });
  assert.equal(clean('Inception.2010.1080p.BluRay.x264'), 'Inception');
  assert.equal(clean('[AR] The Dark Knight (2008)'), 'The Dark Knight');
  assert.equal(clean('OSN | Game of Thrones S01E02'), 'Game of Thrones');
  assert.equal(clean('Movie Name.mkv'), 'Movie Name');
  assert.equal(clean('Some_Show_Name S03 E10 720p'), 'Some Show Name');
  assert.equal(clean('فيلم الأكشن 2019 مترجم'), 'فيلم الأكشن');
  assert.equal(clean('Episode 5', { seriesName: 'My Series S02E05' }), 'My Series', 'the series name wins for episodes');
  assert.equal(clean('2012'), '2012', 'a title that is only a year is kept');
  assert.equal(clean('   '), '');
  assert.equal(S.cleanTitle(null), '');
  assert.equal(S.cleanTitle('text'), '');
  assert.equal(S.cleanTitle({}), '');
});

test('cleanTitle is bounded for absurd names', () => {
  for (const name of ['A-'.repeat(50000), ' '.repeat(100000), '['.repeat(50000), 'S1E1'.repeat(30000), 'x.'.repeat(100000) + '2020']) {
    const t0 = process.hrtime.bigint();
    S.cleanTitle({ name });
    assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 100, name.slice(0, 8));
  }
});

test('isClipName spots trailers, teasers, samples and the like only as whole words', () => {
  for (const yes of ['Movie.Trailer.2020', 'teaser', 'Special Look', 'special-look', 'special_look', 'Featurette', 'PROMO', 'a clip of it', 'sample.srt']) assert.equal(S.isClipName(yes), true, yes);
  for (const no of ['Trailers of the Sea', 'Clipboard', 'Example', 'Movie 2020', '', null, undefined]) assert.equal(S.isClipName(no), false, String(no));
});

test('fromServer maps the provider\'s subtitle list (strings or objects) and skips what has no usable url', () => {
  const items = S.fromServer([
    'http://p.example/subs/movie.en.srt',
    { url: 'http://p.example/a.srt', lang: 'ar', label: 'Arabic (full)', title: 'Full' },
    { file: 'http://p.example/b.srt', language: 'fra' },
    { src: 'http://p.example/c.srt' },
    { lang: 'en' }, null, 7, '', { url: 123 }
  ]);
  assert.deepEqual(items.map((i) => [i.id, i.lang, i.langLabel, i.fileName, i.source, i.encoding]), [
    ['srv:0:http://p.example/subs/movie.en.srt', 'und', 'UND', 'movie.en.srt', 'IPTV Server', 'und'],
    ['srv:1:http://p.example/a.srt', 'ara', 'Arabic (full)', 'Full', 'IPTV Server', 'ara'],
    ['srv:2:http://p.example/b.srt', 'fre', 'French', 'b.srt', 'IPTV Server', 'fre'],
    ['srv:3:http://p.example/c.srt', 'und', 'UND', 'c.srt', 'IPTV Server', 'und']
  ]);
  assert.equal(items[1].url, 'http://p.example/a.srt');
  assert.deepEqual(S.fromServer({ a: 'http://x/y.srt' }).map((i) => i.url), ['http://x/y.srt'], 'an object of urls works like a list');
  for (const bad of [null, undefined, 'x', 5, {}]) assert.deepEqual(S.fromServer(bad), []);
});

test('fromOpenSubtitles maps the v3 answer, tags trailers, and skips entries without a url', () => {
  const items = S.fromOpenSubtitles({ subtitles: [
    { id: 11, url: 'http://os/1.srt', lang: 'ara', subtitleFileName: 'Movie.2020.BluRay.srt', movieReleaseName: 'Movie.2020' },
    { url: 'http://os/2.srt', lang: 'en', movieReleaseName: 'Movie Official Trailer', SubEncoding: 'CP1252' },
    { id: 3, lang: 'fr' }, null, 'x', { url: 5 }
  ] }, 'tt123');
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { id: 'osv3:11', url: 'http://os/1.srt', lang: 'ara', langLabel: 'Arabic', fileName: 'Movie.2020.BluRay.srt', isClip: false, encoding: 'ara', source: 'OpenSubtitles' });
  assert.deepEqual(items[1], { id: 'osv3:http://os/2.srt', url: 'http://os/2.srt', lang: 'eng', langLabel: 'English', fileName: '[Trailer/Clip] Movie Official Trailer', isClip: true, encoding: 'CP1252', source: 'OpenSubtitles' });
  assert.equal(S.fromOpenSubtitles({ subtitles: [{ url: 'http://os/x.srt' }] }, 'tt9')[0].fileName, 'tt9.und.srt', 'no name: built from the IMDb id and language');
  for (const bad of [null, undefined, 'x', {}, { subtitles: null }, { subtitles: 'x' }]) assert.deepEqual(S.fromOpenSubtitles(bad, 'tt1'), []);
});

test('fromOpenSubtitlesRest maps the REST answer: utf-8 download url, sizes, tiny files are trailers for a movie only', () => {
  const rows = [
    { IDSubtitleFile: '77', SubLanguageID: 'ara', LanguageName: 'Arabic', SubFileName: 'a.srt', MovieReleaseName: 'Movie.2020', SubSize: '81920', SubDownloadLink: 'http://rest/dl/77.gz', SubEncoding: 'CP1256' },
    { IDSubtitleFile: '78', SubLanguageID: 'ara', SubFileName: 'tiny.srt', SubSize: '4000' },
    { SubDownloadLink: 'http://rest/dl/79.gz', SubFileName: 'no id.srt' },
    { IDSubtitle: 5 }, null, 'x'
  ];
  const movie = S.fromOpenSubtitlesRest(rows, { imdbId: 'tt1', langFilter: 'ara', type: 'movie' });
  assert.equal(movie.length, 3);
  assert.deepEqual(movie[0], { id: 'osv3:77', url: 'https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/77', fallbackUrl: 'http://rest/dl/77.gz', lang: 'ara', langLabel: 'Arabic', fileName: 'a.srt (80 KB)', subBytes: 81920, isClip: false, encoding: 'CP1256', source: 'OpenSubtitles+' });
  assert.equal(movie[1].isClip, true);
  assert.equal(movie[1].fileName, '[Trailer/Clip] tiny.srt (4 KB)');
  assert.equal(movie[2].url, 'http://rest/dl/79.gz', 'without a file id the download link is used');
  assert.equal(movie[2].id, 'osv3:undefined', 'ids of rows without any id are not unique: the collector keys on the url');
  const episode = S.fromOpenSubtitlesRest(rows, { type: 'series', langFilter: 'ara' });
  assert.equal(episode[1].isClip, false, 'a small file is only suspicious for a movie');
  assert.deepEqual(S.fromOpenSubtitlesRest(null), []);
  assert.equal(S.fromOpenSubtitlesRest([{ SubDownloadLink: 'http://x', SubLanguageID: '' }], { langFilter: 'tur' })[0].lang, 'tur', 'the requested language fills in a missing one');
});

test('fromHlsTracks describes the tracks announced inside a stream', () => {
  const items = S.fromHlsTracks([{ lang: 'ar', name: 'Arabic CC' }, { lang: 'en' }, {}, null]);
  assert.deepEqual(items.map((i) => [i.id, i.hlsIdx, i.lang, i.langLabel, i.fileName, i.source]), [
    ['hls:0', 0, 'ara', 'Arabic CC', 'Embedded Stream Track #1 (Arabic CC)', 'Stream'],
    ['hls:1', 1, 'eng', 'English', 'Embedded Stream Track #2', 'Stream'],
    ['hls:2', 2, 'und', 'EMBEDDED', 'Embedded Stream Track #3', 'Stream'],
    ['hls:3', 3, 'und', 'EMBEDDED', 'Embedded Stream Track #4', 'Stream']
  ]);
  assert.deepEqual(S.fromHlsTracks(null), []);
});

test('the collector keeps one entry per file; a later duplicate that knows the size completes the first', () => {
  const c = S.createCollector();
  assert.equal(c.add({ id: 'a', url: 'http://x/1', fileName: 'one' }), true);
  assert.equal(c.add({ id: 'b', url: 'http://x/1', fileName: 'one (80 KB)', subBytes: 81920, isClip: true }), false);
  assert.equal(c.add({ id: 'c', fileName: 'by id' }), true);
  assert.equal(c.add({ id: 'c', fileName: 'by id again' }), false);
  assert.equal(c.add(null), false);
  assert.equal(c.add('x'), false);
  assert.deepEqual(c.items.map((i) => i.fileName), ['one (80 KB)', 'by id']);
  assert.equal(c.items[0].subBytes, 81920);
  assert.equal(c.items[0].isClip, true);
  assert.equal(c.add({ id: 'd', url: 'http://x/1', subBytes: 5, fileName: 'later' }), false);
  assert.equal(c.items[0].subBytes, 81920, 'the size is only taken once');
});

const result = (id, lang, source, extra = {}) => ({ id, lang, source, langLabel: S.langName(lang), fileName: `${id}.srt`, ...extra });

test('rank: provider files, then the preferred language, then Arabic and English, trailers last, then the closest release name', () => {
  const list = [
    result('fr1', 'fre', 'OpenSubtitles'),
    result('en1', 'eng', 'OpenSubtitles'),
    result('tr1', 'tur', 'OpenSubtitles+'),
    result('tr-trailer', 'tur', 'OpenSubtitles+', { isClip: true }),
    result('srv', 'fre', 'IPTV Server'),
    result('ar1', 'ara', 'OpenSubtitles')
  ];
  assert.deepEqual(S.rank(list, { pref: 'tur' }).map((r) => r.id), ['srv', 'tr1', 'tr-trailer', 'ar1', 'en1', 'fr1']);
  assert.deepEqual(S.rank(list, { pref: 'fre' }).map((r) => r.id), ['srv', 'fr1', 'ar1', 'en1', 'tr1', 'tr-trailer'], 'the clip sinks within its tier');
  assert.deepEqual(S.rank(list).map((r) => r.id).slice(0, 2), ['srv', 'ar1'], 'default preference is Arabic');
});

test('rank: within a tier the release name that shares the most words with the playing title comes first, then the language label', () => {
  const list = [
    result('c', 'eng', 'OpenSubtitles', { fileName: 'Other.Movie.2019.srt' }),
    result('a', 'eng', 'OpenSubtitles', { fileName: 'The.Dark.Knight.2008.BluRay.srt' }),
    result('b', 'eng', 'OpenSubtitles', { fileName: 'The.Dark.Knight.srt' })
  ];
  assert.deepEqual(S.rank(list, { pref: 'eng', reference: 'The Dark Knight (2008)' }).map((r) => r.id), ['a', 'b', 'c']);
  const tie = [result('x', 'eng', 'S', { langLabel: 'Zulu' }), result('y', 'eng', 'S', { langLabel: 'Afrikaans' })];
  assert.deepEqual(S.rank(tie, { pref: 'eng' }).map((r) => r.id), ['y', 'x']);
});

test('rank does not touch its input, copes with missing fields and junk, and is stable for equal entries', () => {
  const list = [{ id: 1 }, null, { id: 2, lang: 'ara', fileName: null, langLabel: undefined }, 'x', { id: 3, source: 'IPTV Server' }];
  const before = JSON.stringify(list);
  const ranked = S.rank(list, { pref: 'ara' });
  assert.equal(JSON.stringify(list), before, 'input untouched');
  assert.deepEqual(ranked.map((r) => r.id), [3, 2, 1]);
  assert.deepEqual(S.rank(null), []);
  assert.deepEqual(S.rank('x'), []);
  const same = Array.from({ length: 50 }, (_, i) => result(`k${i}`, 'eng', 'OpenSubtitles', { langLabel: 'English', fileName: 'same.srt' }));
  assert.deepEqual(S.rank(same, { pref: 'eng' }).map((r) => r.id), same.map((r) => r.id));
});

test('filterByLanguage: everything for "all", else the language plus the stream\'s own tracks and the provider\'s files', () => {
  const list = [result('a', 'ara', 'OpenSubtitles'), result('e', 'eng', 'OpenSubtitles'), result('h', 'fre', 'Stream'), result('s', 'ger', 'IPTV Server'), null];
  assert.deepEqual(S.filterByLanguage(list, 'all').map((r) => r.id), ['a', 'e', 'h', 's']);
  assert.deepEqual(S.filterByLanguage(list, 'ara').map((r) => r.id), ['a', 'h', 's']);
  assert.deepEqual(S.filterByLanguage(list, 'xx').map((r) => r.id), ['h', 's']);
  assert.deepEqual(S.filterByLanguage(null, 'all'), []);
});

// ---- machine translation helpers ---------------------------------------------------------------------------------------
test('translation batches, packing and unpacking round-trip multi-line cues, and a short answer keeps the missing ones', () => {
  const cues = Array.from({ length: 80 }, (_, i) => ({ start: i, end: i + 1, text: i % 3 ? `line ${i}` : `two\nlines ${i}` }));
  const batches = S.translationBatches(cues);
  assert.deepEqual(batches.map((b) => b.length), [35, 35, 10]);
  assert.deepEqual(S.translationBatches(cues, 80).map((b) => b.length), [80]);
  assert.deepEqual(S.translationBatches(cues, 0).length, 3, 'a bad size falls back to 35');
  assert.deepEqual(S.translationBatches([], 5), []);
  assert.deepEqual(S.translationBatches(null), []);
  const batch = batches[2];
  const packed = S.packBatch(batch);
  assert.equal(packed.split('\n').length, batch.length, 'one line per cue');
  assert.match(packed.split('\n')[2], /^two ⏎ lines 72$/);
  assert.deepEqual(S.unpackBatch(batch, packed), batch.map((c) => c.text), 'unchanged text comes back unchanged');
  const answer = batch.map((c) => c.text.replace(/\n/g, ' ⏎ ').toUpperCase()).join('\n');
  assert.deepEqual(S.unpackBatch(batch, answer), batch.map((c) => c.text.toUpperCase()));
  assert.deepEqual(S.unpackBatch(batch.slice(0, 3), 'ONE\n\nTHREE').map(String), ['ONE', batch[1].text, 'THREE'], 'an empty or missing line keeps the original');
  assert.deepEqual(S.unpackBatch(batch.slice(0, 2), null), batch.slice(0, 2).map((c) => c.text));
  assert.deepEqual(S.unpackBatch([null], 'x'), ['x']);
});

test('translatedText joins the pieces of the service answer', () => {
  assert.equal(S.translatedText([[['Bonjour', 'Hello'], [' le monde', ' the world']], null, 'en']), 'Bonjour le monde');
  assert.equal(S.translatedText([[['a'], null, [null], ['b']]]), 'ab');
  for (const bad of [null, undefined, 'x', 5, {}, [], [null], [[]], { 0: [['z']] }]) assert.equal(typeof S.translatedText(bad), 'string');
  assert.equal(S.translatedText({ 0: [['z']] }), 'z');
});

// ---- loading ------------------------------------------------------------------------------------------------------------
test('as a classic script after text.js it adds Subtitles to StreamlineCore and works there', () => {
  const g = { TextDecoder, Uint8Array, ArrayBuffer, WeakMap, Float64Array, Map };
  g.self = g;
  g.window = g;
  const ctx = vm.createContext(g);
  for (const name of ['text', 'subtitles']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'core', `${name}.js`), 'utf8'), ctx, { filename: `${name}.js` });
  const Sub = g.StreamlineCore.Subtitles;
  assert.equal(typeof Sub.parse, 'function');
  assert.deepEqual(JSON.parse(JSON.stringify(Sub.parse('00:00:01,000 --> 00:00:02,000\nhi'))), [{ start: 1, end: 2, text: 'hi' }]);
  assert.equal(Sub.normLang('fr'), 'fre');
});
