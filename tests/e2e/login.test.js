'use strict';
/* First run, the login dialog and the playlist sources (Xtream login, M3U link, pasted M3U). */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { freePort } = require('../helpers/stack');

const FIRST_RUN = { login: 'none', ready: 'none' };
const errorText = (app) => app.evaluate(() => document.querySelector('#err').textContent.trim());
const waitError = (app) => app.page.waitForFunction(() => document.querySelector('#err').textContent.trim() !== '', null, { timeout: 20000 });
const loginIdle = (app) => app.page.waitForFunction(() => { const b = document.querySelector('#load'); return b && !b.disabled && b.textContent.trim() === 'Load'; }, null, { timeout: 20000 });
const clickLoad = (app) => app.page.evaluate(() => document.querySelector('#load').click());
const openDialogs = async (app) => (await app.snapshot()).openDialogs;

/** Types the mock's get.php link into the "M3U link" tab, loads it and waits for the catalog. */
async function loadM3uLink(app) {
  await app.page.waitForSelector('#dlg[open]');
  const link = `${app.mockUrl}/get.php?username=demo&password=demo&type=m3u_plus&output=ts`;
  await app.page.evaluate((url) => {
    document.querySelector('#tabs button[data-t="url"]').click();
    const input = document.querySelector('#url');
    input.value = url;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#load').click();
  }, link);
  await app.waitReady();
  await app.waitNoDialogs();
}

suite('login', {}, ({ t, profile }) => {
  t('first run opens the login dialog over an empty catalog', { open: FIRST_RUN }, async (app) => {
    await app.page.waitForSelector('#dlg[open]');
    const snap = await app.snapshot();
    assert.deepEqual(snap.openDialogs, ['dlg']);
    assert.equal(snap.cards, 0, 'no cards without a playlist');
    assert.equal(snap.loading, false, 'the loading screen is not left covering the dialog');
    assert.equal(await app.evaluate(() => document.querySelector('#xp').value), '', 'the password field starts empty');
    assert.equal(await errorText(app), '');
    assert.deepEqual(await app.page.$$eval('#tabs button', (b) => b.map((x) => x.textContent.trim())), ['M3U link', 'Xtream login', 'File / Paste']);
    assert.equal(await app.evaluate(() => document.querySelector('#tabs button.on').dataset.t), 'xt', 'Xtream login is the default tab');
    assert.match(await app.evaluate(() => document.querySelector('#msg').textContent), /Add a playlist/i);
  });

  t('a wrong password is explained, the dialog stays usable and the right one then works', { open: FIRST_RUN }, async (app) => {
    await app.loginViaUi({ pass: 'wrong-password' });
    await waitError(app);
    assert.match(await errorText(app), /invalid username or password/i);
    assert.deepEqual(await openDialogs(app), ['dlg'], 'the dialog is still open');
    await loginIdle(app);
    await app.loginViaUi();
    await app.waitReady();
    await app.waitNoDialogs();
    assert.deepEqual(await openDialogs(app), []);
  });

  t('missing server or user name is reported without any request', { open: FIRST_RUN }, async (app) => {
    await app.page.waitForSelector('#dlg[open]');
    await app.fillLogin({ server: '', user: '', pass: 'x' });
    await app.stack.resetStats();
    await clickLoad(app);
    await waitError(app);
    assert.match(await errorText(app), /enter server and username/i);
    assert.equal(app.stack.stats().log.length, 0, 'nothing was sent to the provider');
  });

  t('an unreachable server ends in an error message, not a hang', { open: FIRST_RUN }, async (app) => {
    const closedPort = await freePort();
    await app.loginViaUi({ server: `http://127.0.0.1:${closedPort}` });
    await waitError(app);
    assert.ok((await errorText(app)).length > 10, 'the message says something');
    await loginIdle(app);
    assert.deepEqual(await openDialogs(app), ['dlg']);
    assert.equal((await app.snapshot()).loading, false);
  });

  t('a successful login closes the dialog, shows the catalog and survives a reload', { open: FIRST_RUN }, async (app) => {
    await app.loginViaUi();
    await app.waitReady();
    await app.waitNoDialogs();
    const snap = await app.snapshot();
    assert.deepEqual(snap.openDialogs, []);
    assert.deepEqual([snap.counts.vod, snap.counts.series, snap.counts.live], [String(app.stack.counts.vod), String(app.stack.counts.series), String(app.stack.counts.live)]);
    const saved = await app.evaluate(() => JSON.parse(localStorage.getItem('xtMeta')));
    assert.equal(saved.s, app.stack.mockUrl, 'the server is remembered');
    assert.equal(saved.u, 'demo');
    await app.waitPersisted();
    await app.reload();
    assert.deepEqual(await openDialogs(app), [], 'no login prompt on the next start');
    assert.ok((await app.snapshot()).cards > 0);
  });

  t('Cancel closes the dialog and Settings brings it back', { open: FIRST_RUN }, async (app) => {
    await app.page.waitForSelector('#dlg[open]');
    await app.page.evaluate(() => document.querySelector('#cancel').click());
    await app.page.waitForSelector('#dlg:not([open])', { state: 'attached' });
    assert.deepEqual(await openDialogs(app), []);
    await app.tap(profile === 'mobile' ? '#mSettingsBtn' : '#settingsBtn');
    await app.page.waitForSelector('#settingsDlg[open]');
    await app.tap('#addBtn');
    await app.page.waitForSelector('#dlg[open]');
    assert.deepEqual(await openDialogs(app), ['dlg'], 'Settings gave way to the login dialog');
  });

  t('an M3U link loads the playlist and its movies play', { open: FIRST_RUN }, async (app) => {
    await loadM3uLink(app);
    const snap = await app.snapshot();
    assert.deepEqual(snap.openDialogs, []);
    assert.ok(Number(snap.counts.vod) >= app.stack.counts.vod, `every movie is listed (${snap.counts.vod})`);
    assert.ok(Number(snap.counts.live) > 40, `channels are listed (${snap.counts.live})`);
    assert.ok(Number(snap.counts.series) > 10, `series were built from episode lines (${snap.counts.series})`);
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
  });

  t('an M3U channel is a channel even when its group is called Movies', { open: FIRST_RUN, test: { todo: 'js/app.js parseM3UCatalog: the group-name test for VOD ignores that the URL says /live/' } }, async (app) => {
    await loadM3uLink(app);
    const snap = await app.snapshot();
    assert.equal(snap.counts.vod, String(app.stack.counts.vod), 'movies are exactly the /movie/ entries');
    assert.equal(snap.counts.live, String(app.stack.counts.live), 'channels are exactly the /live/ entries');
  });

  t('an M3U served as audio/x-mpegurl keeps its entries', { open: FIRST_RUN, test: { todo: 'server.js: /proxy rewrites any *mpegurl response as an HLS manifest, which turns M3U entries into /proxy?url= links' } }, async (app) => {
    app.stack.setConfig({ m3uContentType: 'audio/x-mpegurl' });
    await loadM3uLink(app);
    const snap = await app.snapshot();
    assert.equal(snap.counts.vod, String(app.stack.counts.vod));
    assert.equal(snap.counts.live, String(app.stack.counts.live));
  });

  t('pasted M3U content loads', { open: FIRST_RUN }, async (app) => {
    await app.page.waitForSelector('#dlg[open]');
    const m3u = [
      '#EXTM3U',
      `#EXTINF:-1 tvg-logo="" group-title="Pasted Movies",Pasted Movie`,
      `${app.mockUrl}/movie/demo/demo/10000.mp4`,
      `#EXTINF:-1 tvg-logo="" group-title="Pasted Live",Pasted Channel`,
      `${app.mockUrl}/live/demo/demo/500000.m3u8`
    ].join('\n');
    await app.page.evaluate((text) => {
      document.querySelector('#tabs button[data-t="file"]').click();
      document.querySelector('#m3uPaste').value = text;
      document.querySelector('#load').click();
    }, m3u);
    await app.page.waitForFunction(() => document.querySelector('#cnt-vod').textContent.trim() === '1' && document.querySelector('#cnt-live').textContent.trim() === '1', null, { timeout: 15000 });
    assert.deepEqual(await openDialogs(app), []);
    assert.deepEqual(await app.cardTitles(), ['Pasted Movie']);
  });

  t('an empty playlist is rejected with a clear message', { open: FIRST_RUN }, async (app) => {
    await app.page.waitForSelector('#dlg[open]');
    await app.page.evaluate(() => {
      document.querySelector('#tabs button[data-t="file"]').click();
      document.querySelector('#m3uPaste').value = '#EXTM3U\nnot a playlist';
      document.querySelector('#load').click();
    });
    await waitError(app);
    assert.match(await errorText(app), /no channels, movies, or series/i);
    assert.deepEqual(await openDialogs(app), ['dlg']);
  });
});
