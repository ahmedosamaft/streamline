---
applyTo: "android/**"
---
# Android native layer (Capacitor 8 + hand-written Java)

Hand-written code lives in `android/app/src/main/java/com/streamline/iptv/`; everything else is Capacitor boilerplate. Detail and diagrams: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) and [docs/BUILD-RELEASE.md](../../docs/BUILD-RELEASE.md).

## Layout

| File | Role |
|---|---|
| `MainActivity.java` | `BridgeActivity`; registers `PlaybackPlugin` **before** `super.onCreate` |
| `PlaybackPlugin.java` | Capacitor plugin `Playback`: `isPipSupported`, `update`, `stop`, `enterPip`; events `action`, `pip`; asks `POST_NOTIFICATIONS` once |
| `PlaybackService.java` | foreground media service: `MediaSession`, notification, headset/Bluetooth buttons |
| `PictureInPicture.java` | PiP params, auto-enter (Android 12+) / `onUserLeaveHint` (older) |
| `MediaActions.java` | one broadcast channel for every native button |
| `NowPlaying.java` | value object passed JS to service |

Generated and tracked but **never hand-edited**: `android/capacitor.settings.gradle`, `android/app/capacitor.build.gradle` (rewritten by `cap sync`). Generated and git-ignored: `android/app/src/main/assets/public`, `.../assets/capacitor.config.json`, `.../assets/capacitor.plugins.json`, `.../res/xml/config.xml`, `android/capacitor-cordova-android-plugins`, `android/local.properties`.

## Rules

1. **The web app talks to native only through `NativeBridge`** (`js/native-bridge.js`). Adding a native method means: both adapters in `native-bridge.js` (web no-op and Capacitor), a `@PluginMethod` in Java, a rebuilt APK. `npm.cmd run android:sync` alone does not ship Java changes.
2. **Never request audio focus natively.** The WebView already manages it (a call or another media app pauses playback); a second request makes the WebView lose focus and pause itself.
3. **The WebView pauses a playing `<video>` when the page is hidden.** Background playback depends on the foreground service (keeps the process alive) plus `PlaybackSession.carryOnInBackground` in `js/mobile.js`. Do not remove either.
4. **Status bar:** `StatusBar` and `SystemBars` each re-apply the last style they got after a configuration change; `NativeBridge.setStatusBarBackdrop` therefore sets both. Never set only one. Capacitor names a style after the background (`LIGHT` = dark icons).
5. **Cleartext is on by design** (`usesCleartextTraffic`, `server.cleartext`, `allowMixedContent`, `androidScheme: http`): most IPTV servers are plain HTTP. Xtream requests use `CapacitorHttp` (native HTTP, no CORS). Do not "fix" this to HTTPS-only.
6. **Do not call `startForegroundService` while the app is in the background** (Android refuses; `PlaybackPlugin.start` swallows `IllegalStateException`).
7. Notification permission is asked **once**, with the first playback; playback works without it.
8. Picture-in-picture rejects aspect ratios beyond about 2.39:1 either way: `PictureInPicture` clamps to 2.38 (`MAX_ASPECT`). Keep the clamp when you touch the params.
9. `minSdk 24`, `compileSdk`/`targetSdk 36`, Java 21 (`capacitor.build.gradle`). Guard newer APIs with `Build.VERSION.SDK_INT`.
10. Versions: `versionName` and `versionCode` in `android/app/build.gradle` change together with `package.json` and `appinfo.json` (see BUILD-RELEASE).
11. Never commit a keystore, `local.properties` or signing passwords. Only debug-signed APKs are built today.

## Build and device testing (PowerShell)

```powershell
$env:JAVA_HOME="$env:USERPROFILE\.jdks\jdk-21.0.13.1+2"        # any JDK 21
$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"              # needs platforms;android-36 and build-tools;36.0.0
node build-android.js                                          # stage www\ + cap sync
cd android; .\gradlew.bat assembleDebug --no-daemon; cd ..      # first run ~5 min -> android\app\build\outputs\apk\debug\app-debug.apk
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r android\app\build\outputs\apk\debug\app-debug.apk
```

Emulator: AVD `Medium_Phone_API_37.0` (1080x2400, 420 dpi, so CSS px x 2.625 = device px; read rects through CDP, never hard-code coordinates). The emulator reaches the host's loopback at `10.0.2.2`. Use `adb shell input tap/swipe` for real touch and `adb emu rotate` to rotate. Full checklist: the [android-device-check](../prompts/android-device-check.prompt.md) prompt.

> **Planned / in-flight:** a native-hardening pass is changing the Java classes and possibly the manifest on another branch. Re-read the table above after merging.
