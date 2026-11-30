'use strict';
/* Secrets stay out of the logs. The Logs dialog (and its Copy button), the in-memory log buffer, the safety net's buffer
 * and the console must never show the provider password or a token: after logging in (also with a wrong password),
 * playing a movie, loading playlists whose URLs carry the credentials in every shape providers use, and triggering errors.
 * The login of the mock is unmistakable on purpose (the default demo/demo would match everything). */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');
const { sleep } = require('../helpers/util');

const USER = 'alice-77';
const PASS = 'Zq9-unmistakable';
const BAD = 'Wr0ng-Passw0rd';
const TOKEN = 'tok-9f8e7d6c5b';

const SECRETS = [['the password', PASS], ['the wrong password that was typed', BAD], ['a token', TOKEN]];
const SHAPES = [
  ['a /type/user/password/ path', /\/(?:live|movie|series|timeshift|playlist|streaming)\/[^/\s"'?]+\/(?!\*\*\*)[^/\s"'?]+\//i],
  ['a password, pass, pwd or token query value', /[?&](?:password|pass|pwd|token)=(?!\*\*\*)[^&#\s"']+/i],
  ['user:password@host', /\/\/[^/\s:@"']+:(?!\*\*\*)[^/\s@"']+@/]
];

/** Everything the app and the page have said, by where a viewer or a support request could see it. */
async function logTexts(app) {
  await app.page.evaluate(() => document.querySelector('#logsBtn').click());
  await app.page.waitForSelector('#logDlg[open]', { timeout: 5000 });
  const visible = await app.page.evaluate(() => document.querySelector('#logBox').innerText);
  await app.page.evaluate(() => document.querySelector('#closeLogsBtn').click());
  await app.page.waitForFunction(() => !document.querySelector('#logDlg[open]'), null, { timeout: 5000 });
  return {
    'the Logs dialog': visible,
    'the log buffer': JSON.stringify(await app.page.evaluate(() => uiLogs)),
    "the safety net's buffer": JSON.stringify(await app.page.evaluate(() => (window.SafetyNet ? SafetyNet.recent() : []))),
    'the browser console': app.consoleLog.map((m) => m.text).join('\n')
  };
}

/** What leaks, as readable lines: which place, what, and a snippet around it. */
function findLeaks(texts, { secrets = SECRETS, shapes = SHAPES } = {}) {
  const found = [];
  const snippet = (text, at, len) => `…${text.slice(Math.max(0, at - 40), at + len + 20).replace(/\s+/g, ' ')}…`;
  for (const [where, text] of Object.entries(texts)) {
    for (const [what, value] of secrets) {
      const at = text.indexOf(value);
      if (at >= 0) found.push(`${what} ("${value}") appears in ${where}: ${snippet(text, at, value.length)}`);
    }
    for (const [what, re] of shapes) {
      const m = re.exec(text);
      if (m) found.push(`${what} appears in ${where}: ${snippet(text, m.index, m[0].length)}`);
    }
  }
  return found;
}

const FIRST_RUN = { login: 'none', ready: 'none' };
const MOCK = { credentials: { username: USER, password: PASS } };

const shortenPlayerTimeouts = (app) => app.page.evaluate(() => { SUPERVISOR.startMs = 6000; SUPERVISOR.stallMs = 4000; });
const entry = (title, url, group = 'Leaks') => `#EXTINF:-1 tvg-logo="" group-title="${group}",${title}\n${url}`;

/** The first-run dialog: paste playlist text on the File tab and load it. */
async function loadM3uText(app, text) {
  await app.page.waitForSelector('#dlg[open]');
  await app.page.evaluate((t) => {
    document.querySelector('#tabs button[data-t="file"]').click();
    document.querySelector('#m3uPaste').value = t;
    document.querySelector('#load').click();
  }, text);
  await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0 && !document.querySelector('dialog[open]'), null, { timeout: 20000 });
}

/** The URL tab: ask the app to download a playlist from a link. Returns once the app has answered (loaded or an error line). */
async function loadM3uLink(app, url) {
  await app.page.waitForSelector('#dlg[open]');
  await app.page.evaluate((u) => {
    document.querySelector('#tabs button[data-t="url"]').click();
    document.querySelector('#url').value = u;
    document.querySelector('#load').click();
  }, url);
  await app.page.waitForFunction(() => document.querySelector('#err').textContent.trim().length > 0 || !document.querySelector('dialog[open]'), null, { timeout: 30000 });
}

/** Finds a card by title in whichever section holds it, plays it, waits for playback or for the failure card, closes. */
async function playByTitle(app, title) {
  for (const section of ['vod', 'live', 'series']) {
    await app.section(section);
    await app.page.waitForFunction((s) => document.querySelector('#sections .sec.on')?.dataset.sec === s, section, { timeout: 5000 });
    await app.search(title, { timeout: 8000 }).catch(() => {});
    if ((await app.card(title).count()) > 0) {
      await app.tap(app.card(title));
      await app.page.waitForFunction(() => { const s = document.querySelector('#msg').dataset.state; return s === 'ready' || s === 'error'; }, null, { timeout: 25000 });
      await sleep(300);
      await app.closePlayerUi();
      await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 8000 });
      await app.clearSearch().catch(() => {});
      return section;
    }
  }
  throw new Error(`no card for "${title}" in any section`);
}

suite('credentials', { size: 'small', profiles: ['mobile'], mock: MOCK }, ({ t }) => {
  t('the provider password never reaches the logs: login, a wrong password, playback and failures', {
    open: FIRST_RUN,
    allow: R.PLAYER_NOISE,
    test: { timeout: 120000 }
  }, async (app, ctx) => {
    await shortenPlayerTimeouts(app);
    await app.page.waitForSelector('#dlg[open]');
    // A wrong password first: the dialog explains, and what was typed must not be logged either.
    await app.fillLogin({ server: ctx.stack.mockUrl, user: USER, pass: BAD });
    await app.page.evaluate(() => document.querySelector('#load').click());
    await app.page.waitForFunction(() => /invalid|password|auth/i.test(document.querySelector('#err').textContent), null, { timeout: 30000 });
    await app.fillLogin({ pass: PASS });
    await app.page.evaluate(() => document.querySelector('#load').click());
    await app.waitReady({ timeout: 40000 });
    await app.waitNoDialogs();

    await R.pickMovie(app);
    await app.waitPlaying({ minTime: 1 });
    await app.closePlayerUi();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'));

    // Failures that put URLs into messages: a refused stream (another movie: the first one is in the browser's cache), then a failing API during a manual reload.
    ctx.stack.setFaults([{ target: 'stream', kind: 'status', status: 403 }]);
    await R.pickMovie(app, 'Desert Storm');
    await app.page.waitForFunction(() => document.querySelector('#msg').dataset.state === 'error', null, { timeout: 30000 });
    await app.closePlayerUi();
    ctx.stack.setFaults([{ target: 'api', kind: 'status', status: 500 }, { target: 'm3u', kind: 'status', status: 500 }]);
    await app.page.evaluate(() => document.querySelector('#addBtn').click());
    await app.page.waitForSelector('#dlg[open]');
    await app.page.evaluate(() => document.querySelector('#load').click());
    await app.page.waitForFunction(() => document.querySelector('#err').textContent.trim().length > 0, null, { timeout: 30000 });

    // The shapes of a normal Xtream login: the password itself, the typed wrong one, password= values and /movie/user/password/ paths.
    assert.deepEqual(findLeaks(await logTexts(app)), []);
  });

  const todo = (why) => ({ test: { todo: process.env.SL_NO_TODO ? false : why, timeout: 120000 }, allow: R.PLAYER_NOISE });

  t('a password inside /timeshift/ and /streaming/ style paths is masked in the logs', {
    open: FIRST_RUN,
    ...todo('js/app.js redactClient (and SafetyNet redact) only mask /live|movie|series/user/pass/ paths and password= parameters: other path shapes ("/timeshift/user/pass/...", "/streaming/user/pass/...") are logged in clear')
  }, async (app, ctx) => {
    await shortenPlayerTimeouts(app);
    const m = ctx.stack.mockUrl;
    await loadM3uText(app, ['#EXTM3U', entry('Leak Timeshift', `${m}/timeshift/${USER}/${PASS}/60/2026-01-01:12-00/500000.ts`), entry('Leak Series Path', `${m}/streaming/${USER}/${PASS}/500000.m3u8`)].join('\n'));
    await playByTitle(app, 'Leak Timeshift');
    await playByTitle(app, 'Leak Series Path');
    assert.deepEqual(findLeaks(await logTexts(app), { secrets: [SECRETS[0]], shapes: [SHAPES[0]] }), []);
  });

  t('a playlist link with the credentials in its path is masked when the app logs it', {
    open: FIRST_RUN,
    ...todo('js/app.js logs "Fetching M3U playlist link" and the request with the URL as typed: a /playlist/user/pass/ path is not masked')
  }, async (app, ctx) => {
    await loadM3uLink(app, `${ctx.stack.mockUrl}/playlist/${USER}/${PASS}/m3u_plus`);
    assert.deepEqual(findLeaks(await logTexts(app), { secrets: [SECRETS[0]], shapes: [SHAPES[0]] }), []);
  });

  t('a token in a stream or playlist URL is masked in the logs', {
    open: FIRST_RUN,
    ...todo('js/app.js redactClient does not know "token=" (SafetyNet.redact does, but the app log buffer is filled through redactClient): tokens in stream and playlist URLs are logged in clear')
  }, async (app, ctx) => {
    await shortenPlayerTimeouts(app);
    const m = ctx.stack.mockUrl;
    await loadM3uText(app, ['#EXTM3U', entry('Leak Token Live', `${m}/live/x/y/500000.m3u8?token=${TOKEN}`), entry('Leak Token Movie', `${m}/movie/x/y/10000.mp4?expires=1&token=${TOKEN}`, 'Movies')].join('\n'));
    await playByTitle(app, 'Leak Token Live');
    await playByTitle(app, 'Leak Token Movie');
    assert.deepEqual(findLeaks(await logTexts(app), { secrets: [SECRETS[2]], shapes: [SHAPES[1]] }), []);
  });

  t('user:password@host in a URL is masked in the logs', {
    open: FIRST_RUN,
    ...todo('js/app.js log redaction has no rule for credentials in the URL authority (user:password@host)')
  }, async (app, ctx) => {
    await shortenPlayerTimeouts(app);
    const port = new URL(ctx.stack.mockUrl).port;
    await loadM3uText(app, ['#EXTM3U', entry('Leak Userinfo', `http://${USER}:${PASS}@127.0.0.1:${port}/live/x/y/500000.ts`)].join('\n'));
    await playByTitle(app, 'Leak Userinfo');
    assert.deepEqual(findLeaks(await logTexts(app), { secrets: [SECRETS[0]], shapes: [SHAPES[2]] }), []);
  });
});

test('the detector itself: it finds an unmasked password, token and user:password@host, and accepts masked ones', () => {
  const found = findLeaks({ 'a log': `GET http://h/movie/${USER}/${PASS}/1.mp4 -> 200 | ?token=${TOKEN} | http://${USER}:${PASS}@h/x` });
  assert.ok(found.some((f) => /the password/.test(f)));
  assert.ok(found.some((f) => /a token/.test(f)));
  assert.ok(found.some((f) => /\/type\/user\/password\//.test(f)));
  assert.ok(found.some((f) => /user:password@host/.test(f)));
  assert.deepEqual(findLeaks({ 'a log': 'GET http://h/movie/alice-77/***/1.mp4?token=*** -> 200 http://alice-77:***@h/x' }), []);
});
