/* Redact: takes credentials out of anything that is about to be logged, shown in the Logs dialog or copied out of it.
 *
 * One implementation for every writer of logs: the app log buffer (js/app.js), the safety net (js/safety-net.js) and the Electron
 * main process (main.js: log file, Logs dialog feed, error messages). Providers put the login into URLs in many shapes, so the
 * rules look at shapes first and at exact values second:
 *   ?username=U&password=P   (also &amp;, and percent-encoded inside a /proxy?url= target)      user:pass@host
 *   /live|movie|series|timeshift|playlist|play|hls... /<user>/<pass>/...                         host/<user>/<pass>/<id>[.ext]
 *   Authorization and Cookie headers, Bearer/Basic values, JWTs, "pass":"..." in JSON, password=... in plain text
 *   register(secret): the exact password the app is using, masked wherever else it shows up (raw and URL-encoded).
 *
 * Contract
 *   text(x)      any value in, a string out. Credentials become "***"; hosts, ports, ids and extensions stay readable.
 *   url(x)       the same, for a URL (or a text that contains URLs).
 *   object(x)    a copy of an object/array (depth-limited, cycle-safe) where secret-looking keys are masked and strings are
 *                cleaned: the Xtream session {base,user,pass,...}, saved logins {s,u,p}, header maps. Never mutates the input.
 *   register(s)  teaches the exact secret (longer than 1 character); forget() clears the list; isSecretName(name) is the key test.
 *   Never throws, idempotent (text(text(x)) === text(x)), linear time: no nested quantifiers, every scan stops at a delimiter, and
 *   a text over LIMIT characters is cut (silently: a log line that long is already a bug) so one runaway line cannot stall the log.
 * Deliberate: account names are masked as well as passwords (a username is half of the login). Values that are plainly not a
 * secret (empty, undefined, null, true, false) stay, so "password=undefined" still shows a bug.
 * UMD: a classic script in the browser (window.StreamlineCore.Redact) and require()-able from Node (main.js, tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).Redact = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MASK = '***';
  const LIMIT = 200000;
  const MAX_DEPTH = 4;
  const MAX_ITEMS = 200;
  const MIN_SECRET = 2;
  const MAX_SECRET = 256;
  const MAX_KNOWN = 64;
  const FAILED = '[could not be cleaned]';

  // ---- Which names are credentials -------------------------------------------------------------------------------
  // A name is split into words (snake, kebab, dotted and camelCase): x-auth-token, accessToken, user_password, passEnc all hit.
  // 3 = always a secret, 2 = an identity (user name, session): masked in URLs, in JSON and after "=", but not in "user: bob" prose,
  // 1 = only in URL query strings ("key" is too common a word elsewhere).
  const STRONG_WORDS = new Set(['password', 'passwd', 'pass', 'pwd', 'pw', 'passphrase', 'secret', 'token', 'apikey', 'credential', 'credentials', 'cookie', 'bearer', 'sig', 'signature', 'authorization']);
  const WEAK_WORDS = new Set(['user', 'username', 'uname', 'login', 'mac', 'sid', 'session', 'sessionid', 'userid', 'uid', 'auth']);
  const QUERY_WORDS = new Set(['key']);
  const STRONG_ENDING = /(?:password|passwd|passphrase|token|secret|apikey)$/;
  const SHORT_KEYS = new Set(['u', 'p']); // {s,u,p}: only object() knows these are the login

  function classify(name) {
    const flat = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (STRONG_ENDING.test(flat)) return 3;
    let best = 0;
    for (const word of name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)) {
      if (word === 'agent') return 0; // User-Agent / user_agent is not a login
      const c = STRONG_WORDS.has(word) ? 3 : WEAK_WORDS.has(word) ? 2 : QUERY_WORDS.has(word) ? 1 : 0;
      if (c > best) best = c;
    }
    return best;
  }
  const classCache = new Map();
  function nameClass(name) {
    const key = String(name).slice(0, 64);
    let c = classCache.get(key);
    if (c === undefined) {
      c = classify(key);
      if (classCache.size >= 500) classCache.clear();
      classCache.set(key, c);
    }
    return c;
  }
  const isSecretName = name => nameClass(name) >= 2 || SHORT_KEYS.has(String(name).toLowerCase());

  // ---- Exact secrets the app knows about -------------------------------------------------------------------------
  let known = [];   // as registered, oldest first
  let ordered = []; // longest first, so a secret is replaced before one that happens to be part of it

  function variants(raw, trimmed) {
    const out = [raw, trimmed];
    for (const v of [raw, trimmed]) {
      try {
        const enc = encodeURIComponent(v); // what the app puts into URLs
        const strict = enc.replace(/[!'()*~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); // what URLSearchParams makes of it
        out.push(enc, strict, enc.replace(/%20/g, '+'), strict.replace(/%20/g, '+'));
      } catch { /* a lone surrogate cannot be encoded: the raw form still masks it */ }
    }
    return out;
  }

  /** Remembers a secret (and its URL-encoded forms). Returns whether anything new was learnt. */
  function register(secret) {
    if (typeof secret !== 'string') return false;
    const trimmed = secret.trim();
    if (trimmed.length < MIN_SECRET || secret.length > MAX_SECRET || /^\*+$/.test(trimmed)) return false;
    let added = false;
    for (const v of variants(secret, trimmed)) {
      if (v.length < MIN_SECRET || known.indexOf(v) >= 0) continue;
      known.push(v);
      added = true;
    }
    if (!added) return false;
    if (known.length > MAX_KNOWN) known = known.slice(known.length - MAX_KNOWN);
    ordered = known.slice().sort((a, b) => b.length - a.length);
    return true;
  }
  function forget() { known = []; ordered = []; }

  function maskKnown(s) {
    for (const secret of ordered) if (s.indexOf(secret) >= 0) s = s.split(secret).join(MASK);
    return s;
  }

  // ---- Shapes ----------------------------------------------------------------------------------------------------
  const KEEP_VALUE = /^(?:undefined|null|NaN|true|false)$/;

  // encodeURIComponent leaves "'" alone and passwords have it ("it's", "p')"). Inside a path segment or the user info an apostrophe is
  // always data (a quote never closes before the next "/" or "@"). At the end of a query value it may be data or the quote that closes the
  // link ('http://h/x?password=abc'): it counts as data while the text goes on after it, so a password is never cut short; the price
  // is that a closing quote glued to more text is masked with the value.
  const NEXT = '\\s"<>\\\\';
  const queryWord = stop => `(?:[^${stop}']|'(?=[^${NEXT}]))`;
  const STOP_VALUE = '&#\\s"<>\\\\';
  const STOP_SEGMENT = '\\/?#\\s"<>\\\\';
  const ENC_SEG_CHAR = '(?:[^%&#?\\/\\s"<>\\\\]|%(?!2F|3F|23|26))'; // inside another URL's query, %2F separates

  // user:pass@host
  const USERINFO = /\b([a-z][a-z0-9+.\-]{1,15}:\\?\/\\?\/)[^\s\/?#"<>\\]+@/gi;
  const USERINFO_ENC = /(%3A%2F%2F)(?:[^%&#\s"<>\\]|%(?!2F|3F|23|40))+%40/gi;

  // ?name=value: the value runs to the next & or #. Percent-encoded delimiters (a URL inside a /proxy?url= query) use %26 and %3D;
  // there %26 ends a value, while in a plain query a %26 belongs to the value (a password may contain "&").
  const QUERY = new RegExp(`([?&]|&amp;)([A-Za-z0-9_.\\-]{1,40})=(${queryWord(STOP_VALUE)}*)`, 'g');
  const QUERY_ENC = new RegExp(`(%3F|%26)([A-Za-z0-9_.\\-]{1,40})(%3D)((?:[^&#%\\s"<>\\\\']|%(?!26|23)|'(?=[^${NEXT}]))*)`, 'gi');
  function maskQuery(m, sep, name, value) {
    return value !== '' && !KEEP_VALUE.test(value) && nameClass(name) > 0 ? sep + name + '=' + MASK : m;
  }
  function maskQueryEnc(m, sep, name, eq, value) {
    return value !== '' && !KEEP_VALUE.test(value) && nameClass(name) > 0 ? sep + name + eq + MASK : m;
  }

  // /<family>/<user>/<pass>/...  and  scheme://host/<user>/<pass>/<numeric id>[.ext]
  const FAMILIES = 'live|movies?|series|vod|timeshift|playlist|play|catchup|hlsr?|stream|streaming|radio|get\\.php|player_api\\.php|xmltv\\.php|panel_api\\.php';
  const NOT_A_LOGIN = FAMILIES + '|api|rest|img|images?|assets?|static|ch|channels?|player|c|stalker_portal';
  const IMAGE_OR_DOC = /\.(?:jpe?g|png|gif|webp|svg|ico|bmp|avif|css|js|json|xml|html?|txt|vtt|srt)$/i;
  const API_STEP = /^(?:v?\d{1,2}|api|rest|search|download|subtitles?)$/i; // /3/movie/123, /v1/items/5: an API, not a login
  const isDate = (year, month, day) => /^(?:19|20)\d\d$/.test(year) && /^\d{1,2}$/.test(month) && /^\d{1,2}$/.test(day); // /2024/05/12
  const MEDIA_FILE = /\.(?:m3u8?|ts|mp4|mkv|avi|mov|flv|webm|mpd|aac|mp3|jpe?g|png|webp|gif|json|xml|txt|vtt|srt|php)$/i;

  // The same rules for a plain URL and for one percent-encoded inside another URL's query, where %2F is the separator.
  // `rel` is the bare path an error page or a log line echoes back ("Cannot GET /user/pass/123.ts"): only for the plain form.
  function pathRules(slash, seg, host, end, scheme, relative) {
    return {
      hlsr: new RegExp(`(${slash}hlsr${slash})(${seg})(${slash})(${seg})(${slash})(${seg})(?=${slash})`, 'gi'),
      family: new RegExp(`(${slash}(?:${FAMILIES})${slash})(${seg})(${slash})(${seg})(?=${slash})`, 'gi'),
      token: new RegExp(`(${slash}(?:play|hlsr?|stream|streaming|radio|catchup|token|auth)${slash})([A-Za-z0-9_=+.\\-]{16,})${end}`, 'gi'),
      bare: new RegExp(`(\\b[a-z][a-z0-9+.\\-]{1,15}${scheme}${host}${slash})(?!(?:${NOT_A_LOGIN})${slash})(${seg})(${slash})(${seg})(${slash})(\\d{1,12}(?:\\.[A-Za-z0-9]{1,5})?)${end}`, 'gi'),
      rel: relative ? new RegExp(`(^|[\\s"'(=,;])(${slash})(?!(?:${NOT_A_LOGIN})${slash})(${seg})(${slash})(${seg})(${slash})(\\d{1,12}(?:\\.[A-Za-z0-9]{1,5})?)${end}`, 'gi') : null
    };
  }
  const PLAIN_SEG = `[^${STOP_SEGMENT}]+`;
  const ENC_SEG = `${ENC_SEG_CHAR}+`;
  const PATHS = [
    pathRules('\\\\?\\/', PLAIN_SEG, PLAIN_SEG, '(?=[?#&\\s"\'<>\\\\]|$)', ':\\\\?\\/\\\\?\\/', true),
    pathRules('%2F', ENC_SEG, ENC_SEG, '(?=%3F|%23|%26|[&?#\\s"\'<>\\\\]|$)', '%3A%2F%2F', false)
  ];
  const notALogin = (a, b, id) => IMAGE_OR_DOC.test(id) || API_STEP.test(a) || isDate(a, b, id);
  const maskHlsr = (m, head, a, s1, b, s2, c) => head + MASK + s1 + MASK + s2 + MASK;
  const maskFamily = (m, head, a, sep) => head + MASK + sep + MASK;
  const maskToken = (m, head, token) => (MEDIA_FILE.test(token) ? m : head + MASK);
  const maskBare = (m, head, a, s1, b, s2, id) => (notALogin(a, b, id) ? m : head + MASK + s1 + MASK + s2 + id);
  const maskRelative = (m, pre, s0, a, s1, b, s2, id) => (notALogin(a, b, id) ? m : pre + s0 + MASK + s1 + MASK + s2 + id);
  function maskPaths(s) {
    for (const rules of PATHS) {
      s = s.replace(rules.hlsr, maskHlsr).replace(rules.family, maskFamily).replace(rules.token, maskToken).replace(rules.bare, maskBare);
      if (rules.rel) s = s.replace(rules.rel, maskRelative);
    }
    return s;
  }

  // Headers and bare credentials
  const HEADER_HINT = /authorization|cookie|bearer|basic/i;
  const AUTH_HEADER = /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:(?:basic|bearer|digest|token|negotiate|ntlm|apikey)\s+)?)[^\r\n"']+/gi;
  const COOKIE_HEADER = /\b((?:set-)?cookie["']?\s*[:=]\s*["']?)[^\r\n"']+/gi;
  const BEARER_OR_BASIC = /\b(Bearer|Basic)\s+([A-Za-z0-9\-._~+\/]{8,}={0,2})/g;
  const JWT = /\beyJ[A-Za-z0-9_\-]{6,}\.[A-Za-z0-9_\-]{6,}\.[A-Za-z0-9_\-]*/g;
  const looksLikeCredential = token => /[0-9=+\/._~-]/.test(token) || /[a-z][A-Z]/.test(token); // "Basic authentication" is prose

  // name: value / name=value / "name":"value" outside URLs (JSON session objects, form dumps, plain text).
  // Not one big regex: a key that is not a secret must not swallow its value, because a secret can sit inside it.
  const KEY_AT = /(^|[^A-Za-z0-9_.\-])((?:\\?["'])?)([A-Za-z][A-Za-z0-9_.\-]{0,39})\2(\s*[:=]\s*)/g;
  const HEADER_NAME = /^(?:(?:proxy-)?authorization|(?:set-)?cookie)$/i;
  const TOKEN = /(?:[^\s,;&"'<>}\])]|'(?=[^\s"<>\\]))*/y;

  function closeQuote(s, from, quote) { // index of the closing quote, skipping backslash escapes; s.length when there is none
    for (let i = from; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 92) i++;
      else if (c === quote) return i;
    }
    return s.length;
  }

  /** [from, to] of the value that starts at `i` (the inside of a quoted one), or null when there is nothing to mask. */
  function valueSpan(s, i) {
    const c = s.charCodeAt(i);
    let from = i, to;
    if (c === 34 || c === 39) {
      from = i + 1;
      to = closeQuote(s, from, c);
    } else if (c === 92 && s.charCodeAt(i + 1) === 34) { // \"...\" : JSON inside a JSON string
      from = i + 2;
      const close = s.indexOf('\\"', from);
      to = close < 0 ? s.length : close;
    } else if (c === 123 || c === 91 || c !== c) { // { [ or the end: a nested structure, the loop scans inside it
      return null;
    } else {
      TOKEN.lastIndex = i;
      to = i + TOKEN.exec(s)[0].length;
    }
    const inner = s.slice(from, to);
    return inner === '' || KEEP_VALUE.test(inner) ? null : [from, to];
  }

  function maskLoose(s) {
    KEY_AT.lastIndex = 0;
    let out = '', done = 0, m;
    while ((m = KEY_AT.exec(s)) !== null) {
      const valueStart = m.index + m[0].length;
      const cls = HEADER_NAME.test(m[3]) ? 0 : nameClass(m[3]); // the header rules above own "Authorization: Basic x"
      let next = valueStart - 1; // the separator's last character may be what the next key starts after (a=b=c)
      if (cls === 3 || (cls === 2 && (m[2] !== '' || m[4].indexOf('=') >= 0)) || (m[2] !== '' && SHORT_KEYS.has(m[3].toLowerCase()))) {
        const span = valueSpan(s, valueStart);
        if (span) {
          out += s.slice(done, span[0]) + MASK;
          done = span[1];
          if (span[1] - 1 > next) next = span[1] - 1;
        }
      }
      KEY_AT.lastIndex = next;
    }
    return done === 0 ? s : out + s.slice(done);
  }

  // ---- Pipeline ---------------------------------------------------------------------------------------------------
  function clean(s) {
    s = maskKnown(s);
    const pct = s.indexOf('%') >= 0;
    if (s.indexOf('@') >= 0) s = s.replace(USERINFO, '$1' + MASK + '@');
    if (pct) s = s.replace(USERINFO_ENC, '$1' + MASK + '%40');
    if (s.indexOf('=') >= 0) s = s.replace(QUERY, maskQuery);
    if (pct) s = s.replace(QUERY_ENC, maskQueryEnc);
    if (pct || s.indexOf('/') >= 0) s = maskPaths(s);
    if (HEADER_HINT.test(s)) {
      s = s.replace(AUTH_HEADER, '$1' + MASK).replace(COOKIE_HEADER, '$1' + MASK)
        .replace(BEARER_OR_BASIC, (m, scheme, token) => (looksLikeCredential(token) ? scheme + ' ' + MASK : m));
    }
    if (s.indexOf('eyJ') >= 0) s = s.replace(JWT, MASK);
    if (s.indexOf('=') >= 0 || s.indexOf(':') >= 0) s = maskLoose(s);
    return s;
  }

  function toText(input) {
    if (typeof input === 'string') return input;
    if (input == null) return '';
    if (input instanceof Error) return `${input.name}: ${input.message}`;
    if (typeof input === 'object') {
      try {
        const json = JSON.stringify(object(input));
        if (typeof json === 'string') return json;
      } catch { /* falls through to String() */ }
    }
    return String(input);
  }

  // A mask can expose a match to a rule that ran earlier ("Authorization=Basic x'..." -> "Authorization=***'..."), so the rules run until
  // the text stops changing. Masks are fixed points of every rule and each changing pass masks something, so this takes one or two passes.
  function settle(s) {
    let next = clean(s);
    for (let i = 0; next !== s && i < 3; i++) {
      s = next;
      next = clean(s);
    }
    return next;
  }

  function text(input) {
    try {
      let s = toText(input);
      if (s === '') return '';
      if (s.length > LIMIT) s = s.slice(0, LIMIT);
      s = settle(s);
      return s.length > LIMIT ? s.slice(0, LIMIT) : s;
    } catch {
      return FAILED;
    }
  }

  // ---- Objects ---------------------------------------------------------------------------------------------------
  function put(target, key, value) {
    if (key === '__proto__') Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
    else target[key] = value;
  }

  function copy(v, depth, path) {
    if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') return text(v);
    if (typeof v !== 'object') return text(v);
    if (path.indexOf(v) >= 0) return '[circular]';
    if (depth >= MAX_DEPTH) return '[...]';
    if (v instanceof Error) return { name: String(v.name), message: text(v.message) };
    if (!Array.isArray(v) && Object.prototype.toString.call(v) !== '[object Object]') return text(String(v));
    path.push(v);
    try {
      if (Array.isArray(v)) return v.slice(0, MAX_ITEMS).map(x => copy(x, depth + 1, path));
      const out = {};
      let n = 0;
      for (const key of Object.keys(v)) {
        if (++n > MAX_ITEMS) break;
        let value;
        try { value = v[key]; } catch { value = '[unreadable]'; }
        put(out, key, isSecretName(key) && value != null && value !== '' ? MASK : copy(value, depth + 1, path));
      }
      return out;
    } finally {
      path.pop();
    }
  }

  function object(value) {
    try { return copy(value, 0, []); } catch { return FAILED; }
  }

  return { MASK, LIMIT, text, url: text, object, register, forget, isSecretName };
});
