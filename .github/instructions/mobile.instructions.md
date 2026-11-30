---
applyTo: "styles/mobile.css,js/mobile*.js"
---
# Mobile isolation rules (Android / touch)

The mobile UI must never change what the TV or desktop builds do. Full background: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) (platform profiles, events, mini player).

## Hard rules

- **JS gate.** `js/mobile.js` and `js/mobile-player.js` open their IIFE with `if(!Platform.isMobile)return;`. Keep that line first. New mobile modules go into one of these two files, as a small object with `init()` added to the list at the bottom (`[SettingsEntry,HidingTopBar,...].forEach(feature=>feature.init())`).
- **CSS gate.** Every selector in `styles/mobile.css` starts with `body.mobile` (the single exception is `.page-bar{display:none}`, the default-hidden state for desktop/TV). `body.mobile` is set once at boot by `js/app.js` from `Platform.isMobile`. Player states add `.mini`, `.mini-drag`, `.mini-anim`, `.pip`, `.stage-fs`, `.no-media`, `.m-bar-hidden`; scope watch-page rules with `:not(.no-media):not(.mini)` and mini rules with `:not(.pip)`.
- **No `navigator.userAgent` sniffing.** Ask `Platform.isMobile` / `Platform.isNativeApp` / `Platform.profile.*`. A new platform difference becomes a `Platform.profile` flag in `js/platform.js`.
- **Talk to the player through its public surface only**: the app's own buttons (`#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#fs`, `#closePlayerBtn`, mapped in `AppButtons.ids`) and the `player:*` events. Those buttons stay in the DOM (hidden by CSS) because the overlay presses them: never delete or rename them. Do not reach into `js/app.js` globals (`cur`, `catalog`, ...).
- **Native calls go through `NativeBridge`** (see `js/native-bridge.js`), never `window.Capacitor.Plugins` directly.
- **Back handling** is a `BackNavigator.register({id,priority,canHandle,handle})` entry (the mini player uses priority 95, between the series view 90 and the player 100). Update the handler table in `docs/ARCHITECTURE.md` when you add one.

## Touch and gesture rules

- Use Pointer Events (`pointerdown/move/up/cancel`) plus CSS `touch-action` (`.mp` and `.mini-bar` use `none`). A drag starts only after `DRAG_SLOP` px; the click that ends a drag is swallowed with `holdClick()` (a time-bounded flag, never a sticky one).
- Velocity is measured with `performance.now()` samples. Scripted drags must therefore have real delays between moves (Playwright `page.mouse` moves take zero time and read as an infinite fling). Prefer `adb shell input swipe` on the emulator.
- Tap targets: at least 44 CSS px. Respect `env(safe-area-inset-*)`. Use `100dvh`, not `100vh`.
- Dialogs on mobile are full-screen pages (`dialog.page`). Desktop sizes of `#settingsDlg`, `#subDlg`, `#logDlg` use id selectors that beat `dialog.page`, so a new dialog needs an equally specific reset such as `body.mobile #myDlg.page{width:100%;max-height:none}`.
- Fullscreen on Android is CSS-only (`body.stage-fs`): Capacitor's WebView rejects the HTML5 Fullscreen API (`Platform.profile.fullscreenApi` is false there).
- A freshly started Android app rejects a scripted `video.play()` until the first real touch (autoplay policy). Tests on a device must start playback with a real tap.

## Verify before you finish

1. `?mobile=1` at 412x915 and 844x390 (landscape): no console errors, screenshots saved.
2. **Regression**: `?tv=1` at 1920x1080 and `?desktop=1` (with `localStorage.tvMode='false'`) look and behave exactly as before.
3. If you touched the player overlay, mini player, status bar or background playback: run the [android-device-check](../prompts/android-device-check.prompt.md) prompt on the emulator.
4. `npm.cmd test` (and `npm.cmd run test:e2e` when it exists in your checkout).

> **Planned / in-flight:** the design-token work (`styles/tokens.css`, renamed themes) will change which variables `styles/mobile.css` reads; check `docs/ARCHITECTURE.md` after merging.
