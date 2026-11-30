---
description: Verify a Streamline change on the Android emulator (or a phone) with real touch, rotation, Back, picture-in-picture and background playback.
agent: agent
argument-hint: what changed, so the right checks run first (or "full pass")
---
# Android device check

**Goal.** Prove `${input:change:What changed, or "full pass"}` works in the real Android WebView, not just in a desktop browser. Things only a device shows: autoplay policy, CSS fullscreen, native HTTP, hardware Back, rotation, status bar, picture-in-picture, background audio.

## Read first

- [docs/BUILD-RELEASE.md](../../docs/BUILD-RELEASE.md) (Android prerequisites, build, emulator) and [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) (Capacitor/Android layer, mini player, `PlaybackSession`).
- [.github/instructions/android.instructions.md](../instructions/android.instructions.md) and [mobile.instructions.md](../instructions/mobile.instructions.md).
- [docs/VIBE-CODING.md](../../docs/VIBE-CODING.md) "Pitfalls that burned us".

## Rules

- Content comes from the **mock provider** (reachable from the emulator at `http://10.0.2.2:<port>`, the host's loopback) or a pasted M3U pointing at a local sample file. Never type a real password, never leave a real account logged in, never stream a real account in parallel (usually one connection allowed).
- If a human is using the emulator, do not disturb it.
- Do not hard-code coordinates: the emulator is 1080x2400 at 420 dpi, so **device px = CSS px x 2.625** (`devicePixelRatio`). Read element rects through CDP and convert.

## Setup (PowerShell)

```powershell
$env:JAVA_HOME = "$env:USERPROFILE\.jdks\jdk-21.0.13.1+2"       # any JDK 21
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
& "$env:ANDROID_HOME\emulator\emulator.exe" -list-avds          # use this exact name: Medium_Phone_API_37.0
Start-Process "$env:ANDROID_HOME\emulator\emulator.exe" -ArgumentList '-avd','Medium_Phone_API_37.0'
& $adb wait-for-device; & $adb shell getprop sys.boot_completed # 1 when booted (about a minute)
node build-android.js                                           # stage www\ + cap sync
Push-Location android; .\gradlew.bat assembleDebug --no-daemon; Pop-Location    # about 5 min the first time
& $adb install -r android\app\build\outputs\apk\debug\app-debug.apk             # -r keeps data
& $adb shell am start -n com.streamline.iptv/.MainActivity
$appPid = (& $adb shell pidof com.streamline.iptv).Trim()       # do not name it $pid: read-only in PowerShell
& $adb forward tcp:9222 localabstract:webview_devtools_remote_$appPid
curl.exe -s http://localhost:9222/json                          # the WebView page; run JS in it over its webSocketDebuggerUrl
```

Only `www\` changed (JS/CSS/HTML)? Re-run `node build-android.js` **and** rebuild/reinstall the APK: the assets are packaged into it. Java changed? Same. The process id changes after every restart: redo `pidof` + `adb forward`.

Useful commands: `& $adb shell input tap X Y`; `& $adb shell input swipe X1 Y1 X2 Y2 <ms>` (a real touch drag); `& $adb emu rotate`; `& $adb shell input keyevent KEYCODE_BACK` / `KEYCODE_HOME` / `KEYCODE_POWER`; screenshot: `& $adb shell screencap -p /sdcard/s.png; & $adb pull /sdcard/s.png tests\reports\android\s.png; & $adb shell rm /sdcard/s.png`; logs: `& $adb logcat -d | Select-String 'Capacitor|chromium|AndroidRuntime|FATAL'`.

CSS to device px (run in the WebView): `(s=>{const r=document.querySelector(s).getBoundingClientRect(),d=devicePixelRatio;return[Math.round((r.left+r.width/2)*d),Math.round((r.top+r.height/2)*d)]})('#mSettingsBtn')`. Add the WebView's top offset if the status bar does not overlay it; verify with one harmless first tap.

## Checklist (run the rows your change can affect first, then the rest)

| # | Check | How | Expect |
|---|---|---|---|
| 1 | Starts clean | install, launch | splash then the app; no `FATAL` in logcat |
| 2 | Xtream over plain HTTP | Add playlist against the mock | catalog loads through native HTTP, no CORS error |
| 3 | First-touch playback | fresh start, **real tap** on a title | plays; a scripted `play()` before the first touch is rejected (autoplay policy) |
| 4 | Overlay | tap shows/hides, double-tap left/right = -/+10 s, drag the seek bar, heart, CC | controls fade 3.5 s after playback starts |
| 5 | Fullscreen | button, then rotate (`adb emu rotate`) and rotate back | CSS fullscreen, status bar hidden; leaves on rotate-back; landscape catalog shows about six poster columns |
| 6 | Mini player | real swipe down: slow short drag springs back, long or fast drag docks | bar above the bottom nav; tap or swipe up expands; X stops |
| 7 | Back | `KEYCODE_BACK` repeatedly from settings, fullscreen, series, expanded player | peels one layer: settings, fullscreen, series, expanded to mini, mini to closed, then exits |
| 8 | Picture-in-picture | `KEYCODE_HOME` while playing | floating window with rewind / play-pause / forward; tap expands; mini bar hidden meanwhile |
| 9 | Background audio | close the PiP window or `KEYCODE_POWER` | sound continues; notification and media panel work; X stops it |
| 10 | Notification permission | first playback, Android 13+ | asked once |
| 11 | Status bar | each theme, before and after rotation | icons legible, never drawn over content |
| 12 | Safe areas and keyboard | focus the search box | keyboard does not cover it; notch/gesture bar respected |
| 13 | Scroll and hero | scroll the feed; swipe the hero | top bar hides while scrolling down; hero changes pick |
| 14 | Failures | stop the mock or play an unsupported container | error card (unsupported container about 1 s with only Close; dead stream within the 45 s start timeout, with Try again) |
| 15 | Smoothness | `dumpsys gfxinfo com.streamline.iptv` after a scroll | no sustained jank |

## Expected output

The table above filled in (pass / fail / not run + why), at least one screenshot per UI-affecting row under `tests/reports/android/` (not committed), the logcat excerpt of any error, the APK path and `versionName`, and a list of what still needs a human or hardware (Bluetooth or headset buttons, real lock screen, other Android versions). Stop the emulator and `adb forward --remove-all` when finished if you started them.
