# Build, run and release

Prerequisites, commands and outputs for every target, deploying to a real LG TV, versioning and tags, and troubleshooting. Windows PowerShell throughout. For how the pieces fit together see [ARCHITECTURE.md](ARCHITECTURE.md) section 11; rules for agents are in [AGENTS.md](../AGENTS.md).

**Always use the `.cmd` shims** (`npm.cmd`, `npx.cmd`, `ares-*.cmd`): `npm.ps1` is blocked by the PowerShell execution policy. Windows PowerShell 5.1 has no `&&`; chain with `;` and `if ($?) { ... }`. Builds are heavy, run one at a time.

## Quick reference

| Target | Command | Output |
|---|---|---|
| Browser / LAN TV browser | `npm.cmd run tv-server` | `http://localhost:8787` (also `http://<pc-ip>:8787`) |
| Windows dev | `npm.cmd start` | Electron window |
| Windows installer | `npm.cmd run dist` (or `node node_modules\electron-builder\cli.js --win`) | `dist\Streamline Setup <version>.exe`, `dist\Streamline <version>.exe` (portable), `dist\win-unpacked\` |
| LG webOS | `npm.cmd run build:lg` (`node build-lg-tv.js`) | `dist\lg-webos\`, `dist\com.streamline.iptv_<version>_all.ipk` |
| Android web layer | `npm.cmd run android:sync` (`node build-android.js`; `--no-sync` stages only) | `www\`, `android\app\src\main\assets\public` |
| Android APK | `cd android; .\gradlew.bat assembleDebug --no-daemon` | `android\app\build\outputs\apk\debug\app-debug.apk` |

## 1. Prerequisites per platform

| For | You need | Notes |
|---|---|---|
| everything | Node 22 or newer, `npm.cmd install` | Capacitor CLI requires Node >= 22 (this machine has 26.13.1). `package.json` has no `engines` field |
| browser, LAN | nothing else; real Google Chrome for testing | the VS Code Simple Browser, Firefox and Safari cannot play Matroska |
| Windows | `electron` and `electron-builder` (devDependencies, both `latest`) | first build downloads Electron and NSIS tooling (needs internet); no code signing is configured, so SmartScreen may warn. macOS and Linux packages must be built on those systems (`package.json` has `mac`/`linux` targets) |
| LG webOS | webOS CLI: `npm.cmd install -g @webos-tools/cli` (3.2.6 here) | gives `ares-package`, `ares-install`, `ares-launch`, `ares-inspect`, `ares-setup-device`, `ares-novacom`, `ares-device`. Without it `build-lg-tv.js` falls back to a built-in packager. Also: the **Developer Mode** app on the TV (needs a free LG developer account) and the TV and PC on one network |
| Android | **JDK 21**, Android SDK **Platform 36** (`platforms;android-36`), **build-tools 36.0.0**, platform-tools | the generated project compiles for Java 21 (`android/app/capacitor.build.gradle`); AGP 8.13.0 and Gradle 8.14.3 come with the wrapper (downloaded on first build); `minSdk 24`, `compileSdk`/`targetSdk 36`. Android Studio installs all of it and is optional |
| Android emulator | system image `android-37.0` `google_apis_playstore` `x86_64`, AVD `Medium_Phone_API_37.0` (1080x2400, 420 dpi) | created in Android Studio's Device Manager; Windows hypervisor acceleration (WHPX) must work |

### Environment variables (set them in the same PowerShell session as the build)

A fresh shell on this machine has neither `JAVA_HOME` nor `ANDROID_HOME`, and neither `java` nor `adb` on `PATH`.

```powershell
$env:JAVA_HOME    = "$env:USERPROFILE\.jdks\jdk-21.0.13.1+2"     # any JDK 21 works
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:Path"
java -version        # prints to stderr; expect 21.x
adb version
```

`ANDROID_SDK_ROOT` is also honoured; alternatively create the git-ignored `android\local.properties` with `sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk`. Installing the SDK pieces without Android Studio (accepting the licences is your decision):

```powershell
$sdkmanager = "$env:ANDROID_HOME\cmdline-tools\latest\bin\sdkmanager.bat"
& $sdkmanager --licenses
& $sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
```

## 2. Run and develop

```powershell
npm.cmd install
npm.cmd run tv-server              # node server.js: static files, /ping, /proxy; PORT env var, default 8787
npm.cmd start                      # Electron against the working tree (no build step)
```

Open `http://localhost:8787/?mobile=1`, `?tv=1` or `?desktop=1` (see [VIBE-CODING.md](VIBE-CODING.md) for the profile setup). The server logs its LAN URLs; open one in an LG TV's web browser, or enter it in **+ Playlist > TV Companion Proxy** inside the webOS app when the provider needs a custom User-Agent or blocks cross-origin requests. Another port: `$env:PORT = 8799; node server.js`.

`server.js` listens on `0.0.0.0` with CORS `*`, and `/proxy` fetches whatever URL it is asked for: run it only on a network you trust.

## 3. LG webOS TV

### Build

```powershell
npm.cmd run build:lg
```

`build-lg-tv.js` stages the bundle (`scripts/stage-web.js`) into `dist\lg-webos\` together with `appinfo.json` and the icons, then packages it into `dist\com.streamline.iptv_<version>_all.ipk`. Read the last line of its output: `(ares-package)` or `(built-in)`. It tries `ares-package.cmd` first and **silently** falls back to the built-in Node packager if that fails. Two side effects to know: `ares-package` **minifies and merges** the sources unless told not to, and `build-lg-tv.js` **rewrites `icon.png` (80x80) and `largeIcon.png` (130x130) in the repo root** from `icon.ico` (`scripts/build-brand.js` renders the same files from the SVG masters), so check `git status` afterwards and `git restore icon.png largeIcon.png` unless you meant to change them.

For a debuggable package (readable stack traces in the Web Inspector) and to inspect an `.ipk`:

```powershell
node build-lg-tv.js; ares-package.cmd --no-minify dist\lg-webos -o dist      # overwrites the .ipk with an unminified one
ares-package.cmd --info dist\com.streamline.iptv_1.2.0_all.ipk               # -I for detail
```

> **Never verified on the TV:** the 1.2.0 split bundle (`js/*.js`, `styles/*.css`, packaged by `ares-package` with minify) had not been installed on the real TV at the time of writing because the TV was unreachable. The first time it is, if the app starts blank, try `--no-minify` or the built-in packager and check the Web Inspector console.

### Deploy to an LG TV in Developer Mode

The real TV (LG 43UA84006LB, webOS 25 = Chromium 120) is registered in the maintainer's ares configuration as device **`tv`** (192.168.1.113, port 9922; webOS TVs use the SSH user `prisoner`).

1. **On the TV (once):** install the **Developer Mode** app from the LG Content Store, sign in with the LG developer account, switch **Dev Mode Status** to ON (the TV reboots), start the app again and switch **Key Server** ON. The app shows the **remaining session time** and a 6-character **passphrase**.
2. **On the PC (once per machine):**

```powershell
ares-setup-device.cmd --list                       # is "tv" there? (also: --search finds TVs on the LAN)
ares-setup-device.cmd --add tv --info "host=192.168.1.113" --info "port=9922" --info "username=prisoner"   # or run without arguments and pick "add"
ares-novacom.cmd --device tv --getkey              # prompts for the passphrase shown on the TV (case sensitive); never write it into the repo
ares-device.cmd --device tv --system-info          # connectivity check: modelName, sdkVersion, ...
```

3. **Every time:**

```powershell
Test-NetConnection 192.168.1.113 -Port 9922        # reachable?
$v = (Get-Content appinfo.json -Raw | ConvertFrom-Json).version
ares-install.cmd --device tv "dist\com.streamline.iptv_${v}_all.ipk"
ares-launch.cmd  --device tv com.streamline.iptv
ares-inspect.cmd --device tv --app com.streamline.iptv --open      # Web Inspector in Chromium-based Chrome
ares-launch.cmd  --device tv --close com.streamline.iptv
ares-install.cmd --device tv --list                                # installed apps; --remove <id> to uninstall
```

Handy extras from the LG CLI: `ares-device.cmd -d tv -r -id com.streamline.iptv` shows CPU and memory of the running app (add `-s resource.csv -t 1` to log every second); `ares-launch.cmd --device tv --hosted <dir>` runs the files of a directory straight from the PC with auto-reload on save (it launches a separate app id, `com.sdk.ares.hostedapp`, so it neither replaces nor shares data with the installed app; not used by the maintainers so far).

**Session-expiry caveat.** Developer Mode lasts a **limited time** (the "Remain Session" field of the Developer Mode app). Open the app and press **EXTEND** while the TV is on a network and the session has not run out. If the session runs out and the TV reboots, Developer Mode is switched off and **the apps installed through it are removed**: turn it on again, re-enable Key Server, fetch the key again if SSH authentication fails, and reinstall. Developer Mode is also disabled after ten reboots without a network. A TV in standby, a changed IP address or another network typically show up as `ares-install ERR! Connection timed out`; a Key Server that is off or a stale key as an SSH or authentication error.

## 4. Android

### Build the debug APK

```powershell
# set JAVA_HOME / ANDROID_HOME first (section 1)
node build-android.js                  # deletes and re-stages www\, runs "npx cap sync android" (runs "cap add android" if android\ is missing)
Push-Location android
.\gradlew.bat assembleDebug --no-daemon      # first run downloads Gradle and dependencies: about 5 minutes
Pop-Location
# android\app\build\outputs\apk\debug\app-debug.apk  (about 4 MB, versionName from build.gradle, debug-signed)
```

Gradle runs with `org.gradle.jvmargs=-Xmx1536m` (`android/gradle.properties`); `--no-daemon` keeps memory free on a small machine. Web changes (`index.html`, `js/`, `styles/`) need `node build-android.js` **and** a rebuilt APK (the assets are packaged into it); Java, manifest or Gradle changes need the rebuild only. Verify an APK:

```powershell
& "$env:ANDROID_HOME\build-tools\36.0.0\aapt2.exe" dump badging android\app\build\outputs\apk\debug\app-debug.apk | Select-String "package:"
& "$env:ANDROID_HOME\build-tools\36.0.0\apksigner.bat" verify --verbose android\app\build\outputs\apk\debug\app-debug.apk
```

Only debug-signed APKs are produced: there is no release keystore (the `release` build type has no signing config). If one is set up, keep the keystore and its passwords outside the repo.

### Emulator and device

```powershell
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
& "$env:ANDROID_HOME\emulator\emulator.exe" -list-avds                       # Medium_Phone_API_37.0  (use exactly this name)
Start-Process "$env:ANDROID_HOME\emulator\emulator.exe" -ArgumentList '-avd','Medium_Phone_API_37.0'
& $adb wait-for-device; & $adb shell getprop sys.boot_completed             # 1 when booted (about a minute)
& $adb install -r android\app\build\outputs\apk\debug\app-debug.apk         # -r keeps the app data
& $adb shell am start -n com.streamline.iptv/.MainActivity
& $adb logcat -d | Select-String 'Capacitor|chromium|AndroidRuntime|FATAL'
& $adb emu rotate                                                            # rotate the emulator
& $adb emu kill                                                              # stop it
```

On a phone: enable USB debugging and run `adb devices` then the same `install -r`; or copy the APK to the phone and allow **Install unknown apps** for your file manager. From Android Studio: `npm.cmd run android:open` (`npx cap open android`), pick the device, **Run**. The emulator reaches the PC's loopback at `10.0.2.2` (for example the preview server at `http://10.0.2.2:8787`). Remote DevTools and the full checklist: [VIBE-CODING.md](VIBE-CODING.md) and the android-device-check prompt.

## 5. Windows (Electron)

```powershell
npm.cmd run dist          # electron-builder for the host OS; on Windows: NSIS installer + portable exe (package.json "build")
```

About 2 to 3 minutes; close a running Streamline first or the installer cannot be overwritten. Output in `dist\`: `Streamline Setup <version>.exe`, `Streamline <version>.exe`, `win-unpacked\Streamline.exe`. `package.json` `build.files` must keep listing `main.js`, `preload.js`, `index.html`, `styles/**/*`, `js/**/*`, `icon.ico` and `package.json` (`styles/` and `js/` were missing once, see commit `127aa10`: the packaged app could not load its scripts and styles); hls.js and mpegts.js ship as production dependencies. Logs: `%APPDATA%\Streamline\logs\streamline.log`.

## 6. Versioning and tags

The version is **1.2.0** and lives in:

| File | Field |
|---|---|
| `package.json` | `version` |
| `package-lock.json` | the first two `"version"` lines (root package) |
| `appinfo.json` | `version` (also names the `.ipk`: `com.streamline.iptv_<version>_all.ipk`) |
| `android/app/build.gradle` | `versionName` and `versionCode` (currently `2`; raise it for every APK you distribute) |

README.md quotes file names with the version; update them when you bump.

**Tag convention.** One tag `vX.Y.Z` per version. While a version is being iterated, **the tag is force-moved to the newest commit of that version** after every commit, not a new tag per commit. The maintainers used `git tag -f -a v1.2.0 -m "Streamline v1.2.0"` (`v1.1.0` is annotated that way; `v1.0.0` and the current `v1.2.0` are lightweight; either works, keep one style). State at the time of writing (`git tag -l`, `git log --decorate`): `v1.0.0` at `70a3f5f` (also `origin/master`), `v1.1.0` at `427a576`, `v1.2.0` at `4e6e3a2` (the in-app mini player commit); later commits (test tooling, brand) are not under it yet, and the local `origin/master` ref is still `70a3f5f` (`v1.0.0`), i.e. nothing since has been pushed.

```powershell
git log --oneline --decorate -n 15      # where is the tag?
git tag -f -a v1.2.0 -m "Streamline v1.2.0"        # move it to HEAD (only when the maintainer asked)
git tag -a v1.3.0 -m "Streamline v1.3.0"           # a new version: bump the files above first
```

Agents do not move tags and never push unless the task says so. Release checklist: the release-build prompt (`.github/prompts/release-build.prompt.md`).

## 7. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `npm.ps1 cannot be loaded because running scripts is disabled` | use `npm.cmd` / `npx.cmd` / `ares-*.cmd` |
| `The token '&&' is not a valid statement separator in this version` | Windows PowerShell 5.1: use `;` and `if ($?) { ... }` |
| `Cannot overwrite variable PID` | `$pid` is read-only; name your variable `$appPid` |
| `ares-install ERR! Connection timed out` | TV in standby or off the network, IP changed (`ares-setup-device.cmd --search`), Key Server off, Developer Mode session expired (see section 3) |
| `ares-install`: authentication or key error | fetch the key again: `ares-novacom.cmd --device tv --getkey` with the current passphrase |
| LG app starts blank | open `ares-inspect`; compare with a `--no-minify` or built-in package; check the Chromium 120 limit (no newer JS/CSS features) |
| `build-lg-tv.js` says `(built-in)` | `ares-package` failed or is missing (`ares-package.cmd --version`); the output is valid but unminified |
| `git status` shows `icon.png`, `largeIcon.png` modified after a TV build | `build-lg-tv.js` regenerates them from `icon.ico`; `git restore icon.png largeIcon.png` |
| `JAVA_HOME is not set` or `Unsupported class file major version` | wrong or missing JDK: use JDK 21 and set `JAVA_HOME` in the same session |
| `SDK location not found` | set `ANDROID_HOME`, or create `android\local.properties` (`sdk.dir=...`) |
| `Failed to install the following Android SDK packages` / licence errors | install Platform 36 and build-tools 36.0.0 with `sdkmanager`, accept the licences |
| Gradle out of memory or the machine freezes | close other apps; keep `--no-daemon`; `org.gradle.jvmargs` is `-Xmx1536m` |
| `cap sync` cannot find the web assets directory (`www`) | run `node build-android.js` (it stages `www\` first), not `npx cap sync` alone |
| The installed app still shows the old UI | rebuild the APK after `node build-android.js`, then `adb install -r` |
| `emulator -avd Medium_Phone` fails | the AVD id is `Medium_Phone_API_37.0` (`emulator -list-avds`) |
| `adb` is not recognised | add `$env:ANDROID_HOME\platform-tools` to `Path` or call it by full path |
| `adb pull` prints an error record but works | PowerShell treats its stderr progress line as an error; check the file |
| Android: playback does not start from a script, works after a tap | the first real touch is needed on a fresh process; use `adb shell input tap` |
| Android: catalog loads but streams fail | try `"CapacitorHttp": { "enabled": false }` in `capacitor.config.json` and sync again (then CORS/proxy apply) |
| Electron build fails to overwrite the installer | close the running app; delete `dist\win-unpacked` if locked |
| Electron: new Electron or builder behaves differently | both are `latest` in `package.json`; check `node_modules\electron\package.json` |
| Login works in the app but streams answer HTML/503, or a second client breaks the first | the IPTV account allows one simultaneous connection: close other players |
| Port 8787 already in use | another `server.js` is running (`Get-NetTCPConnection -LocalPort 8787`), or set `$env:PORT` |

> **Planned / in-flight:** the player work hardens `server.js` (PORT=0 for a free port, gzip/ETag/cache headers, proxy timeouts and size caps) and edits `scripts/stage-web.js`; the Android work may change Gradle or the manifest. Refresh sections 2, 3 and 4 after merging.
