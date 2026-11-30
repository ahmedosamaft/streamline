'use strict';
/* Subtitles end to end: a file picked from disk and the online search (the lookup services are answered by the test),
 * cues showing at the right playback time, the delay, bad and hostile files and answers. The pure logic is covered by
 * tests/unit/core-subtitles.test.js; this proves the app wires it up. */
const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const SRT = [
  '\uFEFF1', '00:00:01,000 --> 00:00:02,500', 'First line', 'second row', '',
  '2', '00:00:03,000 --> 00:00:04,500', '<i>Italic</i> مرحبا بالعالم', '',
  '3', '00:00:03,500 --> 00:00:05,000', '{\\an8}Overlapping', '',
  '4', '00:00:08,000 --> 00:00:09,000', 'Late cue', ''
].join('\r\n');
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8') });

async function watch(app) {
  await app.search('Midnight Harbor');
  await app.tap(app.card('Midnight Harbor'));
  await app.waitPlaying({ minTime: 1 });
  await app.clearSearch();
}
/** Pauses, jumps to `time` and returns the lines the overlay shows once the picture has caught up. */
const linesAt = (app, time) => app.evaluate((t) => new Promise((resolve) => {
  const v = document.getElementById('v');
  v.pause();
  const read = () => resolve([...document.querySelectorAll('#subOv .subline')].map((e) => e.textContent));
  v.addEventListener('seeked', () => setTimeout(read, 60), { once: true });
  v.currentTime = t;
}), time);
const delayLabel = (app) => app.evaluate(() => document.getElementById('subDelayReset').textContent);
const loadFile = async (app, payload) => {
  await app.page.setInputFiles('#subFileInput', payload);
  await app.page.waitForFunction(() => subState.cues.length > 0 || document.getElementById('subErr').textContent !== '', null, { timeout: 8000 });
  await app.evaluate(() => { subState.flashUntil = 0; }); // the "subtitles on" banner would otherwise fill the gaps between cues
};

suite('player-subtitles', { profiles: ['desktop', 'tv', 'mobile'] }, ({ t }) => {
  t('a subtitle file from disk shows its cues at the right playback time (BOM, CRLF, tags, overlap, Arabic)', async (app) => {
    await watch(app);
    await loadFile(app, file('movie.en.srt', SRT));
    assert.equal(await app.evaluate(() => subState.cues.length), 4);
    assert.deepEqual(await linesAt(app, 0.5), [], 'before the first cue');
    assert.deepEqual(await linesAt(app, 1.2), ['First line\nsecond row']);
    assert.deepEqual(await linesAt(app, 2.8), [], 'between cues');
    assert.deepEqual(await linesAt(app, 3.2), ['Italic مرحبا بالعالم'], 'tags are gone, Arabic is kept');
    assert.deepEqual(await linesAt(app, 4), ['Italic مرحبا بالعالم', 'Overlapping'], 'overlapping cues show together');
    assert.deepEqual(await linesAt(app, 5.5), []);
    assert.deepEqual(await linesAt(app, 8.5), ['Late cue']);
    assert.deepEqual(await app.evaluate(() => [...document.querySelectorAll('#subOv .subline')].map((e) => e.getAttribute('dir'))), ['auto']);
    assert.match(await app.evaluate(() => document.getElementById('subActiveInfo').textContent), /movie\.en\.srt: 4 lines/);
  });

  t('the delay moves the cues later or earlier, and the label follows', async (app) => {
    await watch(app);
    await loadFile(app, file('movie.en.srt', SRT));
    assert.deepEqual(await linesAt(app, 1.2), ['First line\nsecond row']);
    await app.evaluate(() => { adjustSubDelay(0.5); adjustSubDelay(0.5); });
    assert.equal(await delayLabel(app), '+1.0s');
    assert.deepEqual(await linesAt(app, 1.2), [], 'one second late: the first cue now runs from 2.0 to 3.5');
    assert.deepEqual(await linesAt(app, 3.2), ['First line\nsecond row']);
    await app.evaluate(() => adjustSubDelay(null));
    assert.equal(await delayLabel(app), '0.0s');
    await app.evaluate(() => { adjustSubDelay(-0.5); adjustSubDelay(-0.5); });
    assert.equal(await delayLabel(app), '-1.0s');
    assert.deepEqual(await linesAt(app, 0.2), ['First line\nsecond row'], 'one second early: the first cue now runs from 0 to 1.5');
  });

  t('a damaged file says so, keeps the film playing and leaves the page error-free', async (app) => {
    await watch(app);
    const junk = Buffer.alloc(5000);
    for (let i = 0; i < junk.length; i++) junk[i] = (i * 31 + 7) % 256;
    await loadFile(app, file('broken.srt', junk));
    assert.match(await app.evaluate(() => document.getElementById('subErr').textContent), /no readable timed cues/);
    assert.equal(await app.evaluate(() => subState.enabled), false);
    assert.equal(await app.isPlayerOpen(), true, 'the player is still open');
    assert.ok(await app.evaluate(() => document.getElementById('v').currentTime > 0), 'and the film went on');
  });
});

suite('player-subtitles-online', { profiles: ['desktop', 'tv'] }, ({ t }) => {
  const IMDB = 'tt0000001';
  const files = {
    ar: '1\n00:00:01,000 --> 00:00:03,000\nمرحبا من النسخة العربية\n',
    web: '1\n00:00:01,000 --> 00:00:03,000\nEnglish web release line\n',
    other: '1\n00:00:01,000 --> 00:00:03,000\nOther film line\n'
  };
  const subtitles = [
    { id: 'f', url: 'https://subs.example/fr.srt', lang: 'fre', subtitleFileName: 'Midnight.Harbor.2020.fr.srt' },
    { id: 't', url: 'https://subs.example/trailer.srt', lang: 'eng', subtitleFileName: 'Midnight Harbor Official Trailer.srt' },
    { id: 'w', url: 'https://subs.example/web.srt', lang: 'eng', subtitleFileName: 'Midnight Harbor 2020 WEB.srt' },
    { id: 'a', url: 'https://subs.example/ar.srt', lang: 'ara', subtitleFileName: 'Midnight.Harbor.2020.BluRay.ar.srt' },
    { id: 'o', url: 'https://subs.example/other.srt', lang: 'eng', subtitleFileName: 'Totally.Different.Film.srt' }
  ];

  /** Answers the lookup services the app asks (through the server's /proxy, or directly) instead of the real internet. */
  async function mockServices(app, { subtitleList = subtitles, metas } = {}) {
    const asked = [];
    await app.page.route((url) => url.pathname === '/proxy' || /strem\.io$|^subs\.example$|opensubtitles\.org$/.test(url.hostname), async (route) => {
      const url = new URL(route.request().url());
      const target = url.pathname === '/proxy' ? url.searchParams.get('url') || '' : url.href;
      const reply = (body, type = 'application/json') => route.fulfill({ status: 200, contentType: type, headers: { 'access-control-allow-origin': '*' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
      if (/^https:\/\/v3-cinemeta\.strem\.io\//.test(target)) { asked.push('cinemeta'); return reply({ metas: metas || [{ imdb_id: IMDB, name: 'Midnight Harbor', releaseInfo: '2020' }] }); }
      if (/^https:\/\/opensubtitles-v3\.strem\.io\//.test(target)) { asked.push(`osv3 ${target.split('/subtitles/')[1]}`); return reply({ subtitles: subtitleList }); }
      const sub = /^https:\/\/subs\.example\/(\w+)\.srt$/.exec(target);
      if (sub) { asked.push(`download ${sub[1]}`); return reply(files[sub[1]] || files.other, 'text/plain'); }
      if (/^https:\/\/(rest\.opensubtitles\.org|translate\.googleapis\.com)\//.test(target)) { asked.push('other'); return reply('[]'); }
      return url.pathname === '/proxy' ? route.fallback() : route.abort();
    });
    return asked;
  }
  const rows = (app) => app.evaluate(() => [...document.querySelectorAll('#subResults .subitem')].map((r) => r.querySelector('.subname').textContent));
  const openAndWait = async (app, count) => {
    await app.evaluate(() => openSubDialog());
    await app.page.waitForFunction((n) => document.querySelectorAll('#subResults .subitem').length >= n, count, { timeout: 15000 });
  };

  t('the search lists results best first: Arabic (the preference), the closest English release, the rest, trailers last', async (app) => {
    const asked = await mockServices(app);
    await watch(app);
    await openAndWait(app, 5);
    assert.deepEqual(await rows(app), [
      'Midnight.Harbor.2020.BluRay.ar.srt',
      'Midnight Harbor 2020 WEB.srt',
      'Totally.Different.Film.srt',
      '[Trailer/Clip] Midnight Harbor Official Trailer.srt',
      'Midnight.Harbor.2020.fr.srt'
    ]);
    assert.ok(asked.includes('cinemeta') && asked.includes(`osv3 movie/${IMDB}.json`), `asked: ${asked}`);
  });

  t('picking a result downloads it and shows its cues at the right time', async (app) => {
    const asked = await mockServices(app);
    await watch(app);
    await openAndWait(app, 5);
    await app.evaluate(() => document.querySelector('#subResults .subitem').click());
    await app.page.waitForFunction(() => subState.cues.length === 1, null, { timeout: 10000 });
    await app.evaluate(() => { subState.flashUntil = 0; });
    assert.ok(asked.includes('download ar'), `asked: ${asked}`);
    assert.deepEqual(await linesAt(app, 2), ['مرحبا من النسخة العربية']);
    assert.deepEqual(await linesAt(app, 4), []);
    assert.equal(await app.evaluate(() => subState.label), 'Arabic');
  });

  t('hostile answers (junk entries, a language called "constructor") are skipped and nothing breaks', async (app) => {
    await mockServices(app, {
      subtitleList: [null, 5, 'x', { id: 1 }, { url: 123 }, { id: 'h', url: 'https://subs.example/web.srt', lang: 'constructor', subtitleFileName: 'Hostile.srt' }, { id: 'ok', url: 'https://subs.example/ar.srt', lang: 'ara', subtitleFileName: 'Fine.srt' }],
      metas: [null, 7, { name: 'no id' }, { imdb_id: IMDB, name: 'Midnight Harbor' }]
    });
    await watch(app);
    await openAndWait(app, 2);
    assert.deepEqual((await rows(app)).sort(), ['Fine.srt', 'Hostile.srt']);
    assert.deepEqual(await app.evaluate(() => [...document.querySelectorAll('#subResults .sublang')].map((e) => e.textContent).sort()), ['Arabic', 'CONSTRUCTOR']);
    assert.equal(await app.evaluate(() => document.getElementById('subErr').textContent), '');
  });
});
