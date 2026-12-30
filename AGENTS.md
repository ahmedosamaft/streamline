# AGENTS.md: Streamline

The entry point for any AI coding agent (and any human). Read this first, then the doc that matches your task (table at the end). Facts were checked against the code of version 1.2.0 after the overnight quality sprint; the deep dive is [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## What this is

Streamline is an IPTV player (Xtream Codes API and M3U) with **one shared vanilla web codebase**: no bundler, no framework, no ES modules, classic `<script>` tags. It ships four ways:

| Target | Shell | How the web app loads | Test device |
|---|---|---|---|
| LG webOS TV | packaged web app (`.ipk`) | `file://` from the staged bundle | LG 43UA84006LB, webOS 25 (Chromium 120), ares device `tv` |
| Windows | Electron (`main.js`, `preload.js`) | `loadFile(index.html)` | desktop |
| Android | Capacitor 8 WebView + hand-written Java | `http://localhost` (scheme `http`) from `www/` | emulator `Medium_Phone_API_37.0` |
| LAN browser | `server.js` (allow-listed static files + `/proxy`) | `http://<pc>:8787` | any browser |

Current version **1.2.0** (`package.json`, `appinfo.json`, `android/app/build.gradle`).

## Repo map

```text
index.html               markup only; loads styles + scripts in a fixed order
styles/tokens.css        design tokens: the ONLY file with raw colours, sizes, timings; themes; TV/mobile scales; fx-lite
styles/app.css           shared + desktop + TV styles (shell, hero, cards, dialogs, body.tv-mode)
styles/player.css        video stage, now-playing, fullscreen bar, subtitles
styles/mobile.css        everything mobile, every selector under body.mobile
styles/glass*.css        the Glass style: materials (glass.css) and the phone / desktop layout; only under html[data-glass...]; not in the TV package
js/glass.js              Glass: the second app style (phones and desktop windows), page light, lens, simple glass
js/platform.js           Platform.profile (desktop / tv / mobile flags) and Platform.fx (rendering profile)  (Strategy)
js/events.js             Events: publish/subscribe bus  (Observer)
js/native-bridge.js      NativeBridge: web fallback or Capacitor adapter  (Adapter)
js/dialogs.js            DialogManager: modal vs full-screen-page presentation  (Facade + Strategy)
js/navigation.js         BackNavigator: prioritised back handlers  (Chain of Responsibility)
js/safety-net.js         SafetyNet: global error handling, boot guard card, offline banner
js/lib-loader.js         LibraryLoader: hls.js / mpegts.js loaded on first use
js/list-chunks.js        ListChunks: progressive list painting (a long list writes its first cards at once, the rest in idle chunks)
js/theme.js, js/ui-kit.js  Theme registry (loaded in <head>) and UI markup helpers
js/core/*.js             the data layer, UMD, unit-tested: text, lru, storage, m3u, catalog, refresh, library,
                         search, subtitles, memory, redact  (window.StreamlineCore.*)
js/app.js                state + DOM: catalog, player, subtitles UI, on-screen keyboard, TV navigation, boot
js/mobile.js             mobile-only features (top bar, settings page, status-bar tone, background playback + PiP)
js/mobile-player.js      mobile-only player overlay, gestures, in-app mini player
main.js, preload.js      Electron main process (HTTP, logs, catalog cache) and the window.streamline bridge
server.js                LAN static server + hardened IPTV proxy (npm run tv-server, port 8787; tv-server:companion adds --allow-cross-site)
build-lg-tv.js           stage bundle -> dist/lg-webos -> .ipk
build-android.js         stage bundle -> www/ -> cap sync android
scripts/stage-web.js     shared bundle staging (copies js/, styles/, vendor libs, rewrites the library paths)
scripts/build-brand.js   renders assets/brand/*.svg into every icon (needs playwright-core + Chrome)
android/                 Capacitor project; hand-written Java in app/src/main/java/com/streamline/iptv/
appinfo.json             webOS manifest;  capacitor.config.json  Capacitor config
tests/                   unit/ (node:test), e2e/ + robust/ + perf/ (Playwright on system Chrome; perf/forensics/ = trace tools),
                         mock/ (Xtream provider), helpers/ (harness), android/ (adb scenarios), tools/, fixtures/
docs/                    ARCHITECTURE, DESIGN-SYSTEM, TESTING, ANDROID, PERFORMANCE, STATUS, VIBE-CODING, BUILD-RELEASE
.github/                 copilot-instructions.md, instructions/*.instructions.md, prompts/*.prompt.md, workflows/ci.yml
dist/, www/, tests/reports/, tests/.cache/   build and test output, git-ignored
```

## Commands (Windows PowerShell)

Use the `.cmd` shims: `npm.ps1` is blocked by the execution policy, so call `npm.cmd` / `npx.cmd` (and `ares-*.cmd`). Windows PowerShell 5.1 has no `&&`: chain with `;` and `if ($?) { ... }`. Node 22+ is required (CI runs 22).

```powershell
npm.cmd install                   # once
npm.cmd start                     # Electron desktop app
npm.cmd run tv-server             # http://localhost:8787  (add ?mobile=1, ?tv=1 or ?desktop=1); same-origin LAN server
npm.cmd run tv-server:companion   # the same with --allow-cross-site: what the TV Companion Proxy setting of the webOS/Android app needs
npm.cmd test                      # unit tests: node --test "tests/unit/**/*.test.js"  (seconds, no browser)
npm.cmd run test:e2e              # Playwright on system Chrome against the mock provider (mobile, tv, desktop)
npm.cmd run test:robust           # failure injection, low resources, monkey, leaks, credential-leak checks
npm.cmd run test:perf             # node tests/perf/run.js --label <name> [--images raster]  (writes tests\reports\<name>.json)
node tests\e2e\run.js --profile tv --grep "back" --file series   # flags: --profile --grep --file --root --size --headed --verbose --list
node tests\perf\forensics\series.js --roots base=DIR,head=. --prefix gate   # interleaved trace series (see docs/PERFORMANCE.md)
npm.cmd run build:lg              # dist\com.streamline.iptv_<version>_all.ipk
npm.cmd run android:sync          # stage www\ and cap sync (build-android.js; --no-sync stages only)
npm.cmd run dist                  # Electron installers into dist\ (or: node node_modules\electron-builder\cli.js --win)
node tests\android\run.js list    # on-device scenarios (emulator or phone over adb)
```

Full test guide: [docs/TESTING.md](docs/TESTING.md). Build, emulator and TV commands: [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md). Builds are heavy (Gradle about 5 min the first time, Electron builder 2 to 3 min) and the browser suites each drive one Chrome: run one heavy thing at a time. CI (`.github/workflows/ci.yml`) runs `npm test`, stages the Android and LG bundles, and runs the e2e suite (it has not run on GitHub yet: [docs/STATUS.md](docs/STATUS.md)). **What is open right now** (performance gates, the real TV, the prefilled provider defaults, Android items) is on [docs/STATUS.md](docs/STATUS.md): read it before starting a larger task.

## Golden rules

1. **Platform isolation.** Mobile code lives only in `js/mobile*.js` (the IIFE starts with `if(!Platform.isMobile)return;`) and `styles/mobile.css` (every selector under `body.mobile`, bar one default-hidden `.page-bar` rule; a unit test enforces it). TV rules live under `body.tv-mode`. **Shared code (`js/app.js`, `styles/app.css`, `index.html`, `js/platform.js`, `js/core/*`) must not regress any platform**: after touching it, check mobile, TV and desktop.
2. **Platform differences are data, not sniffing.** Add a flag to `Platform.profile` (`js/platform.js`) and read it. Do not test `navigator.userAgent` in feature code.
3. **Classic scripts only.** No `import`/`export`, no `type="module"`, no bundler. Modules shared with Node tests are UMD (global in the browser, `module.exports` in Node). A new script needs a `<script>` tag in `index.html` (staging copies the whole `js/` and `styles/` folders, but does not add tags); a new core module also goes into `ORDER` of `tests/unit/core-umd.test.js`.
4. **No secrets, ever.** Never commit or print a real password, a credentialed stream URL (`/movie/<user>/<pass>/...`, `password=`), or `localStorage.xtMeta`. The repo already pre-fills a provider URL (`DEFAULT_XT_SERVER`, also in `index.html`; the user name ships empty); add nothing like that, never copy those values anywhere, and never add a password. **Tests use the mock provider on loopback (`demo`/`demo`), never a real account.**
5. **Redact every log.** Anything that may contain a URL, a header, a session or a login goes through `logApp(...)` (which redacts) or `Core.Redact.text/url/object`. Never `console.log` a raw stream URL or `xtSession`. A new place that learns a password calls `Core.Redact.register(pw)` (and `api.registerSecret(pw)` in Electron).
6. **One stream at a time.** IPTV accounts usually allow a single simultaneous connection; parallel playback against a real account breaks every client. Never script playback against a real account while a human uses it.
7. **Use the patterns that are already here.** Observer (`Events`) for cross-module notifications; Adapter (`NativeBridge`, `window.streamline`) for anything native; Strategy (`Platform.profile`, dialog presenters) for per-platform behaviour; Chain of Responsibility (`BackNavigator`) for every closable layer. See the table below.
8. **Keep `js/app.js` regions cohesive.** Put code in the region it belongs to; do not add a second place that does the same job. Pure logic goes in `js/core/*` with a unit test.
9. **Typed storage.** Read persisted values with a guard (`store.get('fav', [], 'array')`); never `JSON.parse(localStorage...)` by hand. Every persisted key is registered in `Core.Storage.KEYS` with the `guard` its reads pass (the `core-keys` test fails otherwise); a preference also gets `setting: true` and an entry in `SETTING_KEYS` of `js/safety-net.js` (the boot-failure card's "Reset settings" removes exactly those); big or rebuildable data goes to `idbCache` (IndexedDB), not `store`; dead keys go to `RETIRED_KEYS`.
10. **Rebuildable caches obey memory pressure.** A cache that can be recomputed registers with `Core.Memory` (`memory:low` levels `moderate` < `low` < `critical`); never drop the visible catalog, favourites, history, progress or the playing item; do not warm caches while `memoryGovernor.underPressure()`.
11. **Native goes through `NativeBridge`.** Never call `Capacitor.Plugins.*` from feature code.
12. **TV focus is sacred.** Everything interactive must be reachable and visible with the D-pad (`setTvFocus` + `.tv-focus`); never clip a focus ring; no emoji icons (webOS fonts lack them: inline SVG, `UI.ico`). The ring is static (no `transform`, no `transition`: an animated ring costs a compositing pass per key press) and it is never lost: `settleTvFocus()` re-seats it after a key, a closed dialog or a redraw. A new dialog needs a `DialogManager` `order` entry, a `BackNavigator` handler and a `getDefaultFocusInDialog` case; while any dialog is open the remote's colour, transport and channel keys do nothing to the page behind it. Any change to the focus mover must keep `tests/e2e/player-tvnav.test.js` and `player-tvdialogs.test.js` green.
13. **Design tokens, not literals.** Raw colours, sizes, radii and timings live only in `styles/tokens.css`; markup helpers (`UI.state`, `UI.skeleton`, `UI.ico`, `UI.badgesHtml`, `UI.chip`, `UI.hint`...) come from `js/ui-kit.js`; titles use `unicode-bidi:plaintext` and `UI.dir(text)` for Arabic. Check a light and a dark theme. A `::backdrop` rule may only use custom properties that are declared on `::backdrop` too (webOS 25 is Chromium 120, which does not inherit `:root` variables there).
14. **Effects are budgeted (`fx-lite`).** No new `backdrop-filter`, big blur, animated shadow or looping animation without a flat `body.fx-lite` variant and a measurement ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)); JavaScript animation asks `Platform.fx.lite` / `motionOk()`. Keep lists capped (`Platform.profile.gridCap` / `searchCap`); no per-frame work; write list, chip and hero markup through `setHtml` / `paintList` (an identical write is skipped).
15. **Playback is generation-checked.** Async work in the play path (library loads, engine events, timers) compares against `playGen`; independent updates in `<video>` handlers go through `isolated(...)`; engine libraries load via `LibraryLoader`, never as render-blocking scripts. Do not add per-engine `onerror` handlers. A failure ends in `failPlayback`, which asks for the stream again (`RECONNECT`: 5 attempts, 3 s apart, resuming where it stopped) before it shows the error card; a new reconnect path must go through `scheduleReconnect` and be cancelled by `play()` and `closePlayer()`.
16. **Do not break the hidden player buttons.** `#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#nextEpBtn`, `#fs`, `#closePlayerBtn` are pressed by the mobile overlay even though CSS hides them.
17. **Movie files are never HLS.** `.mkv/.mp4/.avi` play natively (and via mpegts.js), never through hls.js. A device that cannot open the container fails fast with a clear message.
18. **No behaviour change without a test.** Data-layer and UI behaviour changes come with the smallest test that would have failed before (unit for `js/core`, e2e for UI flows, robust for failure paths). Keep the suites deterministic: the mock provider and the seeded `Math.random` exist for that.
19. **A saved catalog is refreshed, never swapped.** Background refreshes (start, stale cache, connection back) ask `Core.Refresh.plan` (`refreshIfDue` in `js/app.js`): never `/get.php` while something is saved, never another source or login, never a section that failed less than 10 minutes ago, and a saved M3U catalog is not refreshed in the background; only the viewer's **Load** overrides this. Change `js/core/refresh.js` and `tests/unit/core-refresh-plan.test.js` together with the glue.
20. **Validate settings where they are used.** A stored or typed value (the Companion proxy address, the subtitle look) is normalised at the point of use (`normalizeProxyAddress`, `normalizeSubLook`); a damaged value must never throw, reach a style sheet or stop start-up.

### Patterns in use

| Pattern | Where | Use it when |
|---|---|---|
| Observer | `Events.on/emit` (`js/events.js`) | a module needs to react to another without importing it (`player:*`, `catalog:change`, `catalog:refresh-failed`, `theme:change`, `fx:change`, `memory:low`, `net:*`, `dialog:*`) |
| Adapter | `NativeBridge` (web / Capacitor), `window.streamline` (Electron preload) | any call that leaves the web sandbox |
| Strategy | `Platform.profile`, `Platform.fx`, `DialogManager` presenters (`modal` / `page`) | behaviour differs per platform |
| Chain of Responsibility | `BackNavigator.register({id,priority,canHandle,handle})` | a new layer can be "backed out of" |
| Feature module | `const Feature={init(){...}}` in `mobile.js` / `mobile-player.js` | a new mobile-only feature |
| Registry | `Theme.list`, `Core.Storage.KEYS`, `Core.Memory` releases | a list the rest of the code and the tests read |

### Where new code goes

| Adding | Put it in |
|---|---|
| pure logic (parse, rank, format, cache policy) | `js/core/*.js` as UMD + `tests/unit/core-<name>.test.js` + script tag (recipe in VIBE-CODING) |
| shared UI / catalog / player behaviour | `js/app.js`, in its region (map in ARCHITECTURE) |
| markup helper used by several screens | `js/ui-kit.js` (pure string builder) + `tests/unit/design-system.test.js` |
| colour, size, radius, timing, theme | `styles/tokens.css` (+ `js/theme.js` for a theme) |
| mobile-only feature, gesture or style | `js/mobile.js` or `js/mobile-player.js` + `styles/mobile.css` under `body.mobile` |
| TV-only style | `styles/app.css` / `styles/player.css` under `body.tv-mode` |
| native capability | `NativeBridge` (both adapters) + Capacitor plugin/Java under `android/` |
| notification between modules | a new `Events` name (document it in ARCHITECTURE) |
| closable layer or dialog | `BackNavigator` handler + `DialogManager` `order` |
| Electron-only | `main.js` + `preload.js` (`window.streamline`) |
| a test | `tests/unit` (pure), `tests/e2e` (flows), `tests/robust` (faults), `tests/perf` (measurements); see TESTING |

## Verify with all three profiles

Serve with `npm.cmd run tv-server` and open (use real Google Chrome; the VS Code Simple Browser cannot play Matroska), or let the harness do it (`node tests\e2e\run.js`, [docs/TESTING.md](docs/TESTING.md)):

| Profile | URL | Viewport |
|---|---|---|
| mobile | `/?mobile=1` | 412x915 portrait, also 844x390 landscape |
| tv | `/?tv=1` | 1920x1080 |
| desktop | `/?desktop=1` and `localStorage.tvMode='false'` (the app starts in TV mode on every non-mobile profile) | 1366x768 |

Add `&lite=1` to see the flat rendering profile, `&theme=daylight` for a light theme, `&r=<timestamp>` to bust caches. Real-device checks (emulator, LG TV): the prompts in `.github/prompts/`.

## Sharp edges (full list: [docs/VIBE-CODING.md](docs/VIBE-CODING.md#pitfalls-that-burned-us))

- `store` (`js/app.js`) keeps JSON in localStorage: seed `tvMode` as `'false'` and a theme as `'"daylight"'`. Old theme keys (`yt-dark`, `netflix`...) migrate to the new names (`Theme.legacy`).
- Android: a fresh app rejected scripted `video.play()` until the first real touch; the WebView has no HTML5 Fullscreen API (fullscreen is CSS); it pauses a hidden `<video>` and pauses itself if you request audio focus natively; `StatusBar` and `SystemBars` must be set together.
- Tests: Playwright `page.mouse` moves take zero time and read as an infinite fling (add real delays; the harness helpers do); use real Chrome; the account usually allows one stream.
- The LAN proxy refuses loopback targets and cross-site callers by default: the "TV Companion Proxy" flow needs `npm.cmd run tv-server:companion` (`--allow-cross-site`), tests with a mock on loopback need `PROXY_ALLOW_LOOPBACK=1` (the harness sets it); every `PROXY_*` variable also has a flag.
- Perf numbers: the mock's default SVG posters distort main-thread timings; gate with `--images raster` and compare interleaved against a `6afc7bf` export ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
- The remote's Play/Pause does not reach a title playing under an open dialog (an open dialog owns the remote); a pending decision, [docs/STATUS.md](docs/STATUS.md).
- Builds: `ares-package` minifies by default; Java changes need a rebuilt APK, web changes need `node build-android.js` plus a rebuilt APK.

## Definition of done

- [ ] The change is the smallest that solves the problem; no unrelated edits; code style matches the file (terse, no needless comments).
- [ ] Rules 1 to 20 hold; `git diff --stat` shows mobile code only in the mobile files.
- [ ] `npm.cmd test` passes, and `test:e2e` (plus `test:robust` for failure-path changes). A bug fix has a test that failed before.
- [ ] Verified in the browser at all three profiles, no console errors, screenshots looked at (design changes: a light and a dark theme, and lite mode).
- [ ] If you touched `index.html`, `scripts/stage-web.js`, scripts or styles: `node build-android.js --no-sync` and `node build-lg-tv.js` still stage (they copy whole folders; CI runs both).
- [ ] TV: D-pad reaches every new control, Back peels the layers in order, focus ring visible and unclipped.
- [ ] Performance-sensitive change (render, search, boot, lists): measure before and after with `--images raster`, interleaved (`node tests\perf\run.js --label <name> --images raster` and `tests\perf\compare.js`, or `tests\perf\forensics\series.js`), and check the gates in [docs/PERFORMANCE.md](docs/PERFORMANCE.md#gates).
- [ ] Android-affecting change: ran the android-device-check prompt on the emulator.
- [ ] No secrets, no real playlist data, no screenshots of a real account committed.
- [ ] Docs updated when you add or change an event, a back handler, a script, a command, a persisted key, a theme or a platform flag (ARCHITECTURE tables; README only for user-visible features).
- [ ] Commit message `area: summary` in lower case (`git log`: `mobile:`, `player:`, `core:`, `design:`, `tests:`, `android:`, `docs:`, `build:`, `ci:`), bullet body, and the trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. Never push and never move tags unless the maintainer asked (tags: [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md)).

## Documentation map

| Need | Read |
|---|---|
| runtime model, platform profiles, event catalogue, Back chain, data flow, playback pipeline, native layer, build pipeline | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| tokens, themes (and adding one), `UI.*` helpers, fx-lite, TV focus, RTL, motion, screenshot review | [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md) |
| running and writing unit / e2e / robust / perf tests, the harness API, the mock provider and fault injection, CI | [docs/TESTING.md](docs/TESTING.md) |
| native layer map, Android build and run, device tooling, crash and low-memory handling, emulator pitfalls | [docs/ANDROID.md](docs/ANDROID.md) |
| budgets, how to measure, what was optimised, results, gates and roadmap | [docs/PERFORMANCE.md](docs/PERFORMANCE.md) |
| what is done, what is open (priority order), branches, resume commands | [docs/STATUS.md](docs/STATUS.md) |
| how to build features with an AI agent, recipes, debugging per platform, pitfalls | [docs/VIBE-CODING.md](docs/VIBE-CODING.md) |
| prerequisites, build and run each target, TV deployment, versioning and tags, troubleshooting | [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md) |
| always-on Copilot rules | [.github/copilot-instructions.md](.github/copilot-instructions.md) |
| per-path rules | `.github/instructions/` (mobile, styles, app-core, android, tests) |
| reusable prompts | `.github/prompts/` (add-feature, fix-bug, add-core-module, add-theme, design-review, perf-audit, android-device-check, tv-remote-check, release-build) |
| user-facing features, TV remote table, mobile testing | [README.md](README.md) |
