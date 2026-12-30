---
name: design-review
description: "Review the Streamline UI by screenshotting every profile (mobile, TV, desktop) in light and dark themes, full and lite, with the test harness, and fixing what is ugly or broken."
disable-model-invocation: true
argument-hint: area to review (home, player, settings, whole app) and any known complaints
---
# Design review: screenshot every profile

**Goal.** Judge `${input:area:Which screens? e.g. "whole app", "home + player", "settings"}` as a user would on each device class, list concrete defects with evidence, fix the ones inside your scope with token-level or scoped CSS changes, and show before/after screenshots.

## Read first

- [AGENTS.md](../../AGENTS.md) (isolation rules), [docs/DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md) (tokens, themes, fx-lite, TV focus, RTL, motion, screenshot review), [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md) and [mobile.instructions.md](../instructions/mobile.instructions.md).
- [docs/TESTING.md](../../docs/TESTING.md) "The harness": profiles, `openApp` options, `app.screenshot`.

## The matrix

| Profile | Harness | Viewport | Extra |
|---|---|---|---|
| mobile portrait | `profile: 'mobile'` | 412x915 @2.625, touch | |
| mobile landscape | same, then `await app.rotate('landscape')` (915x412) or `await app.resize(844, 390)` | 844x390 @2.625 | the catalog grid should show about six poster columns |
| tv | `profile: 'tv'` | 1920x1080 | judge from "sofa distance"; press `Down`/`Right` to see the focus ring in each zone |
| desktop | `profile: 'desktop'` | 1366x768 (also `app.resize(900, 600)`, the Electron minimum) | the harness seeds `tvMode: false` |

Themes: the dark default `ember` and the light `daylight` at least (`query: 'theme=daylight'`); a quick pass over all six (`Theme.list`) for contrast. Rendering: full (`lite=0`) and lite (`lite=1`) for anything with blur, glow or animation.

Screens: home with hero and rows, a category grid, series page with seasons and episodes, history, search results and an empty search (and the on-screen keyboard on TV), Settings, Add playlist, Logs, player inline / fullscreen / error card, and on mobile the mini player and the watch page. Loading skeleton and empty states too; long Arabic and 5000-character titles (`startStack({ mock: { hostile: true } })`); placeholder posters (`stack.setFaults({ target: 'img', kind: 'status', status: 404 })`).

## Steps

1. **Take the baseline** with the harness (never a real account, never ad-hoc browsers). Scratch script in git-ignored `tests\.cache\`:

```js
// tests\.cache\shots.js    run: $env:SL_LABEL='design-before'; node tests\.cache\shots.js
const h = require('../helpers/harness');
(async () => {
  const stack = await h.startStack({ size: 'small' });
  const browser = await h.launchBrowser();
  try {
    for (const profile of ['mobile', 'tv', 'desktop']) {
      for (const theme of ['ember', 'daylight']) {
        for (const lite of ['0', '1']) {
          const app = await h.openApp({ profile, stack, browser, query: `theme=${theme}&lite=${lite}` });
          const tag = `${theme}-lite${lite}`;
          await app.screenshot(`home-${tag}`);
          await app.section('series');
          await app.screenshot(`series-${tag}`);
          await app.search('zzzzqq');
          await app.screenshot(`empty-${tag}`);
          app.assertNoErrors();
          await app.close();
        }
      }
    }
  } finally { await browser.close(); await stack.stop(); }
})();
```

   Images land in `tests\reports\shots\design-before\<profile>-<name>.png`.
2. **Review** each image against the rubric; write findings as you go: screen, profile, theme, mode, problem, severity (blocker / major / minor / polish), image path.
3. **Fix in the right place**: a token or theme variable first, then a scoped rule (`body.mobile ...` in `styles/mobile.css`, `body.tv-mode ...` in `styles/app.css`). Do not edit JS unless the markup must change. Any new blur, glow or loop needs a flat `body.fx-lite` variant.
4. **Re-shoot the entire matrix** with `SL_LABEL=design-after`: a fix that helps one profile often breaks another.
5. Run `npm.cmd test` (tokens, themes, mobile scoping, thumbnails) and the e2e files for the screens you touched (`node tests\e2e\run.js --file settings`, `browse`, ...). The harness fails a test on a console error.

## Rubric

- **Mobile:** tap targets at least 40 px; nothing under the status bar or gesture bar (safe areas); hero title never overflows (long English and Arabic); consistent `--m-pad` gutter; bottom navigation readable; overlay controls legible on bright frames; mini player bar and chevron; status-bar icons readable on every theme.
- **TV:** text readable from the sofa (28 px body); every zone shows a `.tv-focus` ring (static: a 12 px shell of gap, ring and halo, no scale) that is not clipped; hero swapper outline; keyboard keys at least 64 px; no missing-glyph boxes (no emoji); content inside the overscan margins (`--safe-x` 56, `--safe-y` 36); nothing blurred or looping in lite; the dialog scrim visibly darkens the page in every theme (it is a `::backdrop`: only variables declared on `::backdrop` work on webOS 25).
- **Desktop:** hover and focus states; hero arrows and swipe; layout at 900x600 and when the window stacks below 900 px.
- **All:** contrast (text 4.5:1, large text 3:1; the unit test covers the tokens, you check the rendering), consistent radii/spacing from tokens, no layout shift when images load, RTL titles (`dir` from `UI.dir`, `unicode-bidi: plaintext`; Arabic marks and descenders not clipped by `overflow:hidden`), poster monograms (a provider tag such as `AR|` or a flag never becomes the monogram), the typo hint ("Showing results for ...") in a search with a misspelling, empty and error states helpful, reduced motion respected.

## Expected output

A findings table (severity-sorted) with before/after image paths per profile, theme and mode; the list of changed files (CSS only unless stated); confirmation that TV and desktop were re-checked after any mobile change (and vice versa); issues left open and why. Never include or commit screenshots of a real account (the harness uses the mock).
