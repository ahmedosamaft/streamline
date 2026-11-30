# Streamline: Copilot instructions

Streamline is an IPTV player (Xtream Codes API and M3U). One vanilla web codebase (no bundler, no framework, no ES modules, classic `<script>` tags) ships as:

- an LG webOS TV app (LG 43UA84006LB, webOS 25 = Chromium 120),
- a Windows Electron app,
- an Android app (Capacitor WebView + hand-written Java),
- a LAN-browser build served by `server.js`.

Version 1.2.0. Read [AGENTS.md](../AGENTS.md) first. Deep dive: [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md). Recipes and pitfalls: [docs/VIBE-CODING.md](../docs/VIBE-CODING.md). Builds, TV deployment, tags: [docs/BUILD-RELEASE.md](../docs/BUILD-RELEASE.md). Path rules: `.github/instructions/`. Reusable prompts: `.github/prompts/`.

## Map

- `js/platform.js` profiles (Strategy), `js/events.js` bus (Observer), `js/native-bridge.js` (Adapter), `js/dialogs.js`, `js/navigation.js` (Chain of Responsibility).
- `js/app.js` catalog, player, search, history, subtitles, keyboard, TV navigation. `js/mobile.js` and `js/mobile-player.js` are mobile-only.
- `styles/app.css` shared + desktop + TV (`body.tv-mode`); `styles/mobile.css` mobile only (`body.mobile`).
- `main.js` + `preload.js` Electron; `android/` Capacitor + Java; `build-*.js` and `scripts/` packaging.

## Rules that always apply

- **Platform isolation.** Mobile code only in `js/mobile*.js` (first line `if(!Platform.isMobile)return;`) and `styles/mobile.css` (every selector under `body.mobile`). TV styles under `body.tv-mode`.
- **Shared code must not regress any platform.** `js/app.js`, `styles/app.css`, `index.html` changes are checked on mobile, TV and desktop.
- **Platform differences are `Platform.profile` flags**, never `navigator.userAgent` checks in feature code. Overrides: `?mobile=1`, `?tv=1`, `?desktop=1`.
- **The app starts in TV mode on every non-mobile profile** unless `localStorage.tvMode` is `false`.
- **Classic scripts only.** No `import`/`export`, no `type="module"` (unsafe over `file://` in the LG and Android bundles). Modules shared with Node are UMD. A new script needs a `<script>` tag in `index.html`.
- **Use the existing patterns.** New cross-module signal: a new `Events` name. New closable layer: a `BackNavigator` handler. New native call: `NativeBridge`.
- **Keep `js/app.js` regions cohesive**; put code in the region it belongs to. Pure logic goes in `js/core/*` with a unit test.
- **Native only via `NativeBridge`** (web fallback and Capacitor adapter) plus the plugin and Java. A Java change needs a rebuilt APK, not only `cap sync`.
- **Player.** Every failure ends in `failStep` or `failPlayback` (`SUPERVISOR` timeouts). Movie files (`.mkv`, `.mp4`, `.avi`) never go through hls.js.
- **Hidden player buttons are an API**: `#playPauseBtn #seekBackBtn #seekFwdBtn #subBtn #favCur #restartBtn #openSeriesCurBtn #fs #closePlayerBtn`. The mobile overlay presses them; never delete or rename them.
- **TV.** Everything reachable by D-pad with a visible `.tv-focus` ring that is never clipped; Back peels layers through `BackNavigator`; inline SVG icons, no emoji; nothing newer than Chromium 120.
- **Performance.** The TV is the slowest target. No new `backdrop-filter`, big `blur()` or animated shadows without measuring; animate `transform` and `opacity` only; keep lists capped; no per-frame work.

## Never

- Never commit or print a password, a credentialed stream URL (`/movie/<user>/<pass>/...`, `password=`) or `localStorage.xtMeta`. Never add real hosts, users or passwords to code, fixtures, tests or docs. Tests use the mock provider on loopback.
- Never run parallel playback against a real IPTV account: one simultaneous stream is the norm and a second client breaks the first.
- Never push or move git tags unless the maintainer asks. Never write outside the repo or your worktree.

## Commands (Windows PowerShell: use the `.cmd` shims, `npm.ps1` is blocked)

```powershell
npm.cmd install
npm.cmd start                 # Electron
npm.cmd run tv-server         # http://localhost:8787/?mobile=1 | ?tv=1 | ?desktop=1
npm.cmd test                  # unit tests: node --test tests/unit/
npm.cmd run test:e2e          # Playwright, mock provider
npm.cmd run test:robust       # faults and low resources
npm.cmd run test:perf         # budgets
npm.cmd run build:lg          # dist\com.streamline.iptv_<version>_all.ipk
npm.cmd run android:sync      # stage www\ and cap sync
```

## Verify before you say "done"

1. `npm.cmd test` (and the other suites when present). Bug fix: write the failing test first.
2. Real Chrome, all three profiles: mobile 412x915 (and 844x390), TV 1920x1080 (`?tv=1`), desktop 1366x768 (`?desktop=1` plus `localStorage.tvMode='false'`). No console errors; look at the screenshots.
3. TV change: D-pad, Back chain, colour keys. Android change: emulator `Medium_Phone_API_37.0` (device px = CSS px x 2.625; read rects through CDP; real taps via `adb shell input`).
4. Update docs when you change an event, back handler, script, command, persisted key or platform flag.
5. Commit as `Area: summary` with the trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.

## Known sharp edges

- A fresh Android app rejects a scripted `video.play()` until the first real touch.
- Capacitor's WebView rejects the HTML5 Fullscreen API: fullscreen is CSS (`body.stage-fs`).
- The Android WebView pauses a hidden `<video>`, and pauses itself if you request audio focus natively.
- The status-bar icon tone follows the colour behind it; `StatusBar` and `SystemBars` must be set together.
- Playwright `page.mouse` moves take zero time and read as an infinite fling: add real delays.
- Embedded browsers (VS Code Simple Browser, Firefox, Safari) cannot play Matroska; use real Chrome.

More: [docs/VIBE-CODING.md](../docs/VIBE-CODING.md#pitfalls-that-burned-us).
