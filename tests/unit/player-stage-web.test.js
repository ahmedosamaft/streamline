'use strict';
/* The playback libraries are loaded lazily from the paths in index.html's #playback-libs block. Every delivery
 * channel must still find them: Electron (file://, node_modules), the LAN server (/vendor aliases) and the staged
 * LG webOS / Android bundles (vendor/). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stageWeb, rewriteLibraryPaths, LIBRARIES } = require('../../scripts/stage-web.js');
const { resolveStaticPath } = require('../../server.js');

const ROOT = path.resolve(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const libsBlock = src => JSON.parse(/<script id="playback-libs" type="application\/json">([\s\S]*?)<\/script>/.exec(src)[1]);

test('index.html no longer loads the heavy libraries eagerly', () => {
  assert.doesNotMatch(html, /<script[^>]+src="[^"]*(hls|mpegts)[^"]*"/i);
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  assert.ok(order.indexOf('js/safety-net.js') >= 0 && order.indexOf('js/lib-loader.js') >= 0);
  assert.ok(order.indexOf('js/safety-net.js') < order.indexOf('js/app.js'), 'the safety net must be installed before the app runs');
  assert.ok(order.indexOf('js/lib-loader.js') < order.indexOf('js/app.js'));
});

test('Electron / LAN paths in index.html point at real files', () => {
  const libs = libsBlock(html);
  assert.deepEqual(Object.keys(libs).sort(), ['hls', 'mpegts']);
  for (const url of Object.values(libs)) assert.ok(fs.existsSync(path.join(ROOT, url)), url);
});

test('the LAN server resolves the /vendor aliases to the same files', () => {
  for (const [from, to] of LIBRARIES) {
    const alias = resolveStaticPath('/' + to);
    assert.ok(alias && fs.existsSync(alias), `/${to}`);
    assert.equal(path.resolve(alias), path.resolve(ROOT, from));
  }
});

test('staging rewrites every library path and fails loudly when one is missing', () => {
  const staged = rewriteLibraryPaths(html);
  assert.doesNotMatch(staged, /node_modules\//);
  const libs = libsBlock(staged);
  assert.equal(libs.hls, 'vendor/hls.min.js');
  assert.equal(libs.mpegts, 'vendor/mpegts.js');
  assert.throws(() => rewriteLibraryPaths(html.replace(/hls\.min\.js/g, 'x.js')), /no longer references/);
  assert.throws(() => rewriteLibraryPaths(html + '<script src="node_modules/other/x.js"></script>'), /still references node_modules/);
});

test('a staged bundle (LG webOS / Android) is self-contained', () => {
  const out = path.join(ROOT, 'tests', '.cache', `player-stage-${process.pid}`);
  fs.rmSync(out, { recursive: true, force: true });
  try {
    stageWeb(out);
    const staged = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    for (const url of Object.values(libsBlock(staged))) assert.ok(fs.existsSync(path.join(out, url)), url);
    for (const file of ['js/safety-net.js', 'js/lib-loader.js', 'js/app.js']) assert.ok(fs.existsSync(path.join(out, file)), file);
    for (const [, src] of staged.matchAll(/<script src="([^"]+)"/g)) assert.ok(fs.existsSync(path.join(out, src)), src);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
