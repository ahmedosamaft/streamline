'use strict';
/* The hero banner carousel: a swipe (touch) or drag (mouse) changes the pick wherever it starts, a button included, and never
 * also presses that button; a plain tap on the button still opens the title. */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('../helpers/harness');

for (const profile of ['mobile', 'desktop']) {
  describe(`hero swipe (${profile})`, () => {
    let stack;
    let browser;
    let app;
    const title = () => app.evaluate(() => document.querySelector('#heroBanner .hero-title').textContent.trim());
    const pressed = () => app.evaluate(() => window.__heroOpened);
    const pickChanged = (was) => app.page.waitForFunction((t) => document.querySelector('#heroBanner .hero-title').textContent.trim() !== t, was, { timeout: 5000 });
    /** Grabs the first hero button on the side the finger travels away from and drags 90 px, ending inside the banner: +1 moves the finger left (next pick), -1 right. */
    async function dragOnButton(direction) {
      const g = await app.evaluate(() => {
        const b = document.querySelector('#heroBanner .hero-actions button').getBoundingClientRect();
        const hero = document.querySelector('#heroBanner').getBoundingClientRect();
        return { left: b.x, right: b.x + b.width, y: b.y + b.height / 2, heroLeft: hero.x, heroRight: hero.x + hero.width };
      });
      const startX = direction > 0 ? g.right - 10 : g.left + 10;
      const endX = startX - direction * 90;
      assert.ok(endX > g.heroLeft + 5 && endX < g.heroRight - 5, `the drag ends inside the banner (${JSON.stringify(g)})`);
      await app.swipe({ from: { x: startX, y: g.y }, to: { x: endX, y: g.y }, ms: 220, steps: 10 });
    }

    before(async () => {
      stack = await h.startStack({ size: 'small' });
      browser = await h.launchBrowser();
      app = await h.openApp({ profile, stack, browser });
      await app.page.waitForSelector('#heroBanner .hero-title', { timeout: 30000 });
      await app.evaluate(() => {
        window.__heroOpened = 0;
        const open = window.openItem;
        window.openItem = (it) => { window.__heroOpened++; return open(it); };
      });
    });
    after(async () => {
      if (app) await app.close();
      if (browser) await browser.close().catch(() => {});
      if (stack) await stack.stop();
    });

    test('a swipe that starts on the hero buttons changes the pick, both ways, without pressing them', async () => {
      for (const direction of [1, -1]) {
        const was = await title();
        await dragOnButton(direction);
        await pickChanged(was);
        assert.equal(await pressed(), 0, 'the drag pressed the button');
      }
    });

    test('a click arriving right after a swipe (a mouse drag ending on its own button) is swallowed', async () => {
      const was = await title();
      await dragOnButton(1);
      await pickChanged(was);
      await app.evaluate(() => document.querySelector('#heroBanner .hero-actions button').click());
      assert.equal(await pressed(), 0, 'the click after the swipe went through');
    });

    test('once the swipe is over a tap on the button opens the title', async () => {
      await h.sleep(600);
      await app.tap('#heroBanner .hero-actions button');
      await app.page.waitForFunction(() => window.__heroOpened === 1, null, { timeout: 5000 });
    });
  });
}
