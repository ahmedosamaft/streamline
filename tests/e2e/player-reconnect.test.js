'use strict';
/* A stream that fails (it never starts, stalls, or the media element dies while it plays) is asked for again, resuming where it
 * stopped: RECONNECT.attempts times (5), RECONNECT.delayMs (3 s) apart, and only then does the error card appear. The harness turns
 * the policy off in every page (tests of failures want the card at once), so each test here turns it on again: with short timings,
 * except one that runs the app's own. play() is spied on: a reconnect is play(item, { reconnect: true, resumeAt }). */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');

const FAST = { attempts: 5, delayMs: 250, healthyMs: 1500 };
const reconnectOn = (app, over = {}) => app.evaluate((v) => Object.assign(RECONNECT, v), { ...FAST, ...over });
/** Records every play() call and every "player:open" (a reconnect must not announce the open title again). */
const spyPlays = (app) => app.evaluate(() => {
  window.__plays = [];
  window.__opens = 0;
  const real = play;
  play = function (c, opts) {
    window.__plays.push({ id: c && c.id, reconnect: Boolean(opts && opts.reconnect), resumeAt: opts && opts.resumeAt, at: Date.now() });
    return real.apply(this, arguments);
  };
  Events.on('player:open', () => { window.__opens++; });
});
const plays = (app) => app.evaluate(() => window.__plays);
/** The connection dies while the picture plays: the media element reports an error. */
const breakStream = (app) => app.evaluate(() => document.querySelector('#v').dispatchEvent(new Event('error')));
const state = (app) => app.evaluate(() => document.querySelector('#msg').dataset.state);
const stateIs = (app, want, timeout = 20000) => app.page.waitForFunction((s) => document.querySelector('#msg').dataset.state === s, want, { timeout, polling: 50 });
/** What the viewer is told while it waits: the stage's message, and on a phone the overlay's caption under the spinner. */
const saysReconnecting = (app, attempt, timeout = 4000) => app.page.waitForFunction((n) => {
  const re = new RegExp(`Reconnecting \\(attempt ${n} of 5\\)`);
  return re.test(document.querySelector('#msg').textContent) || re.test((document.querySelector('.mp-caption') || {}).textContent || '');
}, attempt, { timeout, polling: 25 });
const playingAgain = (app, timeout = 20000) => app.page.waitForFunction(() => {
  const v = document.querySelector('#v');
  return !v.paused && v.currentTime > 0.3 && document.querySelector('#msg').dataset.state === 'ready';
}, null, { timeout, polling: 50 });
async function startMovie(app, minTime = 3) {
  await app.search('Midnight Harbor');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime });
}

suite('player-reconnect', { size: 'small' }, ({ t, profile }) => {
  t('a stream that breaks while it plays is asked for again, resumes where it stopped and carries on', { allow: R.PLAYER_NOISE }, async (app) => {
    await reconnectOn(app, { delayMs: 1200 });
    await spyPlays(app);
    await startMovie(app);
    const stoppedAt = (await app.video()).currentTime;
    assert.ok(stoppedAt >= 2.5, `it was playing (${stoppedAt.toFixed(1)} s)`);
    await breakStream(app);
    await saysReconnecting(app, 1);
    assert.equal(await state(app), 'loading', 'a status, not the error card');
    if (profile === 'mobile') assert.equal(await app.evaluate(() => document.querySelector('.mp').classList.contains('loading')), true, 'the spinner shows under the caption');
    await playingAgain(app);
    const log = await plays(app);
    assert.deepEqual(log.map((p) => p.reconnect), [false, true], 'the title was asked for once more');
    assert.ok(Math.abs(log[1].resumeAt - stoppedAt) < 1.5, `it asked to carry on at ${log[1].resumeAt} (stopped at ${stoppedAt})`);
    assert.ok(log[1].at - log[0].at >= 1200, 'after the delay');
    assert.ok((await app.video()).currentTime >= stoppedAt - 1, 'the picture carries on where it stopped, not from the start');
    assert.equal(await app.evaluate(() => window.__opens), 1, 'the open title was not announced again');
    assert.match((await R.appLogs(app)).map((e) => e.message).join('\n'), /Stream lost: reconnecting to .* \(attempt 1 of 5\)/, 'the log says what happened');
    await app.page.waitForFunction(() => reconnects === 0, null, { timeout: 6000 }); // it played on for healthyMs: the next trouble gets a fresh set
  });

  t('a stream that never comes back is asked for 5 times, 3 s apart, then the card says so; Try again starts over', { profiles: ['desktop'], allow: R.PLAYER_NOISE, test: { timeout: 120000 } }, async (app) => {
    await app.evaluate(() => { RECONNECT.attempts = 5; }); // the harness turned it off; the timings are the app's own
    assert.deepEqual(await app.evaluate(() => ({ ...RECONNECT })), { attempts: 5, delayMs: 3000, healthyMs: 10000 }, 'the documented policy');
    await spyPlays(app);
    app.stack.setFaults([{ target: 'stream', kind: 'status', status: 503 }]);
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await stateIs(app, 'error', 90000);
    const log = await plays(app);
    assert.deepEqual(log.map((p) => p.reconnect), [false, true, true, true, true, true], 'the title and five more asks');
    for (let i = 1; i < log.length; i++) {
      const gap = log[i].at - log[i - 1].at;
      assert.ok(gap >= 2950 && gap < 12000, `ask ${i}: ${gap} ms after the one before (3 s of waiting plus the time the attempt took)`);
    }
    const card = await app.evaluate(() => ({ text: document.querySelector('#msg').textContent, timers: [reconnectTimer, healthyTimer, startTimer, stallTimer], released: !document.querySelector('#v').hasAttribute('src') }));
    assert.match(card.text, /Tried 5 times to reconnect/);
    assert.match(card.text, /503/);
    assert.deepEqual(card.timers, [0, 0, 0, 0], 'nothing is left running behind the card');
    assert.equal(card.released, true, 'the dead stream is released');
    const logs = await R.appLogs(app);
    assert.equal(logs.filter((e) => /Stream lost: reconnecting/.test(e.message)).length, 5, 'five warnings, one per attempt');
    assert.equal(logs.filter((e) => e.level === 'ERROR' && /Could not play/.test(e.message)).length, 1, 'one error, when it gave up');
    // the viewer asks again: a fresh set of attempts, and it plays now that the server is back
    app.stack.resetFaults();
    await app.evaluate(() => Events.emit('player:retry'));
    await playingAgain(app, 30000);
    assert.deepEqual((await plays(app)).slice(6).map((p) => p.reconnect), [false]);
    assert.equal(await app.evaluate(() => reconnects), 0);
  });

  t('closing the player, or choosing another title, cancels a reconnect that is waiting', { profiles: ['desktop'], allow: R.PLAYER_NOISE }, async (app) => {
    await reconnectOn(app, { delayMs: 1500 });
    await spyPlays(app);
    await startMovie(app);
    await breakStream(app);
    await saysReconnecting(app, 1);
    await app.closePlayerUi();
    await app.sleep(2200);
    assert.equal((await plays(app)).length, 1, 'nothing was asked for after the player closed');
    assert.deepEqual(await app.evaluate(() => ({ closed: cur === null, timers: [reconnectTimer, healthyTimer], reconnects })), { closed: true, timers: [0, 0], reconnects: 0 });
    // another title while it waits
    await startMovie(app);
    await breakStream(app);
    await saysReconnecting(app, 1);
    await app.evaluate(() => play(catalog.vod[3]));
    await playingAgain(app);
    await app.sleep(2200);
    const log = await plays(app);
    assert.deepEqual(log.map((p) => p.reconnect), [false, false, false], `no reconnect for the title that was left (${JSON.stringify(log.map((p) => p.id))})`);
    assert.equal(await app.evaluate(() => cur.id), log[2].id, 'the title that was chosen is the one playing');
    assert.equal(await app.evaluate(() => reconnects), 0);
  });

  t('what asking again cannot fix is not asked for again: a stream that is gone, a server that says wait, a format the device cannot open', { profiles: ['desktop'], allow: R.PLAYER_NOISE }, async (app) => {
    await reconnectOn(app);
    await spyPlays(app);
    for (const [status, expected] of [[404, /404/], [429, /429/]]) {
      app.stack.resetFaults();
      app.stack.setFaults([{ target: 'stream', kind: 'status', status }]);
      await app.evaluate(() => play(catalog.vod[1]));
      await stateIs(app, 'error');
      assert.match(await app.evaluate(() => document.querySelector('#msg').textContent), expected);
      assert.doesNotMatch(await app.evaluate(() => document.querySelector('#msg').textContent), /Tried/, `HTTP ${status}: the viewer is asked to decide`);
      await app.evaluate(() => closePlayer());
    }
    // a format the device cannot open (the picture also fails, or the card would never show)
    app.stack.resetFaults();
    app.stack.setFaults([{ target: 'stream', kind: 'status', status: 503 }]);
    await app.evaluate(() => { HTMLMediaElement.prototype.canPlayType = () => ''; });
    await app.evaluate(() => play(catalog.vod.find((x) => x.ext === 'avi')));
    await stateIs(app, 'error');
    assert.match(await app.evaluate(() => document.querySelector('#msg').textContent), /can't play AVI/);
    assert.equal((await plays(app)).filter((p) => p.reconnect).length, 0, 'no attempt for any of them');
  });

  t('offline it does not use its attempts up: the card waits, and playback resumes when the connection is back', { profiles: ['desktop'], allow: R.PLAYER_NOISE }, async (app) => {
    await reconnectOn(app);
    await spyPlays(app);
    await startMovie(app, 6);
    const stoppedAt = (await app.video()).currentTime;
    await app.context.setOffline(true);
    await breakStream(app);
    await stateIs(app, 'error', 8000);
    assert.match(await app.evaluate(() => document.querySelector('#msg').textContent), /offline/i);
    await app.sleep(800);
    assert.equal((await plays(app)).filter((p) => p.reconnect).length, 0, 'no attempt while there is no connection');
    assert.equal(await app.evaluate(() => reconnects), 0, 'and none used');
    await app.context.setOffline(false);
    await playingAgain(app);
    assert.ok((await app.video()).currentTime >= stoppedAt - 2, 'it resumed where it stopped');
  });

  t('zapping cancels the reconnect of the channel you left, and the last one gets all its attempts', { profiles: ['desktop'], allow: R.PLAYER_NOISE, test: { timeout: 90000 } }, async (app) => {
    await reconnectOn(app, { delayMs: 200 });
    await spyPlays(app);
    app.stack.setFaults([{ target: 'stream', kind: 'status', status: 503 }]);
    for (let i = 0; i < 5; i++) {
      await app.evaluate((n) => play(catalog.live[n]), i);
      await app.sleep(350);
    }
    const last = await app.evaluate(() => cur.id);
    await stateIs(app, 'error', 60000);
    const log = await plays(app);
    const asks = log.filter((p) => p.reconnect);
    assert.ok(asks.length > 0 && asks.every((p) => p.id === last), `only the channel on screen was asked for again (${JSON.stringify(asks.map((p) => p.id))}, on screen: ${last})`);
    assert.equal(asks.length, 5, 'with every attempt it is owed');
    assert.deepEqual(await app.evaluate(() => [reconnectTimer, healthyTimer]), [0, 0]);
  });
});
