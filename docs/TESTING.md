# Testing Streamline

How the tests are organised, how to run them, how to write a new one, and how to debug a failure. Everything runs against a synthetic Xtream provider (no real account, no real network) on this machine. Entry point for agents: [AGENTS.md](../AGENTS.md). Related: [PERFORMANCE.md](PERFORMANCE.md) (perf suite and budgets), [ANDROID.md](ANDROID.md) (on-device tests), [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) (screenshot review).

## The suites

| Suite | Command | Speed | Needs | Proves |
|---|---|---|---|---|
| unit | `npm.cmd test` | seconds | Node 22 | pure logic: `js/core/*`, `Theme`, `UI`, `Platform`, `Events`, `DialogManager`, `BackNavigator`, `NativeBridge`, `LibraryLoader`, `stage-web`, the mock provider itself; plus drift guards: `core-keys` (every persisted key is registered, read with its guard, and "Reset settings" removes exactly the preferences), `core-umd` (script order and UMD rules), `design-system` (tokens, themes, WCAG contrast, mobile scoping) |
| e2e | `npm.cmd run test:e2e` | minutes | system Google Chrome | user flows in the real page on the mobile, TV and desktop profiles |
| robust | `npm.cmd run test:robust` | many minutes | Chrome (Electron for one file) | the app survives a broken world: provider faults, offline, storage abuse, hostile and huge catalogs, CPU/heap limits, monkey input, leaks, credential leaks |
| perf | `npm.cmd run test:perf` | minutes per run | Chrome | numbers (boot, search, tab switch, scroll jank, D-pad latency, memory) per profile, size and CPU throttle |
| android | `node tests\android\run.js <scenario>` | minutes | adb + emulator or phone | the native layer on a device ([ANDROID.md](ANDROID.md)) |
| CI | `.github/workflows/ci.yml` | | GitHub Actions | `npm test` + bundle staging (Android, LG `.ipk`) + the e2e suite |

Rules of thumb: a pure function gets a unit test; a user-visible flow gets an e2e test per affected profile; a failure path (provider, storage, network, device) gets a robust test; a speed claim gets a perf cell. All browser suites run one Chrome and one file at a time; do not run two at once, and not next to a Gradle or Electron build on a small machine.

## Quick start

```powershell
npm.cmd install
npm.cmd test                                    # unit
node tests\e2e\run.js --list                    # which files exist
node tests\e2e\run.js --profile tv              # one profile
node tests\e2e\run.js --file series --profile mobile --headed --verbose
node tests\e2e\run.js --grep "back chain"       # test names matching a regex (case-insensitive)
node tests\robust\run.js --file storage         # one robust file
```

The browser is launched with Playwright's `chromium.launch({ channel: 'chrome' })`: install Google Chrome. The VS Code Simple Browser, Firefox and Safari cannot play Matroska and are not used.

### Runner flags (e2e and robust share `tests/helpers/runner.js`)

| Flag | Meaning |
|---|---|
| `--profile mobile,tv,desktop` | which profiles to run (sets `SL_PROFILE`) |
| `--grep <regex>` | only tests whose name matches |
| `--file <part>` | only files whose relative path contains the text |
| `--root <dir>` | run the suite against another checkout (`SL_ROOT`): a worktree or a `git archive` export |
| `--size tiny\|small\|default\|huge` | provider catalog size (`SL_SIZE`) |
| `--timeout <ms>` | per-test timeout (default 180000, robust 300000) |
| `--headed` | show the browser (`SL_HEADED=1`) |
| `--verbose` | one line per test with its time |
| `--todo` | also list the known-bug tests |
| `--json` | write `tests/reports/<suite>-results.json` |
| `--list` | print the files and exit |

Output is a table per file (pass, fail, skip, todo, fixed, time), the failures with their first lines, and **NOTES**: measurements the tests report with `t.diagnostic(...)`. A test marked `{ todo: 'reason' }` records a known app bug: it is counted under `todo` while it fails, and reported under **FIXED** when it starts passing so the flag can be dropped.

### Robust-suite knobs (environment variables, all optional)

| Variable | Effect |
|---|---|
| `SL_SLOW=1` | also run the cases that wait out the app's 25 s timeouts (a provider that never answers) |
| `SL_SEED=n` | seed of the monkey and the rotation fuzz; a failure prints it, the same seed replays it |
| `SL_MONKEY_SECONDS=n` | length of the monkey per profile (default 60) |
| `SL_LEAK_CYCLES=n` | open/close cycles of the leak test (default 60) |
| `SL_HEAP_LIMITS=a,b,c` | JS heap caps in MB for the huge-catalog test (default `512,256,192,128`; `SL_HEAP_MUST_PASS` of them must pass) |
| `SL_NO_TODO=1` | run the known-bug tests as ordinary tests to see their failures |
| `SL_APP_ENV='{"A":"1"}'` | extra environment for the app's `server.js` (the harness already sets `PROXY_ALLOW_LOOPBACK=1`) |

The runners themselves set `SL_PROFILE`, `SL_ROOT`, `SL_SIZE`, `SL_HEADED`, `SL_SUITE`; the perf runner sets `SL_LABEL` (the folder name for screenshots).

## What each e2e and robust file covers

| e2e file | Covers |
|---|---|
| `smoke` | boots, renders, finds a title, plays a movie, closes the player (every profile) |
| `browse`, `search`, `series`, `favorites`, `history`, `login`, `settings` | sections and chips, search (English, Arabic, odd input), series and episodes, favourites, history and resume, first run and playlist sources, themes and settings |
| `mobile`, `desktop`, `tv-navigation` | profile-only behaviour: bottom nav, hero swipe, mini player, Back chain; shortcuts and fullscreen; D-pad, Back unwinding, colour keys, on-screen keyboard |
| `player-fullscreen`, `player-hero-swipe`, `player-network`, `player-races`, `player-safety`, `player-subtitles`, `player-teardown`, `player-tvnav`, `player-proxy-security` | fullscreen intents, hero gestures, load cancellation and messages, zapping and engine fallback, the safety net, subtitles end to end, 60 open/close cycles, the TV focus mover against the old implementation (oracle), the LAN proxy's caller rules |
| `core-data` | the data layer end to end: indexed search, episode caching, persistence, cache hydration, playlist switching, storage failures |
| `package-tv` | builds the `.ipk` with `ares-package` and with the built-in packager into `tests/.cache`, unpacks it in pure Node and checks the content |

| robust file | Covers |
|---|---|
| `api-faults`, `stale-cache`, `network` | every provider call broken every way; a partial refresh keeps the cache; offline, slow links, reconnect |
| `storage`, `environment`, `catalog`, `credentials` | full/blocked/missing storage and garbage settings; rotation, resize, visibility; hostile titles and 32k/15k/11k catalogs; no secret in any log |
| `player-faults`, `zapping`, `leaks`, `throttle`, `heap-limit`, `monkey` | broken streams end in an error card; latest pick wins; heap/DOM/listeners plateau; 4x and 6x CPU; capped heaps; seeded random input |
| `player-server`, `player-electron` | `server.js` (allow-list, SSRF rules, caching, compression); the Electron IPC HTTP client, caps, crash recovery (skips itself where Electron cannot start) |

## Profiles

`tests/helpers/profiles.js` describes faithful device profiles; every browser test picks one.

| Profile | Viewport | Device scale | Touch | URL query | User agent | Seeded storage |
|---|---|---|---|---|---|---|
| `mobile` | 412 x 915 | 2.625 | yes | none (UA decides) | Android 14 Pixel 7 Chrome | none |
| `tv` | 1920 x 1080 | 1 | no | `?tv=1` | `Web0S; Linux/SmartTV` Chrome 120 (webOS 25) | none |
| `desktop` | 1366 x 768 | 1 | no | `?desktop=1` | Windows Chrome | `tvMode: false` (the app starts in TV mode otherwise) |

The remote-control key names for `app.press(...)`: `Up Down Left Right Enter OK Escape Space Tab Backspace`, `Back` (GoBack, 461), `Red` (403), `Green` (404), `Yellow` (405), `Blue` (406), `Play` (415), `Pause` (19), `Stop` (413), `Rewind` (412), `FastForward` (417), `ChUp` (427), `ChDown` (428). Any other string is passed to Playwright as a key name.

## The mock Xtream provider (`tests/mock/`)

A deterministic synthetic provider; the only account is **`demo` / `demo`** (tests that watch for leaked secrets pass their own unmistakable login with the `credentials` option). Never point a test at a real service.

| Path | Answers |
|---|---|
| `/player_api.php?username&password` | `user_info` / `server_info`; a bad login gives `{"user_info":{"auth":0}}` |
| `...&action=get_vod_categories`, `get_vod_streams`, `get_live_categories`, `get_live_streams`, `get_series_categories`, `get_series`, `get_series_info&series_id=`, `get_vod_info&vod_id=` | the catalog (optional `category_id` filter); PHP-style JSON escapes by default |
| `/movie/`, `/series/`, `/live/` `USER/PASS/ID.EXT` | the sample video (`tests/fixtures/sample.webm`, VP8/Opus, about 20 s) with Range support, whatever the extension, so `.mp4` and `.mkv` URLs play. Live `.ts` / `.m3u8` also return the webm: hls.js and mpegts.js reject it and the native step plays it, so live is covered for UI and failure handling, **not for real HLS/TS behaviour** |
| `/get.php?...&type=m3u_plus&output=ts\|m3u8` | the same catalog as an M3U playlist |
| `/img/<vod\|live\|series\|backdrop\|episode>/ID.svg` | generated posters (a few are 404, slow or multi-megabyte) |

Sizes (`size` option, `--size`): `tiny` 40 movies / 12 series / 24 channels, `small` 200 / 60 / 80, `default` 2,000 / 600 / 400, `huge` 32,000 / 15,000 / 11,000. The catalog is generated from a seed (`seed` option), so every run sees the same titles. Anchor titles tests can search for are listed by `GET /__mock/info` (`stack.known`): for example "Midnight Harbor" and the Arabic "ليل القاهرة". `mock: { hostile: true }` adds titles and categories that break naive rendering (markup, 5000-character names, ZWJ emoji, bidi overrides, control characters, a lone surrogate, names like `__proto__`).

Provider options (`mock` option of `startStack`, also `POST /__mock/config`): `maxConnections`, `gzip`, `phpJson`, `mediaBytesPerSec`, `imageCache`, `cacheLists` (generate big lists once: steadier perf timings), `liveMode` (`'fixture'` or `'fail'`), `m3uContentType`, `outputFormats`, `credentials`, `counts`, `hostile`.

Run it by hand: `node tests\mock\xtream-server.js --port 0 --size small [--seed N] [--gzip] [--hostile]`.

### Fault injection (`tests/mock/faults.js`)

A rule picks requests by tag and says how to misbehave. Rules apply immediately and can be changed at any time (`stack.setFaults`, `stack.resetFaults`, or `POST /__mock/faults`).

```js
stack.setFaults({ target: 'get_vod_streams', kind: 'status', status: 503, times: 2 });   // two 503s, then healthy
stack.setFaults({ target: 'stream', kind: 'hang' });                                      // every media request never answers
stack.setFaults([{ target: '*', kind: 'latency', ms: 800 }, { target: 'img', kind: 'reset', prob: 0.3 }]);
```

| Field | Meaning |
|---|---|
| `kind` | `latency`, `status`, `hang`, `reset`, `truncate`, `malformed`, `empty`, `wrongType`, `drip`, `body` |
| `target` | one tag, a list (any), or `re:<regex>` tested against the path. Tags: `*`, `api`, `stream`, `img`, `m3u`, the action (`auth`, `get_vod_streams`, `get_series_info`, ...), the group (`vod`, `live`, `series`), the media type (`movie`, `series`, `live`), the image kind (`backdrop`, `episode`, ...) |
| `ms`, `jitterMs`, `status`, `body`, `contentType`, `fraction`, `bytes`, `bytesPerSec` | parameters of the kind |
| `times`, `skip`, `every`, `prob` | how often it fires: first N times, skip the first N, every Nth, with probability (seeded) |

`stack.stats()` returns the provider's own record (`total`, `byTag`, `activeStreams`, `maxActiveStreams`, `denied`, `aborted`, recent `log`); `stack.pending()` counts API requests still being served; `stack.resetMock()` restores a healthy provider, default config and fresh counters (the `suite()` helper does this before every test).

## The harness (`tests/helpers/harness.js`)

```js
const h = require('../helpers/harness');
const stack = await h.startStack({ size: 'small' });           // provider + the app's own server.js on free ports
const browser = await h.launchBrowser();                        // share one per file
const app = await h.openApp({ profile: 'tv', stack, browser }); // logged in (seeded xtMeta), catalog ready
await app.press('Down'); await app.screenshot('after-down');
await app.close(); await browser.close(); await stack.stop();
```

`startStack({ size, root, faults, seed, env, mock })` returns `{ mock, mockUrl, appUrl, root, size, creds, info, known, counts, itemOf(kind, id), categoryOf(kind, id), setFaults, resetFaults, stats, pending, resetStats, setConfig, resetMock, stop }`. The app server is a real `node server.js` child process serving `root` (default: this checkout, or `--root`), started with `PROXY_ALLOW_LOOPBACK=1` because the mock lives on 127.0.0.1; a worktree without `node_modules` gets a junction to the main one.

### `openApp(options)`

| Option | Default | Effect |
|---|---|---|
| `profile` | `'desktop'` | `mobile`, `tv` or `desktop` |
| `stack`, `browser` | own ones | share them across tests; an app that created its own stack/browser closes them |
| `login` | `'auto'` | `'auto'` seeds `xtMeta` and falls back to the real login form; `'seed'` seeds only; `'ui'` types the login into the dialog; `'none'` leaves storage empty (first run) |
| `ready` | catalog ready | `'none'` returns right after `domcontentloaded` |
| `storage` | `{}` | extra localStorage entries seeded before the app starts (values are JSON-encoded; only keys not already set) |
| `query` | none | extra query string, for example `lite=1&theme=daylight` |
| `initScripts` | none | functions (or `{fn, arg}`) that run in the page before any app script: break an API, fill storage |
| `faults`, `size`, `root` | | passed to the stack it creates |
| `throttle` | none | `{ cpu: 4, network: 'fast3g' }`; presets `slow3g`, `fast3g`, `4g`, or `{latency, down, up}`; `network: 'offline'` |
| `lag` | false | record event-loop lag; read it with `app.lag()` |
| `isolate` | false | abort every request that is not to this machine (keeps fuzzing off the real internet) |
| `seedRandom` | true | seeds `Math.random` so shuffles (the hero picks) repeat |
| `viewport`, `locale`, `colorScheme`, `timezone`, `reducedMotion`, `headed` | profile defaults, `en-US`, `dark`, `UTC` | browser context settings |

### `app` API

| Group | Members |
|---|---|
| state | `profile`, `page`, `cdp`, `context`, `stack`, `errors`, `consoleLog`, `dialogs`, `SEL`, `snapshot()` (section, cards, chips, counts, open dialogs, body classes, theme), `view()` (what the viewer sees: loader, cards, counts, dialogs, login error, toasts, `fatal` boot card, offline banner, empty state, actions, skeleton), `video()` (paused, currentTime, duration, readyState, src, error, size, volume), `alive()` |
| waiting | `waitReady()`, `waitNoDialogs()`, `waitFor(fn, arg, {timeout, polling})`, `waitPlaying({minTime, timeout})`, `waitPersisted()` (catalog written to IndexedDB, so a reload is a warm boot) |
| input | `press(name, {times, delay})`, `type(text)`, `tap(target)` / `click`, `swipe({from, to, ms, steps, hold})`, `fling`, `hold(target)`, `longPress`, `scrollBy`, `pointOf` (targets are selectors, Locators or `{x, y}`); touch profiles use real touch events, others the mouse |
| app helpers | `section(name)`, `search(text)` (waits for the debounced re-render), `clearSearch()`, `cardTitles()`, `chips()`, `chip(name)`, `card(title)`, `cardCount()`, `activeSection()`, `back()` (profile-appropriate Back), `isPlayerOpen()`, `closePlayerUi()`, `fillLogin()`, `loginViaUi()`, `reload()`, `goto(query)`, `evaluate(fn, arg)` |
| environment | `throttle({cpu, network})`, `setOffline(bool)`, `blockApi(bool)`, `rotate('landscape'\|'portrait')`, `resize(w, h)`, `setVisibility('hidden'\|'visible')` |
| measurement | `metrics({gc})` (heap, nodes, listeners, layout and style counts and time, long tasks, FCP, LCP, CLS), `network()`, `resetNetwork()`, `bootMarks()`, `resources()`, `measureFrames(fn)` (fps, frames over 50 and 100 ms), `time(label, fn)`, `actionSummary()`, `lag()` |
| artifacts | `screenshot(name, {selector, fullPage, settle})` writes `tests/reports/shots/<label>/<profile>-<name>.png` and waits for the images in view; `takeErrors()`, `assertNoErrors({allow})` (uncaught page errors and `console.error`, resource-load failures excluded) |

`SEL` holds the selectors worth reusing (`list`, `card`, `hero`, `chip`, `search`, `video`, `closePlayer`, `loginServer`...). Top-level `let` bindings of `app.js` such as `uiLogs` (the app log) and `cur` are reachable from `app.evaluate`.

### Input timing

Playwright's `page.mouse` and raw CDP dispatch every move in zero time, which the app's velocity code reads as an infinite fling. `swipe`, `fling`, `hold` and `scrollBy` spread their moves over `ms`; write new gesture helpers the same way, and keep a short `hold` before releasing a slow drag.

## Writing tests

Name files `*.test.js` and put them in the matching folder: the runners pick them up (unit uses the glob in `package.json`). Style: `'use strict'`, `node:test`, `node:assert/strict`, a header comment saying what the file proves. Tests must be deterministic: no fixed sleeps (wait for a condition), no real network, no real credentials, seeded randomness (`tests/helpers/rng.js`).

### Unit test for a core module

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Text = require('../../js/core/text');          // UMD modules load with require()

test('fold maps Arabic variants to one form', () => {
  assert.equal(Text.fold('أحمد'), Text.fold('احمد'));
});
```

For a browser script that hangs its API off `window` use `tests/helpers/load-script.js` (`loadScripts(['js/platform.js', 'js/events.js'], { navigator: { userAgent: '...' } })` returns a vm `window` with storage and event-target stubs; `fake-dom.js` has `FakeElement` and `FakeDialog`). `tests/unit/core-fixtures.js` builds random Xtream payloads and M3U text; `core-legacy.js` holds verbatim copies of the pre-extraction functions used as golden masters.

### e2e test (one definition, every profile)

```js
'use strict';
const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

suite('example', { profiles: ['mobile', 'tv', 'desktop'] }, ({ t, profile }) => {
  t('search finds a title', async (app) => {
    await app.search('Midnight Harbor');
    assert.ok((await app.cardTitles()).some((x) => x.includes('Midnight Harbor')));
  });
  t('first run shows the login dialog', { open: { login: 'none', ready: 'none' } }, async (app) => {
    await app.page.waitForSelector('#dlg[open]');
  });
  t('known bug', { test: { todo: 'why it fails today' }, allowErrors: true }, async (app) => { /* ... */ });
});
```

`suite(name, { profiles, size, mock }, define)` starts one provider and one browser per file and a **fresh logged-in app (new context, empty storage) for every test**, resets the mock before each test, takes a `FAIL-<title>` screenshot on failure and fails the test when the page raised an uncaught error or `console.error` (allow expected ones with `allow: [/regex/]`). Test names get `[profile] ` in front. `t(title, { open, faults, test, allowErrors, allow, profiles }, fn(app, ctx, nodeTest))`: `open` is passed to `openApp`, `faults` are mock rules (or a function of the stack) applied before the app opens.

### Robust test (a failure the app must survive)

```js
const R = require('../helpers/robust');
suite('api-faults-example', { size: 'small' }, ({ t }) => {
  t('movies list answers 503 once', { open: { ready: 'none' }, faults: [{ target: 'get_vod_streams', kind: 'status', status: 503, times: 1 }] }, async (app) => {
    const view = await R.outcome(app, { timeout: 30000 });   // waits until the app settled into something
    await R.assertRecoverable(app, view);                     // alive, no spinner, no boot-failure card, a way forward
    await R.assertExplained(app, view);                       // a WARN/ERROR in the log and something on screen
  });
});
```

`tests/helpers/robust.js` also has `finished`, `pickMovie`, `apiCalls(stack)`, `appLogs(app)`, `stayResponsive`, `count`, `PLAYER_NOISE` (console errors the playback libraries print themselves), and `INIT`: init scripts that break the world before the app starts (`lsFull`, `lsQuota`, `lsBlocked`, `lsRaw`, `idbMissing`, `idbThrows`, `idbOpenError`, `idbOpenHangs`, `idbQuota`, `onlineControl`). Use them as `initScripts: [{ fn: R.INIT.lsFull }]`.

### Perf cell

A cell is a profile x size x CPU (x network) combination measured by `tests/perf/scenarios.js` (`measureCell`). To add a metric, record it in `interactions()` or `collectBoot()` and register it in `flatten()` (and in `COLUMNS` of `tests/perf/report.js` if it should be a headline column). In-page probes (`tests/perf/probes.js`) are serialised into the page, so they cannot use anything from their module scope. See [PERFORMANCE.md](PERFORMANCE.md).

### Conventions that keep the suites honest

- Use the profile helpers (`app.back()`, `app.closePlayerUi()`) instead of profile-specific keys when the behaviour is the same.
- A test that needs a slow path (a 25 s timeout) is gated behind `SL_SLOW`.
- A known app bug gets `{ todo: 'reason' }`, never a deleted or weakened assertion.
- Put a timing budget in a robust test only as a generous guard against pathological slowness; precise numbers belong to the perf suite.
- When a fix changes behaviour that an old test pinned, change the test in the same commit and say why in the message.

## Oracles and baselines

- **Pre-sprint behaviour.** `tests/unit/core-legacy.js` and `core-refresh.test.js` compare the extracted data layer with verbatim copies of the old inline functions. `tests/e2e/player-tvnav.test.js` reads the old focus-mover functions from git history (base commit `6afc7bf`) and runs them next to the current ones over long deterministic key walks; the answers must match at every step. It skips its oracle when git history is unavailable.
- **Perf baseline.** Export the pre-change code and measure it with the same tool (do not pipe `git archive` into `tar` in Windows PowerShell 5.1: the pipe re-encodes binary data):

  ```powershell
  New-Item -ItemType Directory -Force tests\.cache\sl-baseline | Out-Null
  git archive --format=tar -o tests\.cache\sl-baseline.tar <commit>
  tar -xf tests\.cache\sl-baseline.tar -C tests\.cache\sl-baseline
  node tests\perf\run.js --label baseline --root tests\.cache\sl-baseline --note "pre-change <commit>"
  ```

  An export has no git info, hence `--note`; the harness links `node_modules` into the export on its own. `tests/.cache/` and `tests/reports/` are git-ignored.
- **Packaging.** `tests/e2e/package-tv.test.js` proves the staged bundle survives `ares-package` minification (CI has no `ares`, so it uses the built-in packager there).

## Debugging a failure

1. Read the failure block: it names the file, the `[profile]` and the first lines of the error. `--verbose` adds timings, `--json` writes `tests/reports/<suite>-results.json`.
2. Look at the screenshot: failed `suite()` tests save `tests/reports/shots/<label>/<profile>-FAIL-<title>.png` (label `adhoc` outside the perf runner).
3. Re-run only that test visibly: `node tests\e2e\run.js --file series --profile mobile --grep "episode" --headed`.
4. Ask the page: `await app.view()`, `await app.snapshot()`, `app.consoleLog`, `await app.evaluate(() => uiLogs.map(e => e.message))` (the app's own log, passwords already redacted), `app.errors`.
5. Ask the provider: `stack.stats().log` shows what the app requested and what was faulted; `stack.setFaults(...)` to reproduce a failure by hand.
6. Timing flakes: raise the wait for a **condition**, not a sleep; check `app.lag()` (open with `{ lag: true }`) to see whether the page was busy; re-run with `--profile` to see if one profile only.
7. A seeded fuzz failure prints its seed: `$env:SL_SEED='123'; node tests\robust\run.js --file monkey`.
8. To run a suite against another checkout or an export: `--root <dir>`.

## CI

`.github/workflows/ci.yml` runs on pushes to `master`/`main` and on pull requests, Node 22, `ELECTRON_SKIP_BINARY_DOWNLOAD=1`:

| Job | Steps |
|---|---|
| `unit` | `npm ci`, `npm test`, `node build-android.js --no-sync` (stages `www/` without Gradle), `node build-lg-tv.js` (built-in packager) |
| `e2e` | `npm ci`, `npm run test:e2e` on the runner's Chrome; uploads `tests/reports/` when it fails |

The robust and perf suites and the Electron and Android tests are run locally (they are slow, machine-dependent or need devices). Before merging a larger change run `npm test`, `test:e2e`, and the robust files that match what you touched.

## Environment variable cheat sheet

| Variable | Used by | Meaning |
|---|---|---|
| `SL_ROOT`, `SL_SIZE`, `SL_PROFILE`, `SL_HEADED`, `SL_LABEL`, `SL_SUITE` | runners, harness | set by the runner flags |
| `SL_APP_ENV` | harness | JSON object of extra env for the app's `server.js` |
| `SL_SLOW`, `SL_SEED`, `SL_MONKEY_SECONDS`, `SL_LEAK_CYCLES`, `SL_HEAP_LIMITS`, `SL_HEAP_MUST_PASS`, `SL_NO_TODO` | robust suite | see above |
| `STREAMLINE_MAX_WIRE_MB`, `STREAMLINE_MAX_DECODED_MB`, `STREAMLINE_REQUEST_DEADLINE_MS`, `STREAMLINE_HANG_RELOAD_MS` | Electron main process | shrink the limits so tests can hit them with small payloads |
| `STREAMLINE_DIST_DIR`, `STREAMLINE_PACKAGER` | `build-lg-tv.js` | move the output; `auto`, `ares` or `builtin` packager |
| `PROXY_ALLOW_LOOPBACK`, `PROXY_ALLOW_CROSS_SITE`, `PROXY_ALLOWED_HOSTS`, `PORT` | `server.js` | proxy policy and port (the harness sets `PORT` and `PROXY_ALLOW_LOOPBACK`) |
| `ANDROID_HOME`, `ANDROID_SERIAL`, `SL_CDP_PORT`, `SL_OUT` | `tests/android` | SDK path, device, DevTools port (9222), report folder |
