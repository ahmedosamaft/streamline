---
description: Review the Streamline UI by screenshotting every profile (mobile, TV, desktop) in light and dark themes and fixing what is ugly or broken.
agent: agent
argument-hint: area to review (home, player, settings, whole app) and any known complaints
---
# Design review: screenshot every profile

**Goal.** Judge `${input:area:Which screens? e.g. "whole app", "home + player", "settings"}` as a user would on each device class, list concrete defects with evidence, fix the ones inside your scope with token-level or scoped CSS changes, and show before/after screenshots.

## Read first

- [AGENTS.md](../../AGENTS.md) (isolation rules), [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md), [.github/instructions/mobile.instructions.md](../instructions/mobile.instructions.md).
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): section 1 (platform profiles, body classes). `styles/app.css` (theme blocks at the top, tokens on `:root` and `body.tv-mode`) and `styles/mobile.css`.

## The matrix

| Profile | URL | Viewport | Extra |
|---|---|---|---|
| mobile portrait | `/?mobile=1` | 412x915 @2.625, touch | |
| mobile landscape | `/?mobile=1` | 844x390 @2.625, touch | catalog grid should show about six poster columns |
| tv | `/?tv=1` | 1920x1080 | judge from "sofa distance"; focus ring on every zone |
| desktop | `/?desktop=1` | 1366x768 (also 900x600, the Electron minimum) | seed `localStorage.tvMode=false` |

Themes: at least one light (`yt-light`) and one dark (`yt-dark`); a quick pass over all six (`THEMES` in `js/app.js`) for contrast of text on `--acc` (`--acct`).

Screens: home with hero and rows, a category grid, series page with seasons and episodes, history, search results (and the on-screen keyboard on TV), Settings, Add playlist, Logs, player inline / fullscreen / error card, and on mobile the mini player and the watch page. Empty states and the loading screen too.

## Steps

1. Serve the app: `npm.cmd run tv-server` (port 8787). Use the mock provider when the harness exists; otherwise seed a synthetic catalog (no network, no credentials) as in the snippet. Local images only.
2. Take the baseline screenshots for the whole matrix into `tests/reports/design/before/` (git-ignored).
3. Review each shot against the rubric below; write findings as you go: screen, profile, theme, problem, severity (blocker / major / minor / polish), screenshot path.
4. Fix in the right place: a token or theme variable first, then a scoped rule (`body.mobile ...` in `styles/mobile.css`, `body.tv-mode ...` in `styles/app.css`). Do not edit JS unless the markup must change.
5. Re-shoot the **entire** matrix into `after/`: a fix that helps one profile often breaks another.
6. Run `npm.cmd test` (and `test:e2e` when present). Check the browser console for errors.

```js
// tests/.cache/shots.js   run: node tests/.cache/shots.js http://localhost:8787
const fs = require('fs');
const { chromium } = require('playwright-core');
const base = process.argv[2] || 'http://localhost:8787';
const out = 'tests/reports/design/before/';
fs.mkdirSync(out, { recursive: true });
const profiles = {
  mobile: { q: '?mobile=1', viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
  'mobile-land': { q: '?mobile=1', viewport: { width: 844, height: 390 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
  tv: { q: '?tv=1', viewport: { width: 1920, height: 1080 } },
  desktop: { q: '?desktop=1', viewport: { width: 1366, height: 768 }, seed: { tvMode: false } }
};
const vod = Array.from({ length: 80 }, (_, i) => ({ id: `vod:${i + 1}`, name: `Sample Movie ${i + 1}`, logo: '/largeIcon.png', group: i % 2 ? 'Drama' : 'Action', ext: 'mp4', rating: '7.4', year: '2024' }));
const catalog = { live: [], vod, series: [], xtSession: null };   // boots from localStorage.fastBootV1, no network
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const [name, p] of Object.entries(profiles)) for (const theme of ['yt-dark', 'yt-light']) {
    const ctx = await browser.newContext({ viewport: p.viewport, deviceScaleFactor: p.deviceScaleFactor || 1, isMobile: !!p.isMobile, hasTouch: !!p.hasTouch });
    await ctx.addInitScript(([seed, th, cat]) => {
      for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, JSON.stringify(v));   // js/app.js store = JSON in localStorage
      localStorage.setItem('theme', JSON.stringify(th));
      localStorage.setItem('fastBootV1', JSON.stringify(cat));
    }, [p.seed || {}, theme, catalog]);
    const page = await ctx.newPage();
    page.on('pageerror', e => console.log(`[${name}/${theme}] pageerror`, e.message));
    await page.goto(`${base}/${p.q}&r=${Date.now()}`);
    await page.waitForSelector('#list .ch');
    await page.waitForTimeout(1200);                         // hero crossfade and images
    await page.screenshot({ path: `${out}${name}-${theme}-home.png` });
    await ctx.close();
  }
  await browser.close();
})();
```

## Rubric

- **Mobile:** tap targets at least 44 px; nothing under the status bar or gesture bar (safe areas); hero title never overflows (try long English and Arabic titles); consistent `--m-pad` gutter; bottom navigation readable; overlay controls legible on bright frames; mini player bar and chevron; status-bar icons readable on every theme.
- **TV:** text readable from the sofa (body 19 px, titles 22 px and up); every zone shows a `.tv-focus` ring that is not clipped; hero swapper outline; keyboard keys at least 64 px; no missing-glyph boxes (no emoji); content inside a safe margin.
- **Desktop:** hover and focus states; hero arrows and swipe; layout at 900x600 and when the window stacks below 900 px.
- **All:** contrast (text 4.5:1, large text 3:1), consistent radii/spacing from tokens, no layout shift when images load, RTL titles (`dir="auto"`), empty and error states helpful.

## Expected output

A findings table (severity-sorted) with before/after screenshot paths per profile and theme; the list of changed files (CSS only unless stated); confirmation that TV and desktop were re-checked after any mobile change (and vice versa); issues left open and why. Never include or commit screenshots of a real account.
