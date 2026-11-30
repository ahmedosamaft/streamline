---
applyTo: "styles/**/*.css"
---
# Styling rules (shared, desktop, TV and mobile)

Two files today: `styles/app.css` (shared + desktop + TV) and `styles/mobile.css` (`body.mobile` only, see [mobile.instructions.md](mobile.instructions.md)). Detail: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md).

## Tokens first

- Colours come from the theme variables set per `[data-theme="..."]` at the top of `styles/app.css`: `--bg --surf --hover --line --text --mute --acc --acct --chip --chipon --chipont`. Never hard-code a colour that should follow the theme; `--heart` is the favourite colour.
- Sizes come from the shape tokens on `:root` (`--r-ctl --r-card --r-panel --r-dlg --r-hero --ctl-h --dlg-pad --gutter --rail-w --card-w --card-gap`). `body.tv-mode` and `body.mobile` re-declare them for their scale. Change a token, not 30 rules.
- A new theme = one `[data-theme]` block with all 11 colour variables + one entry in the `THEMES` array in `js/app.js` (swatch colours). Check contrast on every theme (light and dark) before committing.

## TV rules (`body.tv-mode`)

- Focus is a class, not `:focus`: `setTvFocus()` adds `.tv-focus` (3 px accent outline + ring + shadow, `position:relative;z-index:3`). Anything focusable by D-pad needs a visible `.tv-focus` state with the same weight. Cards scale instead (`#list .ch.card.tv-focus`).
- **Never clip a focus ring.** `content-visibility:auto` and `overflow:hidden` on a container clip it. Scroll containers use padding with a matching negative margin (`.groups`, `.list`: `padding:8px;margin:-6px -8px`). Keep that trick when you touch them.
- 10-foot UI: `body.tv-mode` raises font sizes, control height (`--ctl-h:52px`) and spacing. Keep text readable at 1920x1080 from the sofa; keep important UI inside a safe margin.
- The global `[hidden]{display:none!important}` exists because author `display:flex` rules defeat the `hidden` attribute. Do not remove it.
- Do not use emoji or exotic Unicode glyphs for icons: webOS TV fonts lack them. Use inline SVG (`.ic`, `heartIcon()`, `SVG_IC`).
- The TV runs Chromium 120 (webOS 25). Do not rely on features newer than that (for example `light-dark()`, `field-sizing`, `Set` union methods, iterator helpers) without checking support. `appinfo.json` pins no minimum webOS version; older TVs run older Chromium (LG docs: webOS 6.x = 79, 22 = 87, 23 = 94, 24 = 108), so prefer well-supported CSS in TV rules.

## Performance rules (the TV is the slowest device)

- Effects are expensive on TV GPUs: `backdrop-filter`, large `blur()`, big animated `box-shadow`, `filter`. Today `app.css` uses `backdrop-filter` on `.msg`, `.seekhud`, `.fs-btns .pill`, and `filter:blur(40px) brightness(.55) saturate(1.3)` on the full-width `.hero-bg`. Do not add more, and never animate them, without measuring on the TV or with CPU throttling.
- Animate only `transform` and `opacity`. Use `will-change` sparingly and only for the duration of a gesture (the mini player sets it on `.stage` only while `.mini-drag`/`.mini-anim`).
- Respect `prefers-reduced-motion` for new decorative motion.
- Heavy effects must be skippable. A reduced-effects mode (`fx-lite`) is planned for TVs and low-end devices (not on this branch); when it exists, gate every new blur, backdrop or shadow behind it, and never make an effect the only carrier of meaning.
- Keep selectors cheap; avoid `:has()` on large lists (it is used in a few `body.mobile` settings rules).

## Specificity traps

- `styles/app.css` sizes some dialogs by id (`#settingsDlg`, `#subDlg`, `#logDlg`, `body.tv-mode #...`). A class rule in `mobile.css` loses to them: match the specificity (`body.mobile #settingsDlg.page`).
- `mobile.css` loads after `app.css`; equal specificity means mobile wins, which is intended only inside `body.mobile`.

## Verify

Screenshot all three profiles (`?mobile=1` 412x915, `?tv=1` 1920x1080, `?desktop=1` 1366x768 with `localStorage.tvMode='false'`) in at least one light and one dark theme. Use the [design-review](../prompts/design-review.prompt.md) prompt.

> **Planned / in-flight:** a design-token file `styles/tokens.css`, renamed themes and a reduced-effects mode (`fx-lite`) are being added by the design work. They are not on this branch; after merging, replace the paragraphs above that describe `app.css` variables and the `THEMES` array, and add the new `<link>` order from `index.html`.
