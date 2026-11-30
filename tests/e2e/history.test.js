'use strict';
/* History, Continue watching and resume. Two tests watch for real; the rest start from a seeded watch history. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const store = (app, key) => app.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), key);
const historyIds = async (app) => ((await store(app, 'watchHistory')) || []).map((h) => h.id);

/** Plays Midnight Harbor for `seconds` of video time and closes the player, like a viewer who stops watching. */
async function watchAndStop(app, seconds) {
  await app.search('Midnight Harbor');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime: seconds });
  await app.closePlayerUi();
  await app.page.waitForFunction(() => document.body.classList.contains('no-media'), null, { timeout: 10000 });
  await app.clearSearch();
}

/** Writes what the app itself would have stored after watching `pos` seconds of Midnight Harbor, then reloads. */
async function seedWatched(app, { pos = 9, completed = false } = {}) {
  await app.evaluate(({ pos: p, completed: done }) => {
    const now = Date.now();
    localStorage.setItem('watchHistory', JSON.stringify([{ id: 'vod:10000', kind: 'vod', isVod: true, sId: 10000, name: 'Midnight Harbor', group: 'EN | Action', ext: 'mp4', logo: '', url: '', altUrl: '', watchedAt: now }]));
    localStorage.setItem('watchProg', JSON.stringify({ 'vod:10000': { pos: done ? 0 : p, dur: 20, pct: done ? 100 : Math.round((p / 20) * 100), completed: done, updatedAt: now } }));
  }, { pos, completed });
  await app.reload();
}

suite('history', {}, ({ t, profile }) => {
  t('what you watched is remembered, with how far you got', async (app) => {
    await watchAndStop(app, 6.5);
    assert.deepEqual(await historyIds(app), ['vod:10000']);
    const prog = await store(app, 'watchProg');
    assert.ok(prog['vod:10000'].pos >= 5, `progress saved (${JSON.stringify(prog['vod:10000'])})`);
    assert.ok(prog['vod:10000'].dur >= 19, 'with the duration');
    assert.equal(prog['vod:10000'].completed, false);
  });

  t('playing it again resumes where it stopped', async (app) => {
    await watchAndStop(app, 6.5);
    const saved = (await store(app, 'watchProg'))['vod:10000'].pos;
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.page.waitForFunction(() => /resum/i.test(document.querySelector('#sub').textContent), null, { timeout: 10000 });
    await app.waitPlaying({ minTime: 0.2 });
    const started = (await app.video()).currentTime;
    assert.ok(started >= saved - 1, `resumed at ${started.toFixed(1)}s, stopped at ${saved}s`);
  });

  t('the History tab lists it, counts it and filters it by kind', async (app) => {
    await seedWatched(app);
    await app.tap('#sections .sec[data-sec="history"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'history');
    assert.equal((await app.snapshot()).counts.history, '1');
    assert.deepEqual((await app.cardTitles()).filter(Boolean).slice(0, 1), ['Midnight Harbor']);
    const chips = await app.chips();
    assert.deepEqual(chips.map((c) => c.name), ['All', 'In Progress', 'Channels', 'Movies', 'Series']);
    assert.deepEqual(chips.map((c) => c.count), [1, 1, 0, 1, 0]);
  });

  t('the next start opens on History and offers to carry on', async (app) => {
    await seedWatched(app);
    assert.equal(await app.activeSection(), 'history', 'history wins as the landing tab');
    if (profile === 'desktop') {
      const label = await app.evaluate(() => (document.querySelector('#continueStageBtn') || {}).textContent || '');
      assert.match(label, /Midnight Harbor/);
    }
  });

  t('"Start over" plays from the beginning and forgets the old position', { profiles: ['desktop', 'tv'] }, async (app) => {
    await seedWatched(app);
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 0.2 });
    assert.ok((await app.video()).currentTime >= 6, 'it resumed first');
    await app.evaluate(() => document.querySelector('#restartBtn').click());
    await app.page.waitForFunction(() => document.querySelector('#v').currentTime < 3 && !/resum/i.test(document.querySelector('#sub').textContent), null, { timeout: 10000 });
    const prog = (await store(app, 'watchProg'))['vod:10000'];
    assert.ok(!prog || prog.pos < 3, `old position forgotten (${JSON.stringify(prog)})`);
  });

  t('an unfinished movie gets a progress bar and a Continue category', async (app) => {
    await seedWatched(app);
    await app.tap('#sections .sec[data-sec="vod"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'vod');
    await app.tap(app.chip('All'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'All');
    const chips = await app.chips();
    const cont = chips.find((c) => c.name === 'Continue');
    assert.ok(cont, `chips: ${chips.map((c) => c.name).join(', ')}`);
    assert.equal(cont.count, 1);
    await app.tap(app.chip('Continue'));
    await app.page.waitForFunction(() => document.querySelector('#groups .g.on')?.dataset.g === 'Continue');
    assert.deepEqual(await app.cardTitles(), ['Midnight Harbor']);
    const width = await app.evaluate(() => parseFloat(document.querySelector('#list .ch .pbar > span').style.width));
    assert.ok(width > 5 && width < 100, `progress bar ${width}%`);
  });

  t('finishing a movie marks it done and it leaves Continue', async (app) => {
    await seedWatched(app);
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 0.5 });
    await app.evaluate(() => { const v = document.querySelector('#v'); v.currentTime = v.duration - 0.8; });
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('watchProg') || '{}')['vod:10000']?.completed === true, null, { timeout: 20000 });
    const prog = (await store(app, 'watchProg'))['vod:10000'];
    assert.equal(prog.completed, true);
    assert.equal(prog.pct, 100);
    // (Closing the player now would store an unfinished entry again: the 20 s fixture is under the app's 30 s "completed" rule.)
    assert.ok(!(await app.chips()).some((c) => c.name === 'Continue' && c.count > 0), 'nothing left to continue');
  });

  t('channels land under Channels, and episodes collapse to one entry per series', async (app) => {
    const episode = (n) => ({ id: `ep:300000${n}`, kind: 'episode', isVod: true, epId: `300000${n}`, seriesId: 20000, seriesKey: 'series:20000', seriesName: 'Nile Detectives', season: 'Season 1', name: `S01E0${n} · Episode ${n}`, ext: 'mp4', logo: '', url: '', altUrl: '', watchedAt: Date.now() - n * 1000 });
    const channel = { id: 'live:500006', kind: 'live', isVod: false, sId: 500006, name: 'Kids World', group: 'Kids | أطفال', logo: '', url: '', altUrl: '', watchedAt: Date.now() };
    await app.evaluate((list) => localStorage.setItem('watchHistory', JSON.stringify(list)), [channel, episode(1), episode(2)]);
    await app.reload();
    await app.tap('#sections .sec[data-sec="history"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'history');
    const chips = await app.chips();
    assert.deepEqual(chips.map((c) => [c.name, c.count]), [['All', 2], ['In Progress', 0], ['Channels', 1], ['Movies', 0], ['Series', 1]]);
  });

  t('playing a channel puts it in History', async (app) => {
    await app.tap('#sections .sec[data-sec="live"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'live');
    await app.tap(app.card('Kids World'));
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('watchHistory') || '[]').some((h) => h.id === 'live:500006'));
    assert.equal((await store(app, 'watchHistory'))[0].kind, 'live');
  });

  t('an entry can be removed and the whole history cleared', async (app) => {
    await seedWatched(app);
    await app.tap('#sections .sec[data-sec="history"]');
    await app.page.waitForFunction(() => document.querySelector('#sections .sec.on')?.dataset.sec === 'history');
    await app.evaluate(() => document.querySelector('#list [data-del-hist]').click());
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('watchHistory') || '[]').length === 0);
    assert.match(await app.evaluate(() => document.querySelector('#list').textContent), /history is empty|nothing watched|no history/i);
    await seedWatched(app);
    await app.tap('#sections .sec[data-sec="history"]');
    await app.page.waitForFunction(() => document.querySelector('#clearHistBtn'));
    await app.evaluate(() => document.querySelector('#clearHistBtn').click());
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('watchHistory') || '[]').length === 0);
  });

  t('history is capped at 250 entries, newest first', async (app) => {
    const old = Array.from({ length: 260 }, (_, i) => ({ id: `vod:${10020 + (i % 150)}-${i}`, kind: 'vod', isVod: true, sId: 10020 + (i % 150), name: `Old ${i}`, group: 'x', ext: 'mp4', watchedAt: 1000 + i }));
    await app.evaluate((list) => localStorage.setItem('watchHistory', JSON.stringify(list)), old);
    await app.reload();
    await app.search('Midnight Harbor');
    await app.tap(app.card('Midnight Harbor'));
    await app.waitPlaying({ minTime: 0.5 });
    await app.page.waitForFunction(() => JSON.parse(localStorage.getItem('watchHistory') || '[]')[0]?.id === 'vod:10000');
    const stored = await store(app, 'watchHistory');
    assert.equal(stored.length, 250);
    assert.equal(stored[0].id, 'vod:10000');
  });
});
