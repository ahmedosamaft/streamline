'use strict';
/* Input helpers: remote-control keys, taps, swipes and drags with real time between moves. Playwright's page.mouse
 * and CDP dispatch events in zero time, which the app reads as an infinite fling; every gesture here spreads its
 * moves over `ms` so velocity is realistic. */

const { KEYS } = require('./profiles');
const { sleep } = require('./util');

function createInput({ page, cdp, profile }) {
  const touch = profile.hasTouch;

  async function sendKey(def) {
    const base = { key: def.key, code: def.code || '', windowsVirtualKeyCode: def.keyCode, nativeVirtualKeyCode: def.keyCode };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** press('Down') / press('Back') / press('Red') / press('Enter', {times: 3, delay: 80}) / any Playwright key name. */
  async function press(name, { times = 1, delay = 0 } = {}) {
    const def = KEYS[name];
    for (let i = 0; i < times; i++) {
      if (def && def.key) await sendKey(def);
      else await page.keyboard.press(def ? def.pw : name);
      if (delay && i < times - 1) await sleep(delay);
    }
  }

  const type = (text, { delay = 0 } = {}) => page.keyboard.type(text, { delay });

  /** Centre of a selector / Locator / {x,y}, scrolled into view first. */
  async function pointOf(target, { scroll = true } = {}) {
    if (target && typeof target === 'object' && typeof target.x === 'number') return target;
    const loc = typeof target === 'string' ? page.locator(target).first() : target;
    if (scroll) await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    const box = await loc.boundingBox();
    if (!box) throw new Error(`Cannot tap ${typeof target === 'string' ? target : 'locator'}: it has no box`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  async function tap(target, opts) {
    const { x, y } = await pointOf(target, opts);
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }

  const touchEvent = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 })) });

  /**
   * Straight-line drag from `from` to `to` over `ms` in `steps` moves. `release: false` keeps the finger down
   * (returns a handle with move()/end()); `hold` waits before lifting, so a slow drag does not become a fling.
   */
  async function swipe({ from, to, ms = 300, steps = 12, hold = 0, mouse = !touch } = {}) {
    const a = await pointOf(from, { scroll: false });
    const b = await pointOf(to, { scroll: false });
    const at = (k) => ({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps });
    const pause = Math.max(1, Math.round(ms / steps));
    if (mouse) {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let k = 1; k <= steps; k++) { await sleep(pause); const p = at(k); await page.mouse.move(p.x, p.y); }
      if (hold) await sleep(hold);
      await page.mouse.up();
      return;
    }
    await touchEvent('touchStart', [a]);
    for (let k = 1; k <= steps; k++) { await sleep(pause); await touchEvent('touchMove', [at(k)]); }
    if (hold) await sleep(hold);
    await touchEvent('touchEnd', []);
  }

  /** A quick flick: short and fast, so the page keeps scrolling after the finger lifts. */
  const fling = (opts) => swipe({ ms: 90, steps: 6, ...opts });

  /** Touch down and stay: returns { move(x,y), end() } for gestures that need to be driven step by step. */
  async function hold(target) {
    const start = await pointOf(target, { scroll: false });
    if (touch) await touchEvent('touchStart', [start]);
    else { await page.mouse.move(start.x, start.y); await page.mouse.down(); }
    return {
      async move(x, y) { if (touch) await touchEvent('touchMove', [{ x, y }]); else await page.mouse.move(x, y); },
      async end(x, y) {
        if (touch) await touchEvent('touchEnd', []);
        else { if (x !== undefined) await page.mouse.move(x, y); await page.mouse.up(); }
      }
    };
  }

  async function longPress(target, ms = 600) {
    const p = await pointOf(target);
    if (touch) { await touchEvent('touchStart', [p]); await sleep(ms); await touchEvent('touchEnd', []); }
    else { await page.mouse.move(p.x, p.y); await page.mouse.down(); await sleep(ms); await page.mouse.up(); }
  }

  /** Scrolls the element under `target` by `dy` CSS pixels the way a finger or a wheel would. */
  async function scrollBy(target, dy, { ms = 400 } = {}) {
    const c = await pointOf(target);
    if (touch) {
      const half = Math.max(40, Math.min(Math.abs(dy), 360)) / 2;
      const from = { x: c.x, y: c.y + Math.sign(dy) * half };
      const to = { x: c.x, y: c.y - Math.sign(dy) * half };
      const passes = Math.max(1, Math.ceil(Math.abs(dy) / (half * 2)));
      for (let i = 0; i < passes; i++) await swipe({ from, to, ms });
    } else {
      await page.mouse.move(c.x, c.y);
      const steps = Math.max(1, Math.round(ms / 50));
      for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy / steps); await sleep(50); }
    }
  }

  return { press, type, tap, click: tap, swipe, fling, hold, longPress, scrollBy, pointOf };
}

module.exports = { createInput };
