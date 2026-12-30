# Streamline: Copilot instructions

Streamline is an IPTV player (Xtream Codes API and M3U). One vanilla web codebase (no bundler, no framework, no ES modules, classic `<script>` tags) ships as:

- an LG webOS TV app (LG 43UA84006LB, webOS 25 = Chromium 120),
- a Windows Electron app,
- an Android app (Capacitor WebView + hand-written Java),
- a LAN-browser build served by `server.js`.

Version 1.2.0. Read [AGENTS.md](../AGENTS.md) first, and [docs/STATUS.md](../docs/STATUS.md) for what is open. Deep dives in [docs/](../docs/): ARCHITECTURE, DESIGN-SYSTEM, TESTING, ANDROID, PERFORMANCE, VIBE-CODING (recipes, pitfalls), BUILD-RELEASE (builds, TV deployment, tags). Path rules: `.github/instructions/`. Reusable prompts: `.github/prompts/`.

## Map

- `js/platform.js` profiles + `Platform.fx` (Strategy), `js/events.js` bus (Observer), `js/native-bridge.js` (Adapter), `js/dialogs.js`, `js/navigation.js` (Chain of Responsibility), `js/safety-net.js`, `js/lib-loader.js`, `js/theme.js`, `js/ui-kit.js`.
- `js/core/*` the data layer (UMD, unit-tested): text, lru, storage, m3u, catalog, refresh, library, search, subtitles, memory, redact.
- `js/app.js` state and DOM: catalog, player, subtitles UI, keyboard, TV navigation, boot. `js/mobile.js` and `js/mobile-player.js` are mobile-only.
- `styles/tokens.css` (the only raw colours, sizes, timings), `app.css` (shared + `body.tv-mode`), `player.css`, `mobile.css` (`body.mobile` only).
- `main.js` + `preload.js` Electron; `android/` Capacitor + Java; `build-*.js` and `scripts/` packaging; `tests/` unit, e2e, robust, perf, mock provider, android.

## Rules that always apply

- **Platform isolation.** Mobile code only in `js/mobile*.js` (first line `if(!Platform.isMobile)return;`) and `styles/mobile.css` (every selector under `body.mobile`). TV styles under `body.tv-mode`. Shared code (`app.js`, `app.css`, `index.html`, `platform.js`, `core/*`) must not regress any platform: check mobile, TV and desktop.
- **Platform differences are `Platform.profile` flags**, never `navigator.userAgent` checks in feature code. Overrides: `?mobile=1`, `?tv=1`, `?desktop=1`, `?lite=1|0`, `?theme=<key>`. The app starts in TV mode on every non-mobile profile unless `localStorage.tvMode` is `false`.
- **Classic scripts only.** No `import`/`export`, no `type="module"` (unsafe over `file://` in the LG and Android bundles). Modules shared with Node are UMD. A new script needs a `<script>` tag in `index.html` (core modules also in `ORDER` of `tests/unit/core-umd.test.js`).
- **Use the existing patterns.** New cross-module signal: a new `Events` name (document it). New closable layer: a `BackNavigator` handler. New native call: `NativeBridge` + plugin + Java (a Java change needs a rebuilt APK, not only `cap sync`).
- **Pure logic goes in `js/core/*` with a unit test**; DOM and state glue stays in its region of `js/app.js`. No behaviour change without a test.
- **A saved catalog is refreshed, never swapped.** Background refreshes go through `Core.Refresh.plan`: no `/get.php` over a saved catalog, no other source or login, no section that failed in the last 10 minutes; only the viewer's Load overrides.
- **Storage is typed and registered.** `store.get(key, fallback, 'array')`; every persisted key in `Core.Storage.KEYS` with its guard (preferences also in `SETTING_KEYS` of `js/safety-net.js`); rebuildable caches obey `memory:low` (`Core.Memory`). Typed or stored settings are validated where used.
- **Redact every log.** URLs, sessions and logins are logged only through `logApp(...)` or `Core.Redact.text/url/object`; a new place that learns a password calls `Core.Redact.register`.
- **Design tokens, not literals.** Colours, sizes, radii, timings only in `styles/tokens.css`; markup helpers from `UI.*`; check a light and a dark theme; Arabic titles use `unicode-bidi:plaintext`; a `::backdrop` rule only uses variables declared on `::backdrop` (webOS 25 does not inherit `:root`).
- **Player.** Every failure ends in `failStep` or `failPlayback` (`SUPERVISOR` timeouts); async work checks `playGen`; libraries load via `LibraryLoader`. Movie files (`.mkv`, `.mp4`, `.avi`) never go through hls.js.
- **Hidden player buttons are an API**: `#playPauseBtn #seekBackBtn #seekFwdBtn #subBtn #favCur #restartBtn #openSeriesCurBtn #nextEpBtn #fs #closePlayerBtn`. The mobile overlay presses them; never delete or rename them.
- **TV.** Everything reachable by D-pad with a visible `.tv-focus` ring that is never clipped, never animated (no transform or transition) and never lost (`settleTvFocus`); a new dialog needs `DialogManager` order, a `BackNavigator` handler and `getDefaultFocusInDialog`; an open dialog owns the remote. Back peels layers through `BackNavigator`; inline SVG icons, no emoji; nothing newer than Chromium 120.
- **Performance.** The TV is the slowest target. No new `backdrop-filter`, big `blur()`, animated shadow or looping animation without a flat `body.fx-lite` variant and a measurement (`--images raster`, interleaved against a baseline; gates in [docs/PERFORMANCE.md](../docs/PERFORMANCE.md#gates)); animate `transform` and `opacity` only; keep lists capped; write list markup through `setHtml`/`paintList`; no per-frame work.

## Never

- Never commit or print a password, a credentialed stream URL (`/movie/<user>/<pass>/...`, `password=`) or `localStorage.xtMeta`. Never add real hosts, users or passwords to code, fixtures, tests or docs. Tests use the mock provider on loopback (`demo`/`demo`).
- Never run parallel playback against a real IPTV account: one simultaneous stream is the norm and a second client breaks the first.
- Never push or move git tags unless the maintainer asks. Never write outside the repo or your worktree.

## Commands (Windows PowerShell: use the `.cmd` shims, `npm.ps1` is blocked)

```powershell
npm.cmd install
npm.cmd start                 # Electron
npm.cmd run tv-server         # http://localhost:8787/?mobile=1 | ?tv=1 | ?desktop=1 (tv-server:companion adds --allow-cross-site)
npm.cmd test                  # unit tests (node:test, no browser)
npm.cmd run test:e2e          # Playwright on system Chrome, mock provider (node tests\e2e\run.js --profile tv --grep text)
npm.cmd run test:robust       # failure injection and low resources
npm.cmd run test:perf         # node tests\perf\run.js --label <name> --images raster; compare with tests\perf\compare.js
npm.cmd run build:lg          # dist\com.streamline.iptv_<version>_all.ipk
npm.cmd run android:sync      # stage www\ and cap sync
node tests\android\run.js list   # on-device scenarios (emulator or phone over adb)
```

## Verify before you say "done"

1. `npm.cmd test`, then `test:e2e` for UI changes and `test:robust` for failure paths. Bug fix: write the failing test first.
2. Real Chrome, all three profiles: mobile 412x915 (and 844x390), TV 1920x1080 (`?tv=1`), desktop 1366x768 (`?desktop=1` plus `localStorage.tvMode='false'`). No console errors; look at the screenshots (the harness `app.screenshot(name)` saves them under `tests\reports\shots`).
3. TV change: D-pad, Back chain, colour keys. Android change: emulator `Medium_Phone_API_37.0` (device px = CSS px x 2.625; read rects through CDP; real taps via `adb shell input`).
4. Update docs when you change an event, back handler, script, command, persisted key, theme or platform flag.
5. Commit as `area: summary` (lower case) with the trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.

## Known sharp edges

- A fresh Android app rejects a scripted `video.play()` until the first real touch; the WebView has no HTML5 Fullscreen API (fullscreen is CSS, `body.stage-fs`); it pauses a hidden `<video>` and pauses itself if you request audio focus natively; `StatusBar` and `SystemBars` must be set together.
- Playwright `page.mouse` moves take zero time and read as an infinite fling: add real delays (the harness helpers do).
- Embedded browsers (VS Code Simple Browser, Firefox, Safari) cannot play Matroska; use real Chrome.
- The proxy in `server.js` refuses loopback targets and cross-site callers unless `--allow-loopback` / `--allow-cross-site` (or the `PROXY_*` variables; the TV Companion Proxy flow is `npm.cmd run tv-server:companion`).

More: [docs/VIBE-CODING.md](../docs/VIBE-CODING.md#pitfalls-that-burned-us).
