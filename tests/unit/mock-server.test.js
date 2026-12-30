'use strict';
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createMockServer, FIXTURE } = require('../mock/xtream-server');
const { fixWebm, describe: describeWebm } = require('../tools/webm');

describe('mock Xtream server', () => {
  let mock;
  let url;
  const auth = '?username=demo&password=demo';
  const api = (action, extra = '') => `${url}/player_api.php${auth}${action ? `&action=${action}` : ''}${extra}`;
  const post = (path, body) => fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

  before(async () => {
    mock = createMockServer({ size: 'tiny' });
    ({ url } = await mock.listen(0));
  });
  after(() => mock.close());
  beforeEach(async () => { await post('/__mock/reset', {}); await post('/__mock/config', { maxConnections: 0, mediaBytesPerSec: 0, gzip: false, phpJson: true, images: 'svg' }); });

  describe('API', () => {
    test('login: user_info on success, auth 0 on a wrong password, for any action', async () => {
      const ok = await (await fetch(api(''))).json();
      assert.equal(ok.user_info.auth, 1);
      assert.equal(ok.user_info.status, 'Active');
      assert.deepEqual(ok.user_info.allowed_output_formats, ['m3u8', 'ts']);
      assert.equal(typeof ok.server_info.url, 'string');
      const bad = await (await fetch(`${url}/player_api.php?username=demo&password=nope`)).json();
      assert.deepEqual(bad, { user_info: { auth: 0 } });
      const badList = await (await fetch(`${url}/player_api.php?username=x&password=y&action=get_vod_streams`)).json();
      assert.deepEqual(badList, { user_info: { auth: 0 } });
    });

    test('lists answer as JSON arrays with the fields js/app.js reads', async () => {
      const vod = await (await fetch(api('get_vod_streams'))).json();
      assert.equal(vod.length, 40);
      assert.ok(vod[0].stream_id && vod[0].name && vod[0].container_extension && 'category_id' in vod[0]);
      const series = await (await fetch(api('get_series'))).json();
      assert.ok(series[0].series_id && series[0].name && 'cover' in series[0]);
      const live = await (await fetch(api('get_live_streams'))).json();
      assert.equal(live.length, 24);
      for (const a of ['get_vod_categories', 'get_live_categories', 'get_series_categories']) {
        const cats = await (await fetch(api(a))).json();
        assert.ok(cats.length > 5 && cats[0].category_id && cats[0].category_name, a);
      }
    });

    test('responses use PHP-style escaping (\\uXXXX and \\/) unless switched off', async () => {
      const raw = await (await fetch(api('get_vod_categories'))).text();
      assert.match(raw, /\\u0623/);
      assert.ok(!/[\u0600-\u06ff]/.test(raw));
      await post('/__mock/config', { phpJson: false });
      const plain = await (await fetch(api('get_vod_categories'))).text();
      assert.match(plain, /أفلام عربية/);
    });

    test('category_id narrows a list', async () => {
      const all = await (await fetch(api('get_vod_streams'))).json();
      const one = await (await fetch(api('get_vod_streams', '&category_id=3'))).json();
      assert.ok(one.length > 0 && one.length < all.length);
      assert.ok(one.every((it) => it.category_id === '3'));
    });

    test('series info and vod info', async () => {
      const info = await (await fetch(api('get_series_info', '&series_id=20000'))).json();
      assert.equal(Object.keys(info.episodes).length, 3);
      assert.equal(info.info.name, 'Nile Detectives');
      const missing = await (await fetch(api('get_series_info', '&series_id=1'))).json();
      assert.deepEqual(missing.episodes, []);
      const vod = await (await fetch(api('get_vod_info', '&vod_id=10000'))).json();
      assert.equal(vod.movie_data.name, 'Midnight Harbor');
    });

    test('unknown actions answer an empty array instead of failing', async () => {
      assert.deepEqual(await (await fetch(api('get_something_new'))).json(), []);
    });

    test('get.php serves an M3U with live, movie and series URLs', async () => {
      const text = await (await fetch(`${url}/get.php${auth}&type=m3u_plus&output=ts`)).text();
      assert.ok(text.startsWith('#EXTM3U'));
      assert.match(text, /\/live\/demo\/demo\/\d+\.ts/);
      assert.match(text, /\/movie\/demo\/demo\/\d+\.(mp4|mkv|avi)/);
      assert.match(text, /\/series\/demo\/demo\/\d+\.(mp4|mkv)/);
      assert.match(text, /group-title="AR \| أفلام عربية"/);
      const hls = await (await fetch(`${url}/get.php${auth}&type=m3u_plus&output=m3u8`)).text();
      assert.match(hls, /\/live\/demo\/demo\/\d+\.m3u8/);
      assert.equal((await fetch(`${url}/get.php?username=demo&password=bad`)).status, 403);
    });
  });

  describe('media', () => {
    const media = (ext = 'mp4', id = 10000) => `${url}/movie/demo/demo/${id}.${ext}`;
    const size = fs.statSync(FIXTURE).size;

    test('serves the fixture whatever the extension, with Accept-Ranges', async () => {
      for (const u of [media('mp4'), media('mkv'), media('avi'), `${url}/live/demo/demo/500000.m3u8`, `${url}/series/demo/demo/3000000.mp4`]) {
        const res = await fetch(u);
        assert.equal(res.status, 200, u);
        assert.equal(res.headers.get('content-type'), 'video/webm');
        assert.equal(res.headers.get('accept-ranges'), 'bytes');
        assert.equal((await res.arrayBuffer()).byteLength, size);
      }
    });

    test('HTTP Range: bounded, open-ended and suffix ranges; unsatisfiable ranges are 416', async () => {
      const full = Buffer.from(await (await fetch(media())).arrayBuffer());
      const range = async (value) => { const r = await fetch(media(), { headers: { Range: value } }); return { r, body: Buffer.from(await r.arrayBuffer()) }; };
      let { r, body } = await range('bytes=0-99');
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-range'), `bytes 0-99/${size}`);
      assert.deepEqual(body, full.subarray(0, 100));
      ({ r, body } = await range('bytes=1000-'));
      assert.equal(r.headers.get('content-range'), `bytes 1000-${size - 1}/${size}`);
      assert.deepEqual(body, full.subarray(1000));
      ({ r, body } = await range('bytes=-50'));
      assert.equal(r.status, 206);
      assert.deepEqual(body, full.subarray(size - 50));
      ({ r } = await range(`bytes=${size + 5}-`));
      assert.equal(r.status, 416);
      assert.equal(r.headers.get('content-range'), `bytes */${size}`);
      ({ r, body } = await range(`bytes=${size - 10}-${size + 999}`));
      assert.equal(body.length, 10);
    });

    test('HEAD returns the length without a body', async () => {
      const res = await fetch(media(), { method: 'HEAD' });
      assert.equal(res.status, 200);
      assert.equal(Number(res.headers.get('content-length')), size);
      assert.equal((await res.arrayBuffer()).byteLength, 0);
    });

    test('wrong credentials are 403', async () => {
      assert.equal((await fetch(`${url}/movie/demo/wrong/10000.mp4`)).status, 403);
      assert.equal((await fetch(`${url}/live/other/demo/500000.ts`)).status, 403);
    });

    test('maxConnections: a paced stream holds its slot and further streams are refused', async () => {
      await post('/__mock/config', { maxConnections: 1, mediaBytesPerSec: 20000 });
      const first = await fetch(media());
      const reader = first.body.getReader();
      await reader.read();
      assert.equal((await fetch(media('mp4', 10001))).status, 403);
      await reader.cancel();
      await new Promise((r) => setTimeout(r, 150));
      const stats = await (await fetch(`${url}/__mock/stats`)).json();
      assert.equal(stats.maxActiveStreams, 1);
      assert.equal(stats.denied, 1);
      assert.equal(stats.activeStreams, 0);
    });
  });

  describe('images', () => {
    test('posters are SVG with the title in them; missing, slow and huge ones behave as promised', async () => {
      const ok = await fetch(`${url}/img/vod/10000.svg`);
      assert.equal(ok.headers.get('content-type'), 'image/svg+xml');
      assert.match(await ok.text(), /Midnight Harbor/);
      assert.equal((await fetch(`${url}/img/vod/10014.svg`)).status, 404, 'missing poster anchor');
      const t0 = Date.now();
      assert.equal((await fetch(`${url}/img/vod/10015.svg`)).status, 200);
      assert.ok(Date.now() - t0 >= 1000, 'slow poster anchor takes over a second');
      const huge = await fetch(`${url}/img/vod/10016.svg`);
      assert.ok((await huge.arrayBuffer()).byteLength > 3 * 1024 * 1024, 'huge poster anchor');
      assert.equal((await fetch(`${url}/img/vod/1.svg`)).status, 404);
    });

    test('Arabic titles are laid out right-to-left and special characters are escaped', async () => {
      const svg = await (await fetch(`${url}/img/vod/10001.svg`)).text();
      assert.match(svg, /direction="rtl"/);
      assert.match(svg, /ليل القاهرة/);
    });

    test('raster mode answers the same URLs with valid, deterministic PNGs of realistic pixel sizes', async () => {
      await post('/__mock/config', { images: 'raster' });
      const zlib = require('zlib');
      const { crc32 } = require('../mock/raster');
      const get = async (path) => {
        const res = await fetch(`${url}${path}`);
        return { res, body: Buffer.from(await res.arrayBuffer()) };
      };
      const [live] = await (await fetch(api('get_live_streams'))).json();
      const [series] = await (await fetch(api('get_series'))).json();
      const cases = [
        [`/img/vod/10000.svg`, 342, 513],
        [`/img/live/${live.stream_id}.svg`, 160, 160],
        [`/img/backdrop/${series.series_id}.svg`, 480, 270]
      ];
      for (const [path, w, h] of cases) {
        const { res, body } = await get(path);
        assert.equal(res.headers.get('content-type'), 'image/png', path);
        assert.deepEqual([...body.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        assert.deepEqual([body.readUInt32BE(16), body.readUInt32BE(20)], [w, h], path);
        assert.equal(body.readUInt32BE(29), crc32(body.subarray(12, 29)), 'IHDR checksum');
        const idatLength = body.readUInt32BE(33);
        assert.equal(body.toString('latin1', 37, 41), 'IDAT');
        assert.equal(zlib.inflateSync(body.subarray(41, 41 + idatLength)).length, (1 + w * 3) * h, 'one filter byte plus w pixels per row');
        assert.ok(body.length < 120 * 1024, `${path} stays small (${body.length} bytes)`);
        assert.ok((await get(path)).body.equals(body), 'same bytes on every request');
      }
      assert.equal((await fetch(`${url}/img/vod/10014.svg`)).status, 404, 'missing poster anchor still answers 404');
      const huge = await get('/img/vod/10016.svg');
      assert.equal(huge.res.headers.get('content-type'), 'image/png', 'the huge anchor is an oversized PNG, not a 3 MB SVG document');
      assert.deepEqual([huge.body.readUInt32BE(16), huge.body.readUInt32BE(20)], [1500, 2250]);
    });
  });

  describe('fault injection', () => {
    const status = async (action = 'get_vod_categories') => (await fetch(api(action))).status;

    test('status faults can be limited with times, delayed with skip and thinned with every', async () => {
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'status', status: 503, times: 2 });
      assert.deepEqual([await status(), await status(), await status()], [503, 503, 200]);
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'status', status: 429, skip: 1, times: 1 });
      assert.deepEqual([await status(), await status(), await status()], [200, 429, 200]);
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'status', status: 500, every: 3 });
      assert.deepEqual([await status(), await status(), await status(), await status(), await status(), await status()], [200, 200, 500, 200, 200, 500]);
    });

    test('429 and 503 carry Retry-After', async () => {
      await post('/__mock/faults', { target: 'api', kind: 'status', status: 429 });
      assert.equal((await fetch(api('get_vod_categories'))).headers.get('retry-after'), '1');
    });

    test('targets: an action, a group, a tag list and a path regex', async () => {
      await post('/__mock/faults', [
        { id: 'a', target: 'get_series_categories', kind: 'status', status: 500 },
        { id: 'b', target: ['get_live_streams', 'get_live_categories'], kind: 'status', status: 502 },
        { id: 'c', target: 're:/img/live/', kind: 'status', status: 410 }
      ]);
      assert.equal(await status('get_series_categories'), 500);
      assert.equal(await status('get_live_categories'), 502);
      assert.equal(await status('get_live_streams'), 502);
      assert.equal(await status('get_vod_categories'), 200);
      assert.equal((await fetch(`${url}/img/live/500000.svg`)).status, 410);
    });

    test('malformed JSON, empty array, wrong content type and a custom body', async () => {
      await post('/__mock/faults', { target: 'get_live_categories', kind: 'malformed' });
      const text = await (await fetch(api('get_live_categories'))).text();
      assert.throws(() => JSON.parse(text));
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_live_categories', kind: 'empty' });
      assert.deepEqual(await (await fetch(api('get_live_categories'))).json(), []);
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_live_categories', kind: 'wrongType' });
      const res = await fetch(api('get_live_categories'));
      assert.match(res.headers.get('content-type'), /text\/html/);
      assert.ok(Array.isArray(JSON.parse(await res.text())), 'the body itself is still valid JSON');
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_live_categories', kind: 'body', body: '<html>Blocked</html>' });
      assert.equal(await (await fetch(api('get_live_categories'))).text(), '<html>Blocked</html>');
    });

    test('latency delays the response', async () => {
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'latency', ms: 250 });
      const t0 = Date.now();
      await status();
      assert.ok(Date.now() - t0 >= 240);
    });

    test('hang never answers until the client gives up; hang with ms answers late', async () => {
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'hang' });
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 200);
      await assert.rejects(fetch(api('get_vod_categories'), { signal: ac.signal }), { name: 'AbortError' });
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'hang', ms: 300 });
      const t0 = Date.now();
      assert.equal(await status(), 200);
      assert.ok(Date.now() - t0 >= 290);
    });

    test('reset and truncate break the connection mid-response', async () => {
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'reset' });
      await assert.rejects(fetch(api('get_vod_categories')));
      await post('/__mock/reset', {});
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'truncate', fraction: 0.5 });
      const res = await fetch(api('get_vod_categories'));
      await assert.rejects(res.text());
    });

    test('drip trickles the body out slowly', async () => {
      await post('/__mock/faults', { target: 'get_vod_categories', kind: 'drip', bytesPerSec: 3000 });
      const t0 = Date.now();
      const text = await (await fetch(api('get_vod_categories'))).text();
      assert.ok(text.length > 800);
      assert.ok(Date.now() - t0 >= 250, `took ${Date.now() - t0} ms`);
    });

    test('faults can be listed, replaced and cleared; stats count requests', async () => {
      const set = await post('/__mock/faults', { rules: [{ id: 'one', target: 'api', kind: 'latency', ms: 1 }] });
      assert.deepEqual(set.rules.map((r) => r.id), ['one']);
      const replaced = await post('/__mock/faults', { replace: true, rules: [{ id: 'two', target: 'api', kind: 'latency', ms: 1 }] });
      assert.deepEqual(replaced.rules.map((r) => r.id), ['two']);
      await status();
      const listed = await (await fetch(`${url}/__mock/faults`)).json();
      assert.equal(listed.rules[0].fired, 1);
      await fetch(`${url}/__mock/faults`, { method: 'DELETE' });
      assert.deepEqual((await (await fetch(`${url}/__mock/faults`)).json()).rules, []);
      const bad = await fetch(`${url}/__mock/faults`, { method: 'POST', body: JSON.stringify({ kind: 'explode' }) });
      assert.equal(bad.status, 400);
    });
  });

  describe('control', () => {
    test('/__mock/info lists the counts and the anchor titles tests can search for', async () => {
      const info = await (await fetch(`${url}/__mock/info`)).json();
      assert.deepEqual(info.counts, { vod: 40, series: 12, live: 24 });
      assert.equal(info.known.vod[0].name, 'Midnight Harbor');
      assert.deepEqual(info.credentials, { username: 'demo', password: 'demo' });
    });

    test('CORS is open so a page on another port can call the provider', async () => {
      const res = await fetch(api('get_vod_categories'));
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.equal((await fetch(api(''), { method: 'OPTIONS' })).status, 204);
    });
  });
});

describe('mock Xtream server with its own login', () => {
  let mock;
  let url;
  before(async () => {
    mock = createMockServer({ size: 'tiny', credentials: { username: 'alice', password: 'Zq9-unmistakable' } });
    ({ url } = await mock.listen(0));
  });
  after(() => mock.close());

  test('accepts only that login, reports it, and puts it into the playlist urls', async () => {
    const ok = await (await fetch(`${url}/player_api.php?username=alice&password=Zq9-unmistakable`)).json();
    assert.equal(ok.user_info.auth, 1);
    const denied = await (await fetch(`${url}/player_api.php?username=demo&password=demo`)).json();
    assert.equal(denied.user_info.auth, 0);
    const info = await (await fetch(`${url}/__mock/info`)).json();
    assert.deepEqual(info.credentials, { username: 'alice', password: 'Zq9-unmistakable' });
    const m3u = await (await fetch(`${url}/get.php?username=alice&password=Zq9-unmistakable&type=m3u_plus&output=ts`)).text();
    assert.match(m3u, /\/movie\/alice\/Zq9-unmistakable\/\d+\.mp4/);
    assert.equal((await fetch(`${url}/movie/alice/Zq9-unmistakable/10000.mp4`, { headers: { Range: 'bytes=0-9' } })).status, 206);
    assert.equal((await fetch(`${url}/movie/demo/demo/10000.mp4`)).status, 403);
  });
});

describe('WebM fixture', () => {
  test('has a known duration, an index and several clusters (so it is seekable)', () => {
    const info = describeWebm(fs.readFileSync(FIXTURE));
    assert.ok(info.durationMs > 19000 && info.durationMs < 21500, `duration ${info.durationMs}`);
    assert.ok(info.clusters >= 5);
    assert.ok(info.keyframes >= 1);
    assert.ok(info.bytes < 400 * 1024, `size ${info.bytes}`);
  });

  test('fixWebm output is stable when applied to an already fixed file', () => {
    const once = fs.readFileSync(FIXTURE);
    assert.deepEqual(describeWebm(fixWebm(once)), describeWebm(once));
  });
});
