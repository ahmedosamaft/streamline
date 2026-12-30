'use strict';
/* The TV screens hold their box under wider text, at 1920x1080 and at 1280x720 (the TV may run either).
 *
 * The real LG panel draws text wider than desktop Chrome (webOS system fonts, Arabic and Latin fallbacks), so a screen that fits in
 * the harness can leave its box there. Every screen below is drawn under the stress of tests/helpers/fit.js (a wide font stack, extra
 * tracking and a text size factor of 1.15 on every element of the page) and then measured with the generic probes of that helper:
 * text and controls cut off or reaching into the safe band of the window, the app's own text cut with an ellipsis or a word broken
 * across lines, content sticking out of its box, boxes that scroll sideways, controls covering each other, a placeholder wider than
 * its field, and the focus ring of every focusable element reached by the D-pad (first and last rows of a long list) cut by a box.
 * The recipes of the screens are in tests/helpers/fit-screens.js; `SL_FIT_FACTORS=1,1.15,1.3` also runs the plain and the extreme
 * text, `SL_SHOTS=1` saves a screenshot of every screen.
 *
 * Safe area. A dialog, the keyboard, a toast, a banner and the fullscreen player keep 5 % of the window free on every edge. The page
 * keeps the overscan margins it is laid out with (--safe-x, --safe-y); the navigation rail and the bar of remote hints are chrome on
 * the edge of the window and only their top and bottom (the rail) and their width (the bar) are held to it, see inspect() in
 * tests/helpers/fit-screens.js.
 *
 * Screens: first run (the empty state, the Add playlist dialog with its three tabs, the keyboard), Movies with the hero (also with a
 * very long title), the chip rail and the rows, a category, Series and Channels, a series with its resume button and episode rows,
 * the card for episodes that could not be loaded, search (results, none, a typo, a long Arabic query, hits in other tabs, the keyboard
 * docked beside the results), Favorites, History (all kinds, in progress, empty), Settings, the Add playlist dialog, the subtitle
 * dialog, the logs, the exit prompt, the select picker, the on-screen keyboard in every layout, toasts, the offline banner, the hint
 * bar, the player page (a movie, an episode, a stream that failed), the fullscreen bar, the recovery card of a crashed start, and a
 * provider with hostile titles (a 300 character category, a 5000 character title, markup). */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const { stress, unstress, idle, format } = require('../helpers/fit');
const S = require('../helpers/fit-screens');
const { PLAYER_NOISE } = require('../helpers/robust');

const WINDOWS = [[1920, 1080], [1280, 720]];
const FACTORS = (process.env.SL_FIT_FACTORS || '1.15').split(',').map(Number);
const SHOTS = Boolean(process.env.SL_SHOTS);

const GROUPS = {
  pages: ['home-movies', 'home-hero-long-title', 'home-series', 'live', 'category-grid', 'search-results', 'search-typo', 'search-none', 'search-none-long-arabic', 'search-other-tabs', 'favorites', 'favorites-empty', 'history-all', 'history-in-progress', 'history-empty'],
  player: ['series-detail', 'series-episodes-error', 'player-movie', 'player-episode', 'player-stream-error', 'player-fullscreen'],
  dialogs: ['settings', 'add-playlist-xtream', 'add-playlist-m3u-link', 'add-playlist-file', 'add-playlist-error', 'subtitles', 'subtitles-empty', 'logs', 'exit', 'select-language', 'select-user-agent'],
  keyboard: ['keyboard-text', 'keyboard-upper', 'keyboard-symbols', 'keyboard-arabic', 'keyboard-password', 'keyboard-numeric', 'keyboard-m3u-paste', 'search-keyboard-docked'],
  overlays: ['toasts', 'offline-banner', 'remote-bar']
};
const screensOf = (ids, all = S.MAIN) => ids.map((id) => all.find((s) => s.id === id) || assert.fail(`no screen ${id}`));
// a screen added to tests/helpers/fit-screens.js belongs to one of the groups
assert.deepEqual(Object.values(GROUPS).flat().sort(), S.MAIN.map((s) => s.id).sort(), 'every screen is in a group');

/** Draws each screen in each window under each text factor and measures it: one line per problem. */
async function walk(app, screens, { reset = true } = {}) {
  const problems = [];
  for (const [w, h] of WINDOWS) {
    await app.resize(w, h);
    await idle(app);
    for (const screen of screens) {
      if (reset) await S.reset(app);
      await unstress(app);
      await screen.go(app);
      await idle(app);
      for (const factor of FACTORS) {
        await unstress(app);
        await stress(app, { factor, roots: ['body'] });
        await idle(app);
        if (SHOTS) await app.screenshot(`fit-${w}-${screen.id}-x${factor}`);
        const found = await S.inspect(app, screen);
        problems.push(...format(found).map((p) => `${w}x${h} x${factor} ${screen.id}: ${p}`));
      }
    }
  }
  return problems;
}
const assertFit = (problems) => assert.deepEqual(problems, [], `${problems.length} thing(s) do not fit:\n  ${problems.join('\n  ')}`);

suite('design-fit-screens', { profiles: ['tv'], size: 'small' }, ({ t }) => {
  const main = { open: S.OPEN.main };

  t('the home, series, channel, search, favorite and history screens fit their box', main, async (app) => {
    assertFit(await walk(app, screensOf(GROUPS.pages)));
  });

  t('a series, the player page, a stream that failed and the fullscreen bar fit their box', { ...main, allow: PLAYER_NOISE }, async (app) => {
    assertFit(await walk(app, screensOf(GROUPS.player)));
  });

  t('Settings, Add playlist, subtitles, logs, the exit prompt and the select picker fit their box', main, async (app) => {
    assertFit(await walk(app, screensOf(GROUPS.dialogs)));
  });

  t('the on-screen keyboard fits its box in every layout, and docked beside the search results', main, async (app) => {
    assertFit(await walk(app, screensOf(GROUPS.keyboard)));
  });

  t('the keyboard preview scrolls to keep the end of a long value in view: opening on one, typing, deleting', main, async (app) => {
    await app.resize(1920, 1080);
    await S.reset(app);
    const view = () => app.evaluate(() => {
      const box = document.getElementById('vkPreview');
      const c = box.querySelector('.vk-caret').getBoundingClientRect();
      const b = box.getBoundingClientRect();
      return { inside: c.left >= b.left && c.right <= b.right, scrolls: box.scrollWidth > box.clientWidth + 1, caret: [Math.round(c.left), Math.round(c.right)], box: [Math.round(b.left), Math.round(b.right)] };
    });
    const press = async (selector, times) => {
      await app.evaluate(({ selector, times }) => { for (let i = 0; i < times; i++) document.querySelector(selector).click(); }, { selector, times });
      await S.frames(app);
    };
    await app.evaluate(() => {
      switchDlgTab('url');
      openDialogModal(document.getElementById('dlg'));
      const url = document.getElementById('url');
      url.value = 'http://provider.example:8080/get.php?username=demo&password=demo&type=m3u_plus&output=ts';
      openVirtualKeyboard(url);
    });
    await app.page.waitForSelector('#vkbdDlg[open]');
    await S.frames(app);
    let seen = await view();
    assert.ok(seen.scrolls, `the test needs a value wider than the preview: ${JSON.stringify(seen)}`);
    assert.ok(seen.inside, `the keyboard opens on a long value with its end out of view: ${JSON.stringify(seen)}`);
    await press('#vkGrid [data-vk-char="a"]', 8);
    seen = await view();
    assert.ok(seen.inside, `typing leaves the caret out of view: ${JSON.stringify(seen)}`);
    await press('#vkGrid [data-vk-act="bksp"]', 60);
    seen = await view();
    assert.ok(seen.inside, `deleting leaves the caret out of view: ${JSON.stringify(seen)}`);
    await press('#vkGrid [data-vk-act="bksp"]', 40);
    seen = await view();
    assert.ok(seen.inside && !seen.scrolls, `a short value is shown whole: ${JSON.stringify(seen)}`);
  });

  t('toasts, the offline banner and the bar of remote hints fit', main, async (app) => {
    assertFit(await walk(app, screensOf(GROUPS.overlays)));
  });

  t('first run: the empty state, the Add playlist dialog with its three tabs and the keyboard fit their box', { open: S.OPEN['first-run'] }, async (app) => {
    assertFit(await walk(app, S.FIRST_RUN, { reset: false }));
  });

  t('the recovery card of a crashed start fits and keeps the D-pad on its three buttons', { allow: [/boot failure/] }, async (app) => {
    await app.page.route('**/js/app.js', (route) => route.fulfill({ contentType: 'application/javascript', body: 'throw new Error("boot failure");' }));
    const problems = [];
    for (const [w, h] of WINDOWS) {
      await app.resize(w, h);
      await app.page.reload({ waitUntil: 'domcontentloaded' });
      await app.waitFor(() => document.querySelector('.sl-fatal'), null, { timeout: 10000 });
      for (const factor of FACTORS) {
        await unstress(app);
        await stress(app, { factor, roots: ['body'] });
        await idle(app);
        problems.push(...format(await S.inspect(app, { scope: '.sl-fatal' })).map((p) => `${w}x${h} x${factor} fatal-card: ${p}`));
      }
    }
    assertFit(problems);
    assert.equal(await app.evaluate(() => document.activeElement.textContent), 'Reload');
  });

  t('the bar of remote hints shows whole hints on one line: all seven on a 1080p window, the four colour keys always', main, async (app) => {
    const hints = () => app.evaluate(() => {
      const bar = document.getElementById('tvRemoteBar').getBoundingClientRect();
      return [...document.querySelectorAll('#tvRemoteBar .rm-item')].map((el) => {
        const r = el.getBoundingClientRect();
        const shown = r.bottom <= bar.bottom + 1 && r.top >= bar.top - 1;
        return { text: el.textContent.replace(/\s+/g, ' ').trim(), shown, inside: shown && r.left >= bar.left - 1 && r.right <= bar.right + 1 };
      });
    });
    await app.resize(1920, 1080);
    await idle(app);
    let seen = await hints();
    assert.deepEqual(seen.map((h) => h.shown), Array(7).fill(true), `1920x1080: ${JSON.stringify(seen)}`);
    for (const [w, h] of WINDOWS) {
      await app.resize(w, h);
      await unstress(app);
      await stress(app, { factor: 1.15, roots: ['body'] });
      await idle(app);
      seen = await hints();
      const shown = seen.filter((x) => x.shown);
      assert.ok(shown.length >= 4 && shown.slice(0, 4).every((x) => x.inside), `${w}x${h} x1.15: ${JSON.stringify(seen)}`);
      assert.ok(shown.every((x) => x.inside), `${w}x${h} x1.15: a hint is cut in half: ${JSON.stringify(seen)}`);
    }
  });
});

suite('design-fit-screens-hostile', { profiles: ['tv'], size: 'small', mock: { hostile: true } }, ({ t }) => {
  t('a 300 character category, a 5000 character title and markup in a name fit their box', { open: S.OPEN.hostile }, async (app) => {
    assertFit(await walk(app, S.HOSTILE));
  });
});
