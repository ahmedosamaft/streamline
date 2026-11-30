#!/usr/bin/env node
'use strict';
/* Deterministic synthetic Xtream Codes provider for the Streamline test suites. No real service, no real credentials:
 * the only account is  username "demo" / password "demo".
 *
 *   node tests/mock/xtream-server.js --port 0 --size small|default|huge [--seed N] [--host 127.0.0.1] [--gzip] [--hostile] [--images raster]
 *
 * Provider surface (what js/app.js calls):
 *   /player_api.php?username=&password=                       user_info / server_info (bad login -> {"user_info":{"auth":0}})
 *   ... &action=get_vod_categories|get_vod_streams|get_live_categories|get_live_streams|get_series_categories|get_series
 *   ... &action=get_series_info&series_id=   &action=get_vod_info&vod_id=   (optional &category_id= filter on the lists)
 *   /movie|series|live/USER/PASS/ID.EXT                       the sample video with HTTP Range support (see below)
 *   /get.php?username=&password=&type=m3u_plus&output=ts|m3u8 M3U playlist of the same catalog
 *   /img/<vod|live|series|backdrop|episode>/ID.svg            generated posters (a few are 404, slow or multi-megabyte); SVG
 *                                                             with the title, or with --images raster a PNG body (342x513 posters)
 *                                                             on the same URL, which costs the page what a real JPEG costs
 *
 * Control surface (JSON, CORS-enabled):
 *   POST /__mock/faults   {kind,target,...} | [rules] | {rules:[...],replace:true} | {reset:true}   inject failures
 *   GET  /__mock/faults   active rules with hit counters         POST /__mock/reset   clear faults and stats
 *   GET  /__mock/info     counts, anchor titles tests can search for, categories
 *   GET  /__mock/stats    request counters, concurrent streams, recent request log (?log=N)
 *   POST /__mock/config   {maxConnections, gzip, phpJson, mediaBytesPerSec, imageCache, images, liveMode, outputFormats}
 * Fault kinds: latency, status, hang, reset, truncate, malformed, empty, wrongType, drip, body (see faults.js).
 *
 * Media: every movie/episode/channel URL, whatever its extension, returns tests/fixtures/sample.webm (VP8/Opus, ~20 s)
 * as video/webm; browsers sniff the container, so ".mp4" and ".mkv" URLs play. Live streams cannot be faked without a
 * muxer: .ts/.m3u8 also return the webm (hls.js and mpegts.js reject it quickly and the player's native step plays it),
 * so live playback is covered for UI and failure handling only, not for real HLS/TS behaviour. */

const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const { createCatalog, SIZES } = require('./catalog');
const { createFaultEngine } = require('./faults');
const images = require('./images');
const raster = require('./raster');

const CREDENTIALS = Object.freeze({ username: 'demo', password: 'demo' });
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'sample.webm');
const JSON_TYPE = 'application/json; charset=utf-8';
const LIST_ACTIONS = {
  get_vod_categories: { group: 'vod', kind: 'categories' },
  get_vod_streams: { group: 'vod', kind: 'items' },
  get_live_categories: { group: 'live', kind: 'categories' },
  get_live_streams: { group: 'live', kind: 'items' },
  get_series_categories: { group: 'series', kind: 'categories' },
  get_series: { group: 'series', kind: 'items' }
};
const STATUS_TEXT = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

const phpEscape = (s) => s.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).replace(/\//g, '\\/');

function createMockServer(options = {}) {
  const catalog = createCatalog({ size: options.size || 'default', seed: options.seed, counts: options.counts, hostile: Boolean(options.hostile) });
  const faults = createFaultEngine(catalog.seed);
  // Tests that watch for leaked secrets use their own, unmistakable login instead of demo/demo.
  const creds = options.credentials ? Object.freeze({ username: String(options.credentials.username), password: String(options.credentials.password) }) : CREDENTIALS;
  const config = {
    maxConnections: Number(options.maxConnections) || 0, // 0 = do not enforce
    gzip: Boolean(options.gzip),
    phpJson: options.phpJson !== false, // \uXXXX and \/ escapes, like the PHP panels
    mediaBytesPerSec: Number(options.mediaBytesPerSec) || 0, // 0 = unthrottled; > 0 keeps connections open for realistic overlap
    imageCache: options.imageCache !== false,
    images: options.images === 'raster' ? 'raster' : 'svg', // 'raster': PNG bodies on the same URLs (what perf runs use, see raster.js)
    cacheLists: Boolean(options.cacheLists), // generate each big list once (steadier timings for perf runs)
    liveMode: options.liveMode || 'fixture', // 'fixture' | 'fail'
    m3uContentType: options.m3uContentType || 'application/octet-stream', // what get.php sends; panels differ, some say audio/x-mpegurl
    outputFormats: options.outputFormats || ['m3u8', 'ts']
  };
  const stats = freshStats();
  const sockets = new Set();
  const contexts = new Set();
  const listCache = new Map();
  let fixture = null;
  let origin = '';

  function freshStats() {
    return { startedAt: Date.now(), total: 0, byTag: {}, activeStreams: 0, maxActiveStreams: 0, denied: 0, aborted: 0, log: [] };
  }

  const loadFixture = () => {
    if (!fixture) {
      if (!fs.existsSync(FIXTURE)) throw new Error(`Missing ${FIXTURE}. Create it with: node tests/tools/make-fixture.js`);
      fixture = fs.readFileSync(FIXTURE);
    }
    return fixture;
  };

  // ---- small helpers ----
  const jsonText = (value) => {
    const text = JSON.stringify(value);
    return config.phpJson ? phpEscape(text) : text;
  };
  const jsonSpec = (value, emptyBody = '[]') => ({ status: 200, type: JSON_TYPE, buffer: Buffer.from(jsonText(value)), emptyBody });

  const arraySpec = (count, itemAt, keep) => ({
    status: 200,
    type: JSON_TYPE,
    emptyBody: '[]',
    async produce(write) {
      let batch = [];
      let first = true;
      const flush = async () => {
        const text = batch.join(',');
        batch = [];
        await write((first ? '[' : ',') + (config.phpJson ? phpEscape(text) : text));
        first = false;
      };
      for (let i = 0; i < count; i++) {
        const item = itemAt(i);
        if (keep && !keep(item)) continue;
        batch.push(JSON.stringify(item));
        if (batch.length >= 250) await flush();
      }
      if (batch.length) await flush();
      await write(first ? '[]' : ']');
    }
  });

  const textSpec = (status, body, type = 'text/plain; charset=utf-8') => ({ status, type, buffer: Buffer.from(body) });

  async function collect(spec) {
    if (spec.buffer) return spec.buffer;
    const parts = [];
    await spec.produce(async (chunk) => { parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
    return Buffer.concat(parts);
  }

  const makeWrite = (res) => (chunk) => new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve();
    if (res.write(chunk)) return resolve();
    const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
    res.once('drain', done);
    res.once('close', done);
  });

  // ---- request context: abort-aware waiting ----
  function makeContext(req, res, pathname, tags) {
    const ctx = { req, res, pathname, tags, aborted: false, waiters: new Set(), faults: [], start: Date.now(), stream: false };
    const abort = () => {
      if (ctx.aborted) return;
      ctx.aborted = true;
      for (const wake of ctx.waiters) wake();
      ctx.waiters.clear();
    };
    ctx.abort = abort;
    ctx.sleep = (ms) => new Promise((resolve) => {
      if (ctx.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() { clearTimeout(timer); ctx.waiters.delete(done); resolve(); }
      ctx.waiters.add(done);
    });
    ctx.forever = () => new Promise((resolve) => { if (ctx.aborted) resolve(); else ctx.waiters.add(resolve); });
    res.on('close', () => {
      if (!res.writableFinished) { stats.aborted++; abort(); }
      if (ctx.stream) stats.activeStreams = Math.max(0, stats.activeStreams - 1);
      contexts.delete(ctx);
      record(ctx);
    });
    contexts.add(ctx);
    return ctx;
  }

  function record(ctx) {
    const entry = {
      t: ctx.start - stats.startedAt,
      ms: Date.now() - ctx.start,
      m: ctx.req.method,
      p: ctx.pathname + (ctx.action && ctx.action !== 'auth' ? `?action=${ctx.action}` : ''),
      s: ctx.res.statusCode,
      range: ctx.req.headers.range || undefined,
      ua: (ctx.req.headers['user-agent'] || '').slice(0, 48),
      fault: ctx.faults.length ? ctx.faults.join(',') : undefined,
      aborted: ctx.aborted && !ctx.res.writableFinished ? true : undefined
    };
    stats.log.push(entry);
    if (stats.log.length > 500) stats.log.shift();
  }

  // ---- delivery (faults are applied here, uniformly for every kind of response) ----
  async function deliver(ctx, spec, extra = {}) {
    const { req, res } = ctx;
    if (res.destroyed) return;
    const rules = faults.resolve(ctx.tags, ctx.pathname);
    ctx.faults = rules.map((r) => r.kind);
    let delay = 0;
    let terminal = null;
    for (const rule of rules) {
      if (rule.kind === 'latency') delay += faults.jitter(rule);
      else if (!terminal) terminal = rule;
    }
    if (delay) await ctx.sleep(delay);
    if (ctx.aborted) return;

    let body = null; // set when a fault needs the whole payload in memory
    let truncateAt = -1;
    let drip = 0;
    if (terminal) {
      switch (terminal.kind) {
        case 'hang':
          if (terminal.ms) await ctx.sleep(terminal.ms);
          else { await ctx.forever(); return; }
          if (ctx.aborted) return;
          break;
        case 'reset':
          req.socket.destroy();
          return;
        case 'status': {
          const code = terminal.status || 500;
          const headers = code === 429 || code === 503 ? { 'Retry-After': '1' } : {};
          spec = { ...textSpec(code, terminal.body != null ? String(terminal.body) : `${code} ${STATUS_TEXT[code] || 'Error'}`, terminal.contentType), headers };
          if (terminal.contentType) spec.type = terminal.contentType;
          break;
        }
        case 'body':
          spec = textSpec(terminal.status || 200, terminal.body != null ? String(terminal.body) : '', terminal.contentType || 'text/html; charset=utf-8');
          break;
        case 'empty':
          spec = { status: 200, type: spec.type, buffer: Buffer.from(spec.emptyBody != null ? spec.emptyBody : '[]') };
          break;
        case 'wrongType':
          spec = { ...spec, type: terminal.contentType || 'text/html; charset=utf-8' };
          break;
        case 'malformed': {
          const text = (await collect(spec)).toString('utf8');
          spec = { ...spec, buffer: Buffer.from(`${text.slice(0, Math.max(1, Math.floor(text.length * 0.6)))}<<<not-json`), headers: undefined };
          break;
        }
        case 'truncate':
          body = await collect(spec);
          truncateAt = terminal.bytes != null ? Math.min(terminal.bytes, body.length) : Math.floor(body.length * (terminal.fraction != null ? terminal.fraction : 0.5));
          break;
        case 'drip':
          body = await collect(spec);
          drip = terminal.bytesPerSec || 2048;
          break;
        default:
          break;
      }
    }
    if (ctx.aborted || res.destroyed) return;

    const headers = { 'Content-Type': spec.type, ...(spec.headers || {}) };
    if (extra.cache) headers['Cache-Control'] = 'public, max-age=3600';
    const gzip = config.gzip && !body && !spec.noGzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && /json|text|xml|svg/.test(spec.type) && req.method !== 'HEAD';
    if (gzip) headers['Content-Encoding'] = 'gzip';

    if (body || spec.buffer) {
      const data = body || spec.buffer;
      if (!gzip) headers['Content-Length'] = data.length;
      res.writeHead(spec.status, headers);
      if (req.method === 'HEAD') return void res.end();
      if (truncateAt >= 0) {
        res.write(data.subarray(0, truncateAt), () => req.socket.destroy());
        return;
      }
      const rate = drip || extra.rate || 0;
      if (rate > 0) return void (await paced(ctx, data, rate));
      if (gzip) return void zlib.gzip(data, (err, packed) => res.end(err ? data : packed));
      return void res.end(data);
    }

    res.writeHead(spec.status, headers);
    if (req.method === 'HEAD') return void res.end();
    if (gzip) {
      const gz = zlib.createGzip();
      gz.pipe(res);
      const writeGz = (chunk) => new Promise((resolve) => (gz.write(chunk) ? resolve() : gz.once('drain', resolve)));
      await spec.produce(writeGz);
      gz.end();
      return;
    }
    await spec.produce(makeWrite(res));
    res.end();
  }

  async function paced(ctx, data, bytesPerSec) {
    const { res } = ctx;
    const step = Math.max(1, Math.ceil(bytesPerSec / 10));
    for (let at = 0; at < data.length && !ctx.aborted && !res.destroyed; at += step) {
      await makeWrite(res)(data.subarray(at, at + step));
      await ctx.sleep(100);
    }
    if (!ctx.aborted && !res.destroyed) res.end();
  }

  // ---- routes ----
  function credentialsOk(user, pass) {
    return user === creds.username && pass === creds.password;
  }

  function userInfo() {
    const now = Math.floor(Date.now() / 1000);
    return {
      user_info: {
        username: creds.username,
        password: creds.password,
        message: 'Streamline mock provider',
        auth: 1,
        status: 'Active',
        exp_date: '1893456000',
        is_trial: '0',
        active_cons: String(stats.activeStreams),
        created_at: '1640995200',
        max_connections: String(config.maxConnections || 2),
        allowed_output_formats: config.outputFormats
      },
      server_info: {
        url: '127.0.0.1',
        port: String(new URL(origin).port),
        https_port: '443',
        server_protocol: 'http',
        rtmp_port: '8880',
        timezone: 'UTC',
        timestamp_now: now,
        time_now: new Date(now * 1000).toISOString().replace('T', ' ').slice(0, 19)
      }
    };
  }

  function apiSpec(action, params, base) {
    const list = LIST_ACTIONS[action];
    if (action === 'auth') return jsonSpec(userInfo(), '[]');
    if (list && list.kind === 'categories') return jsonSpec(catalog.categoryList(list.group));
    if (list && list.kind === 'items') {
      const ctx = { base };
      const itemAt = { vod: (i) => catalog.vodItem(i, ctx), live: (i) => catalog.liveItem(i, ctx), series: (i) => catalog.seriesItem(i, ctx) }[list.group];
      const wanted = params.get('category_id');
      return arraySpec(catalog.counts[list.group], itemAt, wanted ? (it) => String(it.category_id) === wanted : null);
    }
    if (action === 'get_series_info') {
      const info = catalog.seriesInfo(params.get('series_id'), { base });
      return info ? jsonSpec(info, '{"seasons":[],"info":[],"episodes":[]}') : jsonSpec({ seasons: [], info: [], episodes: [] }, '[]');
    }
    if (action === 'get_vod_info') {
      const i = catalog.indexOf('vod', params.get('vod_id'));
      return i < 0 ? jsonSpec({ info: [], movie_data: [] }, '[]') : jsonSpec(catalog.vodInfo(i, { base }), '{"info":[],"movie_data":[]}');
    }
    if (action === 'get_short_epg' || action === 'get_simple_data_table') return jsonSpec({ epg_listings: [] }, '{"epg_listings":[]}');
    return jsonSpec([], '[]');
  }

  /** With config.cacheLists the big lists are generated once and replayed from memory, like a provider's own cache. */
  async function cachedList(action, base, spec) {
    const key = `${action}|${base}|${config.phpJson}`;
    let buffer = listCache.get(key);
    if (!buffer) {
      buffer = await collect(spec);
      listCache.set(key, buffer);
    }
    return { status: 200, type: JSON_TYPE, buffer, emptyBody: '[]' };
  }

  function m3uSpec(params, base) {
    const ext = params.get('output') === 'm3u8' ? 'm3u8' : 'ts';
    const u = creds.username;
    const p = creds.password;
    const cat = (kind, id) => (catalog.categories[kind].find((c) => String(c.id) === String(id)) || { name: kind }).name;
    const line = (name, logo, group, url) => `#EXTINF:-1 tvg-id="" tvg-name="${name.replace(/"/g, "'")}" tvg-logo="${logo || ''}" group-title="${group}",${name.replace(/[\r\n]+/g, ' ')}\n${url}\n`;
    return {
      status: 200,
      type: config.m3uContentType,
      async produce(write) {
        const ctx = { base };
        await write('#EXTM3U\n');
        for (let i = 0; i < catalog.counts.live; i += 200) {
          let out = '';
          for (let k = i; k < Math.min(i + 200, catalog.counts.live); k++) {
            const it = catalog.liveItem(k, ctx);
            out += line(it.name, it.stream_icon, cat('live', it.category_id), `${base}/live/${u}/${p}/${it.stream_id}.${ext}`);
          }
          await write(out);
        }
        for (let i = 0; i < catalog.counts.vod; i += 200) {
          let out = '';
          for (let k = i; k < Math.min(i + 200, catalog.counts.vod); k++) {
            const it = catalog.vodItem(k, ctx);
            out += line(it.name, it.stream_icon, cat('vod', it.category_id), `${base}/movie/${u}/${p}/${it.stream_id}.${it.container_extension}`);
          }
          await write(out);
        }
        // Series are expanded into episode lines; very large providers only contribute their first 1500 series.
        const seriesCount = Math.min(catalog.counts.series, 1500);
        for (let i = 0; i < seriesCount; i++) {
          const s = catalog.seriesItem(i, ctx);
          const info = catalog.seriesInfo(s.series_id, ctx);
          let out = '';
          const eps = Array.isArray(info.episodes) ? info.episodes.flat() : Object.values(info.episodes).flat();
          for (const e of eps) {
            const code = `S${String(e.season).padStart(2, '0')}E${String(e.episode_num).padStart(2, '0')}`;
            out += line(`${s.name} ${code}`, s.cover, cat('series', s.category_id), `${base}/series/${u}/${p}/${e.id}.${e.container_extension}`);
          }
          if (out) await write(out);
        }
      }
    };
  }

  function mediaSpec(req, type) {
    const data = loadFixture();
    if (type === 'live' && config.liveMode === 'fail') return textSpec(404, 'Stream not available');
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    const base = { type: 'video/webm', noGzip: true };
    if (!range || (range[1] === '' && range[2] === '')) {
      return { ...base, status: 200, buffer: data, headers: { 'Accept-Ranges': 'bytes' } };
    }
    let start;
    let end;
    if (range[1] === '') {
      start = Math.max(0, data.length - Number(range[2]));
      end = data.length - 1;
    } else {
      start = Number(range[1]);
      end = range[2] === '' ? data.length - 1 : Math.min(Number(range[2]), data.length - 1);
    }
    if (start >= data.length || start > end) {
      return { ...base, status: 416, buffer: Buffer.alloc(0), headers: { 'Content-Range': `bytes */${data.length}`, 'Accept-Ranges': 'bytes' } };
    }
    return { ...base, status: 206, buffer: data.subarray(start, end + 1), headers: { 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Accept-Ranges': 'bytes' } };
  }

  function imageSpec(kind, id) {
    const title = catalog.titleOf(kind, id);
    if (!title) return textSpec(404, 'Not found');
    const cls = kind === 'vod' || kind === 'series' || kind === 'live' ? catalog.imageClass(kind, id) : 'ok';
    if (cls === 'missing') return textSpec(404, 'Not found');
    if (config.images === 'raster') return { status: 200, type: 'image/png', noGzip: true, buffer: raster.png({ kind, id, huge: cls === 'huge' }), cls };
    const markup = images.svg({ kind, id, title });
    if (cls === 'huge') {
      return { status: 200, type: 'image/svg+xml', noGzip: true, async produce(write) { for (const chunk of images.hugeChunks(markup)) await write(chunk); } };
    }
    return { status: 200, type: 'image/svg+xml', buffer: Buffer.from(markup), cls };
  }

  function hasRange(req) { return Boolean(req.headers.range); }

  async function route(req, res) {
    const url = new URL(req.url, 'http://mock');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { pathname = url.pathname; }
    const params = url.searchParams;
    const base = origin;
    const tags = new Set(['*']);

    if (pathname === '/player_api.php') {
      const action = params.get('action') || 'auth';
      tags.add('api').add('player_api').add(action);
      if (LIST_ACTIONS[action]) tags.add(LIST_ACTIONS[action].group);
      const ctx = makeContext(req, res, pathname, tags);
      ctx.action = action;
      if (!credentialsOk(params.get('username'), params.get('password'))) return deliver(ctx, jsonSpec({ user_info: { auth: 0 } }, '[]'));
      let spec = apiSpec(action, params, base);
      if (config.cacheLists && spec.produce && !params.get('category_id')) spec = await cachedList(action, base, spec);
      return deliver(ctx, spec);
    }

    if (pathname === '/get.php') {
      tags.add('m3u').add('get.php');
      const ctx = makeContext(req, res, pathname, tags);
      if (!credentialsOk(params.get('username'), params.get('password'))) return deliver(ctx, textSpec(403, 'Forbidden'));
      return deliver(ctx, m3uSpec(params, base));
    }

    const media = /^\/(movie|series|live)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (media) {
      tags.add('stream').add('media').add(media[1]);
      const ctx = makeContext(req, res, pathname, tags);
      if (!credentialsOk(media[2], media[3])) return deliver(ctx, textSpec(403, 'Forbidden'));
      if (config.maxConnections > 0 && stats.activeStreams >= config.maxConnections && !hasRange(req)) {
        stats.denied++;
        return deliver(ctx, textSpec(403, 'Maximum connections reached'));
      }
      ctx.stream = true;
      stats.activeStreams++;
      stats.maxActiveStreams = Math.max(stats.maxActiveStreams, stats.activeStreams);
      return deliver(ctx, mediaSpec(req, media[1]), { rate: config.mediaBytesPerSec });
    }

    const img = /^\/img\/(vod|live|series|backdrop|episode)\/(\d+)\.svg$/.exec(pathname);
    if (img) {
      tags.add('img').add(img[1]);
      const ctx = makeContext(req, res, pathname, tags);
      const spec = imageSpec(img[1], img[2]);
      if (spec.cls === 'slow') await ctx.sleep(1200 + (Number(img[2]) % 5) * 600);
      return deliver(ctx, spec, { cache: config.imageCache });
    }

    if (pathname === '/xmltv.php') {
      tags.add('epg');
      return deliver(makeContext(req, res, pathname, tags), textSpec(200, '<?xml version="1.0" encoding="UTF-8"?><tv generator-info-name="streamline-mock"></tv>', 'application/xml'));
    }

    if (pathname === '/ping' || pathname === '/') {
      return deliver(makeContext(req, res, pathname, new Set(['*', 'misc'])), textSpec(200, pathname === '/ping' ? 'ok' : 'Streamline mock Xtream provider. See tests/mock/xtream-server.js'));
    }
    return deliver(makeContext(req, res, pathname, new Set(['*', 'misc'])), textSpec(404, 'Not found'));
  }

  // ---- control endpoints ----
  const readJson = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (c) => { size += c.length; if (size > 1 << 20) reject(new Error('Body too large')); else parts.push(c); });
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8').trim();
      try { resolve(text ? JSON.parse(text) : {}); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });

  function reply(res, status, value) {
    const body = Buffer.from(JSON.stringify(value, null, 1));
    res.writeHead(status, { 'Content-Type': JSON_TYPE, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  }

  async function control(req, res, pathname, url) {
    try {
      if (pathname === '/__mock/info') {
        return reply(res, 200, {
          ok: true,
          url: origin,
          size: catalog.size,
          seed: catalog.seed,
          counts: catalog.counts,
          credentials: creds,
          categories: { vod: catalog.categories.vod.map((c) => c.name), series: catalog.categories.series.map((c) => c.name), live: catalog.categories.live.map((c) => c.name) },
          defaults: { vodGroup: '2026 Arabic | عربي', seriesGroup: 'EG | مسلسلات مصرية' },
          known: catalog.known,
          config,
          faultKinds: faults.KINDS,
          faultTargets: faults.TARGETS_HELP
        });
      }
      if (pathname === '/__mock/stats') {
        if (req.method === 'POST') { Object.assign(stats, freshStats()); return reply(res, 200, { ok: true }); }
        const n = Math.max(0, Math.min(500, Number(url.searchParams.get('log')) || 0));
        const byPath = {};
        for (const e of stats.log) {
          const key = e.p.replace(/^\/(movie|series|live)\/.*/, '/$1/*').replace(/^\/img\/(\w+)\/.*/, '/img/$1/*');
          byPath[key] = (byPath[key] || 0) + 1;
        }
        return reply(res, 200, { total: stats.log.length, activeStreams: stats.activeStreams, maxActiveStreams: stats.maxActiveStreams, denied: stats.denied, aborted: stats.aborted, byPath, log: n ? stats.log.slice(-n) : undefined });
      }
      if (pathname === '/__mock/config') {
        if (req.method === 'POST') {
          const body = await readJson(req);
          for (const key of Object.keys(config)) if (body[key] !== undefined) config[key] = body[key];
        }
        return reply(res, 200, { ok: true, config });
      }
      if (pathname === '/__mock/reset' || (pathname === '/__mock/faults' && (req.method === 'DELETE'))) {
        faults.reset();
        if (pathname === '/__mock/reset') Object.assign(stats, freshStats());
        return reply(res, 200, { ok: true, rules: [] });
      }
      if (pathname === '/__mock/faults') {
        if (req.method === 'POST') {
          const rules = faults.configure(await readJson(req));
          return reply(res, 200, { ok: true, rules });
        }
        return reply(res, 200, { ok: true, rules: faults.list() });
      }
      return reply(res, 404, { ok: false, error: 'Unknown control endpoint' });
    } catch (err) {
      return reply(res, 400, { ok: false, error: String(err.message || err) });
    }
  }

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    req.on('error', () => {});
    res.on('error', () => {});
    stats.total++;
    if (req.method === 'OPTIONS') { res.writeHead(204); return void res.end(); }
    const pathname = (req.url || '').split('?')[0];
    const work = pathname.startsWith('/__mock/') ? control(req, res, pathname, new URL(req.url, 'http://mock')) : route(req, res);
    work.catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': JSON_TYPE });
        res.end(JSON.stringify({ error: String(err && err.message || err) }));
      } else res.destroy();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    server,
    catalog,
    faults,
    config,
    stats,
    CREDENTIALS: creds,
    get url() { return origin; },
    /** API and playlist requests being served right now (media and images excluded): zero means the app is not waiting for the provider. */
    pending: () => [...contexts].filter((c) => c.tags && (c.tags.has('api') || c.tags.has('m3u'))).length,
    /** Builds the cached big lists up front (cacheLists) so the first app boot is not charged for generating them. */
    async prewarm() {
      config.cacheLists = true;
      for (const action of ['get_vod_streams', 'get_series', 'get_live_streams']) await cachedList(action, origin, apiSpec(action, new URLSearchParams(), origin));
    },
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const { port: actual } = server.address();
          origin = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actual}`;
          resolve({ url: origin, port: actual, host });
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        for (const ctx of [...contexts]) ctx.abort();
        server.close(() => resolve());
        server.closeAllConnections?.();
        for (const s of sockets) s.destroy();
      });
    }
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const size = args.size || 'default';
  if (!SIZES[size]) {
    console.error(`Unknown --size "${size}" (use ${Object.keys(SIZES).join(', ')})`);
    process.exit(2);
  }
  const mock = createMockServer({ size, seed: args.seed ? Number(args.seed) : undefined, gzip: Boolean(args.gzip), hostile: Boolean(args.hostile), images: args.images, maxConnections: args['max-connections'] });
  mock.listen(args.port === undefined ? 0 : Number(args.port), args.host || '127.0.0.1').then(({ url, port }) => {
    const c = mock.catalog.counts;
    console.log(`Streamline mock Xtream provider on ${url}  size=${size} (${c.vod} movies, ${c.series} series, ${c.live} channels)  login demo / demo`);
    console.log(`MOCK_READY ${JSON.stringify({ url, port, size })}`);
  });
  const stop = () => mock.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createMockServer, CREDENTIALS, FIXTURE, SIZES };
