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
| `index.html` | links the stylesheets **tokens, app, player, mobile** in that order, then loads `theme.js` and `ui-kit.js` in `<head>`; contains the SVG sprite (`<symbol id="i-...">`, `brand-mark`, gradients) |

## Tokens

Declared on `:root` (base scale), overridden per theme on `<html data-theme="...">`, per platform on `body.tv-mode` / `body.mobile`, and per rendering profile on `body.fx-lite`. Derived tokens (those that point at another token) are declared on `body`, the element the platform scales override, so they follow the overrides.

| Group | Tokens (desktop values; TV and mobile differ) |
|---|---|
| spacing (8-pt grid, 4-pt half step) | `--sp-1..8` = 4, 8, 12, 16, 24, 32, 48, 64 px (TV 6, 12, 18, 24, 36, 48, 72, 96) |
| radii | `--r-xs/sm/md/lg/xl` = 6, 10, 14, 18, 24, `--r-pill` 999; derived `--r-ctl`, `--r-card`, `--r-panel`, `--r-dlg`, `--r-hero` |
| type | `--font` (system stack with Noto Sans Arabic fallbacks), `--font-brand`; sizes `--t-cap` 12.5, `--t-body` 14, `--t-label` 14, `--t-title` 14.5, `--t-row` 19, `--t-h3` 20, `--t-h2` 24, `--t-hero` clamp(30px, 3.2vw, 54px); line heights `--lh-body/-title/-tight`. TV: 24, 28, 28, 28, 34, 40, 44, 50 (the only place that sets the 28 px body size) |
| controls | `--ctl-h` 40, `--ctl-px` 18, `--ic` 20 (TV 64, 34, 32; mobile 40, 16, 22) |
| layout | `--rail-w` 88 (TV 152, mobile 0), `--card-w`, `--card-gap`, `--safe-x`, `--safe-y` (TV overscan 56 and 36), `--ring-pad` (TV 24: room for the focus ring), mobile `--m-pad` 16 and `--mini-h` 60 |
| motion | `--dur-1/2/3` = 120, 180, 240 ms; `--ease` `cubic-bezier(.2,.7,.2,1)`, `--ease-io` |
| effects | `--glass` (`blur(18px) saturate(1.5)`), `--glass-a`, `--sh-1/2/3`; derived `--glass-bg`, `--e1/e2/e3` (elevations), `--glow`, `--btn-glow` |
| brand | `--g1/g2/g3` gradient stops, derived `--grad` (the brand gradient), `--live`, `--star`, `--heart`, `--ok`, `--danger`, `--ink-rgb` |
| theme colours | `--bg`, `--surf`, `--surf-2`, `--hover`, `--line`, `--text`, `--mute`, `--faint`, `--acc` (+ `--acc-rgb`, `--acc-text`), `--acct` (label colour on the accent/gradient), `--shadow-rgb`, `--glass-rgb`, `color-scheme`; optional `--g1..3`, `--live`, `--ok`, `--danger`, `--ring-base`, `--sh-*` |
| focus | derived `--ring` (gradient middle, or the accent in the light theme through `--ring-base`), `--ring-rgb` |

A `var(--x)` without a fallback must be defined by a stylesheet; the only custom properties set by scripts are `--h`, `--p`, `--i`, `--a`, `--a2`, `--b`, `--s`, `--sub-bg`, `--sub-fg`, `--sub-sz` and `--sub-shadow` (a unit test keeps this list honest).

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
2. **Tokens** (`styles/tokens.css`): add a `[data-theme="key"]{ ... }` block after the existing ones, closing with `}` on its own line, with the full set: `--bg --surf --surf-2 --hover --line --text --mute --faint --acc --acc-rgb --acc-text --acct --shadow-rgb --glass-rgb color-scheme` (plus gradient stops, `--live`, `--ok`, `--danger` where the base values would fail contrast). Theme colours are hex literals: the contrast test parses them.
3. **Contrast** (`npm.cmd test`, `design-system.test.js`): every theme must meet WCAG ratios for text on page 7, text on panels 7, text on hover 4.5, muted text 4.5, placeholder 3, accent text 4.5, button label on each gradient stop and on the accent 4.5, error and success text 4.5, white on `--live` 4.5, focus ring against the page 3. The test also checks that `tokens.css` declares exactly the registered keys.
4. **Look at it**: [screenshot review](#screenshot-review) on all three profiles, home, a card grid, the player page, Settings, an empty state, with and without lite.
5. Nothing else: the picker, `<meta name="theme-color">`, the status-bar tone and the mobile Settings previews are driven by the registry and the variables.

## UI kit (`js/ui-kit.js`, global `UI`)

| Helper | Returns | Notes |
|---|---|---|
| `UI.esc(s)` | escaped string | use for every dynamic string in markup |
| `UI.hue(name)` / `UI.hueClass(name)` | 0-359 / `hu0`..`hu23` | stable per title (case and space insensitive); the class paints the placeholder without a per-element style |
| `UI.initials(name)` | 1 to 4 characters | acronyms stay whole, articles skipped, Arabic uses the first letters without "ال" |
| `UI.dir(text)` | `'rtl'` or `'ltr'` | first strong letter (Unicode rule); use as `dir="${UI.dir(title)}"` |
| `UI.ratingValue(r)` | `'7.4'` or `''` | one decimal for real ratings only |
| `UI.badgesHtml(item, now?)` | `<span class="bdgs">...` | `NEW` (provider `added` within 21 days, never future) and `4K` (word match in name or group); movies and series only |
| `UI.ico(name, cls?)` | inline `<svg><use href="#i-name">` | icons come from the sprite in `index.html`; no emoji (webOS fonts lack them) |
| `UI.streams(cls?)` | brand mark as seven animated bars | loading and empty states |
| `UI.state({icon, art, title, text, actions, tone})` | `.empty.state` block | `actions` are HTML strings; the root keeps `.empty` so the TV D-pad can focus its buttons; `tone: 'error'` |
| `UI.skeleton(kind, label)` | `.sk` placeholder | kinds `home`, `grid`, `live`, `list`; announces itself to screen readers |
| `UI.watchImages(document)` | DOM hook (runs at load) | a failed poster `<img>` is removed and its box gets `.nop` (placeholder shows); loaded images get `.ok`, only the first 8 of a burst fade in, the rest `.nf` |

Two hooks also run on `DOMContentLoaded` (not exported): the search box clear button (`#qClear`) and the Settings "Visual effects" segmented control (`#fxSeg`, buttons `data-fx="auto|full|lite"`, kept in sync through `fx:change`).

The helpers are pure string builders (unit-tested in `tests/unit/design-system.test.js`); add new shared markup there rather than inline in `app.js`.

## Components (class cheat sheet)

| Component | Markup / classes | Notes |
|---|---|---|
| button | `.pill`, `.pill.pri` (gradient, label colour `--acct`) | height `--ctl-h`, radius `--r-ctl` |
| chip / tab | `#groups .g` (categories, with a count `span`), `#sections .sec` (rail sections), `.rail-btn` | selected state `.on` |
| segmented control | `.seg` with `button[role=radio]` | Settings "Visual effects" (`#fxSeg`) |
| theme swatch | `.sw` (+ `.light`, `.on`) | built from `Theme.list`; swatch colours via `--a --a2 --b --s` |
| row | `.ch` (list rows), with `.tx` (`<b>` title + `.gr` meta), `.star` (favourite), `.del-h` | `.on` marks the playing row |
| card | `#list .ch.card` > `.thumb` (+ `.hu0..23`, `.nop`, `data-k`, `data-ini`) + title | poster grid and rows; `.pbar` progress, `.bdgs/.bdg`, `.card-rate`, `.card-fav`, `.live-tag`, `.ep-no` overlays |
| hero | `.hero-banner#heroBanner` (built by `drawHero`), `.hero-title`, `.hero-dots`, `.hero-nav` | canvas backdrop 32x48 stretched by CSS (no blur filter) |
| state | `UI.state(...)` | empty, error and first-run screens |
| skeleton | `UI.skeleton(...)` | one shimmer sweeps the whole block |
| dialog | `<dialog>`; on phones `dialog.page` with `.page-bar` | opened only through `DialogManager` |
| stage message | `.msg` (+ `data-state`), `.seekhud` | status line and seek HUD over the video |
| toast, banners | `.sl-host > .sl-toast.{info,warn,error}`, `.sl-offline`, `.sl-fatal` | built by `js/safety-net.js` with minimal inline styles, skinned in `app.css` |
| focus | `.tv-focus` | the TV ring (below) |

## Rendering profile: fx-lite

`Platform.fx` toggles `body.fx-lite` (Auto: TV, 2 GB of memory or less, or 4 cores or less; Settings can force Full or Lite; `?lite=1|0`). In `tokens.css` it swaps the expensive tokens for flat ones: `--glass: none` with an almost opaque `--glass-a`, no `--e1`, small `--e2/--e3`, no `--glow` or `--btn-glow`, durations 70, 100, 130 ms. In `app.css`/`player.css`: dialog and keyboard backdrops blur only under `body:not(.fx-lite)`, entrance and looping animations are off (the streaming bars switch to a soft pulse), hover scale on cards is off, and posters show immediately instead of fading in.

Rules for new styles:

- A new `backdrop-filter`, `filter: blur`, big or animated `box-shadow`, or a looping animation **must have a flat equivalent under `body.fx-lite`** (or read a token that fx-lite flattens, like `var(--glass)`).
- JavaScript that animates (Web Animations, class-triggered entrances, timers) asks `Platform.fx.lite` or `motionOk()` (`!lite && !prefers-reduced-motion`) first; the hero ticks at 250 ms instead of 100 ms in lite.
- Do not animate layout properties or `box-shadow`; animate `transform` and `opacity`.
- A change that makes the TV profile slower than before needs a measurement ([PERFORMANCE.md](PERFORMANCE.md)).

## TV focus rules

Focus is a class: `setTvFocus(el)` adds `.tv-focus`. The ring is drawn by `.tv-focus` in `app.css`: a 3 px gap in `--bg`, a 4 px ring in `--ring`, a 5 px translucent halo and `--glow`; pills, chips, rail buttons, stars and keyboard keys also scale 1.05; list rows and cards get a hover background or a ring on the poster instead. Outside TV mode (a desktop with the D-pad emulated by keys) the same class is a thin 2 px ring.

- Never clip the ring: scroll containers are padded by `--ring-pad` (24 px on TV) with the same negative margin, and `scroll-padding` keeps focused items away from the edge. Keep overscan-safe margins (`--safe-x` 56, `--safe-y` 36 on TV).
- Every control must be reachable: add it to the focusable set (`collectFocusables`) by giving it a standard focusable element and the right container class; test with the D-pad ([tv-remote-check prompt](../.github/prompts/tv-remote-check.prompt.md)).
- Focus rings use `--ring`, never a hard-coded colour; check it on every theme (the contrast test covers ring against page).
- Do not use `:hover` for meaning on TV; do not rely on browser focus (inputs are blurred on TV so the system keyboard does not pop up).
- Sizes come from the TV scale: 28 px body text, 64 px controls; do not shrink touch/mouse sizes onto the TV.

## Arabic and bidirectional text

Titles mix scripts ("Ocean 2 - الجزء الثاني"). The rules:

- Set `dir` from the text: `dir="${UI.dir(title)}"` on the text block (`.tx`, `.stitle`, `.hero-plot` do), and `unicode-bidi:plaintext` on title elements so each paragraph orders itself.
- Do not force `text-align:left` on new text that can be Arabic; use `start` (the existing title classes that use `left` predate this and are paired with `plaintext`).
- Poster boxes are `direction:ltr` so overlays (rating, favourite, badges) stay in place; the monogram uses `unicode-bidi:plaintext`.
- The font stack falls back to Noto Sans Arabic / Segoe UI / Tahoma, never a serif face; check long Arabic titles for clipping with `text-overflow:ellipsis` and `min-width:0` on flex children.
- Search folds Arabic letter variants ([ARCHITECTURE.md](ARCHITECTURE.md#search)); the hostile mock catalog includes full-diacritics and bidi-override titles.

## Motion rules

- Durations are tokens (`--dur-1/2/3`), easing is `--ease` or `--ease-io`; no literal `.3s`.
- Motion is feedback, not decoration: view changes fade as one layer (`enterView`), the hero cross-fades, dialogs and pages fade/slide in, the mini player uses a FLIP transform.
- `prefers-reduced-motion: reduce` sets every duration to 1 ms and stops looping animations; lite does the same for loops.
- Nothing may loop on the TV profile except the soft loading pulse.
- Gestures need real time between moves in tests (see [TESTING.md](TESTING.md#input-timing)).

## Generated poster fallbacks

A missing, slow or broken poster never leaves a flat grey box or shifts the layout. `renderThumb` always renders the `.thumb` box with a hashed gradient (`hu0..hu23`) and a monogram (`data-ini`, drawn by `.nop::before`) plus a small kind icon (`data-k` = `live`, `series`, `ep`, default movie); `<img>` sits on top and fades in. `UI.watchImages` removes a failed image and adds `.nop`. Pseudo-elements exist only on `.nop` thumbs, so a loaded picture never resolves them (a unit test pins this), and no per-thumbnail custom property or inline style is used.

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
| TV focus | ring visible and unclipped on the first card, a chip, the rail, a dialog button, the on-screen keyboard |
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
