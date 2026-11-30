'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('../helpers/load-script');

const load = () => loadScripts(['js/navigation.js']).BackNavigator;
const layer = (id, priority, can, log) => ({ id, priority, canHandle: () => (typeof can === 'function' ? can() : can), handle: () => log.push(id) });

describe('BackNavigator (chain of responsibility)', () => {
  test('dispatch reports false when nothing is registered or nothing can handle', () => {
    const nav = load();
    assert.equal(nav.dispatch(), false);
    const log = [];
    nav.register(layer('a', 1, false, log));
    assert.equal(nav.dispatch(), false);
    assert.deepEqual(log, []);
  });

  test('the lowest priority number is asked first and the first able handler consumes the event', () => {
    const nav = load();
    const log = [];
    nav.register(layer('player', 100, true, log));
    nav.register(layer('dialog', 10, true, log));
    nav.register(layer('series', 90, true, log));
    assert.equal(nav.dispatch(), true);
    assert.deepEqual(log, ['dialog']);
  });

  test('handlers that cannot handle are skipped, so back unwinds layer by layer', () => {
    const nav = load();
    const log = [];
    const state = { dialog: true, series: true, player: true };
    nav.register({ id: 'dialog', priority: 10, canHandle: () => state.dialog, handle: () => { state.dialog = false; log.push('dialog'); } });
    nav.register({ id: 'series', priority: 90, canHandle: () => state.series, handle: () => { state.series = false; log.push('series'); } });
    nav.register({ id: 'player', priority: 100, canHandle: () => state.player, handle: () => { state.player = false; log.push('player'); } });
    assert.deepEqual([nav.dispatch(), nav.dispatch(), nav.dispatch(), nav.dispatch()], [true, true, true, false]);
    assert.deepEqual(log, ['dialog', 'series', 'player']);
  });

  test('a layer that cannot handle is never invoked', () => {
    const nav = load();
    const log = [];
    nav.register(layer('closed', 1, false, log));
    nav.register(layer('open', 2, true, log));
    nav.dispatch();
    assert.deepEqual(log, ['open']);
  });

  test('equal priorities keep registration order', () => {
    const nav = load();
    const log = [];
    nav.register(layer('first', 5, true, log));
    nav.register(layer('second', 5, true, log));
    nav.dispatch();
    assert.deepEqual(log, ['first']);
  });

  test('register returns an unregister function', () => {
    const nav = load();
    const log = [];
    const off = nav.register(layer('a', 1, true, log));
    nav.register(layer('b', 2, true, log));
    off();
    off(); // idempotent
    nav.dispatch();
    assert.deepEqual(log, ['b']);
  });

  test('canHandle is evaluated at dispatch time, not at registration time', () => {
    const nav = load();
    const log = [];
    let on = false;
    nav.register(layer('late', 1, () => on, log));
    assert.equal(nav.dispatch(), false);
    on = true;
    assert.equal(nav.dispatch(), true);
    assert.deepEqual(log, ['late']);
  });

  test('a handler may unregister itself while handling', () => {
    const nav = load();
    const log = [];
    let off;
    off = nav.register({ id: 'once', priority: 1, canHandle: () => true, handle: () => { log.push('once'); off(); } });
    nav.register(layer('fallback', 2, true, log));
    nav.dispatch();
    nav.dispatch();
    assert.deepEqual(log, ['once', 'fallback']);
  });
});
