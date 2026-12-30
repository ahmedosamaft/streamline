---
applyTo: "styles/**/*.css"
---
# Styling rules (shared, desktop, TV and mobile)

Four stylesheets, linked in this order by `index.html`: `styles/tokens.css` (variables only), `app.css` (shared + desktop + TV), `player.css`, `mobile.css` (`body.mobile` only, see [mobile.instructions.md](mobile.instructions.md)). The Glass style adds `glass.css`, `glass-mobile.css` and `glass-desktop.css` after them (every selector under `[data-glass]` / `[data-glass-app]`, never on a TV); in Glass `--surf`, `--surf-2`, `--hover` and `--grad` are gradients, so use them in `background` only. Full guide: [docs/DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md).

## Tokens first

- Raw colours, sizes, radii and timings live in `styles/tokens.css`; other files consume them (`--bg --surf --surf-2 --hover --line --text --mute --faint --acc --acc-text --acct`, `--sp-1..8`, `--r-*`, `--t-*`, `--ctl-h`, `--dur-1..3`, `--ease`, `--g1..3`/`--grad`, `--ring`). Never hard-code a colour that should follow the theme. Existing exceptions: the 24 poster hue classes and white/black alpha overlays on the video stage.
- Platform scales are overrides of the same tokens: `body.tv-mode` (10-foot sizes, 28 px body text, overscan margins) and `body.mobile`. Derived tokens (`--r-card`, `--grad`, `--e1..3`...) are declared on `body` so they follow the overrides. Change a token, not 30 rules.
- A new theme = a registry entry in `js/theme.js` + one `[data-theme="key"],[data-theme="key"] ::backdrop{...}` block in `tokens.css` with the full variable set. Contrast is enforced by `tests/unit/design-system.test.js` (WCAG pairs per theme, the focus ring also against the TV block; exactly one light theme; no borrowed product names; registry and CSS must list the same keys). Recipe: DESIGN-SYSTEM.md "Adding a theme" and the `add-theme` prompt.
- Every `var(--x)` without a fallback must be defined by a stylesheet (the test knows the few script-set ones: `--h --p --i --a --a2 --b --s --sub-*`). **`::backdrop` does not inherit `:root` custom properties before Chromium 122** (webOS 25 is 120): a `::backdrop` rule may only use variables declared on `::backdrop` too (`--ink-rgb` in `tokens.css`, the theme blocks name `::backdrop` for the rest); a unit test fails otherwise.

## TV rules (`body.tv-mode`)

- Focus is a class, not `:focus`: `setTvFocus()` adds `.tv-focus`: a static `box-shadow` ring (3 px gap, 5 px `--ring`, 4 px translucent halo and `--glow`; **no scale, no transition**: an animated ring costs a compositing pass per key press, 34 ms against 24 ms at 6x CPU). On a card the ring belongs to the poster (the card keeps `z-index:auto`; nothing on a card transitions on the TV). Anything focusable by D-pad needs a visible `.tv-focus` state with the same weight, and `--ring` is never overridden for the TV scale (Daylight's ring was 2.1:1 once). Outside TV mode the same class is a thin 2 px ring.
- **Never clip a focus ring.** `content-visibility:auto` and `overflow:hidden` on a container clip it. Scroll containers use padding `--ring-pad` with the matching negative margin (`aside`, `.list`) and `scroll-padding`. Keep that trick when you touch them.
- 10-foot UI: keep text readable at 1920x1080 from the sofa, controls 64 px, important UI inside `--safe-x`/`--safe-y`.
- **Fit.** The TV draws text wider than desktop Chrome and may run a 1280x720 page: labels are sized to fit, a bar of hints shows whole items on one line, every scroll box around a focusable keeps `--ring-reach` (12 px) plus `scroll-padding` for the ring, a dialog is at most `90vw`, and a size in pixels in a TV rule has a twin in the small-window block (`@media (max-width:1500px),(max-height:800px)`, tokens in `tokens.css`). Check a change with `tests/e2e/design-fit-screens.test.js` ([fit checklist](../../docs/DESIGN-SYSTEM.md#fit-checklist-for-tv)).
- The global `[hidden]{display:none!important}` exists because author `display:flex` rules defeat the `hidden` attribute. Do not remove it.
- No emoji or exotic Unicode glyphs for icons: webOS TV fonts lack them. Use inline SVG (`UI.ico('name')` from the sprite in `index.html`, `.ic`).
- The TV runs Chromium 120 (webOS 25). Do not rely on features newer than that (for example `light-dark()`, `field-sizing`) without checking support; older LG TVs run older Chromium (webOS 6.x = 79, 22 = 87, 23 = 94, 24 = 108). In use today: `:has()` (105), `content-visibility` (85, phones only), `scrollbar-width` (121, with a `::-webkit-scrollbar` fallback).
- `js/platform.js` is the first script in `<body>` and sets `mobile` / `tv-mode` before the first layout: do not write CSS or markup that needs `app.js` to add a platform class before the first paint.

## Performance rules (the TV is the slowest device)

- Effects are expensive on TV GPUs: `backdrop-filter`, large `blur()`, big animated `box-shadow`, `filter`, looping animations. **Every one needs a flat equivalent under `body.fx-lite`** (the TV profile, small-memory and few-core devices, and the Settings choice "Lite" turn it on; `Platform.fx`), or must read a token that fx-lite flattens (`var(--glass)`, `--e2`, `--glow`, `--dur-*`). Do not add more without measuring ([docs/PERFORMANCE.md](../../docs/PERFORMANCE.md)).
- Animate only `transform` and `opacity`. Use `will-change` sparingly and only for the duration of a gesture (the mini player sets it on `.stage` only while `.mini-drag`/`.mini-anim`).
- Respect `prefers-reduced-motion` for new decorative motion; durations are tokens.
- Keep thumbnail rules cheap: no per-element custom properties, pseudo-elements only on `.thumb.nop` (a unit test pins this); keep selectors cheap; avoid `:has()` on large lists. What costs is the number of elements per card (about 6) and per-card work, not selector kinds: keep card markup lean.
- Clipped text (`overflow:hidden`, line clamps) carries `padding-block:.1em;margin-block:-.1em` so Arabic marks and descenders are not cut; very long unbroken titles need `overflow-wrap:anywhere` and `min-width:0` on the flex parent.
- Arabic: titles use `unicode-bidi:plaintext` and `dir` from `UI.dir(text)`; do not force `text-align:left` on text that can be Arabic; Arabic inside an English sentence goes in `<bdi dir="auto">` (`UI.hint`, `UI.chip`).

## Specificity traps

- `styles/app.css` sizes some dialogs by id (`#settingsDlg`, `#subDlg`, `#logDlg`, `body.tv-mode #...`). A class rule in `mobile.css` loses to them: match the specificity (`body.mobile #settingsDlg.page`).
- `mobile.css` loads last; equal specificity means mobile wins, which is intended only inside `body.mobile`.

## Verify

`npm.cmd test` (tokens, themes, ordering, mobile scoping, thumbnails), then screenshot all three profiles (`?mobile=1` 412x915, `?tv=1` 1920x1080, `?desktop=1` 1366x768 with `localStorage.tvMode='false'`) in a light and a dark theme, full and lite (`&lite=1`), with the harness `app.screenshot(...)`. Use the [design-review](../prompts/design-review.prompt.md) prompt.
