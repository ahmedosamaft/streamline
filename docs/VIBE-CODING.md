# Vibe coding Streamline

How to build features in this repo together with an AI agent (Copilot CLI, Copilot Chat, Claude, anything that reads `AGENTS.md`): set up, the loop, prompts that work, step-by-step recipes with the exact files to touch, debugging on every platform, screenshots and the test harness, a review checklist, and the traps that already cost us time.

Read [AGENTS.md](../AGENTS.md) first (rules, commands, definition of done). Reference for how things work: [ARCHITECTURE.md](ARCHITECTURE.md). Shipping: [BUILD-RELEASE.md](BUILD-RELEASE.md). Ready-made prompts: `.github/prompts/`.

**Contents:** [Setup](#setup-in-5-minutes) · [The loop](#the-loop) · [Prompts](#prompt-templates-that-work-here) · [Recipes](#recipes) · [Debugging](#debugging-on-each-platform) · [Screenshots and harness](#screenshots-and-the-test-harness) · [Review checklist](#review-checklist) · [Pitfalls](#pitfalls-that-burned-us)

## Setup in 5 minutes

Windows PowerShell. Use the `.cmd` shims: `npm.ps1` is blocked by the execution policy.

```powershell
node --version                 # 22 or newer (Capacitor CLI needs it)
npm.cmd install                # one time: Electron, Capacitor, hls.js, mpegts.js, playwright-core
npm.cmd run tv-server          # leave running: http://localhost:8787  (also on your LAN)
```

Open real **Google Chrome** (not the VS Code Simple Browser: it cannot play Matroska or MSE) on:

| What | URL | Window |
|---|---|---|
| phone UI | `http://localhost:8787/?mobile=1` | DevTools device toolbar (`Ctrl+Shift+M`), a Pixel 7 preset (412x915) |
| TV UI | `http://localhost:8787/?tv=1` | 1920x1080 |
| desktop UI | `http://localhost:8787/?desktop=1` after `localStorage.setItem('tvMode','false')` and a reload | about 1366x768 |

Add `&r=<number>` to defeat caches. The app starts empty: **never log in with a real account while an agent drives the browser.** Use the mock provider (when the harness is merged, see below) or seed a synthetic catalog; the design-review prompt contains a script that boots from a fake `fastBootV1` snapshot with no network at all.

Other entry points: `npm.cmd start` (Electron), the Android emulator and the LG TV (BUILD-RELEASE).

## The loop

1. **Describe** the outcome in one sentence and name the profiles (mobile, TV, desktop) it touches. Anything not touched is "unchanged".
2. **Small step.** Ask for one step that can be looked at (a function with a unit test, one screen, one handler). Never "build the whole feature".
3. **Verify in a browser profile.** Run it at the profiles you named; run `npm.cmd test`. Fix before moving on.
4. **Screenshot.** For anything visual save a PNG per profile and look at it (agents can open images). Compare with "before".
5. **Commit.** One logical step per commit: `Area: summary`, bullet body, trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. Do not push or tag unless you mean to.

Repeat. If a step needs more than about 100 changed lines or touches more than three files outside one feature, split it.

## Prompt templates that work here

What makes a prompt work in this repo: name the **files and the nearest example**, state the **platform constraints**, ask for **small steps with verification**, demand **screenshots and tests**, say what **not to touch**, and say "mock provider only, no credentials".

**New feature**

```text
Read AGENTS.md and docs/ARCHITECTURE.md (platform profiles, event catalogue).
Goal: <one sentence, user-visible>.
Profiles: mobile = <behaviour | unchanged>; tv = <...>; desktop = <...>.
Follow the recipe "<name>" in docs/VIBE-CODING.md. Nearest existing example: <file / function>.
Constraints: mobile code only in js/mobile*.js + styles/mobile.css; classic scripts; no new dependencies;
no secrets; mock provider only; do not touch <files>.
Plan at most 5 small steps. After each: open ?mobile=1, ?tv=1, ?desktop=1 (+tvMode=false), save screenshots to
tests/reports/, run npm.cmd test, and show me the result before continuing.
Finish with the AGENTS.md definition of done.
```

**Bug (reproduce first)**

```text
Bug: <symptom> on <platform/profile>, steps: <1..n>, expected <x>, actual <y>.
Do NOT change code yet. 1) Reproduce with the cheapest check (unit test, or browser + mock provider fault) and show it failing.
2) Explain the root cause in one sentence with file and function. 3) Minimal fix in the right layer. 4) The failing check passes;
run the other profiles. 5) Leave the regression test. Check docs/VIBE-CODING.md "Pitfalls" first: it may be a known trap.
```

**Refactor with a safety net**

```text
Extract <functions> from js/app.js into js/core/<name>.js (UMD: window global in the browser, module.exports in Node, no DOM at load).
First write tests/unit/<name>.test.js that pins today's behaviour (include Arabic, empty and huge inputs). Then move the code,
add the <script> tag before app.js in index.html, keep every call site working, run npm.cmd test and the three-profile check.
No behaviour change. Update docs/ARCHITECTURE.md (module map, script order).
```

**Design polish**

```text
Here is a screenshot of <screen> on <profile>: <path>. Problems I see: <list>.
Fix them with tokens or scoped CSS only (body.mobile in styles/mobile.css, body.tv-mode in styles/app.css). Re-shoot ALL profiles
(mobile 412x915 + 844x390, tv 1920x1080, desktop 1366x768) in a light and a dark theme and show before/after.
TV: focus ring visible and unclipped. No new backdrop-filter or blur.
```

**Investigate (read only)**

```text
Explain how <behaviour> works end to end: files, functions, events, persisted keys. Do not edit anything.
Finish with the 3 riskiest places to change and the tests I would need.
```

**Review my diff**

```text
Review `git diff master...HEAD` against AGENTS.md rules 1 to 12 and the review checklist in docs/VIBE-CODING.md.
List only real problems (bugs, platform regressions, secrets, missing tests), each with file, line and a fix.
```

## Recipes

Each recipe lists the exact places to touch. `grep` for the named anchor to find the line. Verify every recipe on all profiles it can affect.

### Add a rail section (a new catalog tab)

Sections are `history`, `vod`, `series`, `live`; the code is hard-wired to them, so this touches many places. Do it as its own commit.

1. `index.html`, `#sections`: add `<button class="sec" data-sec="radio" role="tab"><svg ...></svg><b class="rl">Radio</b><span id="cnt-radio">0</span></button>` (inline SVG, no emoji). The rail click handler, D-pad (`#rail .sec`) and the mobile bottom bar pick it up automatically.
2. `js/app.js`:
   - catalog shape: `let catalog={live,vod,series}`, `catalogGroupIndex`, `groupBySec`, `hydrateCatalog` (returns the three arrays), `serializeCatalogForDisk`, `buildCatalogGroupIndex`, `setCatalog` (assignment, `catalog:change` counts, default `sec`);
   - `render()`: the `#cnt-*` lines, the `...Matches` filters for search, `poolAll=catalog[sec]`, `secMatched`, badges (`buildCard`: `'TV'`/`'MOV'`/`'SER'`), hero rules (`useHero` excludes `live`);
   - `cycleSectionTab`: the `order` array (Blue key);
   - then `grep "sec==="` and `grep "'series'"` for the rest.
3. If it must show in the mobile Settings summary, extend `SettingsPage` (`js/mobile.js`) and `#setStats` in `index.html`.
4. Test: counts, switching, search jump buttons (`data-jump`), cache round trip (`persistCatalog` then reload).

### Add a tab to the Add-playlist dialog

1. `index.html`, `#tabs`: `<button data-t="x">Label</button>`; add `<div id="p-x" hidden>...</div>` next to `#p-url`, `#p-xt`, `#p-file`. Inputs get an `.input-with-kbd` wrapper with a `data-kbd-for` button so the TV keyboard works.
2. `js/app.js`: `switchDlgTab` (the `['url','xt','file']` list), `loadPlaylist` (a `tab==='x'` branch that produces `{live,vod,series}` and an optional `xtSession`), `getDefaultFocusInDialog` (initial TV focus for `d.id==='dlg'`), `getQuickChipsForInput` for keyboard chips.
3. Nothing for mobile: dialogs are full-screen pages there (`dialog.page`).

### Add a setting row

1. `index.html`, `#settingsDlg .set-grid`: copy an existing row (for example the `#footerBtn` one): `.set-row` with `.set-txt` (`.set-ic` svg, `.set-lbl`, `.set-sub`) and a `button.pill#quietBtn`. Group under an `h4.set-section`.
2. `js/app.js`, next to `applyFooterState`:

```js
function applyQuiet(on){document.body.classList.toggle('quiet',on);$('#quietBtn').textContent=on?'Quiet: On':'Quiet: Off';store.set('quiet',on)}
$('#quietBtn').onclick=()=>applyQuiet(!document.body.classList.contains('quiet'));
applyQuiet(Boolean(store.get('quiet',false)));
```

3. Styles for the effect in `styles/app.css` under `body.quiet ...`. TV size comes free (`body.tv-mode .set-row .pill` has `min-height:68px`). The row is reachable by D-pad automatically (dialog buttons are focus candidates).
4. Mobile: a TV-only row is hidden by adding `body.mobile .set-row:has(#quietBtn)` to the `display:none!important` list at the top of `styles/mobile.css`; a mobile-relevant row is styled under `body.mobile #settingsDlg` and fed by `SettingsPage` in `js/mobile.js`.
5. Test: click, reload, state persisted; D-pad reaches it; mobile page looks right.

### Add a theme

1. `styles/app.css`, top: one block with all eleven variables.

```css
[data-theme="sunset"]{--bg:#1a0f14;--surf:#2a1820;--hover:#3b2430;--line:#3b2430;--text:#fbeff2;--mute:#c79aa7;--acc:#ff7a45;--acct:#1a0f14;--chip:#2a1820;--chipon:#ff7a45;--chipont:#1a0f14}
```

2. `js/app.js`, `THEMES`: `['sunset','Sunset','#ff7a45','#1a0f14']` (key, label, accent swatch, background swatch). The swatches in Settings (desktop dots, mobile miniature cards) are generated from it; the mobile status-bar tone follows `--bg` through `theme:change`, so nothing else changes.
3. Check contrast of `--text` on `--bg`, `--acct` on `--acc` and `--mute` on `--surf` (screenshot all three profiles), plus the status-bar icons on the phone.

> **Planned / in-flight:** the design work introduces `styles/tokens.css` and renames the themes; this recipe then changes (new file, new keys). Refresh after merging.

### Add an event

1. Pick a name `domain:verb` and a small plain payload. Decide **who owns it**; only the owner emits.
2. Emit where the fact happens: `Events.emit('player:mini',{active})`. Subscribe elsewhere: `Events.on('player:mini',({active})=>this.set({mini:active}))`. State-like events that a late module needs get `{replay:true}` (modules loaded after `app.js` miss earlier emits).
3. If a module asks another to do something, make it an **intent** (`player:seek-to`) handled by the owner in the block `// Intents sent by UI modules...` in `js/app.js`.
4. Add a row to the catalogue in `docs/ARCHITECTURE.md` section 4 (name, payload, emitter, listeners).
5. Listeners run synchronously in order and a throwing one does not stop the rest; never emit from `timeupdate` or per-frame code.

### Add a NativeBridge method (with the Capacitor / Java side)

Example: keep the screen on while playing.

1. `js/native-bridge.js`: add to **both** adapters, same signature, wrapped in `attempt()` on the native side:

```js
// webAdapter
keepScreenOn(){},
// capacitorAdapter
keepScreenOn(on){attempt(()=>plugins.Playback.keepScreenOn({on:Boolean(on)}))},
```

2. Java (`android/app/src/main/java/com/streamline/iptv/PlaybackPlugin.java`, or a new `@CapacitorPlugin` class registered in `MainActivity.onCreate` **before** `super.onCreate`). Plugin calls arrive off the UI thread: use `getBridge().executeOnMainThread`.

```java
// imports: android.view.Window, android.view.WindowManager
@PluginMethod
public void keepScreenOn(PluginCall call) {
    boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
    getBridge().executeOnMainThread(() -> {
        Window window = getActivity().getWindow();
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        call.resolve();
    });
}
```

3. Native to JS: `notifyListeners("name", new JSObject().put(...))` in Java; in the bridge `onThing(listener){attempt(()=>plugins.Playback.addListener('name',listener))}` (see `onAction`, `onPipChange`).
4. Permissions go in `AndroidManifest.xml`; runtime permissions use `@CapacitorPlugin(permissions=...)` and `requestPermissionForAlias`.
5. Call it from a mobile module (`js/mobile.js`), never `Capacitor.Plugins` directly.
6. A Java change needs a rebuilt APK: `node build-android.js`, `gradlew.bat assembleDebug`, `adb install -r`. Verify on the emulator (android-device-check prompt) and add the method to the plugin table in `docs/ARCHITECTURE.md` section 10.

### Add a TV remote key

1. `js/app.js`, global `keydown` handler (`window.addEventListener('keydown', ..., true)`). Colour and media keys live in block "4. LG Remote Color Buttons & Dedicated Media Keys":

```js
if(kc===XXX||key==='MediaTrackNext'){e.preventDefault();doThing();return}
```

   Keys with a different meaning inside the on-screen keyboard go in block "2" (it returns early, so remote shortcuts do not leak into typing). Fullscreen-only behaviour goes in block "5". LG key codes: Back 461, Red 403, Green 404, Yellow 405, Blue 406, Play 415, Pause 19, Stop 413, Rewind 412, Fast-forward 417, CH up/down 427/428.
2. Surface it: the colour-key legend `#tvRemoteBar` and the keyboard legend `.vk-rm-bar` in `index.html`, and the README remote table.
3. Test in the browser at `?tv=1`: Playwright has no names for these keys, so dispatch `window.dispatchEvent(new KeyboardEvent('keydown',{key:'ColorF0Red',keyCode:403,which:403,bubbles:true,cancelable:true}))`. Then on the real TV.

### Add a mobile gesture

1. In `js/mobile-player.js` (player gestures) or `js/mobile.js` (page gestures): a small object with `init()` added to the list at the bottom of the file. Pointer events only (`pointerdown/move/up/cancel`), with CSS `touch-action` set (`none` on the overlay) or the browser will steal the gesture.
2. Respect the existing machinery: `DRAG_SLOP` before a drag starts, `holdClick()` to swallow the click that ends a drag, `Controls.show()/schedule()` for the overlay, `MiniPlayer.active/animating` guards.
3. Talk to the player through its buttons and `player:*` intents, not through `app.js` globals.
4. Styles in `styles/mobile.css` under `body.mobile` (watch-page rules `:not(.no-media):not(.mini)`, mini rules `:not(.pip)`).
5. Test with **real touch**: on the emulator `adb shell input swipe X1 Y1 X2 Y2 <ms>` (device px = CSS px x 2.625; read rects via CDP). In Playwright, put real delays between `mouse.move` calls: zero-time moves read as an infinite fling.

### Add a dialog

1. `index.html`: `<dialog id="myDlg" aria-label="My dialog"><h3>My dialog</h3> ... <div class="row"><button class="pill pri" id="myClose">Close</button></div></dialog>`. The `h3` (or `aria-label`) becomes the title of the mobile full-screen page bar.
2. `js/app.js`:

```js
// DialogManager.configure({order:[ ... 'dlg','myDlg','settingsDlg'], ...}): the order decides which dialog the D-pad serves
openDialogHandler('myDlg',65);                         // Back priority between dlg (60) and settingsDlg (70)
$('#myClose').onclick=()=>closeDialogModal($('#myDlg'));
// open it with: openDialogModal($('#myDlg'),$('#myClose'));
// getDefaultFocusInDialog(d): if(d.id==='myDlg')return $('#myClose');
```

   A dialog missing from `order` is invisible to the D-pad (`DialogManager.active()` returns null) even though Back still closes it.
3. Styles: desktop/TV size in `styles/app.css` (and a `body.tv-mode #myDlg` size); mobile needs an equally specific reset because app.css sizes dialogs by id: `body.mobile #myDlg.page{width:100%;max-height:none}`. A dialog that should stay a small overlay on mobile goes in `ALWAYS_MODAL` in `js/dialogs.js`.
4. Test: open/close with mouse, D-pad (focus lands, Back closes), mobile page with its back bar.

## Debugging on each platform

| Platform | DevTools | Logs | Notes |
|---|---|---|---|
| Browser profiles | `F12`; `Ctrl+Shift+M` for phone emulation | Settings > View Logs (in-app ring buffer of 600, secrets redacted); console | `?mobile=1`, `?tv=1`, `?desktop=1` |
| Electron | `F12` or `Ctrl+Shift+I`; or Settings > View Logs > DevTools | `%APPDATA%\Streamline\logs\streamline.log` (also "Show Log File") | `npm.cmd start` |
| Android WebView | Chrome `chrome://inspect/#devices`, or raw CDP through an `adb forward` | `adb logcat` | debug builds only (`webContentsDebuggingEnabled` defaults to the debuggable flag) |
| LG TV | `ares-inspect.cmd --device tv --app com.streamline.iptv --open` | Web Inspector console | package with `--no-minify` for readable code; webOS 25 = Chromium 120 |

```powershell
# Android: attach DevTools to the running app (SDK paths: BUILD-RELEASE)
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
$appPid = (& $adb shell pidof com.streamline.iptv).Trim()
& $adb forward tcp:9222 localabstract:webview_devtools_remote_$appPid
curl.exe -s http://localhost:9222/json          # lists the page and its webSocketDebuggerUrl; or open chrome://inspect/#devices
& $adb logcat -d | Select-String 'Capacitor|chromium|AndroidRuntime|FATAL'

# LG TV: readable (non-minified) package, install, launch, inspect
node build-lg-tv.js; ares-package.cmd --no-minify dist\lg-webos -o dist
ares-install.cmd --device tv dist\com.streamline.iptv_1.2.0_all.ipk
ares-launch.cmd --device tv com.streamline.iptv
ares-inspect.cmd --device tv --app com.streamline.iptv --open
```

The in-app logs are the fastest way to see a playback failure: every engine step is logged (`Playback step hls failed ...`) with the reason, passwords and stream credentials are masked. The process id changes on every app restart: redo `pidof` and `adb forward`.

## Screenshots and the test harness

- **Why:** most regressions here are visual or per-platform. A change is not done until you have looked at a screenshot of each profile it can affect, in a light and a dark theme.
- **Where:** `tests/reports/<topic>/<profile>-<theme>-<screen>.png` (git-ignored, never commit shots of real data). Agents: open the PNG and describe what you see; do not just save it.
- **How:** the design-review prompt contains a Playwright script (system Chrome via `playwright-core`, the three profiles, `fastBootV1` seeding). Use real Chrome: headless Edge crashed on video here. `page.setViewportSize` with the same size as the current one is a no-op *(field lesson)*: change it by one pixel first. Wait a moment after navigation or class changes (images, hero crossfade) and recapture if a shot looks stale.
- **Real devices:** emulator screenshots with `adb shell screencap -p /sdcard/s.png` then `adb pull`; do not use PowerShell `>` redirection for binary output.
- **Harness:** `npm.cmd test` (unit), `test:e2e`, `test:robust`, `test:perf`. Everything runs against a **mock provider**, never a real account. Write the failing test first for bug fixes.

> **Planned / in-flight:** the harness (`tests/helpers`, `tests/mock/xtream-server.js`, profile definitions, fault injection, size presets, runners) is on another branch and not in this checkout. After merging, describe its entry points here.

## Review checklist

- [ ] Rules 1 to 12 of AGENTS.md hold; mobile code only in `js/mobile*.js` / `styles/mobile.css` under `body.mobile`.
- [ ] The diff is small, in the right region, and follows the file's terse style; no commented-out code.
- [ ] Platform differences use `Platform.profile` flags; no new `navigator.userAgent` checks.
- [ ] Cross-module signalling uses `Events` (documented in ARCHITECTURE); new closable layers register with `BackNavigator`; native goes through `NativeBridge`.
- [ ] Every new interactive element is reachable by D-pad with a visible, unclipped `.tv-focus`; Back peels layers in order.
- [ ] No hidden player button (`#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#fs`, `#closePlayerBtn`) renamed or removed.
- [ ] No new `backdrop-filter`, large blur or animated shadow; animations use `transform`/`opacity`; lists stay capped.
- [ ] No emoji icons; no features newer than Chromium 120.
- [ ] Failures end in `failStep` / `failPlayback`; movie files never reach hls.js.
- [ ] No secrets, no real hosts or users, no credentialed URLs in code, logs, fixtures or screenshots.
- [ ] Tests added or updated (bug fix = test that fails without it); `npm.cmd test` green; all three profiles checked; Android/TV checked when affected.
- [ ] `index.html` has a `<script>` tag for every new script; staging still works (`node build-android.js --no-sync`, `node build-lg-tv.js`).
- [ ] Docs updated (events, back handlers, flags, commands, persisted keys); commit message `Area: summary` with the trailer.

## Pitfalls that burned us

Each item was checked against the code or the dependencies in this repo; items marked *(field lesson)* come from the maintainers' experience on devices and cannot be enforced by code.

**Android**

- **A freshly started app rejected a scripted `video.play()` until the first real touch** *(field lesson, recorded in the README: observed on the emulator)*. Electron avoids autoplay limits with `autoplayPolicy:'no-user-gesture-required'` in `main.js`; Capacitor's `Bridge` already calls `setMediaPlaybackRequiresUserGesture(false)` for the WebView, so do not rely on a script click anyway. Drive playback on a device with `adb shell input tap`.
- **Capacitor's WebView rejects the HTML5 Fullscreen API.** `BridgeWebChromeClient.onShowCustomView` hides the custom view at once, so `fullscreenApi` is false for the native app and fullscreen is CSS (`body.stage-fs`) plus `ScreenOrientation` and `StatusBar.hide()`.
- **Xtream calls go through `CapacitorHttp`** (patched `fetch`/XHR, native HTTP) to avoid CORS, and **cleartext HTTP is enabled** (`usesCleartextTraffic`, `server.cleartext`, `allowMixedContent`, `androidScheme: http`) because most IPTV servers are plain HTTP. If streams fail but the catalog loads, try `"CapacitorHttp": { "enabled": false }` and sync again (then the API needs CORS or the proxy).
- **The WebView pauses a playing `<video>` when the page is hidden** (app left, PiP closed, screen off), sometimes again right after the first resume: `PlaybackSession.carryOnInBackground` resumes it (up to 5 times inside 10 s) and the foreground service keeps the process alive. **Do not request audio focus natively**: the WebView already manages it and a second request makes it lose focus and pause itself.
- **The status-bar icon tone follows the colour painted behind it** (`StatusBarTone` -> `NativeBridge.setStatusBarBackdrop`), and **`StatusBar` and `SystemBars` must agree**: each re-applies its last style after a rotation, so setting only one left white icons on a white page. Capacitor names a style after the *background*: `LIGHT` means dark icons.
- **Rotation vs picture-in-picture:** the floating window is landscape-shaped but the screen is not rotated; auto-fullscreen therefore requires a rotated screen too (`Orientation.sideways`). The mini player stays a bar when the phone is turned.
- **Emulator geometry:** `Medium_Phone_API_37.0` is 1080x2400 at 420 dpi, so device px = CSS px x 2.625 *(read rects through CDP and convert; never hard-code coordinates)*. `adb shell input swipe` produces real touch drags; `adb emu rotate` rotates the emulator. The AVD must be started by its exact name (`emulator -list-avds`).
- **A Java or `android/` change does nothing until the APK is rebuilt and reinstalled**; `cap sync` only copies web files (and the installed app keeps its old copy until `adb install -r`).

**Media and providers**

- **Movie files (`.mkv`, `.mp4`, `.avi`, ...) are played natively and never sent through hls.js** (`modesForUrl`): hls.js downloaded the whole movie as a "playlist" and stalled for minutes. Most catalog movies are `.mkv` (H.264 + AAC): Chrome, Edge, Electron and the Android WebView open them, **embedded browsers (VS Code Simple Browser), Firefox and Safari cannot play Matroska**; the app then says "This device can't play MKV files" within about a second.
- **The IPTV account usually allows ONE simultaneous stream** *(field lesson: the auth log line shows `connections=active/max`)*. Never run parallel playback against a real account (a harness plus a browser plus a phone made the provider answer HTML pages or 503).
- *(field lesson)* The `.mp4` alias of an `.mkv` answered an empty 200 on the maintainers' provider, so `altUrl` is a guess, not a fallback to rely on. Live providers are flaky: HTML or 503 instead of a stream happens, hence the 45 s start and 30 s stall timeouts.
- The password is stored by the page in `localStorage.xtMeta` and inside cached sessions; Playwright accessibility snapshots, `page.content()` and screenshots echo input values. Close the Add playlist page before snapshotting, and use the mock provider.

**Web, TV and CSS**

- **Scripts stay classic** *(field lesson)*: ES modules over `file://` are unsafe in the LG and Electron bundles (and the Android bundle shares the code), so everything is plain `<script>`; modules shared with Node tests are UMD.
- **Desktop tests need `tvMode=false`**: `store.get('tvMode', true)` makes every non-mobile profile start in TV mode. Seed values as JSON (`localStorage.setItem('tvMode','false')`, `localStorage.setItem('theme','"yt-light"')`): `store` JSON-decodes them.
- **Author `display:flex` beats the `hidden` attribute**, hence the global `[hidden]{display:none!important}` in `styles/app.css`. Keep it.
- **`content-visibility:auto` and `overflow:hidden` clip focus rings**; scroll containers use padding plus a matching negative margin (`.groups`, `.list`).
- **webOS TV fonts lack emoji and many symbols**: icons are inline SVG (`.ic`, `heartIcon`, `SVG_IC`).
- **id selectors beat classes**: `#settingsDlg`, `#subDlg`, `#logDlg` are sized by id in `app.css`, so on mobile they were 94 to 95vw wide until `mobile.css` added equally specific resets (`body.mobile #settingsDlg.page`).
- **Late modules miss early events**: `js/app.js` emits `catalog:change` during its synchronous boot, before `mobile.js` subscribes. Use `{replay:true}`.
- **A dialog missing from `DialogManager`'s `order` is invisible to the D-pad.** Keep `order` and the `BackNavigator` priorities (10 to 70) in the same sequence.
- **DOM order and event bubbling matter for the mobile overlay.** `.mp` is inserted before `#subOv` inside `#stage` so `.mp.show ~ .subov` can lift the subtitles above the controls; and its click handler calls `stopPropagation()` because `#stage.onclick` in `js/app.js` toggles play/pause (fullscreen) or fullscreen (TV mode) and must not see overlay touches.
- **A hidden page does not tick animations**: Web Animations `onfinish` never fires there, so every animation-driven state change needs a fallback timer (see `MiniPlayer.run`: `setTimeout(finish, MINI_MOVE_MS + 200)`).
- **Big data does not belong in `store`**: localStorage has a quota of about 5 MB and `store.set` swallows the error silently. The catalog, episodes and subtitle caches live in IndexedDB through `idbCache`.
- **Playwright `page.mouse` moves take zero time** and the mini player measures velocity from `performance.now()` samples, so a scripted drag reads as an infinite fling. Add real delays or use `adb shell input swipe`. Also: a stray click can land on a list row and start playing a stale item; `page.goto` can take minutes with external images (use local ones).

**Tooling and builds**

- **PowerShell:** `npm.ps1` is blocked, so call `npm.cmd` / `npx.cmd`; the `ares-*` tools are `.cmd` shims too (`build-lg-tv.js` itself calls `ares-package.cmd`). Windows PowerShell 5.1 has no `&&`. `$pid` is read-only: name it `$appPid`. `java -version` writes to stderr.
- **A fresh shell has no `JAVA_HOME` or `ANDROID_HOME`** on this machine; set them in the same command line as the Gradle build (BUILD-RELEASE).
- **`build-lg-tv.js` silently falls back** to its built-in packager if `ares-package` fails (read the final line: `(ares-package)` or `(built-in)`), **always rewrites `icon.png` and `largeIcon.png`** from `icon.ico`, and `ares-package` **minifies by default** (use `--no-minify` to debug).
- **The LG TV install times out** when the TV is asleep or off the network, or its Developer Mode session expired (BUILD-RELEASE). The real TV is registered in ares as device `tv` (192.168.1.113), target webOS 25.
- Every change to `index.html`, `js/` or `styles/` must be re-staged (`node build-android.js`, `node build-lg-tv.js`) before it reaches a device; Electron reads the files directly.
- `electron` and `electron-builder` are pinned to `latest` in `package.json`: a fresh `npm.cmd install` can move them.
