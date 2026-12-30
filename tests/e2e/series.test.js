'use strict';
/* Series: open a series, seasons and episodes, play an episode, resume, auto-advance, favorites, failures. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const episodeRows = (app) => app.page.$$eval('#list .ch', (els) => els.map((e) => ({ id: e.dataset.itemId, text: (e.querySelector('b') || e).textContent.trim() })));
const seasonChips = (app) => app.chips();
const navVisible = (app) => app.evaluate(() => { const n = document.querySelector('#seriesNav'); return Boolean(n && !n.hidden); });

/** Series tab -> search -> open the card, then wait for what the test expects: 'episodes' (the rows), 'empty' (a series
 *  with no episodes) or 'error' (the provider failed). The page flashes an error state before loading (see the todo
 *  test below), so an error is only believed once it names the failure. */
async function openSeries(app, query, shownTitle = query, expect = 'episodes') {
  await app.section('series');
  await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'series');
  await app.search(query);
  await app.tap(app.card(shownTitle));
  await app.page.waitForFunction((want) => {
    const nav = document.querySelector('#seriesNav');
    if (!nav || nav.hidden) return false;
    const list = document.querySelector('#list');
    const text = list.textContent;
    if (want === 'episodes') return list.querySelectorAll('.ch').length > 0 && Boolean(document.querySelector('#groups .g'));
    if (want === 'empty') return /no episodes/i.test(text);
    return /50\d|unavailable|server returned|http/i.test(text);
  }, expect, { timeout: 20000 });
}

suite('series', {}, ({ t, profile }) => {
  t('opens a series with its seasons and every episode in order', async (app) => {
    await openSeries(app, 'Nile Detectives');
    assert.equal(await navVisible(app), true);
    assert.match(await app.evaluate(() => document.querySelector('#seriesNav .stitle').textContent), /Nile Detectives/);
    const chips = await seasonChips(app);
    assert.deepEqual(chips.map((c) => [c.name, c.count]), [['All Seasons', 24], ['Season 1', 8], ['Season 2', 8], ['Season 3', 8]]);
    assert.equal(chips[0].on, true);
    const rows = await episodeRows(app);
    assert.equal(rows.length, 24);
    const codes = rows.map((r) => /S(\d\d)E(\d\d)/.exec(r.text)).map((m) => m && `${m[1]}${m[2]}`);
    assert.deepEqual(codes, [...codes].sort(), 'episodes are in season/episode order');
    assert.match(rows[0].text, /S01E01/);
    assert.match(rows[23].text, /S03E08/);
  });

  t('a season chip shows just that season', async (app) => {
    await openSeries(app, 'Nile Detectives');
    await app.tap(app.page.locator('#groups .g[data-sn="Season 2"]'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.sn === 'Season 2');
    const rows = await episodeRows(app);
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => /S02E0\d/.test(r.text)), rows.map((r) => r.text).join(' | '));
  });

  t('a six-season series lists all 120 episodes', async (app) => {
    await openSeries(app, 'The Long Season', 'The Long Season');
    const chips = await seasonChips(app);
    assert.equal(chips.length, 7, 'All Seasons plus six');
    assert.equal(chips[0].count, 120);
    assert.equal((await episodeRows(app)).length, 120);
  });

  t('playing an episode shows the series in the title', async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[2].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    const title = await app.evaluate(() => document.querySelector('#title').textContent.trim());
    assert.match(title, /Nile Detectives/);
    assert.match(title, /S01E03/);
    assert.equal(await app.evaluate(() => document.querySelector('#msg').dataset.state), 'ready');
  });

  t('closing the player with its Close button leaves you in the episode list', { profiles: ['desktop'] }, async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[2].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    await app.closePlayerUi();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
    assert.equal(await navVisible(app), true, 'still inside the series');
    assert.equal((await episodeRows(app)).length, 24);
  });

  // The docked mini bar is a persistent bar, not a layer (the YouTube model): Back navigates the page first, the video keeps
  // playing in the bar, and only when no page is left does Back close the bar. The cross on the bar closes it directly.
  t('Back from a playing episode: minimize to the bar, then the series page goes (the bar plays on), then the bar closes, then nothing is left', { profiles: ['mobile'] }, async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[2].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    // The app ignores a second Back within 250 ms, and a Back while the dock animation runs would be lost: wait like a person.
    const back = async () => {
      await app.page.waitForFunction(() => !document.body.classList.contains('mini-anim'), null, { timeout: 4000 });
      await app.sleep(350);
      await app.back();
    };

    await back();
    await app.page.waitForFunction(() => document.body.classList.contains('mini'), null, { timeout: 4000 });
    assert.equal(await navVisible(app), true, 'first Back: the series page behind the player is untouched');
    assert.equal((await app.video()).paused, false, 'the video keeps playing in the mini bar');

    await back();
    await app.page.waitForFunction(() => document.querySelector('#seriesNav').hidden, null, { timeout: 4000 });
    assert.ok((await app.cardTitles()).includes('Nile Detectives'), 'second Back: the series list is shown again');
    assert.equal(await app.evaluate(() => document.body.classList.contains('mini') && !document.body.classList.contains('no-media')), true, 'the mini bar is still docked');
    const t0 = (await app.video()).currentTime;
    await app.sleep(1200);
    const after = await app.video();
    assert.equal(after.paused, false, 'the video keeps playing in the bar after the page went');
    assert.ok(after.currentTime > t0, 'and it advances');

    await back();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 4000 });
    assert.equal(await app.evaluate(() => document.body.classList.contains('mini')), false, 'third Back: the bar is closed');
    assert.equal(await app.evaluate(() => BackNavigator.dispatch()), false, 'nothing is left to peel: the next Back belongs to the platform (exit)');
    assert.equal(await app.page.evaluate(() => Boolean(document.querySelector('#tvExitDlg[open]'))), false, 'no TV exit prompt on a phone');
  });

  t('the cross on the mini bar closes it at once, whatever page is behind', { profiles: ['mobile'] }, async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[2].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    await app.back();
    await app.page.waitForFunction(() => document.body.classList.contains('mini'), null, { timeout: 4000 });
    await app.page.waitForFunction(() => !document.body.classList.contains('mini-anim'), null, { timeout: 4000 });
    await app.sleep(450);
    await app.tap('.mini-btn[data-act="close"]');
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 4000 });
    assert.equal(await navVisible(app), true, 'the series page stays where it was');
    assert.equal((await app.video()).paused, true, 'playback stopped');
  });

  // On the TV the inline player stays beside the list on purpose: Back peels fullscreen, then the series page (the
  // video keeps playing next to the series list), then the player, then offers to exit.
  t('Back on the remote: fullscreen, then the series page, then the player, then the exit prompt', { profiles: ['tv'] }, async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[2].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    await app.page.waitForFunction(() => document.body.classList.contains('stage-fs'), null, { timeout: 6000 });
    const step = async () => { await app.sleep(350); await app.press('Back'); }; // the app ignores a second Back within 250 ms

    await step();
    await app.page.waitForFunction(() => !document.body.classList.contains('stage-fs'), null, { timeout: 4000 });
    assert.equal(await app.isPlayerOpen(), true, 'first Back: out of fullscreen, still the inline player');
    assert.equal(await navVisible(app), true, 'and the episode list is still beside it');

    await step();
    await app.page.waitForFunction(() => document.querySelector('#seriesNav').hidden, null, { timeout: 4000 });
    assert.equal(await app.isPlayerOpen(), true, 'second Back: the series page goes, the player stays');
    assert.equal((await app.video()).paused, false, 'the video keeps playing beside the series list');
    assert.ok((await app.cardTitles()).includes('Nile Detectives'), 'the series list is shown');

    await step();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 4000 });

    await step();
    await app.page.waitForSelector('#tvExitDlg[open]', { timeout: 4000 });
  });

  t('Back from a series returns to the series list', async (app) => {
    await openSeries(app, 'Nile Detectives');
    if (profile === 'tv') await app.press('Back');
    else if (profile === 'mobile') await app.back();
    else await app.tap('#backSeries');
    await app.page.waitForFunction(() => document.querySelector('#seriesNav').hidden);
    assert.ok((await app.cardTitles()).includes('Nile Detectives'), 'the series card is listed again');
  });

  t('remembers where you stopped and offers to resume', async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[1].id}"]`));
    await app.waitPlaying({ minTime: 6.5 });
    await app.closePlayerUi();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'));
    if (!(await navVisible(app))) { // on the remote Back also peels the series page off (intended): open it again
      await app.tap(app.card('Nile Detectives'));
      await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24);
    }
    const resume = app.page.locator('#resumeSeriesBtn');
    await resume.waitFor({ state: 'attached', timeout: 10000 });
    assert.match(await resume.textContent(), /S01E02/);
    await app.page.evaluate(() => document.querySelector('#resumeSeriesBtn').click());
    await app.waitPlaying({ minTime: 0.5 });
    assert.match(await app.evaluate(() => document.querySelector('#title').textContent), /S01E02/);
    assert.ok((await app.video()).currentTime >= 4, `playback resumed near where it stopped (${(await app.video()).currentTime.toFixed(1)}s)`);
  });

  t('when an episode ends the next one starts by itself', async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[0].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    await app.evaluate(() => { const v = document.querySelector('#v'); v.currentTime = Math.max(0, v.duration - 1.2); });
    await app.page.waitForFunction(() => /S01E02/.test(document.querySelector('#title').textContent), null, { timeout: 20000 });
    await app.waitPlaying({ minTime: 0.5 });
    assert.match(await app.evaluate(() => document.querySelector('#title').textContent), /S01E02/);
  });

  // ---- the Next episode button ----
  const waitEpisode = (app, code) => app.page.waitForFunction((c) => document.querySelector('#title').textContent.includes(c), code, { timeout: 20000 });
  /** Where a Next button is on offer right now: the now-playing actions, the fullscreen bar, the phone's overlay. */
  const nextOffers = (app) => app.evaluate(() => ({ now: !document.querySelector('#nextEpBtn').hidden, bar: !document.querySelector('#fsNextBtn').hidden, phone: Boolean(document.querySelector('.mp')) && document.querySelector('.mp').classList.contains('can-next') }));
  const openRow = (app, id) => app.evaluate((x) => document.querySelector(`#list .ch[data-item-id="${x}"]`).click(), id);
  /** The phone's controls come up with a tap on the picture, which also hides them again: tap only when they are not shown. */
  async function showPhoneControls(app) {
    if (await app.evaluate(() => document.querySelector('.mp').classList.contains('show'))) return;
    await app.tap('#stage');
    await app.page.waitForFunction(() => document.querySelector('.mp').classList.contains('show'), null, { timeout: 4000 });
  }
  /** Presses Next the way a person on this profile does: a tap on the phone's overlay, the remote's arrows and OK on the TV's fullscreen bar, a click on the actions. */
  async function pressNext(app) {
    if (profile === 'mobile') {
      await showPhoneControls(app);
      await app.tap('.mp [data-act="next"]');
    } else if (profile === 'tv') {
      await app.evaluate(() => showFsCtrlBar('play'));
      for (let i = 0; i < 8 && (await app.evaluate(() => tvFocusedEl && tvFocusedEl.id)) !== 'fsNextBtn'; i++) await app.press('Right');
      assert.equal(await app.evaluate(() => tvFocusedEl && tvFocusedEl.id), 'fsNextBtn', 'the arrows of the remote reach Next episode on the fullscreen bar');
      await app.press('Enter');
    } else {
      await app.tap('#nextEpBtn');
    }
  }

  t('Next episode plays the following episode, goes on over the end of a season, and is not offered after the last one', async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[0].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    await app.page.waitForFunction(() => !document.querySelector('#nextEpBtn').hidden, null, { timeout: 5000 });
    const offered = await nextOffers(app);
    assert.equal(offered.now && offered.bar, true, 'both the now-playing actions and the fullscreen bar offer it');
    if (profile === 'mobile') {
      await app.page.waitForFunction(() => document.querySelector('.mp').classList.contains('can-next'), null, { timeout: 4000 });
      await showPhoneControls(app);
      const g = await app.evaluate(() => {
        const r = (s) => document.querySelector(s).getBoundingClientRect();
        const next = r('.mp [data-act="next"]'), full = r('.mp [data-act="fullscreen"]'), time = r('.mp-time');
        return { nextL: next.left, nextR: next.right, w: next.width, h: next.height, fullL: full.left, fullR: full.right, timeR: time.right, vw: innerWidth };
      });
      assert.ok(g.w >= 40 && g.h >= 40, `a thumb-sized target (${g.w}x${g.h})`);
      assert.ok(g.nextL >= g.timeR && g.nextR <= g.fullL + 0.5 && g.fullR <= g.vw, `Next sits between the time and the fullscreen button inside the screen: ${JSON.stringify(g)}`);
    }
    await pressNext(app);
    await waitEpisode(app, 'S01E02');
    await app.waitPlaying({ minTime: 0.5 });
    await openRow(app, rows[7].id); // the last of season 1
    await waitEpisode(app, 'S01E08');
    await pressNext(app);
    await waitEpisode(app, 'S02E01');
    await openRow(app, rows[23].id); // the last of the series
    await waitEpisode(app, 'S03E08');
    await app.page.waitForFunction(() => document.querySelector('#nextEpBtn').hidden && document.querySelector('#fsNextBtn').hidden && !document.querySelector('.mp')?.classList.contains('can-next'), null, { timeout: 5000 });
  });

  t('a movie and a channel have no Next episode button', async (app) => {
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 1 });
    assert.deepEqual(await nextOffers(app), { now: false, bar: false, phone: false });
  });

  t('N and the media key Next track play the following episode', { profiles: ['desktop', 'tv'] }, async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[0].id}"]`));
    await app.waitPlaying({ minTime: 1 });
    await app.press('n');
    await waitEpisode(app, 'S01E02');
    await app.waitPlaying({ minTime: 0.5 });
    await app.press('NextTrack');
    await waitEpisode(app, 'S01E03');
  });

  t('an episode resumed from the history gets its Next button once the episodes of its series are known', async (app) => {
    await openSeries(app, 'Nile Detectives');
    const rows = await episodeRows(app);
    await app.tap(app.page.locator(`#list .ch[data-item-id="${rows[0].id}"]`));
    await app.waitPlaying({ minTime: 1.5 });
    await app.closePlayerUi();
    await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
    await app.reload(); // a new start: no series has its episodes in memory
    await app.section('history');
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length > 0, null, { timeout: 10000 });
    assert.equal(await app.evaluate(() => catalog.series.some((s) => Array.isArray(s.episodes) && s.episodes.length)), false, 'nothing was loaded by the restart');
    await app.tap(app.page.locator('#list .ch').first());
    await app.waitPlaying({ minTime: 0.5 });
    await app.page.waitForFunction(() => !document.querySelector('#nextEpBtn').hidden, null, { timeout: 10000 });
    await pressNext(app);
    await waitEpisode(app, 'S01E02');
  });

  t('a series with no episodes says so instead of showing an empty page', async (app) => {
    await openSeries(app, 'Empty Series', 'Empty Series', 'empty');
    assert.match(await app.evaluate(() => document.querySelector('#list').textContent), /no episodes/i);
    assert.equal((await episodeRows(app)).length, 0);
  });

  t('opening a series never flashes an error before the episodes load', async (app) => {
    await app.section('series');
    await app.search('Nile Detectives');
    await app.page.evaluate(() => {
      window.__states = [];
      new MutationObserver(() => window.__states.push((document.querySelector('#list').textContent || '').trim().slice(0, 80)))
        .observe(document.querySelector('#list'), { childList: true });
    });
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24, null, { timeout: 20000 });
    const states = await app.evaluate(() => window.__states);
    assert.ok(!states.some((s) => /couldn.t load|reconnect/i.test(s)), `states seen: ${JSON.stringify(states)}`);
  });

  t('opening the same series again does not ask the provider again', async (app) => {
    await openSeries(app, 'Nile Detectives');
    const count = () => app.stack.stats().log.filter((e) => e.p.includes('get_series_info')).length;
    assert.equal(count(), 1);
    if (profile === 'tv') await app.press('Back');
    else if (profile === 'mobile') await app.back();
    else await app.tap('#backSeries');
    await app.page.waitForFunction(() => document.querySelector('#seriesNav').hidden);
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24);
    assert.equal(count(), 1, 'served from the cache');
  });

  t('favoriting a series keeps it in Favorites', async (app) => {
    await openSeries(app, 'Nile Detectives');
    await app.tap('#seriesNav [data-fav-series]');
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('fav') || '[]').includes('series:20000'));
    assert.equal(await app.page.locator('#seriesNav [data-fav-series] .heart.on').count(), 1, 'the heart is filled');
  });

  t('episode lists with a different shape (array of arrays) still load', async (app) => {
    const total = app.stack.counts.series;
    let quirky = null;
    for (let i = 6; i < total && !quirky; i++) {
      const info = app.stack.mock.catalog.seriesInfo(20000 + i, { base: app.mockUrl });
      if (Array.isArray(info.episodes) && info.episodes.length && Array.isArray(info.episodes[0])) quirky = { i, info };
    }
    if (!quirky) return; // none in the small catalog
    const item = app.stack.itemOf('series', 20000 + quirky.i);
    const expected = quirky.info.episodes.flat().length;
    const word = item.name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter((w) => w.length > 3)[0] || item.name;
    await app.section('series');
    await app.search(word);
    await app.tap(app.page.locator(`#list .ch[data-item-id="series:${item.series_id}"]`));
    await app.page.waitForFunction((n) => document.querySelectorAll('#list .ch').length === n, expected, { timeout: 20000 });
  });

  t('a failing provider shows an error with a way out, and the series opens once it recovers', async (app) => {
    app.stack.setFaults({ target: 'get_series_info', kind: 'status', status: 503 });
    await openSeries(app, 'Nile Detectives', 'Nile Detectives', 'error');
    const text = await app.evaluate(() => document.querySelector('#list').textContent);
    assert.match(text, /503|unavailable|error|could not|couldn.t|failed/i);
    app.stack.resetFaults();
    if (profile === 'tv') await app.press('Back');
    else if (profile === 'mobile') await app.back();
    else await app.tap('#backSeries');
    await app.page.waitForFunction(() => document.querySelector('#seriesNav').hidden);
    await app.tap(app.card('Nile Detectives'));
    await app.page.waitForFunction(() => document.querySelectorAll('#list .ch').length === 24, null, { timeout: 20000 });
  });
});
