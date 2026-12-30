---
name: android-device-check
description: "Verify a Streamline change on the Android emulator (or a phone) with the tests/android tooling: real touch, rotation, Back, picture-in-picture, background playback, crash and memory handling."
disable-model-invocation: true
argument-hint: what changed, so the right checks run first (or "full pass")
---
# Android device check

**Goal.** Prove `${input:change:What changed, or "full pass"}` works in the real Android WebView, not just in a desktop browser. Things only a device shows: autoplay policy, CSS fullscreen, native HTTP, hardware Back, rotation, status bar, picture-in-picture, background audio, renderer crashes and memory pressure.

## Read first

- [docs/ANDROID.md](../../docs/ANDROID.md) (native layer map, crash and memory handling, device tooling, matrix procedure, pitfalls) and [docs/BUILD-RELEASE.md](../../docs/BUILD-RELEASE.md) (Android prerequisites, build, emulator).
- [.github/instructions/android.instructions.md](../instructions/android.instructions.md) and [mobile.instructions.md](../instructions/mobile.instructions.md); [docs/VIBE-CODING.md](../../docs/VIBE-CODING.md) "Pitfalls that burned us".

## Rules

- Content comes from the **mock provider** (`node tests\mock\xtream-server.js --port 9333 --size default`, account `demo`/`demo`; scenarios expose it with `adb reverse`, the emulator also reaches the PC at `10.0.2.2`). Never type a real password, never leave a real account logged in, never stream a real account in parallel (usually one connection allowed).
- If a human is using the emulator, do not disturb it. Scenarios restore display size, font scale, rotation, theme, animations and navigation mode even when they fail.
- Do not hard-code coordinates: the emulator is 1080x2400 at 420 dpi, so **device px = CSS px x 2.625**. Read element rects through CDP and convert (`dev.tapElement(page, selector)` does it).

## Setup (PowerShell)

```powershell
$env:JAVA_HOME = "$env:USERPROFILE\.jdks\jdk-21.0.13.1+2"       # any JDK 21
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:Path = "$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:Path"
emulator -list-avds                                             # use this exact name: Medium_Phone_API_37.0
Start-Process "$env:ANDROID_HOME\emulator\emulator.exe" -ArgumentList '-avd','Medium_Phone_API_37.0'
adb wait-for-device; adb shell getprop sys.boot_completed       # 1 when booted (about a minute)
node build-android.js                                           # stage www\ + cap sync
Push-Location android; .\gradlew.bat assembleDebug --no-daemon; Pop-Location    # about 5 min the first time
adb install -r android\app\build\outputs\apk\debug\app-debug.apk                 # -r keeps data
node tests\mock\xtream-server.js --port 9333 --size default     # in a second shell
node tests\android\run.js list                                  # the scenarios
```

Only `www\` changed (JS/CSS/HTML)? Re-run `node build-android.js` **and** rebuild/reinstall the APK: the assets are packaged into it. Java changed? Same. The WebView's process id changes after every restart; the helpers redo the DevTools forward for you (`await dev.page()`).

## Scenarios (run the ones your change can affect first)

| Changed | Run |
|---|---|
| anything at startup, splash, theme, `index.html`, `MainActivity` / the WebView client | `node tests\android\run.js launch` (white flashes), `splash` (the splash waits for the first paint while every poster fails), `startup --runs=5` |
| player, notification, PiP, background playback, `PlaybackService` / `PlaybackPlugin` | `service`, `back`, then the manual rows 3 to 9 below |
| renderer recovery, memory, leaks, `ShellPlugin`, `Core.Memory` | `crash` (sections A to L; `--only=A,B`), `memory`, `cycles`, `huge`, `posters`, `dev.trimMemory('RUNNING_CRITICAL')` and look for "Low memory" log lines |
| native HTTP / CORS | `http` |
| a poster or image host that is slow or blocked | `poster-host` (a title must still start), `posters` (big pictures: renderer memory) |
| layout, safe areas, fonts, orientation | `matrix` (`--only=sizes,fonts,themes,nav,cutouts,anim`, `--quick`) or the axes by hand: `dev.setFontScale(1.3)`, `dev.rotate(1)`, `dev.setNavigation('threeButton')`, `dev.setCutout('double')` |
| cold-start speed | `trace` (the `Startup` marks) and `ab --a=old.apk --b=new.apk --pairs=6` |
| plugins, R8 / release | `node tests\android\release.js --install --inspectable`, then `plugins` |

`crash` section G (rotation spam) is known flaky under heavy host load (section K, split-screen, failed when the 20 s mock title ended early on a resumed position; `app.playFirst` now prevents that), and after heavy `wm` size/density churn the emulator's graphics backend (gfxstream) can crash: restart the emulator and re-run the single section (`--only=G`) before calling it a regression. Memory numbers are only comparable on a quiet host.

Reports and screenshots go to `%TEMP%\sl-android` (or `--out=dir`); a non-zero exit means a failed check or a crash/ANR in logcat.

## Manual checklist (rows the scenarios do not cover; use `adb shell input tap/swipe/keyevent` for real input)

| # | Check | How | Expect |
|---|---|---|---|
| 1 | Starts clean | install, launch | splash then the app; no white flash; no `FATAL` in logcat |
| 2 | Xtream over plain HTTP | Add playlist against the mock | catalog loads through native HTTP, no CORS error |
| 3 | First-touch playback | fresh start, **real tap** on a title | plays; a scripted `play()` before the first touch is rejected (autoplay policy) |
| 4 | Overlay | tap shows/hides, double-tap left/right = -/+10 s, drag the seek bar, heart, CC | controls fade 3.5 s after playback starts |
| 5 | Fullscreen | button, then `adb emu rotate` and back | CSS fullscreen, status bar hidden; leaves on rotate-back; landscape catalog shows about six poster columns |
| 6 | Mini player | real swipe down (`input swipe` with a duration): a slow short drag springs back, a long or fast drag docks | bar above the bottom nav; tap or swipe up expands; X stops; rotating keeps it docked |
| 7 | Back | `KEYCODE_BACK` repeatedly from settings, fullscreen, series, expanded player | peels one layer: settings, fullscreen, expanded player to mini bar, series page, bar closed, then the app is parked (task moved to the back, activity kept; scenario `back` checks the last steps) |
| 8 | Picture-in-picture | `KEYCODE_HOME` while playing | floating window with rewind / play-pause / forward; tap expands; mini bar hidden meanwhile |
| 9 | Background audio | close the PiP window or `KEYCODE_POWER` | sound continues; notification and media panel work; X stops it |
| 10 | Notification permission | first playback, Android 13+ | asked once |
| 11 | Status bar | each theme, before and after rotation | icons legible, never drawn over content |
| 12 | Safe areas and keyboard | focus the search box | keyboard does not cover it; notch/gesture bar respected |
| 13 | Scroll and hero | scroll the feed; swipe the hero | top bar hides while scrolling down; hero changes pick |
| 14 | Failures | stop the mock or play an unsupported container | error card (unsupported container about 1 s with only Close; dead stream within the 45 s start timeout, with Try again) |
| 15 | Smoothness | `adb shell dumpsys gfxinfo com.streamline.iptv` after a scroll | no sustained jank |

## Expected output

The scenario results (PASS/FAIL lines and report paths) and the manual table filled in (pass / fail / not run + why), at least one screenshot per UI-affecting row (`%TEMP%\sl-android`, not committed), the logcat excerpt of any error, the APK path and `versionName`, and a list of what still needs a human or hardware (Bluetooth or headset buttons, real lock screen, other Android versions, other device shapes: [matrix procedure](../../docs/ANDROID.md#device-matrix-procedure)). Stop the emulator and `adb forward --remove-all` when finished if you started them.
