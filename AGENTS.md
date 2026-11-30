# AGENTS.md: Streamline

The entry point for any AI coding agent (and any human). Read this first, then the doc that matches your task (table at the end). Facts below were checked against the code at commit `3f05445` (version 1.2.0); the deep dive is [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## What this is

Streamline is an IPTV player (Xtream Codes API and M3U) with **one shared vanilla web codebase**: no bundler, no framework, no ES modules, classic `<script>` tags. It ships four ways:

| Target | Shell | How the web app loads | Test device |
|---|---|---|---|
| LG webOS TV | packaged web app (`.ipk`) | `file://` from the staged bundle | LG 43UA84006LB, webOS 25 (Chromium 120), ares device `tv` |
| Windows | Electron (`main.js`, `preload.js`) | `loadFile(index.html)` | desktop |
| Android | Capacitor 8 WebView + hand-written Java | `http://localhost` (scheme `http`) from `www/` | emulator `Medium_Phone_API_37.0` |
| LAN browser | `server.js` (static files + `/proxy`) | `http://<pc>:8787` | any browser |

Current version **1.2.0** (`package.json`, `appinfo.json`, `android/app/build.gradle`).

## Repo map

```text
index.html               markup only; loads styles + scripts in a fixed order
styles/app.css           shared + desktop + TV styles (themes, tokens, hero, cards, dialogs, body.tv-mode)
styles/mobile.css        everything mobile, every selector under body.mobile
js/platform.js           Platform.profile: desktop / tv / mobile capability flags (Strategy)
js/events.js             Events: publish/subscribe bus (Observer)
js/native-bridge.js      NativeBridge: web fallback or Capacitor adapter (Adapter)
js/dialogs.js            DialogManager: modal vs full-screen-page presentation (Facade + Strategy)
js/navigation.js         BackNavigator: prioritised back handlers (Chain of Responsibility)
js/app.js                catalog, search, player, history, subtitles, on-screen keyboard, TV navigation, boot
js/mobile.js             mobile-only features (top bar, settings page, status-bar tone, background playback + PiP)
js/mobile-player.js      mobile-only player overlay, gestures, in-app mini player
main.js, preload.js      Electron main process (HTTP, logs, catalog cache) and the window.streamline bridge
server.js                LAN static server + IPTV proxy (npm run tv-server, port 8787)
build-lg-tv.js           stage bundle -> dist/lg-webos -> .ipk
build-android.js         stage bundle -> www/ -> cap sync android
scripts/stage-web.js     shared bundle staging (copies js/, styles/, vendor libs, rewrites script paths)
scripts/build-brand.js   renders assets/brand/*.svg into every icon (needs playwright-core + Chrome)
android/                 Capacitor project; hand-written Java in app/src/main/java/com/streamline/iptv/
appinfo.json             webOS manifest;  capacitor.config.json  Capacitor config
docs/                    ARCHITECTURE.md, VIBE-CODING.md, BUILD-RELEASE.md
.github/                 copilot-instructions.md, instructions/*.instructions.md, prompts/*.prompt.md
tests/                   test harness (being added; see "In flight")
dist/, www/              build output, git-ignored
```

## Commands (Windows PowerShell)

Use the `.cmd` shims: `npm.ps1` is blocked by the execution policy, so call `npm.cmd` / `npx.cmd` (and `ares-*.cmd`). Windows PowerShell 5.1 has no `&&`: chain with `;` and `if ($?) { ... }`. Node 22+ is required (Capacitor CLI); this machine has 26.

```powershell
npm.cmd install                   # once
npm.cmd start                     # Electron desktop app
npm.cmd run tv-server             # http://localhost:8787  (add ?mobile=1, ?tv=1 or ?desktop=1)
npm.cmd test                      # node --test tests/unit/
npm.cmd run test:e2e              # node tests/e2e/run.js      (Playwright, mock provider)
npm.cmd run test:robust           # node tests/robust/run.js   (faults, low resources)
npm.cmd run test:perf             # node tests/perf/run.js     (budgets)
npm.cmd run build:lg              # dist\com.streamline.iptv_<version>_all.ipk
npm.cmd run android:sync          # stage www\ and cap sync (build-android.js; --no-sync stages only)
npm.cmd run dist                  # Electron installers into dist\ (or: node node_modules\electron-builder\cli.js --win)
```

The four test scripts exist in `package.json`; the `tests/` folder behind them is being filled in (see "In flight"). Full build, emulator and TV commands: [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md). Builds are heavy (Gradle about 5 min the first time, Electron builder 2 to 3 min): run one at a time.

## Golden rules

1. **Platform isolation.** Mobile code lives only in `js/mobile*.js` (the IIFE starts with `if(!Platform.isMobile)return;`) and `styles/mobile.css` (every selector under `body.mobile`, bar one default-hidden `.page-bar` rule). TV rules live under `body.tv-mode`. **Shared code (`js/app.js`, `styles/app.css`, `index.html`, `js/platform.js`) must not regress any platform**: after touching it, check mobile, TV and desktop.
2. **Platform differences are data, not sniffing.** Add a flag to `Platform.profile` (`js/platform.js`) and read it. Do not test `navigator.userAgent` in feature code.
3. **Classic scripts only.** No `import`/`export`, no `type="module"`, no bundler. Modules shared with Node tests are UMD (global in the browser, `module.exports` in Node). A new script needs a `<script>` tag in `index.html` (staging copies the whole `js/` and `styles/` folders, but does not add tags).
4. **No secrets, ever.** Never commit or print a real password, a credentialed stream URL (`/movie/<user>/<pass>/...`, `password=`), or `localStorage.xtMeta`. The repo already pre-fills a provider URL and user name (`DEFAULT_XT_SERVER`, `DEFAULT_XT_USER`, also in `index.html`); add nothing like that, and never a password. **Tests use the mock provider on loopback, never a real account.**
5. **One stream at a time.** IPTV accounts usually allow a single simultaneous connection; parallel playback against a real account breaks every client. Never script playback against a real account while a human uses it.
6. **Use the patterns that are already here.** Observer (`Events`) for cross-module notifications; Adapter (`NativeBridge`, `window.streamline`) for anything native; Strategy (`Platform.profile`, dialog presenters) for per-platform behaviour; Chain of Responsibility (`BackNavigator`) for every closable layer. See the table below.
7. **Keep `js/app.js` regions cohesive.** Put code in the region it belongs to; do not add a second place that does the same job. Pure logic goes in `js/core/*` (in flight) so it can be unit-tested.
8. **Native goes through `NativeBridge`.** Never call `Capacitor.Plugins.*` from feature code.
9. **TV focus is sacred.** Everything interactive must be reachable and visible with the D-pad (`setTvFocus` + `.tv-focus`); never clip a focus ring; no emoji icons (webOS fonts lack them: inline SVG).
10. **Do not break the hidden player buttons.** `#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#fs`, `#closePlayerBtn` are pressed by the mobile overlay even though CSS hides them.
11. **Movie files are never HLS.** `.mkv/.mp4/.avi` play natively (and via mpegts.js), never through hls.js. A device that cannot open the container fails fast with a clear message.
12. **Performance budget is the TV's.** No new `backdrop-filter`, heavy `blur()` or animated shadows without measuring; keep lists capped; do not add per-frame work.

### Patterns in use

| Pattern | Where | Use it when |
|---|---|---|
| Observer | `Events.on/emit` (`js/events.js`) | a module needs to react to another without importing it (`player:*`, `catalog:change`, `theme:change`, `dialog:*`) |
| Adapter | `NativeBridge` (web / Capacitor), `window.streamline` (Electron preload) | any call that leaves the web sandbox |
| Strategy | `Platform.profile`, `DialogManager` presenters (`modal` / `page`) | behaviour differs per platform |
| Chain of Responsibility | `BackNavigator.register({id,priority,canHandle,handle})` | a new layer can be "backed out of" |
| Feature module | `const Feature={init(){...}}` in `mobile.js` / `mobile-player.js` | a new mobile-only feature |

### Where new code goes

| Adding | Put it in |
|---|---|
| pure logic (parse, rank, format, cache) | `js/core/*` as UMD with a unit test (in flight); until then the matching region of `js/app.js` |
| shared UI / catalog / player behaviour | `js/app.js`, in its region (map in ARCHITECTURE) |
| mobile-only feature, gesture or style | `js/mobile.js` or `js/mobile-player.js` + `styles/mobile.css` under `body.mobile` |
| TV-only style | `styles/app.css` under `body.tv-mode` |
| native capability | `NativeBridge` (both adapters) + Capacitor plugin/Java under `android/` |
| notification between modules | a new `Events` name (document it in ARCHITECTURE) |
| closable layer or dialog | `BackNavigator` handler + `DialogManager` `order` |
| Electron-only | `main.js` + `preload.js` (`window.streamline`) |

## Verify with all three profiles

Serve with `npm.cmd run tv-server` and open (use real Google Chrome; the VS Code Simple Browser cannot play Matroska):

| Profile | URL | Viewport |
|---|---|---|
| mobile | `/?mobile=1` | 412x915 portrait, also 844x390 landscape |
| tv | `/?tv=1` | 1920x1080 |
| desktop | `/?desktop=1` and `localStorage.tvMode='false'` (the app starts in TV mode on every non-mobile profile) | 1366x768 |

Add `&r=<timestamp>` to bust caches. Real-device checks (emulator, LG TV): the prompts in `.github/prompts/`.

## Sharp edges (full list: [docs/VIBE-CODING.md](docs/VIBE-CODING.md#pitfalls-that-burned-us))

- `store` (`js/app.js`) keeps JSON in localStorage: seed `tvMode` as `'false'` and a theme as `'"yt-light"'`. Big data belongs in `idbCache` (IndexedDB), not `store`.
- Android: a fresh app rejected scripted `video.play()` until the first real touch; the WebView has no HTML5 Fullscreen API (fullscreen is CSS); it pauses a hidden `<video>` and pauses itself if you request audio focus natively; `StatusBar` and `SystemBars` must be set together.
- Tests: Playwright `page.mouse` moves take zero time and read as an infinite fling (add real delays); use real Chrome; the account usually allows one stream.
- Builds: `build-lg-tv.js` rewrites `icon.png` / `largeIcon.png` and `ares-package` minifies by default; Java changes need a rebuilt APK, web changes need `node build-android.js` plus a rebuilt APK.

## Definition of done

- [ ] The change is the smallest that solves the problem; no unrelated edits; code style matches the file (terse, no needless comments).
- [ ] Rules 1 to 12 hold; `git diff --stat` shows mobile code only in the mobile files.
- [ ] `npm.cmd test` passes (plus `test:e2e` / `test:robust` when present). A bug fix has a test that failed before.
- [ ] Verified in the browser at all three profiles, no console errors, screenshots looked at (design changes: both a light and a dark theme).
- [ ] If you touched `index.html`, `scripts/stage-web.js`, scripts or styles: `node build-android.js --no-sync` and `node build-lg-tv.js` still stage (they copy whole folders).
- [ ] TV: D-pad reaches every new control, Back peels the layers in order, focus ring visible and unclipped.
- [ ] Android-affecting change: ran the android-device-check prompt on the emulator.
- [ ] No secrets, no real playlist data, no screenshots of a real account committed.
- [ ] Docs updated when you add or change an event, a back handler, a script, a command, a persisted key or a platform flag (ARCHITECTURE tables; README only for user-visible features).
- [ ] Commit message `Area: summary` (see `git log`: `Mobile:`, `Player:`, `docs:`, `chore:`), bullet body, and the trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. Never push and never move tags unless the maintainer asked (tags: [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md)).

## Documentation map

| Need | Read |
|---|---|
| runtime model, platform profiles, event catalogue, Back chain, data flow, playback pipeline, native layer, build pipeline | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| how to build features with an AI agent, recipes, debugging per platform, pitfalls | [docs/VIBE-CODING.md](docs/VIBE-CODING.md) |
| prerequisites, build and run each target, TV deployment, versioning and tags, troubleshooting | [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md) |
| always-on Copilot rules | [.github/copilot-instructions.md](.github/copilot-instructions.md) |
| per-path rules | `.github/instructions/` (mobile, styles, app-core, android, tests) |
| reusable prompts | `.github/prompts/` (add-feature, fix-bug, design-review, perf-audit, android-device-check, tv-remote-check, release-build) |
| user-facing features, TV remote table, mobile testing | [README.md](README.md) |

## In flight (the coordinator refreshes this after merging)

Several branches are changing the code this file describes: a data-layer extraction into `js/core/*`, a design-token system (`styles/tokens.css`, renamed themes), the test harness in `tests/` (mock provider, Playwright e2e / robustness / perf), player and network hardening, and Android native hardening. Everything above describes the code at commit `3f05445`.
