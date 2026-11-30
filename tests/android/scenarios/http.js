'use strict';
/* Big JSON through the app's HTTP paths (huge mock provider: movies 10 MB, series 9 MB, channels 4 MB).
 * Same request three ways, from the page of the app:
 *   capacitor  fetch(url) as the app calls it: Capacitor's patched fetch (the request is made natively, no CORS)
 *   webfetch   the WebView's own fetch (needs the server to allow CORS)
 *   xhr        XMLHttpRequest, responseType arraybuffer (what the app falls back to)
 * Per run: time to the headers, to the whole body, to the decoded text, to the parsed object, the JS heap, and the peak
 * PSS of the app process and of the renderer while it happened (sampled from dumpsys meminfo).
 * Also: the capacitor path against a server without CORS headers (a proxy in front of the mock) must still work.
 * Options: --mock-port=9334 (a huge mock: node tests/android/mock-server.js --port 9334 --size huge)  --runs=3  --action=get_vod_streams */
const http = require('http');
const mock = require('../mock');

const mb = (kb) => Math.round(kb / 1024);

/** A proxy that forwards to the mock and drops its CORS headers, like most real providers. */
function startNoCorsProxy(targetPort, port) {
  const server = http.createServer((req, res) => {
    const upstream = http.request({ host: '127.0.0.1', port: targetPort, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${targetPort}` } }, (reply) => {
      const headers = Object.fromEntries(Object.entries(reply.headers).filter(([name]) => !/^access-control-/i.test(name)));
      res.writeHead(reply.statusCode, headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

const LOAD = `async (method, url) => {
  const heap = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1);
  const out = { method, heapBefore: heap() };
  const t0 = performance.now();
  let buffer;
  if (method === 'xhr') {
    buffer = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => resolve(xhr.response);
      xhr.onerror = () => reject(new Error('xhr failed'));
      xhr.send();
    });
    out.bodyMs = performance.now() - t0;
  } else {
    const response = await (method === 'webfetch' ? window.CapacitorWebFetch(url) : fetch(url));
    out.headersMs = performance.now() - t0;
    out.status = response.status;
    buffer = await response.arrayBuffer();
    out.bodyMs = performance.now() - t0;
  }
  out.bytes = buffer.byteLength;
  const t1 = performance.now();
  const text = new TextDecoder().decode(buffer);
  out.decodeMs = performance.now() - t1;
  const t2 = performance.now();
  const data = JSON.parse(text);
  out.parseMs = performance.now() - t2;
  out.totalMs = performance.now() - t0;
  out.items = Array.isArray(data) ? data.length : Object.keys(data).length;
  out.heapAfter = heap();
  return out;
}`;

module.exports = {
  description: 'huge JSON through fetch (Capacitor) vs the WebView fetch vs XHR: time and peak memory, plus the no-CORS case',
  async run({ dev, args, log, table, result, check }) {
    const port = Number(args['mock-port']) || 9334;
    const runs = Number(args.runs) || 3;
    const action = args.action || 'get_vod_streams';
    mock.expose(port);
    const noCorsPort = port + 100;
    const proxy = await startNoCorsProxy(port, noCorsPort);
    mock.expose(noCorsPort);

    try {
      dev.start();
      await dev.sleep(2500);
      const page = await dev.page();
      const query = `player_api.php?username=demo&password=demo&action=${action}`;
      const rows = [];

      for (const method of ['capacitor', 'webfetch', 'xhr']) {
        for (let run = 1; run <= runs; run++) {
          await page.eval('window.gc && window.gc(); true');
          await dev.sleep(1500);
          const base = dev.memory();
          const pending = page.eval(`(${LOAD})(${JSON.stringify(method)}, ${JSON.stringify(`http://localhost:${port}/${query}`)})`, { timeoutMs: 120000 });
          let finished = false;
          pending.then(() => (finished = true), () => (finished = true));
          let peakApp = base.app.pssKb;
          let peakWeb = base.renderer ? base.renderer.pssKb : 0;
          while (!finished) {
            const now = dev.memory();
            peakApp = Math.max(peakApp, now.app ? now.app.pssKb : 0);
            peakWeb = Math.max(peakWeb, now.renderer ? now.renderer.pssKb : 0);
            await dev.sleep(100);
          }
          const outcome = await pending.catch((error) => ({ method, error: String(error.message).slice(0, 80) }));
          rows.push({
            method,
            run,
            ...(outcome.error ? { error: outcome.error } : {}),
            MB: outcome.bytes ? (outcome.bytes / 1048576).toFixed(1) : '',
            headersMs: Math.round(outcome.headersMs || 0),
            bodyMs: Math.round(outcome.bodyMs || 0),
            decodeMs: Math.round(outcome.decodeMs || 0),
            parseMs: Math.round(outcome.parseMs || 0),
            totalMs: Math.round(outcome.totalMs || 0),
            jsHeapMb: `${outcome.heapBefore}->${outcome.heapAfter}`,
            appPeakMb: `${mb(base.app.pssKb)}->${mb(peakApp)}`,
            webPeakMb: `${base.renderer ? mb(base.renderer.pssKb) : '?'}->${mb(peakWeb)}`
          });
        }
      }
      log(table(rows.map((row) => ({ error: '', ...row }))));
      result('rows', rows);

      const med = (method, key) => dev.median(rows.filter((row) => row.method === method && !row.error).map((row) => Number(row[key])));
      for (const method of ['capacitor', 'webfetch', 'xhr']) log(`${method.padEnd(10)} median: body ${med(method, 'bodyMs')} ms, total ${med(method, 'totalMs')} ms`);

      // A server without CORS: the Capacitor path has to work, the plain WebView fetch cannot.
      const noCors = `http://localhost:${noCorsPort}/${query}`;
      const viaCapacitor = await page.eval(`fetch(${JSON.stringify(noCors)}).then(async (r) => ({ ok: r.ok, bytes: (await r.arrayBuffer()).byteLength })).catch((e) => ({ error: String(e) }))`, { timeoutMs: 120000 });
      const viaWebView = await page.eval(`window.CapacitorWebFetch(${JSON.stringify(noCors)}).then((r) => ({ ok: r.ok })).catch((e) => ({ blocked: String(e) }))`, { timeoutMs: 60000 });
      check('Capacitor fetch reads a server without CORS headers', viaCapacitor.ok && viaCapacitor.bytes > 1e6, JSON.stringify(viaCapacitor));
      check('the plain WebView fetch is blocked there (why the native path is needed)', Boolean(viaWebView.blocked), JSON.stringify(viaWebView));
      check('every method delivered the list', rows.every((row) => !row.error && Number(row.MB) > 1), rows.filter((row) => row.error).map((row) => `${row.method}: ${row.error}`).join('; '));
      page.close();
    } finally {
      proxy.close();
      mock.unexpose(noCorsPort);
    }
  }
};
