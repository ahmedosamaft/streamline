---
name: release-build
description: "Prepare and verify a Streamline release build (version bump, LG .ipk, Android APK, Windows installer) without pushing or tagging unasked."
disable-model-invocation: true
argument-hint: new version (e.g. 1.2.1) or "rebuild current version", and which targets
---
# Release build

**Goal.** Produce verified artifacts for `${input:release:Version and targets, e.g. "1.2.1: LG, Android, Windows" or "rebuild 1.2.0: Android only"}` from a clean, tested tree, and report exactly what was built and how it was checked. **Never push. Never create or move a tag unless the maintainer's request says so**; otherwise print the exact tag command.

## Read first

[docs/BUILD-RELEASE.md](../../docs/BUILD-RELEASE.md) (prerequisites, commands, deployment, versioning, tags, troubleshooting), [docs/ANDROID.md](../../docs/ANDROID.md) (release build, device checks) and [AGENTS.md](../../AGENTS.md) (definition of done).

## Steps

1. **Preflight.** `git status` clean (or only the intended changes); on the right branch; `npm.cmd test` and `npm.cmd run test:e2e` green (and the robust files for what changed); no secrets in the diff; CI (`.github/workflows/ci.yml`) green when the branch is on GitHub (it has never run there yet). Read the open items in [docs/STATUS.md](../../docs/STATUS.md): the prefilled provider defaults must become placeholders before a public release, the LG build has not been verified on the real TV since the sprint, and there is no Android release signing key.
2. **Versions are consistent**: `package.json`, `package-lock.json` (first two `"version"` lines), `appinfo.json`, and `android/app/build.gradle` (`versionName`; **increase `versionCode` for every new Android build you will distribute**).

```powershell
$p = (Get-Content package.json -Raw | ConvertFrom-Json).version
$a = (Get-Content appinfo.json -Raw | ConvertFrom-Json).version
$g = (Select-String -Path android\app\build.gradle -Pattern 'versionName "(.+)"').Matches[0].Groups[1].Value
"package=$p appinfo=$a gradle=$g"          # all three must match
```

3. **Build only what was asked**, one at a time (they are heavy):
   - Web bundles: `node build-android.js --no-sync` stages `www\` (fast sanity check of the staging step, same as CI).
   - LG: `node build-lg-tv.js` writes `dist\lg-webos\` and `dist\com.streamline.iptv_<version>_all.ipk`. Read the last line: `(ares-package)` or `(built-in)`; `ares-package` minifies, so also run `node tests\e2e\run.js --file package-tv` (it unpacks both packagers' output and boots it from `file://`). The committed brand icons are kept (rebuilt from `icon.ico` only when missing); `git status` should stay clean.
   - Android: set `JAVA_HOME` (JDK 21) and `ANDROID_HOME`, then `node build-android.js; Push-Location android; .\gradlew.bat assembleDebug --no-daemon; Pop-Location` gives `android\app\build\outputs\apk\debug\app-debug.apk` (debug-signed). For a shrunk release build (R8 + resource shrinking) use `node tests\android\release.js [--install]`; it is signed with the **debug** key for local testing only, and a published APK needs the maintainer's own keystore (never in the repo; there is none yet, see [docs/STATUS.md](../../docs/STATUS.md)).
   - Windows: `npm.cmd run dist` (or `node node_modules\electron-builder\cli.js --win`) gives `dist\Streamline Setup <version>.exe` and the portable `dist\Streamline <version>.exe`. Close any running Streamline first.
4. **Verify each artifact**:

```powershell
Get-ChildItem dist\*.ipk, dist\*.exe, android\app\build\outputs\apk\debug\*.apk | Select-Object Name, Length, LastWriteTime
& "$env:ANDROID_HOME\build-tools\36.0.0\aapt2.exe" dump badging android\app\build\outputs\apk\debug\app-debug.apk | Select-String "package:"   # name, versionCode, versionName
& "$env:ANDROID_HOME\build-tools\36.0.0\apksigner.bat" verify --verbose android\app\build\outputs\apk\debug\app-debug.apk
Get-FileHash -Algorithm SHA256 dist\*.ipk, android\app\build\outputs\apk\debug\app-debug.apk
```

   Smoke test what you can: Android emulator install + launch (android-device-check prompt, at least `startup`, `crash` and `service`), LG `ares-install` / `ares-launch` when the TV answers (tv-remote-check prompt), Windows `node tests\robust\run.js --file electron-packaged` (the unpacked app on a throw-away profile; running the installer itself replaces an installed copy, see [BUILD-RELEASE.md](../../docs/BUILD-RELEASE.md#5-windows-electron)). State plainly what you could not test.
5. **Docs that hard-code the version** (README ipk/exe/apk names) need the new version; list them for the maintainer if README is not yours to edit.
6. **Commit** the version bump: `chore: bump to <version>` (or `release: <version>`), trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.
7. **Tag**: repo convention is one `vX.Y.Z` tag per version, force-moved to the newest commit of that version (`git tag -f -a v1.2.0 -m "Streamline v1.2.0"`). Run it only if asked; otherwise print it.

## Expected output

A table: target, artifact path, size, version (as read from the artifact), SHA-256, signed or not, smoke test result; the commit hash; the tag command (run or proposed); a list of manual follow-ups (install on TV, publish APK, update README). Copy final artifacts to the location the maintainer names, not into the repo (`dist\` is git-ignored).
