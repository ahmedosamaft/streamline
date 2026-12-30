# Build, run and release

Prerequisites, commands and outputs for every target, deploying to a real LG TV, versioning and tags, CI and troubleshooting. Windows PowerShell throughout. For how the pieces fit together see [ARCHITECTURE.md](ARCHITECTURE.md) section 11; Android details are in [ANDROID.md](ANDROID.md); tests are in [TESTING.md](TESTING.md); rules for agents are in [AGENTS.md](../AGENTS.md).

**Always use the `.cmd` shims** (`npm.cmd`, `npx.cmd`, `ares-*.cmd`): `npm.ps1` is blocked by the PowerShell execution policy. Windows PowerShell 5.1 has no `&&`; chain with `;` and `if ($?) { ... }`. Builds are heavy, run one at a time.

## Quick reference

| Target | Command | Output |
|---|---|---|
| Browser / LAN TV browser | `npm.cmd run tv-server` (same-origin LAN server; `npm.cmd run tv-server:companion` adds `--allow-cross-site` for the TV Companion Proxy) | `http://localhost:8787` (also `http://<pc-ip>:8787`) |
| Windows dev | `npm.cmd start` | Electron window |
| Windows installer | `npm.cmd run dist` (or `node node_modules\electron-builder\cli.js --win`) | `dist\Streamline Setup <version>.exe`, `dist\Streamline <version>.exe` (portable), `dist\win-unpacked\`; check it with `node tests\robust\run.js --file electron-packaged` ([section 5](#5-windows-electron)) |
| LG webOS | `npm.cmd run build:lg` (`node build-lg-tv.js`) | `dist\lg-webos\`, `dist\com.streamline.iptv_<version>_all.ipk` |
| Android web layer | `npm.cmd run android:sync` (`node build-android.js`; `--no-sync` stages only) | `www\`, `android\app\src\main\assets\public` |
| Android APK | `cd android; .\gradlew.bat assembleDebug --no-daemon` | `android\app\build\outputs\apk\debug\app-debug.apk` |

## 1. Prerequisites per platform

| For | You need | Notes |
|---|---|---|
| everything | Node 22 or newer, `npm.cmd install` | Capacitor CLI requires Node >= 22 (this machine has 26.13.1). `package.json` has no `engines` field |
| browser, LAN | nothing else; real Google Chrome for testing | the VS Code Simple Browser, Firefox and Safari cannot play Matroska |
| Windows | `electron` and `electron-builder` (devDependencies, both `latest`: 45.5.0 and 26.18.0 when the package was last verified) | the first build downloads Electron and the NSIS tooling (needs internet; later builds run from the tool caches, see section 5); no code signing is configured, so SmartScreen may warn. macOS and Linux packages must be built on those systems (`package.json` has `mac`/`linux` targets) |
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
npm.cmd run tv-server              # node server.js: allow-listed static files, /ping, hardened /proxy; default port 8787 (--port=0 = a free one)
npm.cmd run tv-server:companion    # the same with --allow-cross-site: what the TV Companion Proxy setting of the webOS/Android app needs
npm.cmd start                      # Electron against the working tree (no build step)
```

Open `http://localhost:8787/?mobile=1`, `?tv=1` or `?desktop=1` (see [VIBE-CODING.md](VIBE-CODING.md) for the profile setup). The server logs its LAN URLs and, one line each, the security settings in force (loopback targets, cross-site callers, extra Host names) and what set them; open a LAN URL in an LG TV's web browser (same origin: no setting needed), or enter it in **+ Playlist > TV Companion Proxy** inside the webOS app when the provider needs a custom User-Agent or blocks cross-origin requests (start `tv-server:companion` for that). Another port: `node server.js --port=8799`.

`server.js` listens on `0.0.0.0` by default (`--host=127.0.0.1` keeps it on this machine). Its `/proxy` is guarded: it always refuses link-local, multicast, reserved and cloud-metadata targets and the server itself, re-checks every redirect and the resolved address, answers 403 to cross-site browsers and unknown Host names, accepts only GET/HEAD/OPTIONS and sends no CORS headers by default. **Every setting is a command-line flag and an environment variable**; a flag wins over its variable, `--flag=false` turns a switch off, an unknown option is refused (exit code 2, with a "did you mean" hint) and `node server.js --help` lists them. The flags read the same in cmd, PowerShell and a Unix shell, so nobody needs `$env:` syntax:

| Flag | Variable | Effect |
|---|---|---|
| `--port=N` | `PORT` | listen port (default 8787; `0` picks a free one) |
| `--host=ADDRESS` | `HOST` | bind address (default `0.0.0.0`) |
| `--allow-loopback` | `PROXY_ALLOW_LOOPBACK=1` | allow targets on `127.0.0.0/8` and `::1` (a mock provider on this PC, or an IPTV server on the same machine) |
| `--allow-cross-site` | `PROXY_ALLOW_CROSS_SITE=1` | accept cross-site callers and send `Access-Control-Allow-Origin: *`: **needed by the "TV Companion Proxy" setting of the webOS and Android apps**, which call the server from `file://` or `http://localhost` |
| `--allowed-hosts=a,b` | `PROXY_ALLOWED_HOSTS=a,b` | more Host names accepted on `/proxy` (a DNS name of this PC that does not end in `.localhost`, `.local`, `.lan`, `.home`, `.home.arpa`, `.internal` or `.localdomain`) |
| (none) | `PROXY_TIMEOUT_MS`, `PROXY_MAX_BYTES` | upstream timeout (25000) and buffered-response cap (80 MB) |

```powershell
npm.cmd run tv-server:companion                                    # the TV Companion Proxy flow (node server.js --allow-cross-site)
node server.js --allow-loopback --allowed-hosts=nas.example.com    # a provider on this PC and one more Host name
```

Even guarded, run the server only on a network you trust. A Companion address typed into the app may omit `http://` and may end in `/proxy`: the app normalises it ([ARCHITECTURE.md](ARCHITECTURE.md) section 7).

## 3. LG webOS TV

### Build

```powershell
npm.cmd run build:lg
```

`build-lg-tv.js` stages the bundle (`scripts/stage-web.js`) into `dist\lg-webos\` together with `appinfo.json` and the icons, then packages it into `dist\com.streamline.iptv_<version>_all.ipk`. Read the last line of its output: `(ares-package)` or `(built-in)`. It tries `ares-package.cmd` first and falls back to the built-in Node packager if that fails (set `$env:STREAMLINE_PACKAGER = 'ares'` to fail instead, `'builtin'` to never call `ares-package`; `$env:STREAMLINE_DIST_DIR` moves the output away from `.\dist`, which the tests use). Things to know: `ares-package` **minifies and merges** the sources unless told not to, and the build **keeps the committed brand icons** `icon.png` (80x80) and `largeIcon.png` (130x130) (`scripts/build-brand.js` renders them from `assets/brand/*.svg`); it rebuilds them from `icon.ico` only when one is missing, so `git status` should stay clean. `node tests\e2e\run.js --file package-tv` builds the package with both packagers, unpacks it in pure Node and boots it from `file://`.

For a debuggable package (readable stack traces in the Web Inspector) and to inspect an `.ipk`:

```powershell
node build-lg-tv.js; ares-package.cmd --no-minify dist\lg-webos -o dist      # overwrites the .ipk with an unminified one
ares-package.cmd --info dist\com.streamline.iptv_1.2.0_all.ipk               # -I for detail
```

> **Verified on the TV (4 December 2026):** the 1.2.0 split bundle (`js/*.js`, `styles/*.css`, packaged by `ares-package` with minify) installs and starts on the real TV (webOS 25, Chromium 120) with no console message. If a later build starts blank, try `--no-minify` or the built-in packager and check the Web Inspector console.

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

Handy extras from the LG CLI: `ares-device.cmd -d tv -r -id com.streamline.iptv` shows CPU and memory of the running app (add `-s resource.csv -t 1` to log every second); `ares-launch.cmd --device tv --running` lists the running apps; `ares-inspect.cmd --device tv --app com.streamline.iptv` without `--open` prints `http://localhost:<port>/devtools/...` and keeps the tunnel open, so a script can read the TV page: `'<JS expression>' | node tests\android\cdp.js <port>` (read-only probes such as `Platform.profile`, `performance.getEntriesByType('paint')`, `uiLogs`; `Page.captureScreenshot` through the same client shows the UI, but the video layer comes out white). Do not drive a TV that someone is watching, and remember the account allows one stream. `ares-launch.cmd --device tv --hosted <dir>` runs the files of a directory straight from the PC with auto-reload on save (it launches a separate app id, `com.sdk.ares.hostedapp`, so it neither replaces nor shares data with the installed app; not used by the maintainers so far).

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

Only debug-signed APKs are produced by `assembleDebug`, and there is no release keystore in the repo. The `release` build type is shrunk with R8 and resource shrinking (`minifyEnabled true`, `shrinkResources true`, keep rules for the two own plugins) and is unsigned; `node tests\android\release.js [--install] [--inspectable]` builds it, signs it with the **debug** key for a local test and reports the size (details in [ANDROID.md](ANDROID.md#release-build-r8)). A published APK needs its own keystore, kept outside the repo.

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

On a phone: enable USB debugging and run `adb devices` then the same `install -r`; or copy the APK to the phone and allow **Install unknown apps** for your file manager. From Android Studio: `npm.cmd run android:open` (`npx cap open android`), pick the device, **Run**. The emulator reaches the PC's loopback at `10.0.2.2` (for example the preview server at `http://10.0.2.2:8787`); `adb reverse tcp:9333 tcp:9333` makes the device's `localhost:9333` reach this PC (the mock provider). Remote DevTools, the device scenarios (`node tests\android\run.js list`) and the full checklist: [ANDROID.md](ANDROID.md) and the android-device-check prompt.

## 5. Windows (Electron)

```powershell
npm.cmd run dist                                          # electron-builder for the host OS; on Windows: NSIS installer + portable exe (package.json "build")
node node_modules\electron-builder\cli.js --win --dir     # only dist\win-unpacked\ (about 25 s): enough to test the package
node tests\robust\run.js --file electron-packaged         # smoke-test dist\win-unpacked\Streamline.exe (about 30 s, see TESTING.md)
```

Close a running Streamline first or the installer cannot be overwritten. Output in `dist\` (1.2.0, measured on 30 November 2026):

| File | Size | What it is |
|---|---|---|
| `Streamline Setup 1.2.0.exe` (+ `.blockmap`) | 122.0 MB | NSIS one-click installer, per user (`%LOCALAPPDATA%\Programs\Streamline`) |
| `Streamline 1.2.0.exe` | 111.0 MB | portable: unpacks itself into `%TEMP%` on every start, hands its arguments (`--user-data-dir=...`) to the app and removes the files on exit |
| `win-unpacked\Streamline.exe` | 250 MB (the folder: 73 files, 359 MB) | the unpacked app; its `resources\app.asar` is 1.3 MB |

**Tools and offline builds** (Windows 10.0.26200, Node 26.13.1, `electron` 45.5.0 = Chromium 156, `electron-builder` 26.18.0): a full build takes 2.5 to 3 minutes once the tool caches are warm (`%LOCALAPPDATA%\electron\Cache` holds the Electron zip, `%LOCALAPPDATA%\electron-builder\Cache` NSIS 3.0.4.1, nsis-resources 3.4.1 and 7zip) and then needs no network. It needs no code-signing tool and no symlink privilege either: with no certificate configured electron-builder only says "signing is skipped" and never downloads `winCodeSign`, so there was nothing to work around. It warns "author is missed in the package.json": the version info of `Streamline.exe` then keeps Electron's company name (`GitHub, Inc.`; the installer and the portable exe show none), the product name, version (`1.2.0`) and copyright are right.

**What is inside `app.asar`** (38 files): `main.js`, `preload.js`, `index.html`, `icon.ico`, `package.json`, `js/**` (`js/core/*` included: `main.js` requires `./js/core/redact.js`), `styles/**` and, from `node_modules`, only what the page loads at run time (the `playback-libs` block of `index.html`): `hls.js/dist/hls.min.js` and `mpegts.js/dist/mpegts.js`, with the `package.json` and `LICENSE` of both. The libraries load lazily from `file://` inside the archive (Electron reads asar paths for the renderer too). `build.files` lists the app files plus four negated patterns for `node_modules`: electron-builder adds the production dependencies by itself and (as read in its `fileMatcher`) applies **only the negated patterns** of `files` to them, so a later positive pattern does not bring a file back; the exclusions are written for the files inside a package (`!node_modules/<package>/**`). Without them the package carried the three Capacitor plugin packages with their Android Gradle build folders (Android builds write those into `node_modules`: about 3,800 files in `app.asar.unpacked`, some paths longer than MAX_PATH once installed), and the sources, source maps and unused builds of hls.js and mpegts.js: 24 MB of asar and 5,500 entries instead of 1.3 MB and 46. `package.json` `build.files` must also keep listing `styles/**/*` and `js/**/*` (they were missing once, see commit `127aa10`: the packaged app could not load its scripts and styles). A production dependency that `main.js` itself will need one day goes into the first negated pattern (`!(hls.js|mpegts.js|<it>)`) and into `PACKAGED_MODULES` of `tests/robust/electron-packaged.test.js`.

**Icon.** `icon.ico` has seven PNG frames (16, 24, 32, 48, 64, 128, 256 px; the small ones are the five-bar variant). The first version of the new brand icon had every frame but the 256 px one cropped to a dark corner (the frames were rendered concurrently on one page); `scripts/build-brand.js` renders them one at a time now and `tests/unit/brand-icon.test.js` reads the pixels of every frame. The icon resource of `Streamline.exe`, of the installer and of the portable exe is pixel-for-pixel that 256 px frame (read back through the Windows API).

**What the package test does and does not cover.** `electron-packaged.test.js` launches `dist\win-unpacked\Streamline.exe` with Playwright on a throw-away profile (never `%APPDATA%\Streamline`) against the mock provider: the file check of `app.asar`, the executable's version and icon, the window, the preload bridge, lazy library loading from the archive, login, catalog, search, playback, the log and disk cache without credentials, a relaunch with the provider blocked, a relaunch without IndexedDB, and a clean exit of every process ([TESTING.md](TESTING.md)). It does **not** run the installer: the installer and the real app share the app id `com.streamline.iptv`, so installing a test build replaces (and uninstalling removes) the copy a user has installed. Inspect the installer and the portable exe with 7-Zip instead, which opens both as a 7z archive of the app (the electron-builder cache has `7za.exe`):

```powershell
$z = (Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache\7zip@1.0.0" -Recurse -Filter 7za.exe | Select-Object -First 1).FullName
& $z l "dist\Streamline Setup 1.2.0.exe"                                   # the file list: Streamline.exe, locales, resources\app.asar, no app.asar.unpacked
& $z e -o"tests\.cache\pkg-check" -y "dist\Streamline 1.2.0.exe" resources\app.asar; (Get-FileHash tests\.cache\pkg-check\app.asar).Hash   # the same hash as dist\win-unpacked\resources\app.asar
```

On 30 November the `app.asar` inside the installer and inside the portable exe was byte-identical to the unpacked one, and the portable exe, started by hand with `--user-data-dir` and `--remote-debugging-port` (and `TEMP` pointed into the checkout), opened its window from its unpacked `resources\app.asar` and answered like the unpacked app. The first start of a fresh build takes 15 to 20 seconds (most likely Windows Defender scanning the new 250 MB executable); the next ones 1 to 3.

Logs and the catalog cache live in the user data folder (`%APPDATA%\Streamline\logs\streamline.log`, `catalog-cache.json` with the Xtream password protected by Windows DPAPI); `--user-data-dir=<folder>` moves both.

## 6. Versioning and tags

The version is **1.2.0** and lives in:

| File | Field |
|---|---|
| `package.json` | `version` |
| `package-lock.json` | the first two `"version"` lines (root package) |
| `appinfo.json` | `version` (also names the `.ipk`: `com.streamline.iptv_<version>_all.ipk`) |
| `android/app/build.gradle` | `versionName` and `versionCode` (currently `2`; raise it for every APK you distribute) |

README.md quotes file names with the version; update them when you bump.

**Tag convention.** One tag `vX.Y.Z` per version. While a version is being iterated, **the tag is force-moved to the newest commit of that version** after every commit, not a new tag per commit. The maintainers used `git tag -f -a v1.2.0 -m "Streamline v1.2.0"` (`v1.1.0` is annotated that way; `v1.0.0` and the current `v1.2.0` are lightweight; either works, keep one style). State at the time of writing (`git tag -l`, `git log --decorate`): `v1.0.0` at `70a3f5f` (also `origin/master`), `v1.1.0` at `427a576`, `v1.2.0` at `4e6e3a2` (the in-app mini player commit); later commits (brand, test tooling, the overnight quality sprint) are not under it yet, and the local `origin/master` ref is still `70a3f5f` (`v1.0.0`), i.e. nothing since has been pushed ([STATUS.md](STATUS.md)).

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
| LG app starts blank | open `ares-inspect`; compare with a `--no-minify` or built-in package; check the Chromium 120 limit (no newer JS/CSS features); the `playback-libs` paths must point at `vendor/` in the staged `index.html` |
| `build-lg-tv.js` says `(built-in)` | `ares-package` failed or is missing (`ares-package.cmd --version`); the output is valid but unminified |
| `git status` shows `icon.png` / `largeIcon.png` modified | something regenerated them: `scripts/build-brand.js` on purpose, or an old checkout of `build-lg-tv.js` (the current one only rebuilds a missing icon from `icon.ico`); `git restore icon.png largeIcon.png` unless the brand changed |
| `stage-web: index.html no longer references node_modules/...` | the `playback-libs` JSON block in `index.html` and `LIBRARIES` in `scripts/stage-web.js` drifted apart; they must name the same two paths |
| `/proxy` answers 403 `Proxy refused: ...` | the guard refused the caller or the target; the message says which: `--allow-cross-site` (`npm.cmd run tv-server:companion`, for the TV Companion Proxy), `--allow-loopback` (a provider on this PC), `--allowed-hosts=<name>` (unusual Host name); the variables `PROXY_ALLOW_CROSS_SITE`, `PROXY_ALLOW_LOOPBACK`, `PROXY_ALLOWED_HOSTS` do the same. In the app a bare "Failed to fetch" with a Companion address set is reported as "Could not reach the proxy at ..." |
| `npm test` runs nothing or fails on the glob | `node --test "tests/unit/**/*.test.js"` needs Node 22 or newer |
| e2e or perf cannot start the browser | install Google Chrome: the harness launches `channel: 'chrome'` |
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
| `electron-packaged` test: "the package is stale or incomplete" | `dist\` was built from other files than the checkout under test (an edit since the build, or another branch): `npm.cmd run dist` again |
| `electron-packaged` test: `electron.launch: Timeout` or no window | the app dies before it opens a window, usually because a file the main process requires is missing from `app.asar` (run the test's first case, it names it) or a package it needs was excluded from `node_modules` by `build.files`; start `dist\win-unpacked\Streamline.exe` from a terminal to see the error |
| the package has thousands of files, an `app.asar.unpacked` folder, or the installer fails on a long path | the negated `node_modules` patterns of `build.files` are gone (section 5): the Capacitor plugin build folders ride along |
| Login works in the app but streams answer HTML/503, or a second client breaks the first | the IPTV account allows one simultaneous connection: close other players |
| Port 8787 already in use | another `server.js` is running (`Get-NetTCPConnection -LocalPort 8787`), or use `--port=8799` (or `$env:PORT`) |

## 8. CI

`.github/workflows/ci.yml` runs on pushes to `master`/`main` and on pull requests (Node 22, `ELECTRON_SKIP_BINARY_DOWNLOAD=1`): **unit** (`npm ci`, `npm test`, `node build-android.js --no-sync`, `node build-lg-tv.js` with the built-in packager) and **e2e** (`npm run test:e2e` on the runner's Chrome; `tests/reports/` is uploaded when it fails). Gradle, Electron packaging, the robust and perf suites and the device scenarios are not in CI; run them locally before a release ([TESTING.md](TESTING.md), [ANDROID.md](ANDROID.md)). The workflow has not run on GitHub yet because nothing has been pushed: expect to fix what the Linux runner finds on its first run ([STATUS.md](STATUS.md)).
