'use strict';
/* Settings: opening and closing, themes (switching, persistence, contrast), footer / TV mode toggles, logs. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const openSettings = async (app, profile) => {
  await app.tap(profile === 'mobile' ? '#mSettingsBtn' : '#settingsBtn');
  await app.page.waitForSelector('#settingsDlg[open]');
};
const closeButton = (app) => app.page.evaluate(() => document.querySelector('#closeSettingsBtn').click());
const isOpen = (app, id) => app.evaluate((i) => Boolean(document.getElementById(i)?.open), id);
const theme = (app) => app.evaluate(() => document.documentElement.dataset.theme);
const storedTheme = (app) => app.evaluate(() => JSON.parse(localStorage.getItem('theme')));
const swatches = (app) => app.page.$$eval('#themes .sw', (els) => els.map((e) => ({ key: e.dataset.th, label: e.getAttribute('aria-label') || e.title || '' })));

/** WCAG contrast of the page text and muted text against the page background, as drawn right now. */
const contrast = (app) => app.evaluate(() => {
  const resolve = (value) => {
    const probe = document.createElement('i');
    probe.style.cssText = `position:absolute;visibility:hidden;color:${value}`;
    document.body.appendChild(probe);
    const rgb = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number);
    probe.remove();
    return rgb;
  };
  const lum = ([r, g, b]) => [r, g, b].map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const bg = resolve('var(--bg)');
  return { text: ratio(resolve('var(--text, var(--fg, #fff))'), bg), body: ratio(getComputedStyle(document.body).color.match(/[\d.]+/g).map(Number), bg), mute: ratio(resolve('var(--mute, #888)'), bg) };
});

suite('settings', {}, ({ t, profile }) => {
  t('opens from the settings button and closes with Done', async (app) => {
    await openSettings(app, profile);
    assert.equal(await isOpen(app, 'settingsDlg'), true);
    await closeButton(app);
    await app.page.waitForFunction(() => !document.getElementById('settingsDlg').open);
  });

  t('Back closes Settings before anything else', async (app) => {
    await openSettings(app, profile);
    await app.back();
    await app.page.waitForFunction(() => !document.getElementById('settingsDlg').open, null, { timeout: 5000 });
    assert.equal((await app.snapshot()).cards > 0, true, 'the catalog is still there');
  });

  t('on a phone Settings is a full-screen page with a back arrow', { profiles: ['mobile'] }, async (app) => {
    await openSettings(app, profile);
    const box = await app.page.locator('#settingsDlg').boundingBox();
    assert.ok(box.width >= app.profileDef.viewport.width - 1 && box.height >= app.profileDef.viewport.height - 1, `page ${Math.round(box.width)}x${Math.round(box.height)}`);
    await app.tap('#settingsDlg .page-back');
    await app.page.waitForFunction(() => !document.getElementById('settingsDlg').open);
  });

  t('shows the connected server and the catalog size', { profiles: ['mobile'] }, async (app) => {
    await openSettings(app, profile);
    const stats = await app.page.$$eval('#setStats [data-stat]', (els) => Object.fromEntries(els.map((e) => [e.dataset.stat, e.textContent.trim()])));
    assert.deepEqual(stats, { vod: String(app.stack.counts.vod), series: String(app.stack.counts.series), live: String(app.stack.counts.live) });
    assert.match(await app.evaluate(() => document.querySelector('#setPlaylistSub').textContent), /127\.0\.0\.1/);
  });

  t('offers at least four themes, each with an accessible name', async (app) => {
    const list = await swatches(app);
    assert.ok(list.length >= 4, `themes: ${list.map((s) => s.key).join(', ')}`);
    assert.ok(list.every((s) => s.key && s.label.length > 2), 'every swatch is labelled');
    assert.equal(new Set(list.map((s) => s.key)).size, list.length);
  });

  t('every theme applies, is remembered, and keeps text readable', async (app) => {
    const list = await swatches(app);
    const seenBackgrounds = new Set();
    for (const { key } of list) {
      await app.page.evaluate((k) => document.querySelector(`#themes .sw[data-th="${k}"]`).click(), key);
      await app.page.waitForFunction((k) => document.documentElement.dataset.theme === k, key);
      assert.equal(await storedTheme(app), key, `${key} is stored`);
      assert.equal(await app.evaluate((k) => document.querySelector(`#themes .sw[data-th="${k}"]`).classList.contains('on'), key), true, `${key} swatch is marked on`);
      const c = await contrast(app);
      assert.ok(c.body >= 4.5, `${key}: body text contrast ${c.body.toFixed(2)}`);
      assert.ok(c.mute >= 3, `${key}: muted text contrast ${c.mute.toFixed(2)}`);
      seenBackgrounds.add(await app.evaluate(() => getComputedStyle(document.body).backgroundColor));
    }
    assert.ok(seenBackgrounds.size >= 3, `themes really differ (${seenBackgrounds.size} distinct backgrounds)`);
  });

  t('the chosen theme survives a reload', async (app) => {
    const list = await swatches(app);
    const pick = list[list.length - 1].key;
    await app.page.evaluate((k) => document.querySelector(`#themes .sw[data-th="${k}"]`).click(), pick);
    await app.page.waitForFunction((k) => document.documentElement.dataset.theme === k, pick);
    await app.waitPersisted();
    await app.reload();
    assert.equal(await theme(app), pick);
    assert.equal(await storedTheme(app), pick);
  });

  t('an unknown stored theme falls back to a real one', { open: { storage: { theme: 'no-such-theme' } }, test: { todo: 'js/app.js applyTheme(): the stored key is used as is, so an unknown value leaves the page unthemed' } }, async (app) => {
    const known = (await swatches(app)).map((s) => s.key);
    assert.ok(known.includes(await theme(app)), `theme "${await theme(app)}" is not one of ${known.join(', ')}`);
  });

  t('the footer help bar can be hidden and the choice is kept', { profiles: ['tv', 'desktop'] }, async (app) => {
    await openSettings(app, profile);
    const hidden = () => app.evaluate(() => document.body.classList.contains('hide-footer'));
    assert.equal(await hidden(), false);
    await app.page.evaluate(() => document.querySelector('#footerBtn').click());
    assert.equal(await hidden(), true);
    assert.match(await app.evaluate(() => document.querySelector('#footerBtn').textContent), /hidden/i);
    assert.equal(await app.evaluate(() => JSON.parse(localStorage.getItem('hideFooter'))), true);
    await app.reload();
    assert.equal(await hidden(), true, 'still hidden after a reload');
  });

  t('TV mode can be switched on and off from Settings and is remembered', { profiles: ['desktop'] }, async (app) => {
    const tvMode = () => app.evaluate(() => document.body.classList.contains('tv-mode'));
    assert.equal(await tvMode(), false);
    await openSettings(app, profile);
    await app.page.evaluate(() => document.querySelector('#tvModeBtn').click());
    assert.equal(await tvMode(), true);
    assert.match(await app.evaluate(() => document.querySelector('#tvModeBtn').textContent), /TV Mode: ON/);
    await app.reload();
    assert.equal(await tvMode(), true, 'kept after a reload');
    await openSettings(app, profile);
    await app.page.evaluate(() => document.querySelector('#tvModeBtn').click());
    assert.equal(await tvMode(), false);
  });

  t('the logs show the connection and never the password', async (app) => {
    await openSettings(app, profile);
    await app.page.evaluate(() => document.querySelector('#logsBtn').click());
    await app.page.waitForSelector('#logDlg[open]');
    const text = await app.evaluate(() => document.querySelector('#logBox').textContent);
    assert.ok(text.length > 50, 'there are log lines');
    assert.match(text, /Xtream|Authenticating|auth/i);
    assert.doesNotMatch(text, /password=(?!\*\*\*)[^&\s]/i, 'passwords in URLs are masked');
    assert.doesNotMatch(text, /\/(movie|series|live)\/[^/\s]+\/(?!\*\*\*)[^/\s]+\//, 'stream URLs hide the password segment');
    await app.page.evaluate(() => document.querySelector('#closeLogsBtn').click());
    await app.page.waitForFunction(() => !document.getElementById('logDlg').open);
  });
});
