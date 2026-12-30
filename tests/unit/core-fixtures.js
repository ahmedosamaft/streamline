'use strict';
// Deterministic catalog/M3U generators shared by the core-* tests and benchmarks (no randomness without a seed).

function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EN_ADJ = ['Dark', 'Silent', 'Lost', 'Golden', 'Final', 'Hidden', 'Broken', 'Eternal', 'Crimson', 'Wild', 'Last', 'Secret', 'Frozen', 'Burning', 'Savage', 'Quiet', 'Blind', 'Iron', 'Fallen', 'Rising'];
const EN_NOUN = ['Knight', 'Kingdom', 'Island', 'Empire', 'River', 'Storm', 'Shadow', 'Garden', 'Code', 'Mission', 'Legend', 'Night', 'Dawn', 'Throne', 'Harbor', 'Voyage', 'Witness', 'Promise', 'Frontier', 'Horizon', 'Runner', 'Hunter'];
const EN_TAIL = ['Returns', 'Rising', 'Reloaded', 'Origins', 'Part II', 'Chronicles', 'Awakening', 'Redemption', 'Legacy', 'Uprising'];
const EN_ARTICLE = ['The', 'A', 'The', ''];
const EN_NAMES = ['Wick', 'Bourne', 'Reacher', 'Potter', 'Stark', 'Holmes', 'Bond', 'Ryan', 'Croft', 'Solo'];
const AR_NOUN = ['الأسد', 'الفيل', 'الحارة', 'السلطان', 'الملك', 'الدم', 'البحر', 'القلعة', 'الصعيدي', 'العائلة', 'الغريب', 'الطريق', 'الأمير', 'الكبير', 'النجمة', 'العودة', 'الحكاية', 'المحاكمة', 'الإسكندراني', 'الأستاذ', 'أحمد', 'مريم', 'إبراهيم', 'آدم', 'ليلى'];
const AR_ADJ = ['الأزرق', 'الذهبي', 'المجهول', 'الأخير', 'الغامض', 'الكبير', 'الشرقي', 'الحزين', 'السريع', 'الأحمر', 'القديم', 'الجديد', 'المنسي'];
const AR_PREP = ['رحلة إلى', 'ليلة في', 'حكاية', 'أسرار', 'عودة', 'ابن', 'بنت', 'زمن', 'قلب', 'سر'];
const GROUP_PREFIX = ['AR', 'EN', 'EG', 'TR', 'FR', 'UK', 'US', 'IN', 'DE', 'ES', 'IT', 'KSA', 'UAE'];
const LIVE_BRAND = ['BEIN SPORTS', 'MBC', 'ON E', 'DUBAI TV', 'ABU DHABI', 'AL JAZEERA', 'ROTANA', 'CBC', 'ART', 'NILE', 'SKY NEWS', 'BBC ONE', 'CNN', 'TF1', 'ATV', 'SHOW TV', 'STAR TV', 'ESPN', 'DAZN', 'EUROSPORT'];
const GENRES = ['Action', 'Drama', 'Comedy', 'Crime', 'Thriller', 'Family', 'Romance', 'Documentary', 'Animation', 'Sci-Fi'];

function pick(r, list) { return list[Math.floor(r() * list.length)]; }

function titleEn(r) {
  const art = pick(r, EN_ARTICLE);
  const base = r() < 0.18
    ? `${pick(r, EN_NAMES)} ${Math.ceil(r() * 5)}`
    : `${art ? art + ' ' : ''}${pick(r, EN_ADJ)} ${pick(r, EN_NOUN)}`;
  return r() < 0.35 ? `${base}: ${pick(r, EN_TAIL)}` : base;
}

function titleAr(r) {
  const k = r();
  if (k < 0.4) return `${pick(r, AR_PREP)} ${pick(r, AR_NOUN)}`;
  if (k < 0.8) return `${pick(r, AR_NOUN)} ${pick(r, AR_ADJ)}`;
  return `${pick(r, AR_NOUN)} ${pick(r, AR_NOUN)} ${r() < 0.5 ? Math.ceil(r() * 4) : pick(r, AR_ADJ)}`;
}

function withYear(r, title) {
  const y = 1985 + Math.floor(r() * 41);
  const k = r();
  if (k < 0.3) return `${title} (${y})`;
  if (k < 0.5) return `${title} ${y}`;
  return title;
}

function makeGroups(r, n, arabicShare, extra) {
  const out = [...extra];
  while (out.length < n) {
    const arabic = r() < arabicShare;
    out.push(arabic ? `${pick(r, GROUP_PREFIX)} | ${pick(r, AR_NOUN)} ${pick(r, AR_ADJ)}` : `${pick(r, GROUP_PREFIX)} | ${pick(r, EN_ADJ)} ${pick(r, GENRES)}`);
  }
  return out;
}

// Raw catalog exactly as loadViaXtream() produces it before setCatalog()/hydrateCatalog().
function makeXtreamRaw({ vod = 32000, series = 15000, live = 11000, seed = 1 } = {}) {
  const r = rng(seed);
  const vodGroups = makeGroups(r, 45, 0.5, ['2026 Arabic | عربي', 'Top 100 IMDB | افضل 100 فيلم']);
  const seriesGroups = makeGroups(r, 70, 0.5, ['EG | مسلسلات مصرية', 'مسلسلات عربية تعرض رمضان', 'Foreign | مسلسلات أجنبية', 'TR | مسلسلات تركية']);
  const liveGroups = makeGroups(r, 140, 0.2, []);
  const out = { live: [], vod: [], series: [] };
  for (let i = 0; i < vod; i++) {
    const ext = r() < 0.7 ? 'mp4' : 'mkv';
    const name = withYear(r, r() < 0.45 ? titleAr(r) : titleEn(r));
    const sId = 100000 + i;
    out.vod.push({
      id: `vod:${sId}`, sId, name, logo: `http://img.example.test/poster/${sId}.jpg`,
      group: pick(r, vodGroups), ext, file: `${name}.${ext} ${sId}.${ext}`,
      rating: r() < 0.7 ? String((4 + r() * 5).toFixed(1)) : '', year: r() < 0.8 ? String(1985 + Math.floor(r() * 41)) : ''
    });
  }
  for (let i = 0; i < series; i++) {
    const name = r() < 0.5 ? titleAr(r) : titleEn(r);
    const seriesId = 5000 + i;
    out.series.push({
      id: `series:${seriesId}`, seriesId, name, logo: `http://img.example.test/series/${seriesId}.jpg`,
      group: pick(r, seriesGroups), genre: pick(r, GENRES), rating: r() < 0.6 ? String((5 + r() * 4).toFixed(1)) : '',
      year: r() < 0.7 ? String(1995 + Math.floor(r() * 31)) : '', file: name
    });
  }
  for (let i = 0; i < live; i++) {
    const sId = 900000 + i;
    out.live.push({
      id: `live:${sId}`, sId, name: `${pick(r, GROUP_PREFIX)}| ${pick(r, LIVE_BRAND)} ${Math.ceil(r() * 12)}${r() < 0.5 ? ' HD' : ''}`,
      logo: `http://img.example.test/live/${sId}.png`, group: pick(r, liveGroups)
    });
  }
  return out;
}

const XT_SESSION = { base: 'http://provider.example.test:8080', user: 'demo_user', pass: 'demo_pass', ua: 'IPTVSmartersPlayer', primaryExt: 'm3u8', altExt: 'ts' };

// M3U text with `n` entries: movies, live channels and S01E01-style episodes; sprinkled with noise lines.
function makeM3U(n, seed = 7, { eol = '\n', noise = true } = {}) {
  const r = rng(seed);
  const lines = ['#EXTM3U x-tvg-url="http://epg.example.test/guide.xml"'];
  for (let i = 0; i < n; i++) {
    const k = i % 10;
    const logo = `http://img.example.test/l/${i}.png`;
    if (noise && i % 97 === 0) lines.push('#EXTVLCOPT:http-user-agent=Mozilla/5.0', '#KODIPROP:inputstream=inputstream.adaptive');
    if (k < 5) {
      lines.push(`#EXTINF:-1 tvg-id="ch${i}" tvg-name="CH ${i}" tvg-logo="${logo}" group-title="${pick(r, GROUP_PREFIX)} | Live ${i % 40}",${pick(r, GROUP_PREFIX)}| ${pick(r, LIVE_BRAND)} ${i}`);
      lines.push(`http://stream.example.test/live/u/p/${i}.ts`);
    } else if (k < 8) {
      lines.push(`#EXTINF:-1 tvg-logo="${logo}" group-title="Movies ${i % 25}",${titleEn(r)} (${1990 + (i % 35)})`);
      lines.push(`http://stream.example.test/movie/u/p/${i}.mkv`);
    } else {
      const show = `Show ${i % 300}`;
      lines.push(`#EXTINF:-1 tvg-logo="${logo}" group-title="Series ${i % 12}",${show} S0${1 + (i % 3)}E${String(1 + (i % 20)).padStart(2, '0')}`);
      lines.push(`http://stream.example.test/series/u/p/${i}.mp4`);
    }
    if (noise && i % 211 === 0) lines.push('', '#EXTGRP:Misc', 'not a url line');
  }
  return lines.join(eol);
}

module.exports = { rng, pick, makeXtreamRaw, makeM3U, XT_SESSION, EN_ADJ, EN_NOUN, AR_NOUN, AR_ADJ };
