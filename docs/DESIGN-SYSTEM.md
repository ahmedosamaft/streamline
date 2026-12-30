# Design system

How Streamline looks and why: tokens, themes, components, the rendering profile for weak devices, TV focus, Arabic text, motion, and how to review a design change with screenshots. Rules for agents are in [AGENTS.md](../AGENTS.md); the runtime pieces (`Platform.fx`, `Theme`, `UI`) are in [ARCHITECTURE.md](ARCHITECTURE.md); measurement is in [PERFORMANCE.md](PERFORMANCE.md).

## Principles

1. **One source of truth.** Colours, sizes, radii and timings live in `styles/tokens.css`; stylesheets consume variables. Existing exceptions: the 24 generated-poster hue classes in `app.css`, and white/black overlays on the video stage and subtitles.
2. **Three platforms, one stylesheet set.** TV is a 10-foot scale under `body.tv-mode`, phones a scale under `body.mobile`, desktop the base. Platform scales override tokens, not rules.
3. **The TV is the budget.** Every effect has a flat equivalent (`body.fx-lite`) and nothing loops or blurs there.
4. **Arabic is first-class.** Titles are mixed Arabic and English; direction is data, not layout.
5. **Everything is reachable and visible with a remote.** Focus is a drawn ring, never clipped.
6. **Original identity.** Themes carry the product's own names (no other product's palette or name); a test enforces it.

## Files and load order

| File | Role |
|---|---|
| `styles/tokens.css` | variables only: scales, themes, derived tokens, TV and mobile scales, fx-lite, reduced motion |
| `styles/app.css` | base, brand, header/search, rail, controls, list rows, cards, hero, states, dialogs, settings, on-screen keyboard, remote bar, loader, safety-net skin, TV rules, fx-lite switches |
| `styles/player.css` | stage, status message, seek HUD, subtitles, now-playing panel, fullscreen bar, subtitle dialog |
| `styles/mobile.css` | everything for phones, every selector under `body.mobile` (enforced by a unit test) |
| `js/theme.js` | theme registry, legacy-key migration, applies the theme before first paint |
| `js/ui-kit.js` | pure markup builders and a few DOM hooks (`UI`) |
| `index.html` | links the stylesheets **tokens, app, player, mobile** in that order, then loads `theme.js` and `ui-kit.js` in `<head>`; `<body class="no-media">` starts with `js/platform.js` (it sets the platform classes before the first layout); contains the SVG sprite (`<symbol id="i-...">`, `brand-mark`, gradients) |

## Tokens

Declared on `:root` (base scale), overridden per theme on `<html data-theme="...">`, per platform on `body.tv-mode` / `body.mobile`, and per rendering profile on `body.fx-lite`. Derived tokens (those that point at another token) are declared on `body`, the element the platform scales override, so they follow the overrides.

| Group | Tokens (desktop values; TV and mobile differ) |
|---|---|
| spacing (8-pt grid, 4-pt half step) | `--sp-1..8` = 4, 8, 12, 16, 24, 32, 48, 64 px (TV 6, 12, 18, 24, 36, 48, 72, 96) |
| radii | `--r-xs/sm/md/lg/xl` = 6, 10, 14, 18, 24, `--r-pill` 999; derived `--r-ctl`, `--r-card`, `--r-panel`, `--r-dlg`, `--r-hero` |
| type | `--font` (system stack with Noto Sans Arabic fallbacks), `--font-brand`; sizes `--t-cap` 12.5, `--t-body` 14, `--t-label` 14, `--t-title` 14.5, `--t-row` 19, `--t-h3` 20, `--t-h2` 24, `--t-hero` clamp(30px, 3.2vw, 54px); line heights `--lh-body/-title/-tight`. TV: 24, 28, 28, 28, 34, 40, 44, 50 (the only place that sets the 28 px body size) |
| controls | `--ctl-h` 40, `--ctl-px` 18, `--ic` 20 (TV 64, 34, 32; mobile 40, 16, 22) |
| player bars | `--bar-h` 48, `--bar-fs` 19, `--bar-px` 24, `--bar-ic` 22, `--bar-gap` 12, `--bar-title` 30, `--bar-time` 19, `--bar-hint` 14.5: the pills, icons and text of the fullscreen bar (and, on the TV only, of the now-playing actions). The TV values are `clamp()`s of the window width (`--bar-h` 48 to 54, `--bar-fs` 22 to 26, `--bar-px` 14 to 20, `--bar-ic` 24 to 28, `--bar-gap` 8 to 12, `--bar-title` 30 to 40, `--bar-time` 22 to 28, `--bar-hint` 22 to 24), so a 1280x720 and a 1920x1080 page both fit them and text never drops below 22 px |
| layout | `--rail-w` 88 (TV 152, mobile 0), `--card-w`, `--card-gap`, `--safe-x`, `--safe-y` (TV overscan 56 and 36), `--ring-pad` (TV 24: room for the focus ring), mobile `--m-pad` 16 and `--mini-h` 60 |
| TV chrome | TV only, declared in the block after the TV scale: `--hint-h` 64 (the row of the colour-key hint bar; toasts and the offline banner sit above it), `--rail-fs` 20 (the rail's labels), `--ring-reach` 12 (how far the focus ring reaches: every scroll box around a focusable keeps that much room) |
| TV in a small window | `@media (max-width:1500px),(max-height:800px)` in `tokens.css` (a 1280x720 page, a desktop window in TV mode): spacing and radii go back to the base scale, text 22 px (captions 20), controls 48 px, icons 26, `--rail-w` 136, `--rail-fs` 18, `--safe-x` 40, `--safe-y` 28, `--ring-pad` 16, `--hint-h` 52, and the rules of `app.css` that size things in pixels follow it (rail tiles without the count pills, hero, thumbnails, keys). The 1080p scale applies unchanged from 1500 px wide and 800 px high up |
| grid cards that skip their contents | `--card-cv-pad` (TV 14: the 12 px focus ring and 2 px to spare; phone 4: the overhang of the text), `--card-gw` (a card's width in the grid: TV 1.06 x `--card-w`, phone `(100vw - 2 x --m-pad - --card-gap-x) / 2`), `--card-cap` / `--card-cap-w` (the most a caption takes under the poster: gap, two title lines, gap, the meta line; none on a channel card), phone `--card-gap-x` 10: see [Skipping off-screen cards](#skipping-off-screen-cards-content-visibility) |
| motion | `--dur-1/2/3` = 120, 180, 240 ms; `--ease` `cubic-bezier(.2,.7,.2,1)`, `--ease-io` |
| effects | `--glass` (`blur(18px) saturate(1.5)`), `--glass-a`, `--sh-1/2/3`; derived `--glass-bg`, `--e1/e2/e3` (elevations), `--glow`, `--btn-glow` |
| brand | `--g1/g2/g3` gradient stops, derived `--grad` (the brand gradient), `--live`, `--star`, `--heart`, `--ok`, `--danger`, `--ink-rgb` |
| theme colours | `--bg`, `--surf`, `--surf-2`, `--hover`, `--line`, `--text`, `--mute`, `--faint`, `--acc` (+ `--acc-rgb`, `--acc-text`), `--acct` (label colour on the accent/gradient), `--shadow-rgb`, `--glass-rgb`, `color-scheme`; optional `--g1..3`, `--live`, `--ok`, `--danger`, `--ring-base`, `--sh-*` |
| focus | derived `--ring` (the theme's own: `--ring-base` when a theme defines one, as Daylight does with its deeper accent, else the middle gradient stop `--g2`), `--ring-rgb`; the TV scale does **not** restate `--ring` (it once did, which gave Daylight a 2.1:1 ring) |

A `var(--x)` without a fallback must be defined by a stylesheet; the only custom properties set by scripts are `--h`, `--p`, `--i`, `--a`, `--a2`, `--b`, `--s`, `--sub-bg`, `--sub-fg`, `--sub-sz` and `--sub-shadow` (a unit test keeps this list honest).

### `::backdrop` does not see `:root` variables on webOS 25

Before Chromium 122 (webOS 25 ships 120) a `::backdrop` pseudo-element does **not** inherit custom properties from `:root`: a rule on it that uses `var()` is invalid there, and the dialog scrim and the phone page backdrop were fully transparent (every dialog opened over a lit page). So every variable a `::backdrop` rule uses is declared on `::backdrop` itself: `--ink-rgb` in `:root,::backdrop{...}`, and `--bg` (plus the rest of the set) in every theme block, whose selector list also names `::backdrop` (`:root,[data-theme="ember"],::backdrop` for the default, `[data-theme="daylight"],[data-theme="daylight"] ::backdrop` for the others). `tests/unit/design-system.test.js` fails when a `::backdrop` rule uses a variable that is not declared on `::backdrop` (it reports the pre-fix stylesheets), and the theme test keeps both selector lists complete. A new `::backdrop` rule must only use variables that are declared that way.

## Themes

| Key | Name | Scheme | `--bg` | `--surf` | `--acc` | Gradient |
|---|---|---|---|---|---|---|
| `ember` (default) | Ember | dark | `#0B0C14` | `#14162A` | `#FF6B5C` | `#FF4F6D`, `#FF8A4C`, `#FFC247` |
| `daylight` (default when the OS prefers light) | Daylight | light | `#F2F3F9` | `#FFFFFF` | `#E8433F` | brand |
| `noir` | Noir | dark | `#000` | `#0E0E13` | `#FF6B5C` | brand |
| `orchid` | Orchid | dark | `#0D0A1A` | `#171229` | `#A56BFF` | `#7C5CFF`, `#B45CFF`, `#FF7AC8` |
| `jade` | Jade | dark | `#071310` | `#0E201B` | `#34D399` | `#10B981`, `#4ADE80`, `#BEF264` |
| `tide` | Tide | dark | `#071320` | `#0E2133` | `#38BDF8` | `#22D3EE`, `#38A9FF`, `#8B8CFF` |

`Theme` (`js/theme.js`): `Theme.list`, `Theme.legacy`, `Theme.defaultKey`, `Theme.resolve(key)` (current key for a stored/legacy/unknown value, or `null`), `Theme.initial(prefersLight)` (`?theme=` override, else the stored or migrated choice, else the OS preference), `Theme.apply(key)` (sets `<html data-theme>`, updates `<meta name="theme-color">` with the theme's `bg`, stores the key, returns the key applied), `Theme.get(key)`. It applies once at load, before first paint. Old keys from earlier versions migrate: `yt-dark` to `ember`, `yt-light` to `daylight`, `netflix` to `noir`, `twitch` to `orchid`, `spotify` to `jade`, `ocean` to `tide`. The Settings picker (`#themes`) is built from `Theme.list`; `applyTheme` in `app.js` also emits `theme:change`, which tells the status bar what colour sits behind it (it reads the computed `--bg`, so a new theme needs no native code).

### Adding a theme

1. **Registry** (`js/theme.js`): add `{ key, name, g: [3 hex stops], bg, surf }` (add `light: true` only for a light theme; the registry test pins **exactly one** light theme, so a second one means changing that assertion on purpose). Names must not borrow another product's name (the test bans `youtube`, `netflix`, `twitch`, `spotify`, `ocean`, `yt`) and start with a capital letter.
2. **Tokens** (`styles/tokens.css`): add a `[data-theme="key"],[data-theme="key"] ::backdrop{ ... }` block after the existing ones (the selector list must also name `::backdrop`, see above), closing with `}` on its own line, with the full set: `--bg --surf --surf-2 --hover --line --text --mute --faint --acc --acc-rgb --acc-text --acct --shadow-rgb --glass-rgb color-scheme` (plus gradient stops, `--live`, `--ok`, `--danger` where the base values would fail contrast). Theme colours are hex literals: the contrast test parses them.
3. **Contrast** (`npm.cmd test`, `design-system.test.js`): every theme must meet WCAG ratios for text on page 7, text on panels 7, text on hover 4.5, muted text 4.5, placeholder 3, accent text 4.5, button label on each gradient stop and on the accent 4.5, error and success text 4.5, white on `--live` 4.5, focus ring against the page 3 (checked a second time against the `body.tv-mode` block, so a future TV override of `--ring` is caught; the colour helper expands 3-digit hex, `#000` for Noir included). The test also checks that `tokens.css` declares exactly the registered keys.
4. **Look at it**: [screenshot review](#screenshot-review) on all three profiles, home, a card grid, the player page, Settings, an empty state, with and without lite.
5. Nothing else: the picker, `<meta name="theme-color">`, the status-bar tone and the mobile Settings previews are driven by the registry and the variables.

## Glass: the second app style

Settings > Appearance > **App Style** switches between Classic (the default) and Glass on phones and desktop windows. Glass is independent of the colour theme: a light theme gives light glass, a dark one dark glass, and the theme's accent is the brand colour of the page light and the main button. It does not exist on a TV: `Platform.profile.glass` is false there, TV mode on a desktop switches it off, and `build-lg-tv.js` stages without its files (`stageWeb(dir, { glass: false })` removes the `<!-- glass:start -->` blocks of `index.html`).

| File | Holds |
|---|---|
| `js/glass.js` | when it is on (`localStorage.style`, `?style=glass` for previews), the page-light bitmap, the lens filters, full or simple, the frame watch |
| `styles/glass.css` | the materials as tokens and the lit edges of the shared components; with `tokens.css` the only file with raw colours |
| `styles/glass-mobile.css`, `styles/glass-desktop.css` | the floating layout of each app |

- **The classic style cannot change.** Every selector needs `html[data-glass]` or `html[data-glass-app]`, which only exist while Glass is on (a unit test checks each selector). The one hook in the shared stylesheets is `var(--well, var(--bg))` for boxes nested in a card: `--well` is undefined in Classic.
- **Screens inherit it.** `--surf`, `--surf-2`, `--hover` and `--grad` become gradients, so they only work in `background`. A new component that uses the tokens for its background gets glass by itself; a border or a shadow must use `--line`, `--groove` or `--solid`.
- **Two materials.** Slabs (everything in the page) have no blur. Floating glass (the search field, the header button, the tab bar) blurs 6 px, bends and tints what is behind it. The list runs behind them (`--under`, measured by `layout()`), and two bands blurred 18 px let it dissolve. Never put a `backdrop-filter` inside a scrolling list. Dialogs, menus and toasts are `--solid`.
- **Lens.** An SVG filter per size: a displacement map from a rounded-rectangle distance field, one displacement per colour channel. The browser composites the page once and shares it; there is no per-frame work in the app.
- **Simple glass** (`body.glass-simple`): no blur, no lens, frosted bars. Always in battery saver, without `backdrop-filter: url()` and with high contrast on; otherwise "Visual effects" decides (Full, Lite), and Auto picks it below 6 GB, below 6 cores, on low-RAM devices and after three stretches of 60 frames with 40 % slow ones (remembered in `glassSlow` until the viewer touches Visual effects). Frames are only sampled while something scrolls.
- **Contrast** is measured by `tests/unit/glass.test.js` on a grid over the whole page light, for every theme, on every slab. A changed colour or alpha has to pass there.

## UI kit (`js/ui-kit.js`, global `UI`)

| Helper | Returns | Notes |
|---|---|---|
| `UI.esc(s)` | escaped string | use for every dynamic string in markup |
| `UI.hue(name)` / `UI.hueClass(name)` | 0-359 / `hu0`..`hu23` | stable per title (case and space insensitive); the class paints the placeholder without a per-element style |
| `UI.initials(name)` | 1 to 4 characters, `'?'` when nothing is left | the monogram of a poster placeholder. Leading symbols, flags and emoji, and provider country tags (`AR\| `, `\|AR\| `, `UK: `, `US - `; `MBC-1` is a name, not a tag) are dropped first, only letters, digits and their marks are used, acronyms stay whole, articles are skipped, and the Arabic article "ال" goes with its diacritics (`AR\| قناة الجزيرة` gives `قج`, `🇪🇬 Nile TV` gives `NT`, the single word `الجزيرة` gives `ج`); it never starts on a combining mark |
| `UI.dir(text)` | `'rtl'` or `'ltr'` | first strong letter (Unicode rule); use as `dir="${UI.dir(title)}"` |
| `UI.ratingValue(r)` | `'7.4'` or `''` | one decimal for real ratings only |
| `UI.flags(item, now?)` | `{k4, isNew}` | `isNew`: the provider's `added` (seconds) is within 21 days and not in the future; `k4`: a word match on `4k`, `uhd` or `2160p` in the name or group |
| `UI.badgesHtml(item, now?)` | `<span class="bdgs">...` | `NEW` and `4K` from `UI.flags`; movies and series only |
| `UI.ico(name, cls?)` | inline `<svg><use href="#i-name">` | icons come from the sprite in `index.html`; no emoji (webOS fonts lack them) |
| `UI.streams(cls?)` | brand mark as seven animated bars | loading and empty states |
| `UI.state({icon, art, title, text, actions, tone})` | `.empty.state` block | `actions` are HTML strings; the root keeps `.empty` so the TV D-pad can focus its buttons; `tone: 'error'` |
| `UI.hint(lead, term)` | `<p class="hint" role="status">` | one quiet line above results; the term is a bidi-isolated run (`<bdi dir="auto">`) so an Arabic word inside an English sentence keeps its direction |
| `UI.correctedHint(matches)` | the hint "Showing results for ..." or `''` | reads the `corrected` text that `Core.Search` attaches to a result array |
| `UI.chip(attr, label, count, {on, zero})` | `<button class="g">` | a category or season chip: a very long name is clipped with an ellipsis in `<bdi class="gn">` (tooltip when over 28 characters) while the count always stays visible |
| `UI.skeleton(kind, label)` | `.sk` placeholder | kinds `home`, `grid`, `live`, `list`; announces itself to screen readers |
| `UI.watchImages(document)` | DOM hook (runs at load) | a failed poster `<img>` is removed and its box gets `.nop` (placeholder shows), a failed `.hero-poster` is removed (the hero shows its gradient). A loaded poster is **never touched** on a phone, a TV or a lite desktop (it is visible as soon as it loads: no class per image, no style or paint invalidation per picture); only a desktop with full effects fades the first 8 images of a burst in, by adding `.fi` (a load-time animation) to all of them in one animation frame |

Two hooks also run on `DOMContentLoaded` (not exported): the search box clear button (`#qClear`) and the Settings "Visual effects" segmented control (`#fxSeg`, buttons `data-fx="auto|full|lite"`, kept in sync through `fx:change`).

The helpers are pure string builders (unit-tested in `tests/unit/design-system.test.js`); add new shared markup there rather than inline in `app.js`.

## Components (class cheat sheet)

| Component | Markup / classes | Notes |
|---|---|---|
| button | `.pill`, `.pill.pri` (gradient, label colour `--acct`) | height `--ctl-h`, radius `--r-ctl` |
| chip / tab | `#groups .g` (categories, built by `UI.chip`, with a count `span`), `#sections .sec` (rail sections), `.rail-btn` | selected state `.on`; `.zero` for an empty category |
| segmented control | `.seg` with `button[role=radio]` | Settings "Visual effects" (`#fxSeg`) |
| theme swatch | `.sw` (+ `.light`, `.on`) | built from `Theme.list`; swatch colours via `--a --a2 --b --s` |
| row | `.ch` (list rows), with `.tx` (`<b>` title + `.gr` meta), `.star` (favourite), `.del-h` | `.on` marks the playing row. `.star` and `.del-h` are circles of one size (`--ctl-h`, 44 px on a phone) on the vertical centre of the row, which is also the centre of the thumbnail and of the text block (`align-self:center`: no `flex-start` offsets), the same distance from the right edge in every row (the row padding; on a phone the `--m-pad` gutter) whatever the title's direction; `design-fit.test.js` measures it on every profile. The progress badge `.res-tag` draws its play icon with `UI.ico('play')`, not a `▶` character |
| card | `#list .ch.card` > `.thumb` (+ `.hu0..23`, `.nop`, `data-k`, `data-ini` on a thumbnail without a picture and on a row) + `<b>` title + `.gr` meta (only when there is something to say) | poster grid and rows; `.pbar` progress, `.bdgs/.bdg`, `.card-rate`, `.card-fav`, `.live-tag`, `.ep-no` overlays |
| hero | `.hero-banner#heroBanner` (built by `drawHero`), `.hero-title`, `.hero-dots`, `.hero-nav` | a tiny canvas (a 3x2 colour field of the poster's upper half) stretched by CSS gives the soft backdrop without a blur filter; not drawn at all in fx-lite; a failed poster leaves the gradient |
| hint | `p.hint` (`UI.hint`, `UI.correctedHint`) | a quiet pill above search results |
| state | `UI.state(...)` | empty, error and first-run screens |
| skeleton | `UI.skeleton(...)` | one shimmer sweeps the whole block |
| dialog | `<dialog>`; on phones `dialog.page` with `.page-bar` | opened only through `DialogManager` |
| stage message | `.msg` (+ `data-state`), `.seekhud` | status line and seek HUD over the video; the HUD is as wide as its text up to the stage and then wraps, and holds no glyphs (`Playing`, `Paused`, `+10s · 0:21 / 0:50`) |
| player bars | fullscreen: `.fs-ctrl` > `.fs-top` (`#fsTitle`, `#fsTime`), `.fs-prog`, `.fs-hint` (one `span` per phrase), `.fs-btns` pills; inline: `main>.info .acts` > `.act-grp` | icons are CSS masks of inline SVG (`--glyph` per button id, shared by the inline and the fullscreen button), labels are short plain text (`Pause`, `-10s`, `+10s`, `Subtitles`, `Start over`, `Minimize`); sizes are the `--bar-*` tokens; a row that does not fit wraps (`flex-wrap`, `min-width:0`) and the key hint hides whole phrases instead of running out of the bar |
| toast, banners | `.sl-host > .sl-toast.{info,warn,error}`, `.sl-offline`, `.sl-fatal` | built by `js/safety-net.js` with minimal inline styles, skinned in `app.css` |
| focus | `.tv-focus` | the TV ring (below) |

## Rendering profile: fx-lite

`Platform.fx` toggles `body.fx-lite` (Auto: TV, 2 GB of memory or less, or 4 cores or less; Settings can force Full or Lite; `?lite=1|0`). In `tokens.css` it swaps the expensive tokens for flat ones: `--glass: none` with an almost opaque `--glass-a`, no `--e1`, small `--e2/--e3`, no `--glow` or `--btn-glow`, durations 70, 100, 130 ms. In `app.css`/`player.css`: dialog and keyboard backdrops blur only under `body:not(.fx-lite)`, entrance and looping animations are off (the streaming bars switch to a soft pulse), hover scale on cards is off, posters show immediately instead of fading in, and the hero draws no canvas backdrop.

Rules for new styles:

- A new `backdrop-filter`, `filter: blur`, big or animated `box-shadow`, or a looping animation **must have a flat equivalent under `body.fx-lite`** (or read a token that fx-lite flattens, like `var(--glass)`).
- JavaScript that animates (Web Animations, class-triggered entrances, timers) asks `Platform.fx.lite` or `motionOk()` (`!lite && !prefers-reduced-motion`) first; the hero ticks at 250 ms instead of 100 ms in lite.
- Do not animate layout properties or `box-shadow`; animate `transform` and `opacity`.
- Cost is per element: the sprint's CSS bisect found no single selector kind (`:has()`, `:not()`, pseudo-elements, masks, shadows, `calc()`) measurable on its own; what costs is **more elements and more per-card work** (a card is about 6 elements, a 300-card grid about 32 ms at 1x). Keep markup lean before reaching for CSS tricks.
- Phones skip rendering rows below the fold (`body.mobile #list .row-sec:nth-of-type(n+3){content-visibility:auto; contain-intrinsic-size:...}` in `mobile.css`), and the grid cards of the TV (lite effects, 1080p) and of a portrait phone skip their contents off-screen too ([next section](#skipping-off-screen-cards-content-visibility)); any new rule of that kind needs a real `contain-intrinsic-size` and a measurement of the real heights, and `content-visibility` needs Chromium 85 (webOS 25 is 120).
- A change that makes the TV profile slower than before needs a measurement ([PERFORMANCE.md](PERFORMANCE.md)).

### Skipping off-screen cards (content-visibility)

On the slowest CPU we ship to, most of what a list of hundreds of cards costs is styling and laying out cards nobody sees yet. The cards of a **grid** (`.card-grid .ch.card`: a category, search results, favourites, continue watching; at most 500) therefore carry `content-visibility:auto` with `contain-intrinsic-block-size:auto <height of the tallest card>` where it is safe, and the browser draws a card only when it nears the window:

| Where | Rule | Why there |
|---|---|---|
| TV | `app.css`, `body.tv-mode.fx-lite #list .card-grid .ch.card`, inside `@media (min-width:1900px) and (max-width:1940px)` and `@supports (contain-intrinsic-block-size:auto 1px)` | lite effects: the ring's `--glow` (44 px) would be cut by paint containment, so a TV in Full effects does not skip; the 1080p window is the only one the estimates are calibrated for (a grid column is its stretched width, `--card-gw`) |
| portrait phone | `mobile.css`, `body.mobile #list .card-grid .ch.card`; not in `(orientation:landscape) and (max-height:500px)` (as many columns as fit: the width, and so the height, is unknown) | the two-column grid width is exact: `(100vw - 2 x --m-pad - --card-gap-x) / 2` |
| desktop, the TV in a window that is not 1080p, a TV with Full effects | none | no gain worth a calibration, or the estimate would be wrong |

How it keeps the layout whole:

- **Ring and ink**: paint containment clips at the card's padding box, so a card keeps `--card-cv-pad` of padding around it (TV 14 px for the 12 px focus ring; phone 4 px, the text overhangs its boxes by a tenth of an em) cancelled by a negative margin (`box-sizing:content-box`, so every width rule keeps its meaning). On the TV a negative `scroll-margin` of the same size makes `scrollIntoView` stop exactly where it always did, so the D-pad scrolls as before. `tests/e2e/card-skip.test.js` measures that no box sticks out of the card, and that the ring is whole after a jump to a card that was never drawn.
- **Estimate = the tallest card**: a skipped card is as tall as a card with a two-line title and the meta line (`--card-cap`; a channel card has no meta line: `--card-cap-w`), so a card drawn later can only be shorter and never grows into the ring or the hint bar. The estimate of a grid row is exact to the pixel for such a card (measured: TV 449.2 against 448.7 px, phone 343.4 against 343.4 px) and a grid row below the fold shrinks by at most one caption line when it is drawn (below the window, where it cannot be seen); after a full scroll every layout equals the one without skipping. The tokens (`--card-cap`, `--card-gw`) follow the text rules of the cards: change one and the other, `card-skip.test.js` fails otherwise.
- **The cards of a strip are not skipped** (`.row-strip`, the home rows): a strip is as tall as its tallest card, which a card that is not drawn cannot say, so a strip with skipped cards would be taller than master's whenever none of the drawn ones is the tallest, and change height when scrolled sideways. Skipping a whole strip (or row) instead is measured and rejected: the focus mover reads the box of every card, which draws every skipped row on each key press (D-pad key to painted 36 to 81 ms, layout 0.14 to 1.1 s over the scenario). Phones keep the row-level rule above (no D-pad there).
- **The remote keeps working**: the focus mover reads the box of each card (not of its contents), which a skipped card has; `setTvFocus` on a card that was never drawn draws it (focus makes it relevant) and the ring is whole.
- **Pixels**: every box is where it was (compared element by element against master after a full scroll: identical), but a card is now a paint-containment boundary, so its text and the edge of its poster can be anti-aliased differently by less than a pixel when the card sits at a fractional position (the 1080p grid's columns are 215.4 px wide, the rows of a phone grid 357.4 px apart). A screenshot comparison of the grid views (TV and phone, both themes) shows exactly that and nothing else; desktop, strips, hero, rail, chips, history, settings and dialogs are pixel-identical.

### Platform classes come first

`js/platform.js` is the first script inside `<body>` and puts `mobile` and `tv-mode` on it before the first layout, so the first style pass already is the final layout (a desktop layout that `app.js` redid once it ran was about a quarter of the TV's boot main-thread work and a visible flash). `app.js` toggles the same classes later; a class that is already right costs nothing. Do not reintroduce a first paint that depends on a class `app.js` adds.

## TV focus rules

Focus is a class: `setTvFocus(el)` adds `.tv-focus`. **The ring is static: no scale and no transition.** It is drawn by `.tv-focus` in `app.css` as `box-shadow`: a 3 px gap in `--bg`, a 5 px ring in `--ring` (it was 4 px before the animation went), a 4 px halo at 0.3 alpha and `--glow`, a 12 px shell in all; an animated transform costs a compositor layer and an extra compositing pass per key press (measured at 6x CPU: key to painted 34 ms before, 24 ms after, 6/6 rounds). On a card the ring belongs to the poster (`#list .ch.card.tv-focus .thumb`; the card itself keeps `z-index:auto`, raising it costs an extra layout per press) and `body.tv-mode #list .card .thumb{transition:none}`: nothing on a card may transition on the TV. List rows and dialogs get a hover background. Outside TV mode (a desktop with the D-pad emulated by keys) the same class is a thin 2 px ring.

- Never clip the ring: scroll containers are padded by `--ring-pad` (24 px on TV) with the same negative margin, and `scroll-padding` keeps focused items away from the edge. Keep overscan-safe margins (`--safe-x` 56, `--safe-y` 36 on TV). `tests/e2e/design.test.js` measures that the ring and the text are never clipped or hidden behind the hint bar.
- Every control must be reachable: add it to the focusable set (`collectFocusables`) by giving it a standard focusable element and the right container class; test with the D-pad ([tv-remote-check prompt](../.github/prompts/tv-remote-check.prompt.md)).
- The ring must never be lost: after a key, a closed dialog or a redraw, `settleTvFocus()` moves it to something visible or scrolls it back ([ARCHITECTURE.md](ARCHITECTURE.md#8-tv-navigation-and-the-on-screen-keyboard)). A new dialog needs an entry in `getDefaultFocusInDialog`; while any dialog is open the remote's colour, transport and channel keys do nothing to the page behind it.
- Focus rings use `--ring`, never a hard-coded colour and never a TV-only override of `--ring`; check it on every theme (the contrast test covers ring against page for the base scale and again for the TV block).
- Do not use `:hover` for meaning on TV; do not rely on browser focus (inputs are blurred on TV so the system keyboard does not pop up).
- Sizes come from the TV scale: 28 px body text, 64 px controls; do not shrink touch/mouse sizes onto the TV. The one exception is the player's control bars (`--bar-*`): they are compact (48 to 54 px, text 22 to 26 px) and sized from the window, because a bar that is 64 px high with 28 px labels left its box on the real TV.
- **Control bars hold their box.** The real LG panel draws text wider than desktop Chrome (webOS system fonts, Arabic and Latin fallbacks), so a bar that fits in desktop Chrome can overflow on the TV. A bar of buttons wraps (`flex-wrap:wrap`, `min-width:0`, `max-width:100%`) instead of running out of its container; it keeps 5 % of the window free on every side it touches; labels are short plain text and icons are inline SVG (masks), never `◀ ▶ ← II` characters (they are emoji squares in Chrome on Windows and tofu on webOS); a label that comes from data (the subtitle name) is cut with an ellipsis in a span. `tests/e2e/design-fit.test.js` measures this under a wide-font stress at 1920x1080 and 1280x720.
- Chromium before 121 ignores `scrollbar-width` / `scrollbar-color`: `app.css` carries a cheap `::-webkit-scrollbar` fallback.

## Fit checklist for TV

The real LG panel draws text wider than desktop Chrome and the TV may run a 1280x720 page, so every TV screen is checked with wider text at both sizes. What a screen has to satisfy:

- **Nothing runs out of its box.** A label is short, plain text; a row of controls wraps (`flex-wrap:wrap`) or hides whole items (the hint bar, the keyboard legend and the fullscreen key hints are one line high, an item is as tall as the bar and the items that do not fit wrap into a clipped second line, so the last, least needed hints go first) instead of cutting one in half; a flex child that holds text has `min-width:0`. Text that comes from the provider or the viewer (titles, categories, a typed query, a subtitle name) is cut with an ellipsis or a line clamp on purpose (`DATA_TEXT` in `tests/helpers/fit.js` lists those parts); the app's own text is never cut: it is sized to fit (the rail labels are `--rail-fs`, the brand word is 15 px) or shortened (the keyboard title is the field's name without its help in brackets). A field that shows what the viewer typed (the keyboard preview) scrolls to its end, so the caret stays in view (`keepVkCaretInView`).
- **The focus ring has its room.** The ring reaches `--ring-reach` (12 px) around the element, so every box that scrolls or clips around a focusable keeps that much padding (`.list`, `.groups`, `.vk-quick`, `.sublist`, `.submatches`, `.tv-opt-list`, the rail) plus `scroll-padding`, which makes "scroll into view" stop that far from the edge; a dialog has `scroll-padding:var(--ring-pad)`. A list that is a stripe of rows (the subtitle results) is a padded box of rounded rows, not full-bleed stripes.
- **The safe band.** A dialog, the keyboard, a toast, a banner and the fullscreen player keep 5 % of the window free on every edge (dialogs are `90vw` wide at most, toasts sit `max(--sp-5, 5vh)` above the edge, the fullscreen bar and the seek HUD keep clear of it). The page keeps the overscan margins it is laid out with, `--safe-x` and `--safe-y` (2.9 % and 3.3 % at 1080p): the navigation rail and the bar of remote hints are chrome on the edge of the window, held to the page only above and below (the rail) and in width (the bar). Moving the page to a 5 % margin changes the width of the list and so of every card of a grid, which the card sizes are calibrated to; do it deliberately or not at all.
- **Icons are inline SVG.** No arrow, triangle, check or star character in a string that shows on the TV (`UI.ico('check')`, the `i-up` and `i-down` chevrons of the sprite): webOS fonts do not have them, they are boxes there and emoji squares in Chrome on Windows. The glyph probe of the screens test looks at every string the app writes itself. The known remainder is the rating star and the check of a watched title on the cards and rows (`renderProgBadge`, `buildCard`, the series header and the row meta line in `js/app.js`): an SVG instead of a text node on every card adds DOM to the slowest list on the TV, so it waits for a measurement (`tests/unit/tv-glyphs.test.js` counts those lines and fails when one is added).
- **Sizes come from tokens**, and a size in pixels in a TV rule has a small-window twin in the `@media (max-width:1500px),(max-height:800px)` block of `app.css` (see the TV rows of the token table).
- **Known limits at 1.3x** (the extreme text of the stress; 1.15x is what the test holds): the rail label "Channels" is 5 to 6 px wider than its tile, the M3U link placeholder is cut in its field, the special keys of the keyboard docked beside the search results (`#+= 123`, `Delete`) are 7 to 8 px wider than their keys, and the hero with a two-line title is 7 to 15 px too short for its content (the page dots and the ring of the Play button are clipped by it). Nothing reaches the safe band or covers another control.

How to check it. `node tests\e2e\run.js --file design-fit-screens --profile tv` draws about 60 screens (the recipes are `MAIN`, `FIRST_RUN` and `HOSTILE` in `tests/helpers/fit-screens.js`) at 1920x1080 and 1280x720 under `stress(app, { factor: 1.15, roots: ['body'] })` and runs `scan` and `rings` of `tests/helpers/fit.js` on each (see [TESTING.md](TESTING.md#the-fit-probes-testshelpersfitjs)); `SL_FIT_FACTORS=1,1.15,1.3` also runs the plain and the extreme text, `SL_SHOTS=1` saves a screenshot of every screen. A new screen, dialog or state gets a recipe there (and a place in one of the groups of the test, which fails when a recipe is in none). In a scratch script:

```js
await unstress(app); await screen.go(app); await stress(app, { factor: 1.15, roots: ['body'] }); await idle(app);
console.log(format(await S.inspect(app, screen)).join('\n'));   // S = require('../helpers/fit-screens')
```

## Arabic and bidirectional text

Titles mix scripts ("Ocean 2 - الجزء الثاني"). The rules:

- Set `dir` from the text: `dir="${UI.dir(title)}"` on the text block (`.tx`, `.stitle`, `.hero-plot` do), and `unicode-bidi:plaintext` on title elements so each paragraph orders itself.
- Do not force `text-align:left` on new text that can be Arabic; use `start` (the existing title classes that use `left` predate this and are paired with `plaintext`).
- Poster boxes are `direction:ltr` so overlays (rating, favourite, badges) stay in place; the monogram uses `unicode-bidi:plaintext`.
- The font stack falls back to Noto Sans Arabic / Segoe UI / Tahoma, never a serif face; check long Arabic titles for clipping with `text-overflow:ellipsis` and `min-width:0` on flex children.
- Search folds Arabic letter variants ([ARCHITECTURE.md](ARCHITECTURE.md#search)); the hostile mock catalog includes full-diacritics and bidi-override titles.
- A clipped line (`overflow:hidden` with `text-overflow` or `-webkit-line-clamp`) must not cut Arabic marks or Latin descenders: such text carries `padding-block:.1em;margin-block:-.1em` (the box grows by the same amount it gives back, so layout does not move). A title that can be one very long word needs `overflow-wrap:anywhere` and `min-width:0` on its flex parent.
- Text built from data that can be Arabic inside an English sentence (the search hint, the chip name) goes into a `<bdi dir="auto">` run (`UI.hint`, `UI.chip`), so its direction stays its own and the words around it are not reordered.

## Motion rules

- Durations are tokens (`--dur-1/2/3`), easing is `--ease` or `--ease-io`; no literal `.3s`.
- Motion is feedback, not decoration: view changes fade as one layer (`enterView`: opacity only, 160 ms, never on the first render, finished by a 320 ms timer so the list can never stay dimmed), the hero cross-fades, dialogs and pages fade/slide in, the mini player uses a FLIP transform. Do not animate every card or row separately: each one costs a layer and per-frame work.
- `prefers-reduced-motion: reduce` sets every duration to 1 ms and stops looping animations; lite does the same for loops.
- Nothing may loop on the TV profile except the soft loading pulse.
- Gestures need real time between moves in tests (see [TESTING.md](TESTING.md#input-timing)).

## Generated poster fallbacks

A missing, slow or broken poster never leaves a flat grey box or shifts the layout. `renderThumb` always renders the `.thumb` box with a hashed gradient (`hu0..hu23`) and a monogram (`data-ini` from `UI.initials`, drawn by `.nop::before`; provider country tags, flags and emoji never become the monogram) plus a small kind icon (`data-k` = `live`, `series`, `ep`, default movie); `<img>` sits on top and is visible as soon as it loads (nothing is toggled per picture; only a desktop with full effects fades the first few of a burst in). `UI.watchImages` removes a failed image and adds `.nop`. A **card** whose poster is expected to load carries no `data-ini` (`renderThumb(..., lazyIni)`: building 280 cards fell from 18.8 to 7.2 ms of script at 6x, most of it the initials of titles nobody sees): the same handler makes it from the card's title when the picture fails, and a thumbnail that has one (a row, an episode) keeps it. Pseudo-elements exist only on `.nop` thumbs, so a loaded picture never resolves them (a unit test pins this), and no per-thumbnail custom property or inline style is used.

## Brand assets

The mark is seven rounded horizontal bars that grow to a tip ("streamlines"). Masters are SVG files in `assets/brand/`: `icon.svg` (app icon), `icon-small.svg` (used for sizes up to 64 px), `mark.svg` and `mark-mono.svg` (the mark alone, for adaptive/themed Android icons and the splash). Inside the app the same shape is the `brand-mark` symbol in `index.html` and `UI.streams()` (animated bars for loading and empty states); the brand gradient is `--g1`..`--g3` / `--grad`.

`node scripts/build-brand.js` (needs the `playwright-core` devDependency and Google Chrome) renders every raster the platforms need: `icon.png` (80 px) and `largeIcon.png` (130 px) for the LG TV, `icon.ico` (16 to 256 px) for Windows and the browser tab, `assets/brand/icon-1024.png` as a preview, and for Android the launcher icons (`mipmap-*/ic_launcher`, `_round`, `_foreground`, `_monochrome` at five densities) and the splash mark (`drawable-nodpi/ic_splash_mark.png`). The XML side (adaptive icon, `brand_colors.xml`, `styles.xml`, `splash.xml`) is hand-written under `android/app/src/main/res`. Run the script only when the brand changes and commit the renders; the LG build keeps the committed icons and only rebuilds one from `icon.ico` when it is missing.

## Screenshot review

Use the harness helper, not ad-hoc browsers: it launches real Chrome with faithful mobile, TV and desktop profiles against the mock provider (never a real account), seeds the login, waits for images in view, and saves PNGs under `tests\reports\shots\<label>\<profile>-<name>.png`.

Scratch script (keep it in git-ignored `tests\.cache\`, do not commit it):

```js
// tests\.cache\shots.js   run: $env:SL_LABEL='design'; node tests\.cache\shots.js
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
          await app.search('zzzzqq');                  // empty state
          await app.screenshot(`empty-${tag}`);
          await app.close();
        }
      }
    }
  } finally { await browser.close(); await stack.stop(); }
})();
```

Useful variations: `h.openApp({ profile: 'tv', colorScheme: 'light' })` for the OS preference; `{ locale: 'ar-EG' }`; `await app.rotate('landscape')` on mobile; `await app.press('Down')` to see a focus ring; `{ throttle: { cpu: 4 } }` for slow-device looks; `await app.screenshot('x', { selector: '#list' })` for one element; `faults` on `openApp` for error states; `stack.setFaults({ target: 'img', kind: 'status', status: 404 })` for placeholder posters; `mock: { hostile: true }` on `startStack` for long, bidi and emoji titles.

Review checklist (look at the images, do not just trust the run):

| Check | Where |
|---|---|
| All three profiles at their real sizes (412x915 and 844x390, 1920x1080, 1366x768) | home, a grid, search results, a series page, the player page, Settings, the login dialog |
| Dark and light theme, plus one coloured theme | contrast of text, chips, badges, focus ring |
| Full and lite | nothing blurred or looping in lite; layout identical |
| States | loading skeleton, empty search, error card, offline banner, placeholder posters, long Arabic and 5000-character titles |
| TV focus | ring visible and unclipped on the first card, a chip, the rail, a dialog button, the on-screen keyboard, every button of the fullscreen bar and of the inline actions |
| Wider text (TV) | the real panel draws text wider than desktop Chrome: run `tests/e2e/design-fit.test.js` (the player bars and list rows) and `tests/e2e/design-fit-screens.test.js` (every other screen, see the [fit checklist](#fit-checklist-for-tv)); both inject `stress(app, { factor })` from `tests/helpers/fit.js`: a wide font stack, tracking and a text-size factor of 1, 1.15 and 1.3. Use the same helpers in a scratch script when you change a bar, a row, a dialog or the rail, at 1920x1080 and 1280x720 |
| Touch targets on mobile | at least 40 px, bottom navigation not covered by the mini player |
| Motion | nothing jumps on first paint; reduced-motion run (`reducedMotion: 'reduce'` option) shows no entrance animation |

Then run `npm.cmd test` (tokens, themes, mobile scoping, thumbnail rules) and the e2e files for the screens you touched. The [design-review prompt](../.github/prompts/design-review.prompt.md) walks an agent through this.

## Do and don't

| Do | Don't |
|---|---|
| `color: var(--mute)`, `gap: var(--sp-3)`, `transition: opacity var(--dur-2) var(--ease)` | literal `#888`, `12px`, `.2s` in `app.css` |
| `UI.state({...})` for an empty screen | hand-written empty-state markup |
| `UI.ico('play')` | emoji or font icons |
| a flat `body.fx-lite` variant for every blur or glow | `backdrop-filter` without one |
| mobile rules in `mobile.css` under `body.mobile` | `@media (max-width)` hacks in `app.css` |
| a theme block with the full variable set | a theme that overrides one or two variables and inherits the rest by accident |
| `dir="${UI.dir(text)}"` + `unicode-bidi:plaintext` | `text-align:left` on text that may be Arabic |
