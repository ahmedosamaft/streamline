'use strict';
/* LibraryLoader: lazy, promise-cached, retry-able loading of hls.js / mpegts.js; never rejects. */
const test = require('node:test');
const assert = require('node:assert/strict');
const create = require('../../js/lib-loader.js');

function fakeEnv(config = { hls: 'vendor/hls.min.js', mpegts: 'vendor/mpegts.js' }) {
  const scripts = [];
  const doc = {
    getElementById: id => (id === 'playback-libs' && config !== null ? { textContent: typeof config === 'string' ? config : JSON.stringify(config) } : null),
    createElement: () => {
      const el = { removed: false, remove() { this.removed = true; } };
      return el;
    },
    head: { appendChild: el => scripts.push(el) }
  };
  const win = {};
  return { win, doc, scripts };
}
const answer = (env, index, ok, globalName, lib) => {
  const el = env.scripts[index];
  if (ok) env.win[globalName] = lib;
  (ok ? el.onload : el.onerror)();
};
const fakeHls = { isSupported: () => true };

test('first load injects the configured script once and resolves the library', async () => {
  const env = fakeEnv();
  const loader = create(env.win, env.doc);
  assert.equal(loader.status('hls'), 'idle');
  const a = loader.load('hls');
  const b = loader.load('hls');
  assert.equal(env.scripts.length, 1);
  assert.equal(env.scripts[0].src, 'vendor/hls.min.js');
  assert.equal(loader.status('hls'), 'loading');
  answer(env, 0, true, 'Hls', fakeHls);
  assert.equal(await a, fakeHls);
  assert.equal(await b, fakeHls);
  assert.equal(loader.status('hls'), 'ready');
  assert.equal(await loader.load('hls'), fakeHls);
  assert.equal(env.scripts.length, 1, 'a ready library is never injected twice');
  assert.equal(loader.get('hls'), fakeHls);
});

test('libraries load independently', async () => {
  const env = fakeEnv();
  const loader = create(env.win, env.doc);
  const hls = loader.load('hls');
  const ts = loader.load('mpegts');
  assert.deepEqual(env.scripts.map(s => s.src), ['vendor/hls.min.js', 'vendor/mpegts.js']);
  answer(env, 1, true, 'mpegts', { isSupported: () => false });
  assert.equal((await ts).isSupported(), false);
  assert.equal(loader.status('hls'), 'loading');
  answer(env, 0, true, 'Hls', fakeHls);
  await hls;
});

test('a failed load resolves null, removes the script, and the next call retries', async () => {
  const env = fakeEnv();
  const loader = create(env.win, env.doc);
  const first = loader.load('hls');
  answer(env, 0, false);
  assert.equal(await first, null);
  assert.equal(env.scripts[0].removed, true);
  assert.equal(loader.status('hls'), 'idle');
  const second = loader.load('hls');
  assert.equal(env.scripts.length, 2, 'a new attempt injects a new script');
  answer(env, 1, true, 'Hls', fakeHls);
  assert.equal(await second, fakeHls);
});

test('a script that never answers times out instead of hanging playback', async () => {
  const env = fakeEnv();
  const loader = create(env.win, env.doc, { timeoutMs: 30 });
  const started = Date.now();
  assert.equal(await loader.load('mpegts'), null);
  assert.ok(Date.now() - started < 1000);
  assert.equal(env.scripts[0].removed, true);
});

test('a script that loads but defines no usable global counts as a failure', async () => {
  const env = fakeEnv();
  const loader = create(env.win, env.doc);
  const job = loader.load('hls');
  env.scripts[0].onload();
  assert.equal(await job, null);
});

test('an already present global is used without any injection', async () => {
  const env = fakeEnv();
  env.win.Hls = fakeHls;
  const loader = create(env.win, env.doc);
  assert.equal(await loader.load('hls'), fakeHls);
  assert.equal(env.scripts.length, 0);
});

test('unknown libraries, missing or corrupt configuration resolve null', async () => {
  const env = fakeEnv(null);
  assert.equal(await create(env.win, env.doc).load('hls'), null);
  const corrupt = fakeEnv('{not json');
  assert.equal(await create(corrupt.win, corrupt.doc).load('hls'), null);
  assert.equal(await create(env.win, env.doc).load('flv'), null);
  const configured = create(env.win, env.doc, { timeoutMs: 20 });
  configured.configure({ hls: 'x/hls.js' });
  const pending = configured.load('hls');
  assert.equal(env.scripts[0].src, 'x/hls.js');
  assert.equal(await pending, null);
});
