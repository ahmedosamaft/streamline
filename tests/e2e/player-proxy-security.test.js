'use strict';
/* The LAN proxy as a real Chrome sees it: what the browser actually sends (Origin, Sec-Fetch-Site, Host) decides who may use
 * /proxy. A page served by the server itself works; a page on another origin and a page reached through a rebinding host name
 * do not, unless PROXY_ALLOW_CROSS_SITE / PROXY_ALLOWED_HOSTS say so.
 * Run: node tests/e2e/run.js --file player-proxy-security */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const h = require('../helpers/harness');

const REBIND_HOST = 'rebind.test';

describe('/proxy and the browser', () => {
  let browser;
  let upstream;
  let upstreamUrl;
  const hits = [];
  const servers = [];

  /** Starts the repo's server.js on a free port: loopback targets allowed (the provider here is on 127.0.0.1), everything else as given. */
  async function startServer(env = {}) {
    const root = h.config().root;
    const proc = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', PROXY_ALLOW_LOOPBACK: '1', PROXY_ALLOW_CROSS_SITE: '', PROXY_ALLOWED_HOSTS: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    servers.push(proc);
    let output = '';
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server.js did not start: ${output}`)), 10000);
      proc.stdout.on('data', chunk => {
        output += chunk;
        const m = /Local:\s+http:\/\/localhost:(\d+)/.exec(output);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      proc.stderr.on('data', chunk => { output += chunk; });
      proc.once('exit', code => { clearTimeout(timer); reject(new Error(`server.js exited (${code}): ${output}`)); });
    });
    return { port, proxy: `/proxy?url=${encodeURIComponent(`${upstreamUrl}/data`)}` };
  }

  /** Opens `origin` + /ping (a plain document) and runs fetch(url, init) there; resolves what the page could see of it. */
  async function fetchFrom(origin, url, init = {}) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/ping`);
      return await page.evaluate(async ({ url, init }) => {
        try {
          const res = await fetch(url, init);
          return { type: res.type, status: res.status, body: res.type === 'opaque' ? '' : await res.text() };
        } catch (err) {
          return { error: String(err && err.message || err) };
        }
      }, { url, init });
    } finally {
      await context.close().catch(() => {});
    }
  }

  before(async () => {
    upstream = http.createServer((req, res) => {
      hits.push(req.url);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"secret":true}');
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
    browser = await h.launchBrowser({ args: [`--host-resolver-rules=MAP ${REBIND_HOST} 127.0.0.1`] });
  });

  after(async () => {
    if (browser) await browser.close().catch(() => {});
    for (const proc of servers) proc.kill();
    upstream?.closeAllConnections?.();
    await new Promise(resolve => (upstream ? upstream.close(resolve) : resolve()));
  });

  describe('defaults', () => {
    let server;
    before(async () => { server = await startServer(); });

    test('a page served by the server itself can use it', async () => {
      const seen = hits.length;
      const res = await fetchFrom(`http://127.0.0.1:${server.port}`, server.proxy);
      assert.deepEqual({ status: res.status, body: res.body }, { status: 200, body: '{"secret":true}' });
      assert.equal(hits.length, seen + 1);
    });

    test('a page on another origin cannot read it (CORS fetch) and never reaches the provider (no-cors request)', async () => {
      const seen = hits.length;
      const cors = await fetchFrom(`http://localhost:${server.port}`, `http://127.0.0.1:${server.port}${server.proxy}`);
      assert.ok(cors.error, `the cross-origin read must fail, got ${JSON.stringify(cors)}`);
      const blind = await fetchFrom(`http://localhost:${server.port}`, `http://127.0.0.1:${server.port}${server.proxy}`, { mode: 'no-cors' });
      assert.equal(blind.body, '', 'nothing readable');
      assert.equal(hits.length, seen, 'the provider was contacted on behalf of another site');
    });

    test('a page reached through a rebinding host name gets 403, not the provider', async () => {
      const seen = hits.length;
      const res = await fetchFrom(`http://${REBIND_HOST}:${server.port}`, server.proxy);
      assert.equal(res.status, 403);
      assert.match(res.body, /PROXY_ALLOWED_HOSTS/);
      assert.equal(hits.length, seen);
    });
  });

  describe('PROXY_ALLOW_CROSS_SITE=1 (TV Companion Proxy)', () => {
    let server;
    before(async () => { server = await startServer({ PROXY_ALLOW_CROSS_SITE: '1' }); });

    test('another origin can read the answer through CORS *', async () => {
      const seen = hits.length;
      const res = await fetchFrom(`http://localhost:${server.port}`, `http://127.0.0.1:${server.port}${server.proxy}`);
      assert.deepEqual({ status: res.status, body: res.body }, { status: 200, body: '{"secret":true}' });
      assert.equal(hits.length, seen + 1);
    });

    test('a rebinding host name is still refused', async () => {
      const seen = hits.length;
      const res = await fetchFrom(`http://${REBIND_HOST}:${server.port}`, server.proxy);
      assert.equal(res.status, 403);
      assert.equal(hits.length, seen);
    });
  });

  describe('PROXY_ALLOWED_HOSTS', () => {
    test('a configured host name works through the same-origin page', async () => {
      const server = await startServer({ PROXY_ALLOWED_HOSTS: REBIND_HOST });
      const res = await fetchFrom(`http://${REBIND_HOST}:${server.port}`, server.proxy);
      assert.deepEqual({ status: res.status, body: res.body }, { status: 200, body: '{"secret":true}' });
    });
  });
});
