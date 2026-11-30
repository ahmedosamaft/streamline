'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('../helpers/load-script');

const load = () => loadScripts(['js/events.js']);

describe('Events (observer bus)', () => {
  test('delivers the payload to every subscriber of an event, in subscription order', () => {
    const { Events } = load();
    const seen = [];
    Events.on('a', (p) => seen.push(['first', p]));
    Events.on('a', (p) => seen.push(['second', p]));
    Events.emit('a', 42);
    assert.deepEqual(JSON.parse(JSON.stringify(seen)), [['first', 42], ['second', 42]]);
  });

  test('events are independent of each other and emitting without listeners is harmless', () => {
    const { Events } = load();
    let hits = 0;
    Events.on('a', () => hits++);
    Events.emit('b', 1);
    Events.emit('never-subscribed');
    assert.equal(hits, 0);
  });

  test('on() returns an unsubscribe function and off() removes a listener', () => {
    const { Events } = load();
    let a = 0;
    let b = 0;
    const offA = Events.on('x', () => a++);
    const fnB = () => b++;
    Events.on('x', fnB);
    Events.emit('x');
    offA();
    Events.off('x', fnB);
    Events.emit('x');
    assert.deepEqual([a, b], [1, 1]);
  });

  test('subscribing the same function twice delivers once', () => {
    const { Events } = load();
    let n = 0;
    const fn = () => n++;
    Events.on('x', fn);
    Events.on('x', fn);
    Events.emit('x');
    assert.equal(n, 1);
  });

  test('a throwing listener is reported and does not stop the others', () => {
    const win = load();
    const seen = [];
    win.Events.on('x', () => { throw new Error('boom'); });
    win.Events.on('x', () => seen.push('after'));
    win.Events.emit('x');
    assert.deepEqual(seen, ['after']);
    assert.equal(win.__logs.error.length, 1);
    assert.match(String(win.__logs.error[0][0]), /listener for "x" failed/);
  });

  test('a listener that unsubscribes itself during emit does not skip the next one', () => {
    const { Events } = load();
    const seen = [];
    const off = Events.on('x', () => { seen.push('once'); off(); });
    Events.on('x', () => seen.push('other'));
    Events.emit('x');
    Events.emit('x');
    assert.deepEqual(seen, ['once', 'other', 'other']);
  });

  test('replay hands a late subscriber the most recent payload', () => {
    const { Events } = load();
    Events.emit('theme', 'dark');
    Events.emit('theme', 'light');
    const seen = [];
    Events.on('theme', (p) => seen.push(p), { replay: true });
    assert.deepEqual(seen, ['light']);
    Events.emit('theme', 'ocean');
    assert.deepEqual(seen, ['light', 'ocean']);
  });

  test('replay does nothing when the event was never emitted', () => {
    const { Events } = load();
    const seen = [];
    Events.on('fresh', (p) => seen.push(p), { replay: true });
    assert.deepEqual(seen, []);
  });

  test('without replay a late subscriber only sees future emits', () => {
    const { Events } = load();
    Events.emit('x', 1);
    const seen = [];
    Events.on('x', (p) => seen.push(p));
    assert.deepEqual(seen, []);
  });

  test('an emit with an undefined payload is still replayable', () => {
    const { Events } = load();
    Events.emit('ping');
    let hit = false;
    Events.on('ping', () => { hit = true; }, { replay: true });
    assert.equal(hit, true);
  });
});
