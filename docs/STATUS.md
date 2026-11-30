# Status and handoff

A living page: where the project stands, how that is verified, what is still open (in priority order) and how to pick the work up again. Update it in the same commit as the change that moves an item (move it from "open" to "done", change a count, add a branch). Written at the end of the overnight quality sprint (30 November 2026 by the host's clock); `master` was `c69e59a` with every sprint branch merged, version **1.2.0**. Entry point for agents: [AGENTS.md](../AGENTS.md).

**In one paragraph.** The shared web app, the Electron app and the Android app are in good shape and heavily tested against a synthetic provider; the LG TV app has never been run on the real TV since the sprint. The data layer, design system, player and server hardening, Android native hardening and the whole test harness are merged. What is left is mostly measured, not guessed: the TV boot and search-burst performance gates are still behind the pre-sprint baseline, two branches (`wip/perf-js`, and the CSS side, finished and verified as `r2/perf-css`) would close most of the gap, and a few release chores (the prefilled provider defaults, a signing key, the first remote CI run) are not done.

## What is done, by area

| Area | State | Read |
|---|---|---|
| Data layer (`js/core/*`, 11 modules) | extracted from `app.js`, unit-tested with golden masters of the old code: typed, never-throwing storage with quota eviction and a retired-keys registry; indexed search with Arabic folding and typo tolerance; refresh policy (`Core.Refresh`: source check, 4 h staleness, 10-minute back-off per section, partial refreshes, `catalog:refresh-failed`; a saved M3U catalog is never refreshed in the background); provider `added` times for the NEW badge; memory governor (`memory:low`); one shared credential redactor | [ARCHITECTURE.md](ARCHITECTURE.md) sections 3, 4 and 6 |
| Design system | tokens and six themes with original names and a migration of the old keys, `UI` kit, generated poster fallbacks, `fx-lite` rendering profile with the "Visual effects" setting, static TV focus ring, `::backdrop` variables that work on Chromium 120, WCAG contrast tests per theme, new brand assets and Android icons | [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) |
| Player and network | play generations, the start/stall supervisor, lazy hls.js/mpegts.js, abortable network layer, the safety net (boot guard card, offline banner), TV Companion Proxy flow with address and subtitle-look validation, Electron request limits and crash recovery, hardened `server.js` (static allow-list, SSRF rules, CLI flags) | [ARCHITECTURE.md](ARCHITECTURE.md) sections 7, 9 and 11 |
| TV and mobile behaviour | dialogs hand the focus back to something visible and own the remote while open (`settleTvFocus`), mobile Back order (expanded player minimizes before the series page; the docked bar closes last), the mini player stays docked when the phone rotates, search debounce 140 ms | [ARCHITECTURE.md](ARCHITECTURE.md) sections 5 and 8 |
| Android | launch splash (released by the page's first paint or a failed main frame, never by a failed poster) and page-colour backdrop, WebView renderer recovery with a loop guard (the 4th loss within 60 s ends the app), Back at the root parks the task (hot relaunch), native memory events, backups off, R8 release build, startup marks, 16 on-device scenarios | [ANDROID.md](ANDROID.md) |
| Tests | mock Xtream provider with fault injection, one harness for mobile/TV/desktop profiles, unit, e2e, robust and perf suites, the forensics tools, golden D-pad traces, packaging test, CI workflow | [TESTING.md](TESTING.md) |
| Performance | search p50 about 1,000 to 150 ms, lazy libraries, skip-identical list writes, static TV ring, lazy library maps, cheaper search warm-up; gates and roadmap defined | [PERFORMANCE.md](PERFORMANCE.md) |
| Docs | this set: `AGENTS.md`, `.github/` instructions and prompts, `docs/*`, README | [AGENTS.md](../AGENTS.md) |

## How it is verified

| Suite | Evidence | Gap |
|---|---|---|
| unit (`npm.cmd test`, 26 files) | 581 pass, 0 todo on `r2/android` (580 pass and 1 documented todo at `c69e59a`: the `native-bridge.test.js` todo, `App.exitApp` and `addListener` rejections, was fixed with the Back-at-the-root change) | none |
| e2e (`npm.cmd run test:e2e`, 26 files, three profiles) | **full run on the merged master `c69e59a`: 546 pass, 0 fail, 0 todo (766 s)**; every known-bug todo has been fixed | none |
| robust (`npm.cmd run test:robust`, 15 files) | the last full run on record (earlier tree state): 318 pass, 13 fail, 27 documented todo; `catalog` and `player-electron` were re-run green afterwards | one `leaks` case failed in that run and has no re-run on record; **record a full run** |
| perf (`npm.cmd run test:perf`) and forensics | TV 6x and mobile 4x series of the merged tree against the baseline, and the effect of each shipped fix ([PERFORMANCE.md](PERFORMANCE.md#results)) | not re-measured on a quiet host since the last fixes; no standard-cell series of the final master |
| Android (`node tests\android\run.js <scenario>`) | 16 scenarios on the emulator (API 37). Final debug build of `r2/android`, pass or fail only (the host was shared with other agents: no cold-start or memory numbers were taken): `plugins` 25/25, `splash` 11/11, `back` 16/16, `launch` 1/1, `startup` 1/1, `service` 16/16, `memory` 1/1, `cycles` 16/16, `crash` 41/41 (sections G and K included), `matrix` 2/2 (123 states probed, no layout findings). The R8 release built with `release.js --inspectable` passes `plugins`, `splash`, `back`, `launch` and `service`; the plain R8 release starts and paints on the emulator and exposes no WebView debugging socket | cold-start and memory numbers need a quiet-host re-baseline; `crash` G can still flake under heavy load; no physical-phone run is on record |
| CI | `.github/workflows/ci.yml` exists and its commands were run locally | **never run on GitHub** (see below) |
| real LG TV (webOS 25) | the `.ipk` builds and its content is checked by `package-tv`; the merged-master build (372,562 B, `ares-package`, minified) was **installed on the TV on 2026-11-30 (`ares-install -d tv`, Success) but not launched or tested yet** | first launch and a remote-control pass on the real TV (see below) |

For the current list of known-bug tests (marked `{ todo }`, they must fail until the bug is fixed and then report FIXED): `node tests\e2e\run.js --todo` and `node tests\robust\run.js --todo`.

## Known open items, in priority order

### 1. Performance gates on the TV (and mobile)

Four TV gates are behind the pre-sprint baseline and the mobile ones were last measured behind it: cold ready, cold first cards, warm ready and the 5-key search burst. The table with the numbers and the status of every gate is [PERFORMANCE.md](PERFORMANCE.md#gates); the ordered roadmap is [PERFORMANCE.md](PERFORMANCE.md#roadmap-what-to-do-next-in-the-order-of-its-payoff).

1. Re-measure first: an interleaved series against a `6afc7bf` export on a quiet host (commands below). The skip-identical change and the static ring were measured after the table of results; boot numbers were inconclusive.
2. Wire the progressive first paint (`wip/perf-js`, the 6-step resume plan is in PERFORMANCE.md and in the commit body of `6350b7d`): expected tab -216 ms on the TV (-141 ms on mobile), cold first cards -326 ms with the CSS prototype.
3. Merge `r2/perf-css` (the finished and verified `wip/perf-css`: content-visibility on grid cards, posters visible on load, a lazy monogram and no empty meta line, see [PERFORMANCE.md](PERFORMANCE.md#roadmap-what-to-do-next-in-the-order-of-its-payoff) item 2) with the progressive paint of step 2 and take the joint measurement on a quiet host. Skipping the cards of a strip and taking `isolation` off the thumbnails were measured and rejected (PERFORMANCE.md, "Known costs").
4. Search: adaptive debounce and cheaper results (-1.2 to -1.8 s per burst), then the movie-start in-place update and one forced-layout read per D-pad move.

### 2. The merged build is installed on the LG TV but has not been run yet

The merged-master `.ipk` was installed on the TV on 2026-11-30 and has not been launched on it. What was verified instead (2026-11-30, `node tests\real\check.js`, see [TESTING.md](TESTING.md#real-provider-smoke-test-testsrealcheckjs-manual)): the owner's real provider with its 58,000-title catalog, the `tv` profile (a `Web0S` user agent, 1920x1080) at a 6x CPU throttle, both served by `server.js` and as the **packaged, minified `.ipk` opened from `file://`** with the webOS-like flags: login, catalog, warm boot about 1.1 to 1.5 s, tabs, search, series, D-pad (about 100 ms per key), one real 1080p `.mkv` played and closed, History row centred, no page errors ([PERFORMANCE.md](PERFORMANCE.md#real-provider-real-catalog-testsrealcheckjs-2026-11-30-merged-master)). A CPU throttle approximates the processor but not the GPU, memory bandwidth or storage. webOS 25 ships Chromium 120. Features the stylesheets and scripts rely on, and the version that introduced them: `:has()` (105, used in a few selectors), `Element.checkVisibility()` (105, with a fallback), `content-visibility` (85; phone rows, and the grid cards of the TV and of portrait phones, behind `@supports (contain-intrinsic-block-size:auto 1px)`, 107), `scrollbar-width` (121, with a `::-webkit-scrollbar` fallback), and custom properties on `::backdrop` (not inherited before 122, handled by declaring them on `::backdrop`). On the TV check: boot time on the real panel, D-pad feel with the static ring (and that a grid draws its cards without a flash while the remote scrolls it and the ring stays whole: all of it was verified on Chrome 158 only), the dialogs' scrim (it was transparent before the fix), Back and exit, the on-screen keyboard, memory (`ares-device`), and a movie file with a real provider (one stream at a time: the account usually allows only one). The device is registered in `ares` as `tv`; the dev-mode session expires and must be renewed ([BUILD-RELEASE.md](BUILD-RELEASE.md)).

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

- Record a full robust run on the merged master (the full e2e run is recorded in the table above).
- A standard-cell `tests/perf/run.js --images raster` series of the final master, and the Android device numbers, for the results tables.
- `README.md` was brought up to date at the end of the sprint; re-check it when a command or a setting changes.

## Branches and worktrees

All sprint branches are merged into `master`; the worktrees under `E:\sl-wt` are scratch copies and can be removed with `git worktree remove` once nothing is left in them (the forensics reports are git-ignored and live only in `E:\sl-wt\tests\tests\reports`; the numbers that matter are copied into [PERFORMANCE.md](PERFORMANCE.md)).

| Branch | Worktree | Tip | State |
|---|---|---|---|
| `master` | `E:\streamline-desktop` | `c69e59a` | everything merged, 236 commits ahead of `origin/master`; this page and the phase-3 docs arrive with `sprint/docs` |
| `integration` | `E:\sl-wt\integ` | `c69e59a` | identical to `master` |
| `sprint/core` | `E:\sl-wt\core` | `3f21dd0` | merged (data layer, refresh policy, `added` times) |
| `sprint/design` | `E:\sl-wt\design` | `a2c78c2` | merged (tokens, themes, ui-kit, TV ring, monograms) |
| `sprint/player` | `E:\sl-wt\player` | `3a92568` | merged (player, network, server flags, TV dialogs) |
| `sprint/android` | `E:\sl-wt\android` | `7bdb91a` | merged (native hardening, device scenarios) |
| `sprint/tests` | `E:\sl-wt\tests` | `e24325e` | merged (harness, suites, forensics); holds `tests/reports/` |
| `sprint/docs` | `E:\sl-wt\docs` | see `git log` | documentation only (`AGENTS.md`, `README.md`, `.github/`, `docs/`); merge it into `master` |
| `wip/perf-js` | none | `6350b7d` | **not merged**: `js/list-chunks.js` and its 11 unit tests, nothing loads it |
| `r2/android` | `E:\sl-wt\r2-android` | see `git log` | merged (Android round 2 from `master` `84535c5`: main-frame-only splash guard, Back at the root parks the task, scenarios `splash` and `back`, scenario safety against a real playlist, the `crash` K flake, docs) |
| `r2/perf-css` | `E:\sl-wt\r2-perfcss` | see `git log` | merged with `r2/integ`: grid cards skip their contents off-screen, posters visible on load, lazy monogram, no empty meta line; `tests/e2e/card-skip.test.js` |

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

# continue the progressive first paint in its own worktree
git worktree add E:\sl-wt\perf-js wip/perf-js
node --test tests\unit\list-chunks.test.js             # inside that worktree

# Android (emulator or phone on adb; JDK 21 and ANDROID_HOME set as in BUILD-RELEASE.md)
node tests\mock\xtream-server.js --port 9333 --size default
node tests\android\run.js list
```

Other starting points: [VIBE-CODING.md](VIBE-CODING.md) (recipes and the review checklist), [BUILD-RELEASE.md](BUILD-RELEASE.md) (build, deploy to the TV, tags), the prompts in `.github/prompts/` (`release-build`, `perf-audit`, `tv-remote-check`, `android-device-check`).
