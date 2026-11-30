'use strict';
/* The system under test: the synthetic Xtream provider (in this process) plus the app's own server.js (a child
 * process serving a given checkout, so the same suite can be pointed at any worktree or commit). Every started thing
 * is registered, so an aborted run still tears everything down. */

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { createMockServer, CREDENTIALS } = require('../mock/xtream-server');
const { sleep, waitUntil, withTimeout } = require('./util');

const REPO = path.resolve(__dirname, '..', '..');
const REPORTS = path.join(REPO, 'tests', 'reports');
const RESERVED_PORTS = new Set([8787]);

/** Settings the runners pass down through the environment (see tests/helpers/runner.js). */
function config() {
  const env = process.env;
  return {
    root: env.SL_ROOT ? path.resolve(env.SL_ROOT) : REPO,
    size: env.SL_SIZE || 'small',
    profiles: env.SL_PROFILE ? env.SL_PROFILE.split(',').map((s) => s.trim()).filter(Boolean) : null,
    headed: env.SL_HEADED === '1',
    label: env.SL_LABEL || ''
  };
}

const running = new Set();
let exitHooked = false;
function hookExit() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => {
    for (const child of running) { try { child.kill(); } catch { /* already gone */ } }
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      for (const child of running) { try { child.kill(); } catch { /* already gone */ } }
      process.exit(130);
    });
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => (RESERVED_PORTS.has(port) ? resolve(freePort()) : resolve(port)));
    });
  });
}

function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(res.statusCode === 200 ? body : null));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(1500, () => { req.destroy(); resolve(null); });
  });
}

/** vendor libraries (hls.js, mpegts.js) live in node_modules, which a bare worktree may not have: link it. */
function ensureNodeModules(root) {
  const target = path.join(root, 'node_modules');
  if (fs.existsSync(target) || root === REPO) return;
  const source = fs.realpathSync(path.join(REPO, 'node_modules'));
  fs.symlinkSync(source, target, 'junction');
}

async function startAppServer(root, { env = {} } = {}) {
  if (!fs.existsSync(path.join(root, 'server.js'))) throw new Error(`No server.js in ${root}`);
  ensureNodeModules(root);
  hookExit();
  const port = await freePort();
  let extra = {};
  try { extra = process.env.SL_APP_ENV ? JSON.parse(process.env.SL_APP_ENV) : {}; } catch { /* ignore a malformed override */ }
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    // The provider (the mock) lives on 127.0.0.1: a hardened /proxy refuses loopback upstreams unless told otherwise.
    env: { ...process.env, PROXY_ALLOW_LOOPBACK: '1', ...extra, ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  running.add(child);
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  exited.then(() => running.delete(child));
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitUntil(async () => {
      if (child.exitCode !== null) throw new Error(`server.js exited (${child.exitCode}): ${output.trim().slice(0, 300)}`);
      return (await ping(`${url}/ping`)) === 'ok';
    }, { timeout: 15000, interval: 100, message: `server.js on ${url}` });
  } catch (err) {
    child.kill();
    throw err;
  }
  return {
    port,
    url,
    pid: child.pid,
    async stop() {
      if (child.exitCode === null) {
        child.kill();
        await withTimeout(exited, 4000, 'server.js exit').catch(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } });
      }
      running.delete(child);
    }
  };
}

/**
 * Starts the provider and the app server. Returns { mock, mockUrl, appUrl, root, size, creds, info, setFaults(),
 * resetFaults(), stats(), config(), stop() }.  faults: rules applied from the start (see tests/mock/faults.js);
 * env: extra environment for server.js (SL_APP_ENV, a JSON object, does the same from outside).
 */
async function startStack({ size, root, faults, seed, env, mock: mockOptions = {} } = {}) {
  const cfg = config();
  size = size || cfg.size;
  root = path.resolve(root || cfg.root);
  const mock = createMockServer({ size, seed, ...mockOptions });
  const { url: mockUrl } = await mock.listen(0);
  if (mock.config.cacheLists) await mock.prewarm();
  if (faults) mock.faults.configure(faults);
  let app;
  try {
    app = await startAppServer(root, { env });
  } catch (err) {
    await mock.close();
    throw err;
  }
  const info = await (await fetch(`${mockUrl}/__mock/info`)).json();
  const defaultConfig = { ...mock.config };
  let stopped = false;
  return {
    mock,
    mockUrl,
    appUrl: app.url,
    appPort: app.port,
    root,
    size,
    creds: CREDENTIALS,
    info,
    known: info.known,
    counts: info.counts,
    /** The provider's own record of an item (id as the app shows it: "vod:10003" or 10003). */
    itemOf(kind, itemId) {
      const id = Number(String(itemId).replace(/^[a-z]+:/i, ''));
      const index = mock.catalog.indexOf(kind, id);
      if (index < 0) return null;
      const ctx = { base: mockUrl };
      return kind === 'vod' ? mock.catalog.vodItem(index, ctx) : kind === 'live' ? mock.catalog.liveItem(index, ctx) : mock.catalog.seriesItem(index, ctx);
    },
    /** The category name the app groups this item under ("Movies" / "Live TV" / "Series" when the id is unknown). */
    categoryOf(kind, itemId) {
      const item = this.itemOf(kind, itemId);
      const cat = item && mock.catalog.categories[kind].find((c) => String(c.id) === String(item.category_id));
      return cat ? cat.name : { vod: 'Movies', live: 'Live TV', series: 'Series' }[kind];
    },
    setFaults: (rules) => mock.faults.configure(rules),
    resetFaults: () => mock.faults.reset(),
    stats: () => ({ ...mock.stats, log: mock.stats.log.slice() }),
    /** Provider API and playlist requests still being served; media and images do not count. */
    pending: () => mock.pending(),
    resetStats: async () => { await fetch(`${mockUrl}/__mock/stats`, { method: 'POST' }); },
    setConfig: (patch) => Object.assign(mock.config, patch),
    /** Back to a healthy provider: no faults, fresh counters, default config. */
    async resetMock() {
      mock.faults.reset();
      Object.assign(mock.config, defaultConfig);
      await fetch(`${mockUrl}/__mock/stats`, { method: 'POST' });
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      await app.stop().catch(() => {});
      await withTimeout(mock.close(), 5000, 'mock close').catch(() => {});
    }
  };
}

module.exports = { startStack, startAppServer, freePort, config, REPO, REPORTS, sleep };
