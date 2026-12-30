'use strict';
/* Deterministic synthetic Xtream catalog. Every item is a pure function of (seed, kind, index), so the catalog is
 * identical on every run and nothing but the counts is kept in memory: a "huge" provider (32k movies, 15k series,
 * 11k channels) costs a few kilobytes until a response is actually streamed. */

const SIZES = {
  tiny: { vod: 40, series: 12, live: 24 },
  small: { vod: 200, series: 60, live: 80 },
  default: { vod: 2000, series: 600, live: 400 },
  huge: { vod: 32000, series: 15000, live: 11000 }
};

const KIND = { vod: 1, series: 2, live: 3, ep: 4, img: 5 };
const ID_BASE = { vod: 10000, series: 20000, live: 500000, episode: 3000000 };
const EPISODE_STRIDE = 160;
const TIME_BASE = 1780000000; // fixed "now" (seconds) so `added` timestamps never depend on the wall clock
const DAY = 86400;

const hash32 = (seed, a, b) => {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ a, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h ^ b, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

const mulberry32 = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function makeRng(seed, kind, i) {
  const next = mulberry32(hash32(seed, kind, i));
  const r = () => next();
  r.int = (n) => Math.floor(next() * n);
  r.pick = (arr) => arr[Math.floor(next() * arr.length)];
  r.chance = (p) => next() < p;
  r.range = (a, b) => a + Math.floor(next() * (b - a + 1));
  return r;
}

const EN_ADJ = ['Silent', 'Broken', 'Golden', 'Hidden', 'Last', 'Crimson', 'Midnight', 'Frozen', 'Electric', 'Lost', 'Wild', 'Velvet', 'Iron', 'Paper', 'Neon', 'Hollow', 'Burning', 'Distant', 'Secret', 'Final', 'Savage', 'Quiet', 'Bright', 'Shadow', 'Stolen', 'Forgotten', 'Rising', 'Falling', 'Endless', 'Silver'];
const EN_NOUN = ['Harbor', 'Mountain', 'Empire', 'Garden', 'Signal', 'Kingdom', 'River', 'Horizon', 'Witness', 'Storm', 'Code', 'Echo', 'Frontier', 'Legacy', 'Game', 'Voyage', 'Machine', 'Letter', 'Promise', 'Orchard', 'Bridge', 'Fortress', 'Mirage', 'Compass', 'Lantern', 'Archive', 'Harvest', 'Detour', 'Hunter', 'Island', 'Tide', 'Citadel', 'Rhythm', 'Prophecy', 'Reckoning', 'Outpost', 'Carnival', 'Vanguard', 'Ember', 'Labyrinth'];
const EN_NAME = ['Marcus', 'Elena', 'Jonas', 'Amira', 'Victor', 'Noor', 'Hassan', 'Clara', 'Rami', 'Sofia', 'Omar', 'Lena', 'Tariq', 'Mira', 'Idris', 'Nadia'];
const EN_PLACE = ['Cairo', 'Alexandria', 'Lisbon', 'Oslo', 'Kyoto', 'Marrakesh', 'Prague', 'Havana', 'Lagos', 'Dubai', 'Beirut', 'Seville', 'Nairobi', 'Istanbul', 'Aswan', 'Petra'];
const EN_EPISODE = ['Pilot', 'The Arrival', 'Crossroads', 'Aftermath', 'The Offer', 'Old Debts', 'Safe House', 'The Long Night', 'Turning Point', 'Fault Lines', 'Homecoming', 'Cold Open', 'The Verdict', 'Second Chances', 'Breaking Point', 'Open Water', 'Dead Drop', 'Last Call', 'The Reunion', 'Finale'];

const AR_HEAD = ['سر', 'ملك', 'حارس', 'ظل', 'وعد', 'ليل', 'قلب', 'باب', 'طريق', 'ذاكرة', 'حكاية', 'أبناء', 'عودة', 'صياد', 'كنز', 'ميراث', 'نبض', 'أحلام', 'صوت', 'أمير'];
const AR_DEF = ['الميناء', 'الجبل', 'الصحراء', 'المدينة', 'الأمير', 'العائلة', 'الغريب', 'البحر', 'الماضي', 'الشتاء', 'النيل', 'الحارة', 'الجنوب', 'القصر', 'الحلم', 'الغروب'];
const AR_PAIR = ['الطريق الطويل', 'الحارس الأخير', 'الباب المغلق', 'الحلم الأزرق', 'الرجل الصامت', 'اليوم الأخير', 'الفصل الأخير', 'العهد القديم', 'الشاهد الوحيد', 'الليل الطويل', 'الصيف الحار', 'البيت الكبير', 'الوعد المنسي', 'الجسر البعيد', 'القرار الصعب', 'الزمن الجميل'];
const AR_NAME = ['أحمد', 'ليلى', 'سارة', 'يوسف', 'مريم', 'كريم', 'نور', 'عمر', 'هدى', 'طارق', 'منى', 'خالد'];
const AR_PLACE = ['القاهرة', 'الإسكندرية', 'أسوان', 'الأقصر', 'دمشق', 'بيروت', 'بغداد', 'الرباط', 'دبي', 'عمّان', 'جدة', 'تونس'];
const AR_EPISODE = ['البداية', 'المفاجأة', 'مفترق الطرق', 'ما بعد العاصفة', 'العرض', 'ديون قديمة', 'الملجأ', 'الليلة الطويلة', 'نقطة التحول', 'العودة', 'الحكم', 'فرصة ثانية', 'الخاتمة'];

const LIVE_BRAND = ['Nile', 'Delta', 'Pyramid', 'Sahara', 'Oasis', 'Falcon', 'Crescent', 'Skyline', 'Orbit', 'Zenith', 'Harbor', 'Atlas', 'Lotus', 'Phoenix', 'Meridian', 'Aurora'];
const LIVE_GENRE = ['News', 'Sports', 'Cinema', 'Drama', 'Music', 'Kids', 'Comedy', 'Documentary', 'Movies', 'Family', 'Life', 'Plus'];
const LIVE_BRAND_AR = ['النيل', 'الدلتا', 'الأهرام', 'الصحراء', 'الواحة', 'الصقر', 'الهلال', 'الأفق', 'المدار', 'الأطلس', 'اللوتس', 'العنقاء'];
const LIVE_GENRE_AR = ['للأخبار', 'الرياضية', 'للأفلام', 'دراما', 'الغناء', 'للأطفال', 'الكوميدية', 'الوثائقية', 'العائلة', 'الحياة'];

const PLOT_EN = ['A detective returns to the city she swore to leave behind.', 'Two rival families are forced to share one harbor and one secret.', 'An engineer discovers a signal that should not exist.', 'A quiet village hides a story that the whole country is waiting to hear.', 'When the river floods, an old promise finally comes due.', 'Three strangers share a night train and a single suitcase.'];
const PLOT_AR = ['محقق يعود إلى المدينة التي أقسم ألا يعود إليها.', 'عائلتان متنافستان تتقاسمان ميناءً واحدًا وسرًا واحدًا.', 'مهندس يكتشف إشارة لا يجب أن تكون موجودة.', 'قرية هادئة تخفي حكاية ينتظرها الجميع.', 'حين يفيض النيل يحين موعد وعد قديم.', 'ثلاثة غرباء يتشاركون قطار الليل وحقيبة واحدة.'];
const GENRES = ['Drama', 'Action', 'Comedy', 'Thriller', 'Crime', 'Romance', 'Sci-Fi', 'Family', 'Mystery', 'Adventure'];

const CATEGORIES = {
  vod: [
    { id: 1, name: 'AR | أفلام عربية', w: 14, lang: 'ar' },
    { id: 2, name: '2026 Arabic | عربي', w: 6, lang: 'ar' },
    { id: 3, name: 'EN | Action', w: 10, lang: 'en' },
    { id: 4, name: 'EN | Comedy', w: 8, lang: 'en' },
    { id: 5, name: 'EN | Drama', w: 9, lang: 'en' },
    { id: 6, name: 'EN | Horror', w: 5, lang: 'en' },
    { id: 7, name: 'EN | Sci-Fi & Fantasy', w: 5, lang: 'en' },
    { id: 8, name: 'EN | Animation', w: 5, lang: 'en' },
    { id: 9, name: '4K | Premieres', w: 3, lang: 'en' },
    { id: 10, name: 'Top 100 IMDB | افضل 100 فيلم', w: 4, lang: 'mixed' },
    { id: 11, name: 'TR | أفلام تركية', w: 4, lang: 'ar' },
    { id: 12, name: 'IN | Bollywood', w: 4, lang: 'en' },
    { id: 13, name: 'KR | K-Movies', w: 2, lang: 'en' },
    { id: 14, name: 'FR | Cinéma Français', w: 2, lang: 'en' },
    { id: 15, name: 'Kids | أطفال', w: 4, lang: 'mixed' },
    { id: 16, name: 'Documentary | وثائقي', w: 3, lang: 'mixed' },
    { id: 17, name: 'Classics | كلاسيكيات', w: 3, lang: 'mixed' },
    { id: 18, name: 'Ramadan 2026 | رمضان', w: 2, lang: 'ar' }
  ],
  series: [
    { id: 1, name: 'EG | مسلسلات مصرية', w: 24, lang: 'ar' },
    { id: 2, name: 'AR | مسلسلات عربية تعرض حاليا', w: 6, lang: 'ar' },
    { id: 3, name: 'EN | Drama Series', w: 12, lang: 'en' },
    { id: 4, name: 'EN | Crime & Thriller', w: 8, lang: 'en' },
    { id: 5, name: 'TR | مسلسلات تركية', w: 10, lang: 'ar' },
    { id: 6, name: 'KR | K-Drama', w: 5, lang: 'en' },
    { id: 7, name: 'Foreign | مسلسلات اجنبية', w: 8, lang: 'mixed' },
    { id: 8, name: 'Anime', w: 4, lang: 'en' },
    { id: 9, name: 'Kids | رسوم متحركة', w: 5, lang: 'mixed' },
    { id: 10, name: 'Documentary Series | وثائقيات', w: 3, lang: 'mixed' },
    { id: 11, name: 'Ramadan Specials | رمضان', w: 5, lang: 'ar' }
  ],
  live: [
    { id: 1, name: 'AR | قنوات عامة', w: 14, lang: 'ar' },
    { id: 2, name: 'EG | قنوات مصرية', w: 14, lang: 'ar' },
    { id: 3, name: 'AR | News | أخبار', w: 8, lang: 'mixed' },
    { id: 4, name: 'AR | Sports | رياضة', w: 10, lang: 'mixed' },
    { id: 5, name: 'AR | Music | موسيقى', w: 5, lang: 'mixed' },
    { id: 6, name: 'EN | News', w: 8, lang: 'en' },
    { id: 7, name: 'EN | Sports', w: 8, lang: 'en' },
    { id: 8, name: 'EN | Entertainment', w: 10, lang: 'en' },
    { id: 9, name: 'EN | Movies', w: 6, lang: 'en' },
    { id: 10, name: 'Kids | أطفال', w: 5, lang: 'mixed' },
    { id: 11, name: 'TR | Turkish', w: 4, lang: 'en' },
    { id: 12, name: 'FR | France', w: 3, lang: 'en' },
    { id: 13, name: '4K | Live Events', w: 2, lang: 'en' },
    { id: 14, name: 'Documentary | وثائقي', w: 3, lang: 'mixed' },
    { id: 15, name: 'Religious | دينية', w: 3, lang: 'ar' }
  ]
};

const LONG_EN = 'The Extraordinarily Long And Winding Title That Never Seems To End, Not Even When You Think It Has Finally Run Out Of Words To Say About Absolutely Nothing';
const LONG_AR = 'الحكاية الطويلة جدًا التي لا تنتهي أبدًا حتى حين تظن أن الكلمات قد نفدت وأن الراوي قد تعب من سرد التفاصيل الصغيرة التي لا يهتم بها أحد';
const long500 = () => `${LONG_EN} ${LONG_AR} ${LONG_EN} ${LONG_AR}`.slice(0, 500);

// Fixed items placed at the same indices in every size so tests can look for them by name.
const ANCHORS = {
  vod: [
    { name: 'Midnight Harbor', cat: 3, year: '2019', rating: '7.4', ext: 'mp4', note: 'plain English title' },
    { name: 'ليل القاهرة', cat: 1, year: '2021', rating: '6.8', ext: 'mp4', note: 'Arabic title' },
    { name: 'Cairo Nights | ليالي القاهرة', cat: 2, year: '2026', rating: '7.9', ext: 'mp4', note: 'mixed Arabic/English title in the default group' },
    { name: 'The Quiet Mountain (2019)', cat: 5, rating: '8.1', ext: 'mp4', note: 'year in parentheses' },
    { name: 'Desert Storm 2021', cat: 3, rating: '6.2', ext: 'mp4', note: 'bare year suffix' },
    { name: '🔥 Fire Run ⭐', cat: 3, year: '2022', rating: '5.9', ext: 'mp4', note: 'emoji' },
    { name: long500(), cat: 4, rating: '4.4', ext: 'mp4', note: '500 character title' },
    { name: 'Zero\u200bWidth\u200f \u200eTitle', cat: 5, ext: 'mp4', note: 'zero-width and bidi marks' },
    { name: 'Midnight Harbor', cat: 9, year: '2023', rating: '8.0', ext: 'mkv', note: 'duplicate title, other id and category' },
    { name: 'No Poster Movie', cat: 6, noPoster: true, noRating: true, noYear: true, ext: 'mp4', note: 'no poster, rating or year' },
    { name: 'The Silent Woods', cat: 2, year: '2026', rating: '7.0', ext: 'mp4', note: 'default movies group' },
    { name: 'Top Pick One', cat: 10, year: '2018', rating: '9.0', ext: 'mp4', note: 'IMDB pinned group' },
    { name: 'Legacy AVI Movie', cat: 17, year: '1998', rating: '6.0', ext: 'avi', note: 'container the browser cannot open' },
    { name: 'Matroska Feature', cat: 3, year: '2020', rating: '7.7', ext: 'mkv', note: 'mkv container' },
    { name: 'Broken Poster Movie', cat: 4, year: '2017', rating: '6.5', ext: 'mp4', poster: 'missing', note: 'poster answers 404' },
    { name: 'Slow Poster Movie', cat: 4, year: '2016', rating: '6.1', ext: 'mp4', poster: 'slow', note: 'poster answers after seconds' },
    { name: 'Huge Poster Movie', cat: 8, year: '2015', rating: '5.5', ext: 'mp4', poster: 'huge', note: 'poster is a multi-megabyte file' }
  ],
  series: [
    { name: 'Nile Detectives', cat: 3, year: '2020', rating: '8.2', seasons: 3, eps: 8, note: 'English, 3 seasons x 8 episodes' },
    { name: 'رحلة الصعيد', cat: 1, year: '2023', rating: '7.5', seasons: 2, eps: 10, note: 'Arabic, default series group' },
    { name: 'The Long Season (2020)', cat: 4, rating: '7.1', seasons: 6, eps: 20, note: '6 seasons x 20 episodes, year in name' },
    { name: 'Empty Series', cat: 3, rating: '5.0', seasons: 0, eps: 0, note: 'no episodes at all' },
    { name: 'Mini Special', cat: 9, year: '2025', seasons: 1, eps: 1, note: 'one episode' },
    { name: 'حكايات المدينة | City Tales', cat: 1, year: '2024', seasons: 1, eps: 12, note: 'mixed title, default series group' }
  ],
  live: [
    { name: 'AR | Nile News HD', cat: 3 },
    { name: 'EN | Global News 24', cat: 6 },
    { name: 'Sports 1 HD', cat: 7 },
    { name: 'قناة الأفلام العربية', cat: 1 },
    { name: 'EG | القناة الأولى', cat: 2 },
    { name: 'Cinema Max FHD', cat: 9 },
    { name: 'Kids World', cat: 10 },
    { name: '4K Demo Channel', cat: 13 }
  ]
};

// Opt-in (createCatalog({ hostile: true })): categories and movies that break naive rendering, escaping and lookups.
// The movies take vod indices 17+ in every size (right after the anchors above).
const HOSTILE_CATEGORIES = [
  { id: 91, name: '__proto__', w: 0, lang: 'en' },
  { id: 92, name: 'constructor', w: 0, lang: 'en' },
  { id: 93, name: 'Favorites', w: 0, lang: 'en' },
  { id: 94, name: '<b>Bold</b> & "quoted" <i>category</i>', w: 0, lang: 'en' },
  { id: 95, name: 'Z'.repeat(300), w: 0, lang: 'en' },
  { id: 96, name: '', w: 0, lang: 'en' }
];
const HOSTILE_VOD = [
  { name: '<img src=x onerror="window.__xss=1">', cat: 3, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: HTML in the title' },
  { name: '"><script>window.__xss=2</script>', cat: 3, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: script tag in the title' },
  { name: "'); window.__xss=3; ('", cat: 3, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: quotes that break out of a JS string' },
  { name: '&lt;b&gt;Fish &amp; Chips&lt;/b&gt; &#x1F525; &nbsp;', cat: 3, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: HTML entities that must stay literal' },
  { name: 'W'.repeat(300), cat: 4, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: 300 characters without a space' },
  { name: `5000 characters ${'long title '.repeat(450)}`.slice(0, 5000), cat: 4, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: 5000 character title' },
  { name: '👨‍👩‍👧‍👦 Family Night 🏳️‍🌈 👍🏽', cat: 5, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: ZWJ emoji sequences' },
  { name: '\u202eevil gnirts\u202c RLO', cat: 5, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: bidi override characters' },
  { name: 'Z\u0335\u0321\u0353a\u0337\u0300l\u0338\u030fg\u0336\u0301o\u0335 text', cat: 5, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: stacked combining marks' },
  { name: 'Tab\there\nNewline\u0000Null\u0007Bell', cat: 6, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: control characters' },
  { name: 'Lone\ud800Surrogate Title', cat: 6, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: lone surrogate (encodeURIComponent throws on it)' },
  { name: 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ — تشكيل كامل', cat: 1, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: Arabic with full diacritics' },
  { name: '   ', cat: 6, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: whitespace-only name' },
  { name: 'constructor', cat: 92, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: title and category named like Object.prototype members' },
  { name: '__proto__', cat: 91, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: __proto__ as title and category' },
  { name: 'Movie in the Favorites category', cat: 93, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: provider category named like the special Favorites chip' },
  { name: 'Movie in a category with markup', cat: 94, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: category name with HTML' },
  { name: 'Movie in a 300 character category', cat: 95, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: very long category name' },
  { name: 'Movie in an unnamed category', cat: 96, year: '2020', rating: '5.0', ext: 'mp4', note: 'hostile: empty category name' }
];

function cumulative(list) {
  let total = 0;
  const cum = list.map((c) => (total += c.w));
  return { cum, total };
}

function createCatalog({ size = 'default', seed = 1337, counts, hostile = false } = {}) {
  const dims = counts || SIZES[size];
  if (!dims) throw new Error(`Unknown mock size "${size}" (use ${Object.keys(SIZES).join(', ')})`);
  const sd = (Number(seed) >>> 0) || 1;
  const cats = {
    vod: hostile ? CATEGORIES.vod.concat(HOSTILE_CATEGORIES) : CATEGORIES.vod,
    series: CATEGORIES.series,
    live: CATEGORIES.live
  };
  const anchors = hostile ? { ...ANCHORS, vod: ANCHORS.vod.concat(HOSTILE_VOD) } : ANCHORS;
  const weights = { vod: cumulative(cats.vod), series: cumulative(cats.series), live: cumulative(cats.live) };

  const idOf = (kind, i) => ID_BASE[kind] + i;
  const indexOf = (kind, id) => {
    const i = Number(id) - ID_BASE[kind];
    return Number.isInteger(i) && i >= 0 && i < dims[kind] ? i : -1;
  };

  function pickCategory(kind, r) {
    const { cum, total } = weights[kind];
    const x = r() * total;
    const at = cum.findIndex((c) => x < c);
    return cats[kind][at < 0 ? 0 : at];
  }

  function pickLang(cat, r) {
    const x = r();
    if (cat.lang === 'ar') return x < 0.84 ? 'ar' : x < 0.95 ? 'mixed' : 'en';
    if (cat.lang === 'en') return x < 0.9 ? 'en' : x < 0.98 ? 'mixed' : 'ar';
    return x < 0.35 ? 'ar' : x < 0.65 ? 'en' : 'mixed';
  }

  function enTitle(r) {
    switch (r.int(12)) {
      case 0: return `The ${r.pick(EN_ADJ)} ${r.pick(EN_NOUN)}`;
      case 1: return `${r.pick(EN_NOUN)} of ${r.pick(EN_PLACE)}`;
      case 2: return `${r.pick(EN_ADJ)} ${r.pick(EN_NOUN)}`;
      case 3: return `${r.pick(EN_NAME)} and the ${r.pick(EN_NOUN)}`;
      case 4: return `Return to ${r.pick(EN_PLACE)}`;
      case 5: return `The ${r.pick(EN_NOUN)}'s ${r.pick(EN_NOUN)}`;
      case 6: return `Operation ${r.pick(EN_ADJ)} ${r.pick(EN_NOUN)}`;
      case 7: return `${r.pick(EN_NOUN)} Protocol`;
      case 8: return `${r.pick(EN_PLACE)} ${r.pick(EN_NOUN)}`;
      case 9: return `The ${r.pick(EN_ADJ)} ${r.pick(EN_NOUN)}: ${r.pick(EN_ADJ)} ${r.pick(EN_NOUN)}`;
      case 10: return `${r.pick(EN_NAME)}: ${r.pick(EN_ADJ)} ${r.pick(EN_NOUN)}`;
      default: return `The Last ${r.pick(EN_NOUN)} of ${r.pick(EN_PLACE)}`;
    }
  }

  function arTitle(r) {
    switch (r.int(8)) {
      case 0: return `${r.pick(AR_HEAD)} ${r.pick(AR_DEF)}`;
      case 1: return r.pick(AR_PAIR);
      case 2: return `رحلة ${r.pick(AR_NAME)}`;
      case 3: return `حكاية ${r.pick(AR_DEF)}`;
      case 4: return `${r.pick(AR_NAME)} و${r.pick(AR_DEF)}`;
      case 5: return `أسرار ${r.pick(AR_DEF)}`;
      case 6: return `ليالي ${r.pick(AR_PLACE)}`;
      default: return `${r.pick(AR_HEAD)} ${r.pick(AR_DEF)}`;
    }
  }

  function coreTitle(lang, r) {
    if (lang === 'ar') return arTitle(r);
    if (lang === 'mixed') return r.chance(0.5) ? `${enTitle(r)} | ${arTitle(r)}` : `${arTitle(r)} - ${enTitle(r)}`;
    return enTitle(r);
  }

  /** Release-year / quality / emoji / language-prefix decorations that real providers sprinkle on names. */
  function decorate(name, year, lang, r) {
    const y = r();
    if (year) {
      if (y < 0.1) name = `${name} (${year})`;
      else if (y < 0.16) name = `${name} ${year}`;
      else if (y < 0.18) name = `${name} [${year}]`;
    }
    const q = r();
    if (q < 0.04) name += ' 4K';
    else if (q < 0.1) name += ' HD';
    else if (q < 0.12) name += ' [MULTI-SUB]';
    const e = r();
    if (e < 0.015) name = `🔥 ${name}`;
    else if (e < 0.03) name += ' ⭐';
    else if (e < 0.035) name = `🎬 ${name}`;
    if (r() < 0.08) name = `${lang === 'ar' ? 'AR' : 'EN'} - ${name}`;
    if (r() < 0.012) name = `${name} ${LONG_EN}`.slice(0, 120 + r.int(140));
    if (r() < 0.003) name = name.replace(' ', '\u200b ');
    return name;
  }

  function ratingOf(r, anchor) {
    if (anchor) return anchor.noRating ? '' : anchor.rating || '';
    const x = r();
    if (x < 0.05) return '';
    if (x < 0.13) return '0';
    if (x < 0.15) return 'N/A';
    const v = 3 + r() * 6.2;
    if (x < 0.16) return Number(v.toFixed(1));
    return v.toFixed(1);
  }

  function yearOf(r, anchor) {
    if (anchor) return anchor.noYear ? '' : anchor.year || '';
    if (r() < 0.45) return '';
    const age = Math.floor(Math.pow(r(), 2) * 50);
    return String(2026 - age);
  }

  function addedOf(kind, i, r) {
    return String(TIME_BASE - Math.floor(r() * 900 * DAY) - (kind === 'vod' ? 0 : i % 7));
  }

  // ---- images ----
  function imageClass(kind, id) {
    const i = indexOf(kind, id);
    const anchor = i >= 0 ? (anchors[kind] || [])[i] : null;
    if (anchor) return anchor.poster || 'ok';
    const h = hash32(sd, KIND.img, Number(id)) % 1000;
    if (h < 15) return 'missing';
    if (h < 25) return 'slow';
    if (h < 28) return 'huge';
    return 'ok';
  }

  function imageUrl(base, kind, id, r, anchor) {
    const x = r();
    if (anchor) return anchor.noPoster ? '' : `${base}/img/${kind}/${id}.svg`;
    if (x < 0.04) return '';
    if (x < 0.05) return null;
    return `${base}/img/${kind}/${id}.svg`;
  }

  // ---- items ----
  function baseFor(kind, i) {
    const r = makeRng(sd, KIND[kind], i);
    const anchor = anchors[kind][i] || null;
    const cat = anchor ? cats[kind].find((c) => c.id === anchor.cat) : pickCategory(kind, r);
    return { r, anchor, cat };
  }

  function vodTitle(i, depth = 0) {
    const { r, anchor, cat } = baseFor('vod', i);
    if (anchor) return { name: anchor.name, cat, year: yearOf(r, anchor), lang: 'en', anchor, r };
    const lang = pickLang(cat, r);
    const year = yearOf(r, null);
    if (depth < 2 && i > 40 && r.chance(0.02)) {
      const src = vodTitle(r.int(i), depth + 1);
      return { name: src.name, cat, year: src.year, lang: src.lang, anchor: null, r };
    }
    return { name: decorate(coreTitle(lang, r), year, lang, r), cat, year, lang, anchor: null, r };
  }

  function vodItem(i, ctx) {
    const t = vodTitle(i);
    const { r, anchor, cat } = t;
    const id = idOf('vod', i);
    const rating = ratingOf(r, anchor);
    const extRoll = r();
    const ext = anchor ? anchor.ext : extRoll < 0.7 ? 'mp4' : extRoll < 0.95 ? 'mkv' : 'avi';
    const orphan = !anchor && r() < 0.01;
    const item = {
      num: i + 1,
      name: t.name,
      stream_type: 'movie',
      stream_id: id,
      stream_icon: imageUrl(ctx.base, 'vod', id, r, anchor),
      rating,
      rating_5based: Number(rating) > 0 ? Number((Number(rating) / 2).toFixed(1)) : 0,
      added: addedOf('vod', i, r),
      category_id: orphan ? '999' : String(cat.id),
      category_ids: orphan ? [999] : [cat.id],
      container_extension: ext,
      custom_sid: '',
      direct_source: ''
    };
    if (t.year && r() < 0.8) item.year = t.year;
    return item;
  }

  function vodInfo(i, ctx) {
    const item = vodItem(i, ctx);
    const r = makeRng(sd, KIND.vod + 100, i);
    return {
      info: {
        movie_image: item.stream_icon,
        tmdb_id: String(100000 + i),
        name: item.name,
        o_name: item.name,
        releasedate: item.year ? `${item.year}-06-15` : '',
        youtube_trailer: '',
        director: r.pick(EN_NAME),
        actors: `${r.pick(EN_NAME)}, ${r.pick(EN_NAME)}, ${r.pick(EN_NAME)}`,
        cast: `${r.pick(EN_NAME)}, ${r.pick(EN_NAME)}`,
        description: r.pick(PLOT_EN),
        plot: r.pick(PLOT_EN),
        genre: `${r.pick(GENRES)}, ${r.pick(GENRES)}`,
        duration_secs: 5400 + r.int(3600),
        duration: '01:45:00',
        rating: item.rating,
        subtitles: []
      },
      movie_data: {
        stream_id: item.stream_id,
        name: item.name,
        added: item.added,
        category_id: item.category_id,
        container_extension: item.container_extension,
        custom_sid: '',
        direct_source: ''
      }
    };
  }

  function liveName(i, lang, cat, r) {
    const n = r.range(1, 9);
    const hd = r.pick(['', ' HD', ' FHD', ' HD', ' 4K', ' SD']);
    let name;
    if (lang === 'ar') name = `قناة ${r.pick(LIVE_BRAND_AR)} ${r.pick(LIVE_GENRE_AR)}${r.chance(0.3) ? ` ${n}` : ''}${hd}`;
    else if (lang === 'mixed') name = `${r.pick(LIVE_BRAND)} ${r.pick(LIVE_GENRE)} | ${r.pick(LIVE_BRAND_AR)}${hd}`;
    else name = `${r.pick(LIVE_BRAND)} ${r.pick(LIVE_GENRE)}${r.chance(0.5) ? ` ${n}` : ''}${hd}`;
    if (r.chance(0.25)) name = `${cat.name.split(' | ')[0]}: ${name}`;
    if (r.chance(0.01)) name = `📺 ${name}`;
    return name;
  }

  function liveItem(i, ctx) {
    const { r, anchor, cat } = baseFor('live', i);
    const id = idOf('live', i);
    const lang = pickLang(cat, r);
    const name = anchor ? anchor.name : liveName(i, lang, cat, r);
    const logo = r() < 0.12 ? '' : `${ctx.base}/img/live/${id}.svg`;
    return {
      num: i + 1,
      name,
      stream_type: 'live',
      stream_id: id,
      stream_icon: logo,
      epg_channel_id: r() < 0.5 ? `ch${id}.mock` : '',
      added: addedOf('live', i, r),
      category_id: String(cat.id),
      category_ids: [cat.id],
      custom_sid: '',
      tv_archive: 0,
      direct_source: '',
      tv_archive_duration: 0
    };
  }

  function seriesShape(i) {
    const { r, anchor, cat } = baseFor('series', i);
    if (anchor) return { r, anchor, cat, seasons: anchor.seasons, eps: anchor.eps };
    if (r.chance(0.02)) return { r, anchor, cat, seasons: 0, eps: 0 };
    const roll = r();
    const seasons = roll < 0.3 ? 1 : roll < 0.55 ? 2 : roll < 0.75 ? 3 : roll < 0.85 ? 4 : roll < 0.93 ? 5 : r.range(6, 8);
    const eps = Math.max(1, Math.min(r.range(6, 22), Math.floor((EPISODE_STRIDE - 10) / seasons)));
    return { r, anchor, cat, seasons, eps };
  }

  function seriesTitle(i, depth = 0) {
    const s = seriesShape(i);
    const { r, anchor, cat } = s;
    if (anchor) return { ...s, name: anchor.name, year: yearOf(r, anchor), lang: 'en' };
    const lang = pickLang(cat, r);
    const year = yearOf(r, null);
    if (depth < 2 && i > 20 && r.chance(0.02)) {
      const src = seriesTitle(r.int(i), depth + 1);
      return { ...s, name: src.name, year: src.year, lang: src.lang };
    }
    return { ...s, name: decorate(coreTitle(lang, r), year, lang, r), year, lang };
  }

  function seriesItem(i, ctx) {
    const t = seriesTitle(i);
    const { r, anchor, cat } = t;
    const id = idOf('series', i);
    const rating = ratingOf(r, anchor);
    const plot = t.lang === 'ar' ? r.pick(PLOT_AR) : r.pick(PLOT_EN);
    const cover = imageUrl(ctx.base, 'series', id, r, anchor);
    const item = {
      num: i + 1,
      name: t.name,
      series_id: id,
      cover,
      plot,
      cast: `${r.pick(EN_NAME)}, ${r.pick(EN_NAME)}`,
      director: r.pick(EN_NAME),
      genre: `${r.pick(GENRES)}, ${r.pick(GENRES)}`,
      releaseDate: t.year ? `${t.year}-${String(r.range(1, 12)).padStart(2, '0')}-${String(r.range(1, 28)).padStart(2, '0')}` : '',
      last_modified: addedOf('series', i, r),
      rating,
      rating_5based: Number(rating) > 0 ? Number((Number(rating) / 2).toFixed(1)) : 0,
      backdrop_path: cover ? [`${ctx.base}/img/backdrop/${id}.svg`] : [],
      youtube_trailer: '',
      episode_run_time: String(r.pick([25, 30, 42, 45, 55])),
      category_id: String(cat.id)
    };
    if (t.year && r() < 0.5) item.year = t.year;
    return item;
  }

  function seriesInfo(seriesId, ctx) {
    const i = indexOf('series', seriesId);
    if (i < 0) return null;
    const t = seriesTitle(i);
    const item = seriesItem(i, ctx);
    const r = makeRng(sd, KIND.ep, i);
    const { seasons, eps } = t;
    const info = {
      name: item.name,
      cover: item.cover,
      plot: item.plot,
      cast: item.cast,
      director: item.director,
      genre: item.genre,
      releaseDate: item.releaseDate,
      last_modified: item.last_modified,
      rating: item.rating,
      rating_5based: item.rating_5based,
      backdrop_path: item.backdrop_path,
      youtube_trailer: '',
      episode_run_time: item.episode_run_time,
      category_id: item.category_id
    };
    if (!seasons) return { seasons: [], info, episodes: [] };
    const titleStyle = r.int(4);
    const arabic = t.lang === 'ar';
    const seasonList = [];
    const episodes = {};
    let k = 0;
    for (let s = 1; s <= seasons; s++) {
      const count = t.anchor ? eps : Math.max(1, eps + r.range(-2, 2));
      seasonList.push({
        air_date: `${2018 + s}-01-10`,
        episode_count: String(count),
        id: 9000 + i * 10 + s,
        name: arabic ? `الموسم ${s}` : `Season ${s}`,
        overview: '',
        season_number: s,
        cover: item.cover || '',
        cover_big: item.cover || ''
      });
      const list = [];
      for (let e = 1; e <= count && k < EPISODE_STRIDE - 1; e++, k++) {
        const epId = ID_BASE.episode + i * EPISODE_STRIDE + k;
        const code = `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
        const sub = arabic ? r.pick(AR_EPISODE) : r.pick(EN_EPISODE);
        let title;
        if (titleStyle === 0) title = `${item.name} - ${code} - ${sub}`;
        else if (titleStyle === 1) title = `${code} - ${sub}`;
        else if (titleStyle === 2) title = arabic ? `الحلقة ${e}` : `Episode ${e}`;
        else title = sub;
        const ext = r.chance(0.8) ? 'mp4' : 'mkv';
        list.push({
          id: String(epId),
          episode_num: e,
          title,
          container_extension: ext,
          info: {
            movie_image: item.cover ? `${ctx.base}/img/episode/${epId}.svg` : '',
            plot: arabic ? r.pick(PLOT_AR) : r.pick(PLOT_EN),
            releasedate: `${2018 + s}-0${1 + (e % 9)}-1${e % 9}`,
            rating: item.rating || '0',
            duration_secs: 1500 + r.int(1800),
            duration: '00:45:00',
            bitrate: 1500
          },
          custom_sid: '',
          added: String(TIME_BASE - (seasons - s) * 90 * DAY - (count - e) * 7 * DAY),
          season: s,
          direct_source: ''
        });
      }
      episodes[String(s)] = list;
    }
    // A few providers send the episode map as an array of arrays instead of an object keyed by season.
    const asArray = !t.anchor && r.chance(0.05);
    return { seasons: seasonList, info, episodes: asArray ? Object.values(episodes) : episodes };
  }

  function episodeTitle(episodeId) {
    const rel = Number(episodeId) - ID_BASE.episode;
    const i = Math.floor(rel / EPISODE_STRIDE);
    return i >= 0 && i < dims.series ? seriesTitle(i).name : '';
  }

  function titleOf(kind, id) {
    if (kind === 'episode') return episodeTitle(id);
    const i = indexOf(kind === 'backdrop' ? 'series' : kind, id);
    if (i < 0) return '';
    if (kind === 'vod') return vodTitle(i).name;
    if (kind === 'live') return liveItem(i, { base: '' }).name;
    return seriesTitle(i).name;
  }

  const known = {
    vod: anchors.vod.map((a, i) => ({ index: i, id: idOf('vod', i), name: a.name, category: cats.vod.find((c) => c.id === a.cat).name, ext: a.ext, note: a.note })),
    series: anchors.series.map((a, i) => ({ index: i, id: idOf('series', i), name: a.name, category: cats.series.find((c) => c.id === a.cat).name, seasons: a.seasons, episodesPerSeason: a.eps, note: a.note })),
    live: anchors.live.map((a, i) => ({ index: i, id: idOf('live', i), name: a.name, category: cats.live.find((c) => c.id === a.cat).name }))
  };

  return {
    size,
    seed: sd,
    counts: { ...dims },
    categories: cats,
    categoryList: (kind) => cats[kind].map((c) => ({ category_id: String(c.id), category_name: c.name, parent_id: 0 })),
    idOf,
    indexOf,
    vodItem,
    vodInfo,
    liveItem,
    seriesItem,
    seriesInfo,
    imageClass,
    titleOf,
    known,
    ID_BASE,
    EPISODE_STRIDE
  };
}

module.exports = { createCatalog, SIZES, ANCHORS, CATEGORIES, HOSTILE_VOD, HOSTILE_CATEGORIES, hash32, mulberry32, makeRng, TIME_BASE };
