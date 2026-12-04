# Status and handoff

A living page: where the project stands, how that is verified, what is still open (in priority order) and how to pick the work up again. Update it in the same commit as the change that moves an item (move it from "open" to "done", change a count, add a branch). Written at the end of the overnight quality sprint (30 November 2026 by the host's clock) and brought up to date on 4 December 2026 after round 2 (the TV bars and History rows that fit, the Windows package, Android round 2, the performance gates, the TV monkey fix, the Next episode button, the reconnect, the final build on the TV): `master` has every sprint and round-2 branch merged, version **1.2.0**. Entry point for agents: [AGENTS.md](../AGENTS.md).

**In one paragraph.** The shared web app, the Electron app and the Android app are in good shape and heavily tested against a synthetic provider (and, by hand, against the owner's real one, including the packaged LG bundle from `file://` and the new Next episode flow); the final LG `.ipk` is installed on the real TV and runs (4 December 2026: first contentful paint 1.2 s, no console message, a real 1080p episode resumed from the remote plays at 60 fps); the remote-control pass on it is still open. The data layer, design system, player and server hardening, Android native hardening, the whole test harness and the performance work are merged, and **every performance gate is met** on a quiet host (Chrome with a CPU throttle, not the real panel); one mobile cell is thin (warm first cards +5 ms). What is left is the real TV and a physical phone, and a few release chores (the prefilled provider defaults, a signing key, the first remote CI run).

## What is done, by area

| Area | State | Read |
|---|---|---|
| Data layer (`js/core/*`, 11 modules) | extracted from `app.js`, unit-tested with golden masters of the old code: typed, never-throwing storage with quota eviction and a retired-keys registry; indexed search with Arabic folding and typo tolerance; refresh policy (`Core.Refresh`: source check, 4 h staleness, 10-minute back-off per section, partial refreshes, `catalog:refresh-failed`; a saved M3U catalog is never refreshed in the background); provider `added` times for the NEW badge; memory governor (`memory:low`); one shared credential redactor | [ARCHITECTURE.md](ARCHITECTURE.md) sections 3, 4 and 6 |
| Design system | tokens and six themes with original names and a migration of the old keys, `UI` kit, generated poster fallbacks, `fx-lite` rendering profile with the "Visual effects" setting, static TV focus ring, `::backdrop` variables that work on Chromium 120, WCAG contrast tests per theme, new brand assets and Android icons | [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) |
| Player and network | play generations, the start/stall supervisor, **a failed stream asked for again (5 attempts, 3 s apart, resuming where it stopped) before the error card**, lazy hls.js/mpegts.js, abortable network layer, the safety net (boot guard card, offline banner), TV Companion Proxy flow with address and subtitle-look validation, Electron request limits and crash recovery, hardened `server.js` (static allow-list, SSRF rules, CLI flags) | [ARCHITECTURE.md](ARCHITECTURE.md) sections 7, 9 and 11 |
| TV and mobile behaviour | dialogs hand the focus back to something visible and own the remote while open (`settleTvFocus`), mobile Back order (expanded player minimizes before the series page; the docked bar closes last), the mini player stays docked when the phone rotates, search typing paced 140 to 450 ms, a search that is still waiting runs before the on-screen keyboard closes, every TV screen and the player bars fit their box under wider text, **a Next episode button** on the now-playing actions, the fullscreen bar and the phone overlay (also `N` and the Next-track key) | [ARCHITECTURE.md](ARCHITECTURE.md) sections 5, 7 and 8 |
| Android | launch splash (released by the page's first paint or a failed main frame, never by a failed poster) and page-colour backdrop, WebView renderer recovery with a loop guard (the 4th loss within 60 s ends the app), Back at the root parks the task (hot relaunch), native memory events, backups off, R8 release build, startup marks, 16 on-device scenarios | [ANDROID.md](ANDROID.md) |
| Tests | mock Xtream provider with fault injection, one harness for mobile/TV/desktop profiles, unit, e2e, robust and perf suites, the forensics tools, golden D-pad traces, packaging test, CI workflow | [TESTING.md](TESTING.md) |
| Performance | search p50 about 1,000 to 150 ms, lazy libraries, skip-identical list writes, progressive first paint of long lists (`js/list-chunks.js`), grid cards that skip their contents off-screen, paced search typing, the playing row marked in place, a start-up idle gate and early requests for the channels and the series, static TV ring, lazy library maps, cheaper search warm-up; gates met ([PERFORMANCE.md](PERFORMANCE.md#gates)) | [PERFORMANCE.md](PERFORMANCE.md) |
| Docs | this set: `AGENTS.md`, `.github/` instructions and prompts, `docs/*`, README | [AGENTS.md](../AGENTS.md) |

## How it is verified

| Suite | Evidence | Gap |
|---|---|---|
| unit (`npm.cmd test`, 27 files) | **616 pass, 0 fail, 0 todo** on the final master (4 December 2026) | none |
| e2e (`npm.cmd run test:e2e`, 31 files, three profiles) | **full run on the final master (4 December 2026, with the reconnect): 669 pass, 0 fail, 0 todo (946 s)**; an earlier run after the harness `search()` fix read 660 pass and 1 fail: `desktop` "shortcuts are ignored while a dialog is open" never saw the first-run dialog within 15 s while booting (a one-off: `desktop.test.js` then passed 12 of 12 four times in a row); every known-bug todo has been fixed | none |
| robust (`npm.cmd run test:robust`, 16 files) | **full run on the final master (48 min): 406 pass, 6 fail, 0 todo; the 6 were two `catalog` tests on every profile, and `catalog.test.js` re-run after the fix passes 29 of 29 (189 s).** The cause was the harness, not the app: `app.search('')` waited up to 15 s for a list change that never comes when the list is already what the search would draw (an identical write is skipped), so "every odd movie can be opened" spent 15 s per movie and timed out at 240 s and the final `clearSearch()` of the nasty-strings test timed out; `search()` now also returns once the app's own pending search (`qTimer`) has run. Also green in that run: `leaks` 13, `monkey` 6 (the TV one, 438 steps, 0 moments without a focus ring), `zapping` 9, `throttle` 7, `player-electron` 9, `electron-packaged`, `heap-limit`. After the reconnect (4 December 2026): `player-faults` 30 of 30 (six of them with the reconnect policy on) and the files that exercise the player and the network, `zapping` 9, `leaks` 13, `monkey` 6, `credentials` 6, `environment` 12, `network` 19, all green (15 min) | the full run was not repeated after the harness fix and the reconnect (only `catalog`, the files above, and the full e2e, which uses the same harness) |
| perf (`npm.cmd run test:perf`) and forensics | quiet-host interleaved series of 4 December 2026 against the `6afc7bf` baseline (TV 6x 4 reps, mobile 4x 5 reps, `--images raster`): every gate met ([PERFORMANCE.md](PERFORMANCE.md#gates)); the huge catalog was measured before the last change | Chrome with a CPU throttle, not the panel or a phone; no standard-cell `tests/perf/run.js` series of the final master |
| Android (`node tests\android\run.js <scenario>`) | 16 scenarios on the emulator (API 37). Final debug build of `r2/android`, pass or fail only (the host was shared with other agents: no cold-start or memory numbers were taken): `plugins` 25/25, `splash` 11/11, `back` 16/16, `launch` 1/1, `startup` 1/1, `service` 16/16, `memory` 1/1, `cycles` 16/16, `crash` 41/41 (sections G and K included), `matrix` 2/2 (123 states probed, no layout findings). The R8 release built with `release.js --inspectable` passes `plugins`, `splash`, `back`, `launch` and `service`; the plain R8 release starts and paints on the emulator and exposes no WebView debugging socket. The final master (with the Next episode button and the reconnect) builds a 4.56 MB debug APK and a 1,424 KB R8 release (debug-signed). On that final debug APK (emulator API 37, mock provider, 4 December 2026): `launch` 1/1 (no white flash), `memory` 1/1 (a title plays on a real tap, memory as before) and `back` 16/16, no crash or ANR line; and an ad-hoc check of the reconnect on the real WebView (an error event on the media element mid-title): the phone's player says "Connection lost. Reconnecting (attempt 1 of 5)..." under the spinner and the title plays again 3 s later at the place where it stopped, logcat clean. **The other scenarios were not re-run on the final build** | cold-start and memory numbers need a quiet-host re-baseline; `crash` G can still flake under heavy load; no physical-phone run is on record; re-run the remaining scenarios (`plugins`, `splash`, `startup`, `service`, `cycles`, `crash`, `matrix`) on the final APK |
| Windows | `npm.cmd run dist` on the final master (with the reconnect; the asar was checked for it): `Streamline Setup 1.2.0.exe` (116 MB) and the portable `Streamline 1.2.0.exe` (106 MB); `tests/robust/electron-packaged.test.js` checks the package | the NSIS installer itself has not been run |
| CI | `.github/workflows/ci.yml` exists and its commands were run locally | **never run on GitHub** (see below) |
| real provider (`tests/real/check.js`, manual) | 4 December 2026, the owner's real account, 58,000 titles, TV profile (Web0S UA, 1920x1080) at 6x CPU, the **packaged `.ipk` from `file://`**: login, catalog, warm boot, tabs, search, series (30 episodes), D-pad 107 ms median, one real 1080p `.mkv` played and closed, History rows centred, no page errors; `--next 1`: S01E01 played, the Next episode button offered on the actions and the fullscreen bar, pressing it played S01E02 (real `.mkv` streams, one at a time), no page errors; and `--reconnect 1`: a real 1080p `.mkv` broken at 4.1 s (the media element's error event) said "Connection lost. Reconnecting (attempt 1 of 5)...", was asked for again after 3 s and was playing again 3.7 s after the break, at the position where it stopped (a Range request into the real file) | one stream at a time; a real TV has other fonts, GPU and memory; a real dropped connection (instead of the error event) was not produced |
| real LG TV (webOS 25) | the `.ipk` builds (386,788 B, `ares-package`, minified, rebuilt with the reconnect) and its content is checked by `package-tv`, **and it is installed and runs on the TV (4 December 2026)**: Chromium 120.0.6099.270, 1920x1080 CSS px at a device pixel ratio of 2, first contentful paint 1.21 s, no console message or exception, the fullscreen bar (with Next episode) fits the screen, a real 1080p `.mkv` resumed from the remote plays natively at 60 fps with no long task in 6 s, JS heap 43 MB, the app process 115 MB and 0.5 to 4 % CPU (read-only: `ares-inspect` with `tests\android\cdp.js`, `ares-device -r`) | no remote-control pass yet (D-pad feel, Back chain, colour keys, on-screen keyboard, dialogs), no cold boot to the catalog and no Next episode or reconnect on the panel: someone was watching and the account allows one stream (see below) |

For the current list of known-bug tests (marked `{ todo }`, they must fail until the bug is fixed and then report FIXED): `node tests\e2e\run.js --todo` and `node tests\robust\run.js --todo`.

## Known open items, in priority order

### 1. Performance: the gates are met; look at the real TV

Every gate of [PERFORMANCE.md](PERFORMANCE.md#gates) is met in the quiet-host series of 4 December 2026 (interleaved against a `6afc7bf` export, `--images raster`). One cell is thin: mobile warm first cards read +5 ms over the baseline (200 against 195 ms) in two series. What is left:

1. Look at the real TV: the idle tail of a long list (`LIST_HEAD.fill`, the 12 ms chunk budget), the start-up idle gate (`BOOT_IDLE_MAX_MS`), "Down at the last written card" feel and the cards of a grid that skip their contents off-screen are tuned on a throttled desktop Chrome, not on the panel.
2. A standard-cell `tests/perf/run.js --images raster` series of the final master, and the Android device numbers, for the results tables.

### 2. The LG TV: installed and playing, the remote-control pass is open

The final `.ipk` (386,788 B: the Next episode button and the reconnect included) was installed with `ares-install --device tv` and launched on 4 December 2026 (43UA84006LB, firmware 33.31.80, `sdkVersion` 10.3.2; the Developer Mode session was alive). It was looked at read-only through `ares-inspect` and the repo's DevTools client (`tests\android\cdp.js`) while an episode that had been resumed from the remote (not by a script) was playing; no test was run, because the account allows one stream and the log showed `connections=1/1`. What it showed: Chromium 120.0.6099.270, 1920x1080 CSS px at a device pixel ratio of 2 (the panel is 3840x2160), the `tv` profile, first paint 1.13 s and first contentful paint 1.21 s after the page started, no console message or exception, and the fullscreen bar (Pause, -10 s, +10 s, Next episode, Subtitles, Start over, Minimize) fits the screen without overflow (a DevTools screenshot was looked at; the video layer is white in it). The real 1080p `.mkv` plays natively (`readyState` 4) while the page holds 60 fps (worst frame 17 ms, no long task in 6 s); the JS heap is 43 MB of 415 MB and the app process 115 MB, flat over 14 s, at 0.5 to 4 % CPU (`ares-device -r`).

What was verified on a desktop Chrome that imitates the TV (4 December 2026, `node tests\real\check.js`, see [TESTING.md](TESTING.md#real-provider-smoke-test-testsrealcheckjs-manual)): the owner's real provider with its 58,000-title catalog, the `tv` profile (a `Web0S` user agent, 1920x1080) at a 6x CPU throttle, as the **packaged, minified `.ipk` opened from `file://`** with the webOS-like flags: login, catalog, tabs, search, series, D-pad (107 ms per key), one real 1080p `.mkv` played and closed, two real episodes played with the Next episode button between them, History row centred, no page errors ([PERFORMANCE.md](PERFORMANCE.md#real-provider-real-catalog-testsrealcheckjs-2026-11-30-merged-master)). A CPU throttle approximates the processor but not the GPU, memory bandwidth or storage. webOS 25 ships Chromium 120. Features the stylesheets and scripts rely on, and the version that introduced them: `:has()` (105, used in a few selectors), `Element.checkVisibility()` (105, with a fallback), `content-visibility` (85; phone rows, and the grid cards of the TV and of portrait phones, behind `@supports (contain-intrinsic-block-size:auto 1px)`, 107), `scrollbar-width` (121, with a `::-webkit-scrollbar` fallback), and custom properties on `::backdrop` (not inherited before 122, handled by declaring them on `::backdrop`). Still to check on the TV: boot time from a cold start to the catalog, D-pad feel with the static ring (and that a grid draws its cards without a flash while the remote scrolls it and the ring stays whole: all of it was verified on Chrome 158 only), the player bars and every screen under the panel's wider fonts, the dialogs' scrim (it was transparent before the fix), Back and exit, the on-screen keyboard, the colour keys, the Next episode button pressed with the remote and a reconnect on the panel (one stream at a time: the account allows only one, so nobody should be watching during the pass). To reinstall: `ares-install.cmd --device tv dist\com.streamline.iptv_1.2.0_all.ipk`. The device is registered in `ares` as `tv`; the dev-mode session expires and must be renewed ([BUILD-RELEASE.md](BUILD-RELEASE.md)).

### 3. Before the repository goes public

- **The prefilled provider.** The Xtream form is pre-filled with a real provider's server and user name: in `index.html` (the `#xs` and `#xu` inputs, `value` and `placeholder`), in `js/app.js` (`DEFAULT_XT_SERVER`, `DEFAULT_XT_USER`, used when nothing is saved) and the README names the provider host in its "IPTV Quick-Insert chips" bullet. Make them placeholders (`http://server.example:8080`, `username`), keep the password empty, update the README bullet and the `.github/instructions/tests.instructions.md` / `AGENTS.md` notes that mention it, and decide about the git history, which still holds the values. Tests seed the login through `xtMeta`, so none should depend on the defaults (check `login.test.js` after the change). Never copy the values into docs, tests or fixtures.
- **A license.** The README says none is specified.
- **A signing key** for Android (below). Keystores and device credentials stay out of the repository.

### 4. GitHub Actions has never run remotely

`.github/workflows/ci.yml` (unit tests, Android and LG bundle staging, e2e on the runner's Chrome) was only exercised locally. As of the last fetch `origin/master` is still `70a3f5f`, the `v1.0.0` commit: nothing of v1.1.0, v1.2.0 or the sprint has been pushed, and the tag `v1.2.0` points at `4e6e3a2` (the mini player commit), not at `master`. Push, watch the first run, fix what the Linux runner finds (path separators, Chrome channel, timing), then move the tag as the release process says ([BUILD-RELEASE.md](BUILD-RELEASE.md)).

### 5. Android

The splash guard (`MainFrameWebViewClient`, scenario `splash`) and Back at the root (`moveTaskToBack`, scenario `back`) are done and device-tested (see the Android row above); what is left:

- Re-baseline the cold-start and memory numbers (`startup`, `trace`, `memory`, `huge`, `posters`, `cycles`) on a quiet host. The `r2/android` round ran every scenario for pass or fail only, because other agents were measuring at the same time; the numbers on record are older.
- `crash` section G (rotation spam) can still fail under heavy host load (it passed 7 of 7 times with the final build); section K was a test-state flake and is fixed ([ANDROID.md](ANDROID.md#device-test-tooling-testsandroid)); the emulator's graphics backend (gfxstream) can crash, or the page stop answering, after heavy `wm` churn: the first `matrix` run of the round stopped at `size-foldable-cover` with a 60 s page timeout and the same group passed after an emulator restart. See [ANDROID.md](ANDROID.md#emulator-and-device-pitfalls).
- Not covered on a device: a physical phone, Android 11 or older (the only system image here is API 37; parking at the root there rests on the `moveTaskToBack` API contract) and the Android 13 themed icon (the emulator launcher cannot draw it; the monochrome layer is in the APK).
- There is no release signing key: `node tests\android\release.js` signs the R8 build with the **debug** key for local installs only. A published APK needs its own keystore, kept outside the repository.

### 6. A decision is pending: Play/Pause behind dialogs

While a dialog is open the remote's colour, transport and channel keys do nothing to the page behind it ([ARCHITECTURE.md](ARCHITECTURE.md#8-tv-navigation-and-the-on-screen-keyboard)). A side effect is that the remote's Play/Pause no longer reaches a title playing under a dialog. If that is unwanted, it is a one-line exception in the block of `js/app.js` commented "An open dialog owns the remote": let the play, pause and play/pause codes (415, 19, `MediaPlay`, `MediaPause`, `MediaPlayPause`) through; `tests/e2e/player-tvdialogs.test.js` pins the current behaviour and must change with it.

### 7. Smaller things

- Re-run the rest of the Android device scenarios on the final APK (`dist\Streamline-1.2.0-debug.apk`; only `launch`, `memory` and `back` were run on it), and run the NSIS installer once.
- Recovery from a frozen picture is as slow as the stall detection: `SUPERVISOR.stallMs` (30 s of unbroken buffering) passes before the first reconnect (a connection that is reset is noticed at once). Lowering it (12 to 15 s) would recover sooner but reconnects a merely slow link too; the reconnect attempts, their spacing and the "healthy" time are `RECONNECT` in `js/app.js`.
- `README.md` was brought up to date for the Next episode button; re-check it when a command or a setting changes.

## Branches and worktrees

All sprint branches are merged into `master`; the worktrees under `E:\sl-wt` are scratch copies and can be removed with `git worktree remove` once nothing is left in them (the forensics reports are git-ignored and live only in `E:\sl-wt\tests\tests\reports`; the numbers that matter are copied into [PERFORMANCE.md](PERFORMANCE.md)).

| Branch | Worktree | Tip | State |
|---|---|---|---|
| `master` | `E:\streamline-desktop` | see `git log` | everything merged (sprint, round 2, `r3/mobile-cold`, the Next episode button), far ahead of `origin/master` (nothing was pushed) |
| `integration` | `E:\sl-wt\integ` | `c69e59a` | an old copy of `master` |
| `sprint/core` | `E:\sl-wt\core` | `3f21dd0` | merged (data layer, refresh policy, `added` times) |
| `sprint/design` | `E:\sl-wt\design` | `a2c78c2` | merged (tokens, themes, ui-kit, TV ring, monograms) |
| `sprint/player` | `E:\sl-wt\player` | `3a92568` | merged (player, network, server flags, TV dialogs) |
| `sprint/android` | `E:\sl-wt\android` | `7bdb91a` | merged (native hardening, device scenarios) |
| `sprint/tests` | `E:\sl-wt\tests` | `e24325e` | merged (harness, suites, forensics); holds `tests/reports/` |
| `sprint/docs` | `E:\sl-wt\docs` | see `git log` | documentation only (`AGENTS.md`, `README.md`, `.github/`, `docs/`); merge it into `master` |
| `wip/perf-js` | none | `6350b7d` | merged into `r2/perf-js` (`dbb4009`), where the progressive first paint, the paced search, the in-place playing mark and the idle hero backdrop were built on it |
| `r2/perf-js` | `E:\sl-wt\r2-perfjs` | see `git log` | merged with `r2/integ` |
| `r2/android` | `E:\sl-wt\r2-android` | see `git log` | merged (Android round 2 from `master` `84535c5`: main-frame-only splash guard, Back at the root parks the task, scenarios `splash` and `back`, scenario safety against a real playlist, the `crash` K flake, docs) |
| `r2/perf-css` | `E:\sl-wt\r2-perfcss` | see `git log` | merged with `r2/integ`: grid cards skip their contents off-screen, posters visible on load, lazy monogram, no empty meta line; `tests/e2e/card-skip.test.js` |
| `r2/tv-fit` | `E:\sl-wt\r2-fit` | see `git log` | merged with `r2/integ`: every TV screen fits its box under wider text (`design-fit-screens`), the keyboard preview, the hint bar |
| `r2/ui-fix`, `r2/windows` | `E:\sl-wt\r2-ui`, `E:\sl-wt\r2-win` | see `git log` | merged: the TV player bars and History rows (SVG icons, `design-fit`), the lean Windows package (`electron-packaged`) |
| `r2/integ` | `E:\sl-wt\r2-integ` | see `git log` | the merge of `r2/tv-fit`, `r2/perf-css`, `r2/perf-js` with the fixes the merge needed (probes that understand skipped cards, the zap into an unwritten tail) |
| `r2/monkey` | `E:\sl-wt\r2-monkey` | see `git log` | merged: a late search no longer scrolls the list from under the TV focus ring |
| `r3/mobile-cold` | `E:\sl-wt\r3-mobcold` | see `git log` | merged: the start-up idle gate and the early requests for the channels and the series (mobile cold ready -21 %) |

## Resume commands (Windows PowerShell)

```powershell
cd E:\streamline-desktop
git status; git worktree list
npm.cmd install
npm.cmd test                                           # unit, seconds
node tests\e2e\run.js --profile tv                     # one profile of the e2e suite
node tests\e2e\run.js --json                           # full run: record the count in the table above

# baseline export and an interleaved performance series (quiet host, nothing else running)
New-Item -ItemType Directory -Force tests\.cache\sl-baseline | Out-Null
git archive --format=tar -o tests\.cache\sl-baseline.tar 6afc7bf
tar -xf tests\.cache\sl-baseline.tar -C tests\.cache\sl-baseline
node tests\perf\forensics\series.js --roots base=tests\.cache\sl-baseline,head=. --prefix gate --reps 4 --profile tv --cpu 6 --images raster
node tests\perf\forensics\report.js --base gate-base --head gate-head --dir tv-6x

# in-page A/B of the JS render-pipeline switches (progressive lists, in-place playing mark, search pace)
node tests\perf\forensics\js-ab.js --root . --switch progressive --scenarios tab,chip,play --profile tv --cpu 6 --rounds 8
node tests\perf\forensics\js-ab.js --root . --switch inplace --scenarios zap --profile tv --cpu 6 --rounds 8

# Android (emulator or phone on adb; JDK 21 and ANDROID_HOME set as in BUILD-RELEASE.md)
node tests\mock\xtream-server.js --port 9333 --size default
node tests\android\run.js list
```

Other starting points: [VIBE-CODING.md](VIBE-CODING.md) (recipes and the review checklist), [BUILD-RELEASE.md](BUILD-RELEASE.md) (build, deploy to the TV, tags), the prompts in `.github/prompts/` (`release-build`, `perf-audit`, `tv-remote-check`, `android-device-check`).
