# Android

The Android app is the shared web app in a Capacitor WebView plus a small amount of hand-written Java. This page maps the native layer, explains launch, crash and low-memory handling, and describes the device-test tooling and the procedure to test on many device shapes. Overview: [ARCHITECTURE.md](ARCHITECTURE.md) section 10. Build and install commands: [BUILD-RELEASE.md](BUILD-RELEASE.md) section 4. Rules for agents: [AGENTS.md](../AGENTS.md) and `.github/instructions/android.instructions.md`. What is still open on Android (splash guard, Back at root, signing key, flaky scenarios): [STATUS.md](STATUS.md).

## Layers

```text
web app (js/app.js, js/mobile*.js)
   |  NativeBridge (js/native-bridge.js): web fallback or Capacitor adapter; the only place that touches Capacitor.Plugins
   v
Capacitor plugins: App, ScreenOrientation, StatusBar, SystemBars, CapacitorHttp   (npm packages)
                   Playback (PlaybackPlugin), Shell (ShellPlugin)                 (this repo, Java)
   v
Android: MainActivity (BridgeActivity) -> WebView; PlaybackService (foreground service); PictureInPicture; MediaSession
```

## Project layout

| Path | What |
|---|---|
| `android/app/src/main/java/com/streamline/iptv/` | the Java classes below |
| `android/app/src/main/AndroidManifest.xml` | activity (`singleTask`, PiP, `adjustResize`; `configChanges` for orientation, size, density, font scale, locale and more, plus `mcc` and `mnc` so a SIM or operator change does not restart a playing title), `StreamlineApplication` as the `Application`, `PlaybackService`, `FileProvider`, permissions `INTERNET`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `POST_NOTIFICATIONS`; `usesCleartextTraffic`; `allowBackup="false"`, `fullBackupContent="false"` and `dataExtractionRules` (below) |
| `android/app/src/main/res/` | `values/styles.xml` (launch and activity themes), `values/brand_colors.xml`, `values/dimens.xml` and `values-v31/dimens.xml` (splash mark size), `drawable/splash.xml`, `drawable-nodpi/ic_splash_mark.png`, adaptive and themed launcher icons under `mipmap-*`, media-button vectors, `xml/file_paths.xml` |
| `android/app/build.gradle`, `android/variables.gradle` | `applicationId com.streamline.iptv`, `versionName 1.2.0`, `versionCode 2`, `minSdk 24`, `compileSdk`/`targetSdk 36`; AGP 8.13.0; Java 21 |
| `capacitor.config.json` (repo root) | `webDir www`, `server.androidScheme http`, `cleartext true`, `allowMixedContent true`, `CapacitorHttp` on, `StatusBar` and `SystemBars` defaults, `backgroundColor #0B0C14` |
| `android/app/src/main/assets/public/` | the staged web app (copied by `cap sync`; regenerated, do not edit) |
| `scripts/build-brand.js`, `assets/brand/*.svg` | render the icons and the splash mark; the XML side (adaptive icon, colours, splash layer-list) is hand-written |
| `tests/android/` | the on-device scenarios and helpers (below) |

## Native layer map

| Class | Job |
|---|---|
| `MainActivity` | `BridgeActivity`. Registers `PlaybackPlugin` and `ShellPlugin` before `super.onCreate`; shows the `LaunchSplash` overlay and applies the remembered `Backdrop` colour; its `renderGuard` WebView listener guards against renderer loss (below) and dismisses the splash when the WebView reports a failed load (`onReceivedError`, which also fires for a failed *subresource*: an open item, see [STATUS.md](STATUS.md)); applies the system font scale to the WebView text (the activity handles `fontScale` itself, because recreating it would reload the page and stop the player) |
| `LaunchSplash` | a brand overlay (`R.color.brand_ink` plus the scaled `ic_splash_mark`) added over the WebView until the page reports its first paint (`Shell.ready()`); fades out in 160 ms; gives up after 8 s so a hung page cannot hold it; recycles its bitmap when done. Size `splash_mark`: 168 dp, 288 dp on Android 12+ (the system splash canvas) |
| `Backdrop` | the colour behind the page: sets the window background and the WebView background; remembered in `SharedPreferences` `backdrop` so the next launch starts in the page's colour (brand ink on the first launch) |
| `ShellPlugin` | Capacitor plugin `Shell`. `ready()`, `setBackdrop({color:'#rrggbb', remember})`, event `memory` |
| `PlaybackPlugin` | Capacitor plugin `Playback`. `isPipSupported()`, `update({title, subtitle, playing, live, position, duration, ratio, rect})`, `stop()`, `enterPip()`; events `action` and `pip`. Asks `POST_NOTIFICATIONS` once (Android 13+) on the first `update` (`SharedPreferences` `playback`); converts the CSS `rect` to window pixels for the PiP source-rect hint; `endSession()` is called by the activity when the renderer dies |
| `PlaybackService` | foreground service (`mediaPlayback`, `stopWithTask`): `MediaSession`, notification with transport buttons (live has no seek), headset and Bluetooth buttons, pause on "becoming noisy". Shows the notification first (a started foreground service must call `startForeground` within seconds), then publishes the session; if Android refuses (background start limits, missing permission) it sets `refused`, stops itself and the plugin stops retrying. Does **not** request audio focus |
| `PictureInPicture` | PiP params (aspect ratio clamped to 2.38, actions rewind / play-pause / forward, source rect, `setAutoEnterEnabled` on Android 12+, `onUserLeaveHint` before); ignores calls while the activity is finishing, destroyed or already floating |
| `MediaActions` | one broadcast (`com.streamline.iptv.MEDIA_ACTION`) with `name` and optional `positionMs`; `PendingIntent` factory for system-drawn buttons |
| `NowPlaying` | value object for the service intent (tolerates a null intent) |
| `StreamlineApplication`, `Startup` | the `Application` and a startup timeline: `adb logcat -s Startup` prints how long after the process fork each cold-start step happened (application onCreate, activity onCreate, bridge up, window focused, page started, commit visible, loaded, page painted); read by the `trace` scenario |

Data flow for playback, status bar, memory and first paint: [ARCHITECTURE.md](ARCHITECTURE.md) section 10.

### Themes and the launch picture

`AppTheme.NoActionBarLaunch` (parent `Theme.SplashScreen`) is the activity's theme at launch: the system splash on Android 12+ (brand ink background, animated icon `ic_splash_mark`), the window background `drawable/splash` on older versions. `postSplashScreenTheme` is `AppTheme.NoActionBar`, whose window, status bar and navigation bar are brand ink, never white, so nothing flashes before the page paints; `ShellPlugin.setBackdrop` then repaints them in the page's own colour. `LaunchSplash` covers the gap between the first frame of the activity and the first paint of the WebView with the same picture.

## Crash and low-memory handling

### The WebView renderer dies

`MainActivity` registers a `WebViewListener` (`onRenderProcessGone`) and answers `true` (handled: the app process lives on):

1. the player lived in the dead renderer, so `PlaybackPlugin.endSession()` removes the notification, the media session and PiP;
2. losses are counted in a static queue (it survives `recreate()`): `MAX_RENDERER_LOSSES = 3` within `RENDERER_LOSS_WINDOW_MS` = 60 s, so the 4th loss inside a minute ends the app quietly with the toast "Streamline stopped working. Please open it again." and `finishAndRemoveTask()` instead of looping (scenario `crash` section D);
3. in the PiP window the task is finished (a whole app does not belong in the floating window); when visible, `recreate()` builds a fresh WebView, which boots from the cached catalog; when not visible, the recreate waits for `onStart` (rebuilding while out of sight would compete for memory);
4. `onDestroy` destroys the old WebView explicitly (`BridgeActivity` only does it from `onDetachedFromWindow`, which Android skips for a recreated activity).

A web-side failure (the app script died) is a different path: the boot guard card of `js/safety-net.js` ([ARCHITECTURE.md](ARCHITECTURE.md) section 7). A page error while the WebView is alive is a toast and a log line.

### Memory pressure

`ShellPlugin` implements `ComponentCallbacks2` and maps `onTrimMemory` to the JS event `memory {level, background, trim}`; `onLowMemory` counts as `TRIM_MEMORY_COMPLETE`. `background` is `trim >= TRIM_MEMORY_BACKGROUND`.

| Trim constant | `level` |
|---|---|
| `RUNNING_MODERATE` | `moderate` |
| `RUNNING_LOW` | `low` |
| `RUNNING_CRITICAL` | `critical` |
| `UI_HIDDEN` | ignored (the page already hears `visibilitychange`) |
| `BACKGROUND` | `moderate` (background) |
| `MODERATE` | `low` (background) |
| `COMPLETE` | `critical` (background) |

`js/native-bridge.js` turns it into `Events.emit('memory:low', ...)`; `app.js` hands it to `Core.Memory`, which drops rebuildable caches cheapest first (table in [ARCHITECTURE.md](ARCHITECTURE.md) section 6) and never touches the visible catalog, favourites, history, progress or the playing item. Test it on a device with `dev.trimMemory('RUNNING_CRITICAL')` (`am send-trim-memory com.streamline.iptv <level>`; levels `RUNNING_MODERATE`, `RUNNING_LOW`, `RUNNING_CRITICAL`, `HIDDEN`, `BACKGROUND`, `MODERATE`, `COMPLETE`) and look for the log line "Low memory (...): dropped ...".

### Playback survives, or fails quietly

Everything native around playback is an extra: `PlaybackPlugin.update` wraps the PiP and service calls, so a failure there is logged (`Log.w`) and the picture keeps playing in the WebView. `PlaybackService.stopWithTask` plus `onTaskRemoved` end the notification when the task is swiped away.

## What the WebView does (facts that shaped the code)

| Fact | Consequence |
|---|---|
| A freshly started app rejects a scripted `video.play()` until the first real touch (Capacitor's `Bridge` already sets `setMediaPlaybackRequiresUserGesture(false)`; observed on the emulator) | automation must send a real tap (`adb shell input tap`); the app never relies on autoplay at start |
| Capacitor's `BridgeWebChromeClient.onShowCustomView` hides the custom view, so the HTML5 Fullscreen API cannot work | fullscreen is CSS (`body.stage-fs`) with `ScreenOrientation` and `StatusBar.hide`; `Platform.profile.fullscreenApi` is `false` for the native app |
| `CapacitorHttp` patches `fetch` and XHR to native HTTP | no CORS for Xtream calls; cleartext HTTP is enabled (`usesCleartextTraffic`, `server.cleartext`, `allowMixedContent`) |
| The WebView pauses a playing `<video>` when the page is hidden | `PlaybackSession.carryOnInBackground` resumes it (at most 5 times within 10 s) and respects a native pause |
| Requesting audio focus natively makes the WebView pause itself | the service does not request it |
| The status bar icon tone follows the colour painted behind it; `StatusBar` and `SystemBars` each re-apply their last style on configuration changes | `setStatusBarBackdrop` sets both to the same style |
| A WebView reads the system font scale only when it is created | `MainActivity.onConfigurationChanged` sets `WebSettings.setTextZoom` from the font-scale change |
| Android 12+ refuses `startForegroundService` while the app is in the background | swallowed; `PlaybackService.refused` stops retries until the session ends |
| Media files (`.mkv/.mp4/.avi`) play natively, never through hls.js | the Android WebView plays them; embedded desktop browsers that cannot open Matroska are not a valid check |

## Build and run

Full commands, environment variables and troubleshooting: [BUILD-RELEASE.md](BUILD-RELEASE.md). The short form:

```powershell
$env:JAVA_HOME = "$env:USERPROFILE\.jdks\jdk-21.0.13.1+2"; $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:Path"
node build-android.js                                  # stage www\ and cap sync
Push-Location android; .\gradlew.bat assembleDebug --no-daemon; Pop-Location
adb install -r android\app\build\outputs\apk\debug\app-debug.apk
adb shell am start -n com.streamline.iptv/.MainActivity
```

Web changes need `node build-android.js` and a rebuilt APK; Java, manifest or Gradle changes need the rebuild only; a new Capacitor plugin also needs `npm install` and `cap sync`.

### Release build, R8

`android/app/build.gradle` enables `minifyEnabled true` and `shrinkResources true` for the `release` type with `proguard-android-optimize.txt` and `proguard-rules.pro`. Capacitor ships its own consumer rules; the app adds only `-keep` rules for `PlaybackPlugin` and `ShellPlugin` (looked up by name from the web layer; their callbacks are found by reflection) and keeps line numbers (`-keepattributes SourceFile,LineNumberTable`, source file renamed) for readable crash reports. The release APK is unsigned. For a local check:

```powershell
node tests\android\release.js [--install] [--inspectable] [--out=dir]
```

builds the shrunk APK, signs it with the **debug** key (installable over a debug build; never publish it) and reports its size; `--inspectable` builds the very same R8 release (optimisation and renaming included) with `webContentsDebuggingEnabled` switched on in the generated Capacitor config (a `debuggable` build would not do: R8 skips optimisation and renaming for those), so the scenarios can drive the WebView over DevTools, and puts the generated config back afterwards; a real release keeps the WebView closed. A published APK needs its own key outside the repo. After any change to plugin classes run `node tests\android\run.js plugins` on the shrunk build: it proves that every plugin still answers.

### Backups are off

The WebView storage holds the playlist login in clear text, so the manifest sets `allowBackup="false"`, `fullBackupContent="false"` and `dataExtractionRules` (`res/xml/data_extraction_rules.xml`) excluding every domain for cloud backup and device-to-device transfer, and removes the library's exported `ProfileInstallReceiver`.

## Device test tooling (`tests/android/`)

Plain Node, no dependencies, over `adb` (emulator or phone). The scenarios restore display size, font scale, rotation, theme, animations and navigation mode even when they fail.

```powershell
node tests\mock\xtream-server.js --port 9333 --size default      # the mock provider on this PC (account demo/demo)
node tests\android\run.js list                                    # scenarios and what they check
node tests\android\run.js startup --apk=android\app\build\outputs\apk\debug\app-debug.apk --runs=5
node tests\android\run.js crash --only=A,B,D
```

`run.js <scenario> [--key=value ...]` installs the APK when `--apk` is given, runs the scenario, prints `PASS`/`FAIL` lines, writes `report-<scenario>-<time>.json` and screenshots to `%TEMP%\sl-android` (or `SL_OUT` / `--out`), and exits non-zero on a failed check or a crash/ANR line in logcat (`dev.problems()`). Environment: `ANDROID_HOME`, `ANDROID_SERIAL` (pick a device), `SL_CDP_PORT` (local DevTools port, default 9222), `SL_OUT`.

| Scenario | Checks | Useful options |
|---|---|---|
| `startup` | cold start timing (`am start -W`, first paint, long tasks, layout shift) and memory after boot, medians of `--runs` | `--runs=5 --settle=5000` |
| `trace` | cold start timeline from the app's `Startup` marks (Application, Activity, WebView, first frame, first paint), medians | `--runs=7 --settle=6000` |
| `launch` | cold-start frame timeline: white flashes and blank frames between the splash and the page | `--ms=3500 --label=name --keep` |
| `ab` | A/B cold start of two APKs in alternation: median of the per-pair differences | `--a=baseline.apk --b=app-debug.apk --pairs=6 --settle=4500` |
| `memory` | meminfo through boot, scrolling the grid, playing a title, closing the player | `--scrolls=40 --play-ms=6000` |
| `huge` | a 58,000-item catalog: first-load peak memory and time, then cached cold starts | `--mock-port=9334 --runs=3 --keep` |
| `posters` | the Movies grid scrolled with 600x900 / 1500x2250 / 2000x3000 posters (a decoded 2000x3000 picture is 24 MB): renderer and app memory, no renderer kill | `--sizes=... --scrolls=50 --poster-port=9335 --max-growth-mb=450` |
| `poster-host` | every poster pointed at a host that never answers, grid scrolled: a title must still start | `--host=10.255.255.1 --scrolls=40 --max-start-ms=12000` |
| `http` | huge JSON through Capacitor's `fetch` vs the WebView `fetch` vs XHR: time and peak memory, plus the no-CORS case | `--mock-port=9334 --runs=3 --action=get_vod_streams` |
| `crash` | sections A to L: renderer crash while browsing, playing, hidden, the loop guard, process death, "don't keep activities", rotation spam, font/theme/density/size changes, docked mini player, PiP over Home, split-screen (half-height window, divider dragged while playing: no reload, no recreate), PiP switched off in the system settings | `--only=A,B,D` |
| `service` | media notification, foreground service and media session: permission denied, media keys, end of title, task removal, refused start | `--only=P,M` |
| `plugins` | each Capacitor plugin and our own (`Playback`, `Shell`) answers (App, ScreenOrientation, StatusBar, SystemBars, CapacitorHttp); run it on the shrunk build | |
| `cycles` | open/close cycles (title, home, PiP): meminfo and the Activities/WebViews counts must stay flat | `--cycles=30 --pip-cycles=15 --every=5 --warmup=3 --phases=title,home,pip` |
| `matrix` | screens, densities, font scales, orientations, themes, navigation modes, cutouts: screenshots and a layout probe | `--only=sizes,fonts,themes,nav,cutouts,anim --quick` |

**Known flaky checks** (a failure here needs a second look, not an automatic fix): `crash` section **G** (rotation spam: 24 rotations 220 ms apart, then "the layout follows the final rotation") and section **K** (split-screen: `am task resize` of two tasks) are known to fail under host load. `poster-host` showed a few title starts of 18 to 20 s on an overloaded host that take 3 to 5 s when it is quiet. Re-run the single section (`--only=G`) on a quiet machine before concluding anything.

### Helper API (`tests/android/device.js`)

`dev.install(apk)`, `start()`, `coldStart()` (force-stop + `am start -W`), `memory()` (`dumpsys meminfo` of the app and its WebView renderer), `trimMemory(level)`, `pid()`, `rendererPids()`, `rendererCrashes()`, `problems()` (fatal exceptions, native crashes, ANRs since `logcatClear()`), `screencap(file)`, `tap(x, y)`, `swipe(...)`, `key(...)`, `rotate()`, `setSize()`, `setDensity()`, `setFontScale()`, `setNight()`, `setNavigation('gesture'|'threeButton')`, `setCutout(kind)`, `setAnimations()`, `saveState()` / `restoreState()`, and `await dev.page()` (the app's WebView through DevTools: `page.eval('...')`, `page.send('Page.crash')`). `tests/android/mock.js` points the app at the local mock (`adb reverse tcp:9333`, then `seed(page)` sets the playlist and waits for the catalog); `mock-server.js --port 9334 --size huge` starts a mock with its big lists generated up front (for `huge` and `http`); `measure.js` measures one cold start the same way everywhere (`am start -W`, the page's paint timing, long tasks, memory of the app and of the renderer: the `startup`, `trace` and `ab` scenarios); `cdp.js` is the DevTools client; `frames.js` captures a frame timeline and colour probes; `app.js` has app-level helpers (`open`, `playFirst`, `isPlaying`, `playbackNotification`, `playbackServiceRunning`, `topActivity`).

## Device matrix procedure

Run before a release and after any change to layout, the shell, orientation, fullscreen or the mini player. Use the `matrix` scenario for the axes below (it saves a screenshot and a layout probe per combination) and drive the rest of the checklist by hand or with the helper API; look at the screenshots.

| Axis | Values | Why |
|---|---|---|
| screen size and density | 1080x2400 @420 (the emulator), a small phone (720x1280 @320), a tablet-ish size, `wm size reset` | layout, touch target size, safe areas |
| font scale | 0.85, 1.0, 1.3, 2.0 | text clipping; `fontScale` handling without a reload |
| orientation | portrait, landscape (`rotate`), a rotation mid-playback | fullscreen, the mini player (stays docked), `Orientation` module |
| theme | dark and light (`setNight`) and an app theme | status-bar tone, backdrop colour, contrast |
| navigation | gesture and three-button | bottom navigation not covered; insets in both landscape directions |
| cutout | none, corner, double, tall (`setCutout`) | the layout must stay out of the side strips of the bars and cutouts in landscape |
| animations | on and off (`setAnimations`) | no layout depends on an animation end |

For each combination: cold start (no white flash), catalog browse, open a title, minimize to the mini player, rotate, PiP, Back from every layer, return from background. Compare screenshots against the previous release; record problems with the device and axis values.

## Emulator and device pitfalls

- **Pixels.** The emulator `Medium_Phone_API_37.0` (1080x2400 at 420 dpi) has a device pixel ratio of 2.625: device pixels = CSS pixels x 2.625. Never hard-code coordinates: read element rects through CDP (`page.eval`), convert, then tap (`dev.tapElement` does it).
- **Touch.** `adb shell input tap` and `input swipe` produce real touch events; scripted `video.play()` on a fresh process is rejected until the first one. A swipe needs a realistic duration (an instantaneous one reads as an infinite fling).
- **Rotation.** `adb emu rotate` rotates the emulator; the scenarios use `dev.rotate(n)` (`settings put system user_rotation` with accelerometer rotation off; `'auto'` gives it back).
- **The renderer is a separate process.** A shell cannot signal it; the scenarios crash it with the DevTools command `Page.crash`. Count Activities and WebViews (`dumpsys activity`) in leak checks, not only the Java heap.
- **DevTools.** A debug APK exposes the WebView: `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`, then `chrome://inspect` or `http://localhost:9222/json`. A release APK does not (use `--inspectable`).
- **Mock provider.** `adb reverse tcp:9333 tcp:9333` makes the device's `localhost:9333` reach this PC; the emulator also reaches the PC at `10.0.2.2`. Never put a real playlist on a device that automation drives.
- **PowerShell.** `$pid` is read-only (use `$appPid`); `adb pull` prints its progress line to stderr, which PowerShell shows as an error record although the file arrives.
- **Memory.** `dumpsys meminfo com.streamline.iptv` gives the app process; the WebView renderer is a separate `sandboxed_process` (`dev.rendererPids()`, `dev.memory()` reports both). A 58,000-item catalog is the stress case (`huge`).
- **Power and permissions.** The emulator may deny `POST_NOTIFICATIONS` until granted (`adb shell pm grant com.streamline.iptv android.permission.POST_NOTIFICATIONS`); the `service` scenario covers both states.
- **Hypervisor.** WHPX must be enabled for a usable emulator; a cold emulator takes about a minute to boot (`getprop sys.boot_completed`).
- **Emulator graphics crash.** After a long run of `wm size` / `wm density` / split-screen churn the emulator's graphics backend (gfxstream) can crash and take the emulator with it: restart the emulator before reading anything into the failure of a scenario that ran after heavy `wm` changes (for example `matrix`, or `crash` sections H and K).
- **Baselines.** Memory numbers move with whatever else the host is doing: re-baseline them on a quiet host (nothing else running a browser or a build) before comparing them to a budget ([PERFORMANCE.md](PERFORMANCE.md), [STATUS.md](STATUS.md)).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| White flash at launch | `LaunchSplash` dismissed too early or the theme background is not brand ink; run the `launch` scenario |
| App never leaves the splash | the page never painted: check `adb logcat -s Startup Capacitor chromium`; the splash gives up after 8 s |
| The splash disappears but the page is still blank | `renderGuard.onReceivedError` releases the splash on any failed load, including a failed image or script request, not only the main page (known, [STATUS.md](STATUS.md)); look at `adb logcat -s Startup` for "page painted" |
| Notification missing | permission denied, or Android refused the foreground start (`PlaybackService.refused`); see logcat tag `PlaybackService` |
| Status-bar icons unreadable after rotation | only one of `StatusBar` / `SystemBars` was set; use `NativeBridge.setStatusBarBackdrop` |
| Page reloads after a font-size change | `fontScale` missing from the activity's `configChanges` |
| A plugin call does nothing on the release build | missing keep rule; run the `plugins` scenario on the shrunk build |
| Streams fail but the catalog loads | cleartext or CORS: check `CapacitorHttp` and `usesCleartextTraffic`; the account may allow one stream only |
