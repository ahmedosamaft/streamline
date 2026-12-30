'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('../helpers/load-script');

function bridge(extra = {}) {
  const win = loadScripts(['js/platform.js', 'js/native-bridge.js'], extra);
  return win.NativeBridge;
}

/** A Capacitor stub whose plugin methods record their calls; `results` can override what a method returns. */
function capacitor(results = {}) {
  const calls = [];
  const method = (plugin, name) => (...args) => {
    calls.push([`${plugin}.${name}`, ...args]);
    const r = results[`${plugin}.${name}`];
    return typeof r === 'function' ? r(...args) : r;
  };
  const plugin = (name, names) => Object.fromEntries(names.map((n) => [n, method(name, n)]));
  const Plugins = {
    App: plugin('App', ['addListener', 'exitApp', 'minimizeApp', 'getInfo']),
    StatusBar: plugin('StatusBar', ['hide', 'show', 'setStyle', 'setBackgroundColor']),
    SystemBars: plugin('SystemBars', ['setStyle']),
    ScreenOrientation: plugin('ScreenOrientation', ['lock', 'unlock']),
    Playback: plugin('Playback', ['isPipSupported', 'update', 'stop', 'enterPip', 'addListener'])
  };
  return { calls, Capacitor: { isNativePlatform: () => true, Plugins } };
}

/** Runs `fn` and returns the unhandled promise rejections it caused. */
async function collectUnhandled(fn) {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  return unhandled;
}

describe('NativeBridge web adapter (plain browser)', () => {
  test('every native call is a safe no-op', async () => {
    const nb = bridge();
    assert.doesNotThrow(() => {
      nb.onHardwareBack(() => {});
      nb.exitApp();
      nb.setImmersive(true);
      nb.setStatusBarBackdrop('rgb(0, 0, 0)');
      nb.onDeviceState(() => assert.fail('a plain browser knows nothing about battery saver'));
      nb.playback.update({});
      nb.playback.stop();
      nb.playback.enterPip();
      nb.playback.onAction(() => {});
      nb.playback.onPipChange(() => {});
    });
    assert.equal(await nb.playback.supportsPip(), false);
    assert.equal(await nb.appVersion(), '');
  });

  test('lockLandscape drives screen.orientation when it exists', () => {
    const calls = [];
    const nb = bridge({ screen: { orientation: { lock: (o) => { calls.push(['lock', o]); return Promise.resolve(); }, unlock: () => { calls.push(['unlock']); } } } });
    nb.lockLandscape(true);
    nb.lockLandscape(false);
    assert.deepEqual(calls, [['lock', 'landscape'], ['unlock']]);
  });

  test('lockLandscape survives a missing screen API, a throwing lock and a rejected promise', async () => {
    assert.doesNotThrow(() => bridge().lockLandscape(true));
    assert.doesNotThrow(() => bridge({ screen: { orientation: { lock: () => { throw new Error('NotSupported'); } } } }).lockLandscape(true));
    const unhandled = await collectUnhandled(() => bridge({ screen: { orientation: { lock: () => Promise.reject(new Error('NotAllowed')) } } }).lockLandscape(true));
    assert.deepEqual(unhandled, []);
  });
});

describe('NativeBridge Capacitor adapter (Android app)', () => {
  test('is selected only when Capacitor reports a native platform', () => {
    const { Capacitor } = capacitor();
    assert.notEqual(bridge({ Capacitor }), bridge({ Capacitor: { isNativePlatform: () => false } }));
    const web = bridge({ Capacitor: { isNativePlatform: () => false } });
    assert.equal(typeof web.playback.supportsPip, 'function');
  });

  test('hardware back and immersive mode map to the App and StatusBar plugins; Back at the root parks the task instead of finishing it', () => {
    const { calls, Capacitor } = capacitor();
    const nb = bridge({ Capacitor });
    const cb = () => {};
    nb.onHardwareBack(cb);
    nb.exitApp();
    nb.setImmersive(true);
    nb.setImmersive(false);
    assert.deepEqual(calls, [['App.addListener', 'backButton', cb], ['App.minimizeApp'], ['StatusBar.hide'], ['StatusBar.show']]);
  });

  test('a light backdrop asks for dark icons, a dark one for light icons, and both plugins always agree', () => {
    const { calls, Capacitor } = capacitor();
    const nb = bridge({ Capacitor });
    nb.setStatusBarBackdrop('rgb(255, 255, 255)');
    nb.setStatusBarBackdrop('rgb(15, 15, 15)');
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ['SystemBars.setStyle', { style: 'LIGHT', bar: 'StatusBar' }],
      ['StatusBar.setStyle', { style: 'LIGHT' }],
      ['StatusBar.setBackgroundColor', { color: '#ffffff' }],
      ['SystemBars.setStyle', { style: 'DARK', bar: 'StatusBar' }],
      ['StatusBar.setStyle', { style: 'DARK' }],
      ['StatusBar.setBackgroundColor', { color: '#0f0f0f' }]
    ]);
  });

  test('the device state (battery saver, memory) is reported at once and again when it changes; a failing plugin stays silent', async () => {
    const heard = [];
    let listener;
    const Shell = { addListener: (name, fn) => { assert.equal(name, 'device'); listener = fn; }, deviceState: () => Promise.resolve({ powerSave: false, memoryGb: 8 }) };
    const nb = (plugin) => bridge({ Capacitor: { isNativePlatform: () => true, Plugins: { Shell: plugin } } });
    nb(Shell).onDeviceState((s) => heard.push(s.powerSave));
    await new Promise((resolve) => setTimeout(resolve, 5));
    listener({ powerSave: true });
    assert.deepEqual(heard, [false, true]);
    assert.deepEqual(await collectUnhandled(() => nb({ addListener() {}, deviceState: () => Promise.reject(new Error('old APK')) }).onDeviceState(() => {})), []);
  });

  test('orientation lock uses the ScreenOrientation plugin', () => {
    const { calls, Capacitor } = capacitor();
    const nb = bridge({ Capacitor });
    nb.lockLandscape(true);
    nb.lockLandscape(false);
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['ScreenOrientation.lock', { orientation: 'landscape' }], ['ScreenOrientation.unlock']]);
  });

  test('PiP support is read from the Playback plugin and any failure means "not supported"', async () => {
    assert.equal(await bridge({ Capacitor: capacitor({ 'Playback.isPipSupported': () => Promise.resolve({ supported: true }) }).Capacitor }).playback.supportsPip(), true);
    assert.equal(await bridge({ Capacitor: capacitor({ 'Playback.isPipSupported': () => Promise.resolve({ supported: false }) }).Capacitor }).playback.supportsPip(), false);
    assert.equal(await bridge({ Capacitor: capacitor({ 'Playback.isPipSupported': () => Promise.reject(new Error('no plugin')) }).Capacitor }).playback.supportsPip(), false);
    assert.equal(await bridge({ Capacitor: capacitor({ 'Playback.isPipSupported': () => { throw new Error('boom'); } }).Capacitor }).playback.supportsPip(), false);
  });

  test('playback state, stop, PiP and listeners are forwarded to the Playback plugin', () => {
    const { calls, Capacitor } = capacitor();
    const nb = bridge({ Capacitor });
    const state = { title: 'x', playing: true };
    const onAction = () => {};
    const onPip = () => {};
    nb.playback.update(state);
    nb.playback.stop();
    nb.playback.enterPip();
    nb.playback.onAction(onAction);
    nb.playback.onPipChange(onPip);
    assert.deepEqual(calls, [['Playback.update', state], ['Playback.stop'], ['Playback.enterPip'], ['Playback.addListener', 'action', onAction], ['Playback.addListener', 'pip', onPip]]);
  });

  test('a rejected plugin promise never becomes an unhandled rejection', async () => {
    const reject = () => Promise.reject(new Error('plugin failed'));
    const { Capacitor } = capacitor({ 'StatusBar.hide': reject, 'Playback.update': reject, 'Playback.stop': reject, 'Playback.enterPip': reject, 'ScreenOrientation.lock': reject });
    const nb = bridge({ Capacitor });
    const unhandled = await collectUnhandled(() => {
      nb.setImmersive(true);
      nb.lockLandscape(true);
      nb.playback.update({});
      nb.playback.stop();
      nb.playback.enterPip();
    });
    assert.deepEqual(unhandled, []);
  });

  test('exitApp and the hardware-back listener swallow plugin rejections too', async () => {
    const reject = () => Promise.reject(new Error('plugin failed'));
    const { Capacitor } = capacitor({ 'App.minimizeApp': reject, 'App.addListener': reject });
    const nb = bridge({ Capacitor });
    const unhandled = await collectUnhandled(() => {
      nb.exitApp();
      nb.onHardwareBack(() => {});
    });
    assert.deepEqual(unhandled, []);
  });

  test('missing plugins never throw', () => {
    const nb = bridge({ Capacitor: { isNativePlatform: () => true, Plugins: {} } });
    assert.doesNotThrow(() => {
      nb.onHardwareBack(() => {});
      nb.exitApp();
      nb.setImmersive(true);
      nb.setStatusBarBackdrop('rgb(1, 2, 3)');
      nb.lockLandscape(true);
      nb.playback.update({});
    });
  });

  test('appVersion reads the app info and falls back to an empty string', async () => {
    assert.equal(await bridge({ Capacitor: capacitor({ 'App.getInfo': () => Promise.resolve({ version: '1.2.0' }) }).Capacitor }).appVersion(), '1.2.0');
    assert.equal(await bridge({ Capacitor: capacitor({ 'App.getInfo': () => Promise.reject(new Error('x')) }).Capacitor }).appVersion(), '');
    assert.equal(await bridge({ Capacitor: { isNativePlatform: () => true, Plugins: {} } }).appVersion(), '');
  });
});
