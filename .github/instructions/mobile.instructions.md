---
applyTo: "styles/mobile.css,js/mobile*.js"
---
# Mobile isolation rules (Android / touch)

The mobile UI must never change what the TV or desktop builds do. Background: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) (platform profiles, events, Back chain, mini player) and [docs/DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md).

## Hard rules

- **JS gate.** `js/mobile.js` and `js/mobile-player.js` open their IIFE with `if(!Platform.isMobile)return;`. Keep that line first. New mobile modules go into one of these two files, as a small object with `init()` added to the list at the bottom (`[SettingsEntry,SearchHint,HidingTopBar,...].forEach(feature=>feature.init())`).
- **CSS gate.** Every selector in `styles/mobile.css` starts with `body.mobile` (the single exception is `.page-bar{display:none}`, the default-hidden state for desktop/TV). A unit test (`tests/unit/design-system.test.js`) fails on any other selector. `body.mobile` is set by `js/platform.js` (the first script in `<body>`, before the first layout) and again by `js/app.js` from `Platform.isMobile`. Player states add `.mini`, `.mini-drag`, `.mini-anim`, `.pip`, `.stage-fs`, `.no-media`, `.m-bar-hidden`; scope watch-page rules with `:not(.no-media):not(.mini)` and mini rules with `:not(.pip)`. Phone poster rows below the fold use `content-visibility:auto` with a real `contain-intrinsic-size` (`body.mobile #list .row-sec:nth-of-type(n+3)`); landscape padding uses `env(safe-area-inset-left/right)` on `body.mobile` and `dialog.page`.
- **Tokens, not literals.** Sizes and colours come from `styles/tokens.css` (`--m-pad`, `--mini-h`, `--sp-*`, `--r-*`, `--t-*`, theme colours); `body.mobile` re-declares the scale there. Check a light and a dark theme.
- **No `navigator.userAgent` sniffing.** Ask `Platform.isMobile` / `Platform.isNativeApp` / `Platform.profile.*`. A new platform difference becomes a `Platform.profile` flag in `js/platform.js`.
- **Talk to the player through its public surface only**: the app's own buttons (`#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#nextEpBtn`, `#fs`, `#closePlayerBtn`, mapped in `AppButtons`) and the `player:*` events. Those buttons stay in the DOM (hidden by CSS) because the overlay presses them: never delete or rename them. Do not reach into `js/app.js` globals (`cur`, `catalog`, ...).
- **Native calls go through `NativeBridge`** (see `js/native-bridge.js`), never `window.Capacitor.Plugins` directly. The status-bar colour is reported by `StatusBarTone` (`setStatusBarBackdrop` and `setWindowBackdrop`).
- **Back handling** is a `BackNavigator.register({id,priority,canHandle,handle})` entry. The mini player registers `miniplayer` at priority **85** (`canHandle: covering()`: the expanded player is on screen, not docked, not fullscreen, not PiP; it minimizes, or closes a failed player), between `fullscreen` 80 and `series` 90; the app's `player` handler (100) also closes a docked bar. Resulting mobile order: dialogs, fullscreen, minimize the expanded player (even over a series page), series page, close the docked bar. Update the handler table in `docs/ARCHITECTURE.md` and the Back tests when you add or reorder one.
- **Memory.** Mobile modules do not hold big structures; caches that can be rebuilt belong to `Core.Memory` (`memory:low`).

## Touch and gesture rules

- Use Pointer Events (`pointerdown/move/up/cancel`) plus CSS `touch-action` (`.mp` and `.mini-bar` use `none`). A drag starts only after `DRAG_SLOP` px; the click that ends a drag is swallowed (a time-bounded flag, never a sticky one).
- Velocity is measured with `performance.now()` samples. Scripted drags must therefore have real delays between moves (Playwright `page.mouse` moves take zero time and read as an infinite fling): use the harness `app.swipe(...)` / `hold(...)`, or `adb shell input swipe` on the emulator.
- Tap targets: at least 40 CSS px (`--ctl-h`). Respect `env(safe-area-inset-*)`. Use `100dvh`, not `100vh`.
- Dialogs on mobile are full-screen pages (`dialog.page`). Desktop sizes of `#settingsDlg`, `#subDlg`, `#logDlg` use id selectors that beat `dialog.page`, so a new dialog needs an equally specific reset such as `body.mobile #myDlg.page{width:100%;max-height:none}`.
- Fullscreen on Android is CSS-only (`body.stage-fs`): Capacitor's WebView rejects the HTML5 Fullscreen API (`Platform.profile.fullscreenApi` is false there).
- A freshly started Android app rejects a scripted `video.play()` until the first real touch (autoplay policy). Tests on a device must start playback with a real tap.
- The mini player stays docked when the phone rotates (expanding while sideways goes straight to fullscreen).

## Verify before you finish

1. `npm.cmd test` (includes the mobile.css scoping test) and `node tests\e2e\run.js --profile mobile` (`tests/e2e/mobile.test.js` covers bottom navigation, hero swipe, hiding bar, watch page, mini player, the Back chain, landscape).
2. Screenshots with the harness (`app.screenshot(name)` on the `mobile` profile: 412x915 and, after `app.rotate('landscape')`, 844x390): no console errors.
3. **Regression**: `?tv=1` at 1920x1080 and `?desktop=1` (with `localStorage.tvMode='false'`) look and behave exactly as before: `node tests\e2e\run.js --profile tv,desktop`.
4. If you touched the player overlay, mini player, status bar or background playback: run the [android-device-check](../prompts/android-device-check.prompt.md) prompt on the emulator.
