# Testing Streamline

How the tests are organised, how to run them, how to write a new one, and how to debug a failure. Everything runs against a synthetic Xtream provider (no real account, no real network) on this machine. Entry point for agents: [AGENTS.md](../AGENTS.md). Related: [PERFORMANCE.md](PERFORMANCE.md) (perf suite and budgets), [ANDROID.md](ANDROID.md) (on-device tests), [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) (screenshot review).

## The suites

| Suite | Command | Speed | Needs | Proves |
|---|---|---|---|---|
| unit | `npm.cmd test` | seconds | Node 22 | pure logic: `js/core/*`, `Theme`, `UI`, `Platform`, `Events`, `DialogManager`, `BackNavigator`, `NativeBridge`, `LibraryLoader`, `stage-web`, the mock provider itself; plus drift guards: `core-keys` (every persisted key is registered, read with its guard, and "Reset settings" removes exactly the preferences), `core-umd` (script order and UMD rules), `design-system` (tokens, themes, WCAG contrast with a TV row per theme, every `::backdrop` variable declared on `::backdrop`, mobile scoping), `brand-icon` (every frame of `icon.ico`, 16 to 256 px, shows the brand mark: `tests/helpers/icon-check.js` decodes the frames and looks at the pixels); `core-refresh-plan` and `core-refresh` pin the refresh policy (580 pass and 1 documented todo at `c69e59a`) |
| e2e | `npm.cmd run test:e2e` | minutes | system Google Chrome | user flows in the real page on the mobile, TV and desktop profiles |
| robust | `npm.cmd run test:robust` | many minutes | Chrome (Electron for two files: `player-electron`, and `electron-packaged` after `npm.cmd run dist`) | the app survives a broken world: provider faults, offline, storage abuse, hostile and huge catalogs, CPU/heap limits, monkey input, leaks, credential leaks, the packaged Windows app |
| perf | `npm.cmd run test:perf` | minutes per run | Chrome | numbers (boot, search, tab switch, scroll jank, D-pad latency, memory) per profile, size and CPU throttle; `tests/perf/forensics/` explains them |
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
| `browse`, `search`, `series`, `favorites`, `history`, `login`, `settings` | sections and chips, search (English, Arabic, odd input), series and episodes (auto-advance, and the **Next episode** button on every profile: a tap on the phone overlay, the remote's arrows and OK on the fullscreen bar, a click on the now-playing actions; over a season boundary, not after the last episode, not for a movie; `N` and the Next-track key; an episode resumed from the history gets the button once its series' episodes are loaded), favourites, history and resume, first run and playlist sources, themes and settings |
| `mobile`, `desktop`, `tv-navigation` | profile-only behaviour: bottom nav, hero swipe, mini player, Back chain; shortcuts and fullscreen; D-pad, Back unwinding, colour keys, on-screen keyboard |
| `player-fullscreen`, `player-hero-swipe`, `player-network`, `player-races`, `player-safety`, `player-subtitles`, `player-teardown`, `player-tvnav`, `player-proxy-security` | fullscreen intents, hero gestures, load cancellation and messages, zapping and engine fallback, the safety net, subtitles end to end, 60 open/close cycles, the TV focus mover against the old implementation (oracle), the LAN proxy's caller rules |
| `player-reconnect` | a stream that fails is asked for again before the card appears (`RECONNECT`, see [ARCHITECTURE.md](ARCHITECTURE.md#reconnect-a-failed-stream-is-asked-for-again-before-the-card-appears)). Every profile: the media element errors while a movie plays, the stage (a phone: the overlay's caption and spinner) says "Reconnecting (attempt 1 of 5)", `play()` is asked again with `{reconnect:true, resumeAt}` at the position where it stopped, the picture carries on from there, `player:open` is not sent again, and after `healthyMs` of playing the count starts over. Desktop: the app's own timings (5 attempts, each at least 3 s after the one before, then the card says "Tried 5 times to reconnect" and leaves no timer behind; "Try again" starts over); closing the player or choosing another title cancels the waiting attempt; HTTP 404, 429 and a format the device cannot open are not asked for again; offline uses no attempt and the online event resumes where it stopped; zapping cancels the channel left behind and the last one gets all its attempts. The harness turns the policy off in every page it loads (`quietReconnect`: `RECONNECT.attempts = 0`), so a test sets what it needs itself |
| `player-tvdialogs` | TV only: a dialog that closes hands the focus to something visible (the same card when it is still there, else the first card or chip), an open dialog owns the remote (colour, transport and channel keys do nothing to the page behind it), a dialog over a dialog (the on-screen keyboard over "+ Playlist"), a render running behind a dialog (the background refresh does exactly that), a title playing under a dialog, a search still waiting for its pause when the on-screen keyboard closes or when the ring is in the list (the test holds the pause, so it decides when it ends: the list is never scrolled to the top from under the ring) |
| `player-settings-guard` | settings read back from storage or typed in are validated where they are used: the "TV Companion Proxy" address (type, URL parse, a missing `http://`, a pasted `/proxy` tail) and the subtitle look (size, colours, opacity); desktop profile only, the code is shared |
| `player-companion` | the TV Companion Proxy the way the packaged webOS app uses it: the page loads from `file://` (an opaque origin, so every request is cross-site), its Proxy setting points at `server.js` started with `--allow-cross-site`, and the catalog, a search and a movie all travel through `/proxy` with web security **on**; without the flag the same page is refused. Needs `build-lg-tv.js` and `server.js` in the checkout under test |
| `design` | design-system invariants on every platform, measured as geometry in the page (no screenshots compared): no horizontal overflow, placeholders that never print an id, the typo hint, an entrance fade that cannot leave the list dimmed, the effects switch, and on the TV a focus ring and text that are never clipped or hidden behind the hint bar |
| `design-fit` | TV and desktop: the player's control bars (the fullscreen bar and the now-playing actions) hold under wider text. A stress from `tests/helpers/fit.js` (a wide font stack, extra tracking and a text-size factor of 1, 1.15 and 1.3, because the real LG panel draws text wider than desktop Chrome) with every control shown, a very long Arabic title and subtitle name, in fullscreen and inline at 1920x1080 and 1280x720 (desktop: 1366x768 and 1280x720), for a movie, a live channel and an episode: every control inside its container, the 5 % overscan-safe area (TV), every clipping ancestor, no label spilling out of its button, no box scrolling sideways, no clipped focus ring; and no text glyph (`◀ ▶ ←`, `II`) in the bar, the seek HUD or the progress badge. All profiles: the heart and remove buttons of the History, episode and beside-the-player rows sit on the vertical centre of the row, the thumbnail and the text block (one-line, two-line, Arabic and very long titles, also under the 1.3 text stress), as circles of one size, the same distance from the right edge in every row, at least 44 px on a phone. `SL_SHOTS=1` also saves screenshots of the stressed bars and the rows |
| `design-fit-screens` | TV only: every other TV screen under the same stress (a text factor of 1.15 on every element of the page; `SL_FIT_FACTORS=1,1.15,1.3` runs more) at 1920x1080 and 1280x720, about 60 screens from the recipes of `tests/helpers/fit-screens.js`: first run and the Add playlist tabs, Movies with the hero (and a very long hero title), a category, Series and Channels, a series with its resume button, the episodes error card, search (results, none, a typo, a long Arabic query, other tabs, the keyboard docked beside the results), Favorites, History, Settings, the subtitle dialog, logs, exit, the select picker, the on-screen keyboard in every layout, toasts, the offline banner, the hint bar, the player page (a movie, an episode, a failed stream), the fullscreen bar, the recovery card of a crashed start, and a hostile provider (300 character category, 5000 character title, markup). The probes (`scan`, `rings`): no text or control in the safe band or cut off by a clipping box, no app text cut with an ellipsis or word broken, nothing sticking out of its box, nothing scrolling sideways, no controls covering each other, no placeholder wider than its field, no symbol character in the app's own text, and the focus ring of every focusable element reached by the D-pad (first and last rows of a long list) never clipped. A separate test pins the hint bar: all seven hints on a 1080p window, whole hints only, the four colour keys always; another pins the keyboard preview: the caret of a long value stays in view when the keyboard opens on it, while typing and while deleting. `SL_SHOTS=1` saves a screenshot of every screen |
| `card-skip` | grid cards skip their contents off-screen (`content-visibility`) on the TV (lite effects, 1080p) and a portrait phone: the estimate every card carries equals the tallest card and is never smaller (rows, grids, channels, search results), the padding that cancels the negative margin moves nothing, no box sticks out of a card (the ring and the ink of the text are not cut by paint containment), the list never grows while it is scrolled, the remote reaches a card that was never drawn (a jump, then the arrows) and a redraw puts the ring back on the same card; and what must not skip does not (the cards of a strip, a desktop, a TV with full effects or in another window size, a landscape phone's grid); the tests measure the whole list: `app.listSettled()` first, because a long list writes its tail in idle slots |
| `core-data` | the data layer end to end: indexed search, episode caching, persistence, cache hydration, playlist switching, storage failures, the NEW badge (from the provider, from IndexedDB and from the fast-boot snapshot) |
| `list-chunks` | progressive list painting with the idle slots held back by a stub: a head first and the rest after, head plus chunks equal to one whole write (category grid, poster rows, search results), a newer render drops the old tail, an identical render keeps the nodes, a scroll near the end writes the next part, a scrolled list is written whole, the playing row is written at once, zapping (CH+) only moves the playing mark and keeps every row node (also when it lands past the written part of a long list: the row is written, marked and scrolled into view) while a favourite on the open channel still redraws the list, the D-pad and Back from a series reach cards that were not written yet |
| `package-tv` | builds the `.ipk` with `ares-package` and with the built-in packager into `tests/.cache`, unpacks it in pure Node and checks the content |

| robust file | Covers |
|---|---|
| `api-faults`, `stale-cache`, `network` | every provider call broken every way; a partial refresh keeps the cache; offline, slow links, reconnect |
| `storage`, `environment`, `catalog`, `credentials` | full/blocked/missing storage and garbage settings; rotation, resize, visibility; hostile titles and 32k/15k/11k catalogs; no secret in any log |
| `player-faults`, `zapping`, `leaks`, `throttle`, `heap-limit`, `monkey` | broken streams end in an error card (the harness's reconnect policy is off) or, with it on, are asked for again and then end in the card ("Tried 5 times to reconnect", bounded, nothing left running; a 404 is not asked for again); latest pick wins; heap/DOM/listeners plateau; 4x and 6x CPU; capped heaps; seeded random input |
| `player-server`, `player-electron` | `server.js` (allow-list, SSRF rules, caching, compression, the command-line flags with their precedence over the environment, `--help`, the start-up banner); the Electron IPC HTTP client, caps, crash recovery, catalog saves that arrive together (skips itself where Electron cannot start) |
| `electron-packaged` | the **packaged** Windows app, `dist\win-unpacked\Streamline.exe` (build it first: `npm.cmd run dist`; skips itself, saying so, when it is missing), on a throw-away `--user-data-dir` under `tests/.cache` and the mock provider with an unmistakable password. Static: `app.asar` holds every file `index.html` and `main.js` load (`js/**`, `styles/**`, `hls.min.js`, `mpegts.js`) byte for byte, nothing else, no `app.asar.unpacked`; the executable says the package version and carries `icon.ico` (the icon resource is read back through the Windows API and compared). Running: the window opens from inside the asar with the preload bridge, no Node in the page, no renderer error and no host but the provider contacted; hls.js and mpegts.js load lazily from the asar; the first-run login form, the catalog, search and a movie (`video.currentTime` advances) work; `catalog-cache.json` is complete with the password DPAPI-encrypted; no log, log file or cache holds the login; a relaunch with the provider blocked shows the saved catalog; after deleting the profile's IndexedDB the disk cache restores the lists and the login; closing the window ends every process (checked by id, with a Windows process query on the package's path, so other copies of the app are never touched). `--root DIR` (`SL_ROOT`) tests another checkout's `dist`. About 30 s, the first launch of a fresh build 15 to 20 s |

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
| `/img/<vod\|live\|series\|backdrop\|episode>/ID.svg` | generated posters (a few are 404, slow or multi-megabyte): SVG with the title by default, or with `images: 'raster'` (`--images raster`) a PNG body (342x513) on the same URL from `tests/mock/raster.js` |

Sizes (`size` option, `--size`): `tiny` 40 movies / 12 series / 24 channels, `small` 200 / 60 / 80, `default` 2,000 / 600 / 400, `huge` 32,000 / 15,000 / 11,000. The catalog is generated from a seed (`seed` option), so every run sees the same titles. Anchor titles tests can search for are listed by `GET /__mock/info` (`stack.known`): for example "Midnight Harbor" and the Arabic "ليل القاهرة". `mock: { hostile: true }` adds titles and categories that break naive rendering (markup, 5000-character names, ZWJ emoji, bidi overrides, control characters, a lone surrogate, names like `__proto__`).

Provider options (`mock` option of `startStack`, also `POST /__mock/config`): `maxConnections`, `gzip`, `phpJson`, `mediaBytesPerSec`, `imageCache`, `images` (`'svg'` default, `'raster'`), `cacheLists` (generate big lists once: steadier perf timings), `liveMode` (`'fixture'` or `'fail'`), `m3uContentType`, `outputFormats`, `credentials`, `counts`, `hostile`.

Why `images: 'raster'` exists: an SVG poster is a document of its own that lays out and paints on the main thread, so a grid of SVG posters adds about 670 ms to a 6x TV cold boot that a real catalog's JPEG posters (decoded off the main thread) do not cost. Performance runs that gate on main-thread time use `--images raster`; the default stays SVG so older reports remain comparable.

Run it by hand: `node tests\mock\xtream-server.js --port 0 --size small [--seed N] [--gzip] [--hostile] [--images raster]`.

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
| `basePath`, `startUrl`, `setup` | none | experiments: `basePath` serves a copy of the app from a sub-folder of the app server, `startUrl` opens any other page first (for example a `file://` copy), `setup(context)` runs before the first navigation (request rewriting) |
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
| app helpers | `section(name)`, `search(text)` (waits until the debounced search has run: the list changed, or the search found it as it was, because an identical write is skipped and clearing an empty query changes nothing), `clearSearch()`, `cardTitles()`, `chips()`, `chip(name)`, `card(title)`, `cardCount()`, `listSettled()` (completes the list: a long list paints its first cards at once, the next ones in idle chunks and the rest on demand, so `cardCount`, `cardTitles`, `view` and `search` call it first), `activeSection()`, `back()` (profile-appropriate Back), `isPlayerOpen()`, `closePlayerUi()`, `fillLogin()`, `loginViaUi()`, `reload()`, `goto(query)`, `evaluate(fn, arg)` |
| environment | `throttle({cpu, network})`, `setOffline(bool)`, `blockApi(bool)`, `rotate('landscape'\|'portrait')`, `resize(w, h)`, `setVisibility('hidden'\|'visible')` |
| measurement | `metrics({gc})` (heap, nodes, listeners, layout and style counts and time, long tasks, FCP, LCP, CLS), `network()`, `resetNetwork()`, `bootMarks()`, `resources()`, `measureFrames(fn)` (fps, frames over 50 and 100 ms), `time(label, fn)`, `actionSummary()`, `lag()` |
| artifacts | `screenshot(name, {selector, fullPage, settle})` writes `tests/reports/shots/<label>/<profile>-<name>.png` and waits for the images in view; `takeErrors()`, `assertNoErrors({allow})` (uncaught page errors and `console.error`, resource-load failures excluded) |

`SEL` holds the selectors worth reusing (`list`, `card`, `hero`, `chip`, `search`, `video`, `closePlayer`, `loginServer`...). Top-level `let` bindings of `app.js` such as `uiLogs` (the app log) and `cur` are reachable from `app.evaluate`.

### Input timing

Playwright's `page.mouse` and raw CDP dispatch every move in zero time, which the app's velocity code reads as an infinite fling. `swipe`, `fling`, `hold` and `scrollBy` spread their moves over `ms`; write new gesture helpers the same way, and keep a short `hold` before releasing a slow drag.

### The fit probes (`tests/helpers/fit.js`)

Why: the real LG panel draws text wider than desktop Chrome and may run a 1280x720 page, which the harness alone never shows. Used by `design-fit.test.js` (the player bars and list rows) and `design-fit-screens.test.js` (every screen).

| Helper | Does |
|---|---|
| `stress(app, { factor, tracking, roots })` / `unstress(app)` | a wide font stack (`Verdana,'DejaVu Sans',Tahoma,...`), 0.02em tracking and a text-size factor on every element under `roots` (default the player; `['body']` for a screen, called again after the screen redraws, since a new node is not stressed) |
| `scan(app, { scope, safe, margins, exempt, data, ignore, scrollX, scrollY, cuts })` | the open dialog (else the page, or a selector) for anything that does not fit: `outside` (text or a control in the safe band: 5 % of the window, or `margins` in px; `exempt` selectors are chrome on the edge on purpose), `cut` (cut off by an ancestor that clips), `ellipsis` (the app's own text cut with an ellipsis or a clamp: `DATA_TEXT` lists the provider and viewer text that may be), `spills`, `scrolls` (a box scrolls sideways), `overlap` (controls covering each other), `wrap` (a broken word, a label over three lines), `field` (a placeholder or chosen option wider than its field), `page`. Returns `[{ kind, el, text, px }]`. It measures what is drawn: the contents of a grid card below the fold that skips them (`content-visibility:auto`) are not looked at (they have no layout), and a control with a negative margin (the grid cards: ring room as padding, taken back by the margin) counts as the margin box it takes in the layout |
| `rings(app)` | puts the D-pad focus on every focusable of the open layer (the first and last rows of a long list; the hero reached after scrolling the list to the top, as the remote does) and checks that its 12 px ring is inside the window and every box that clips it; leaves scroll offsets and focus as they were |
| `idle(app)`, `format(found)` | waits for two frames and every finite animation; one line per problem |
| `fit(app, spec)`, `fitRows(app)` | the checks of one control bar and of the parts of list rows (the older, narrower probes) |

`tests/helpers/fit-screens.js` holds the recipes of the TV screens: `MAIN` (a logged-in app), `FIRST_RUN`, `HOSTILE` (a provider with hostile titles), `reset(app)` (back to a plain Movies page: no dialog, keyboard, player, series, search, toast or scroll), `OPEN` (how each kind opens the app) and `inspect(app, screen)`, which applies the safe-area rules of the TV and the glyph probe to the screen on show. Add a screen as `{ id, go(app) }` (plus `scope`, `exempt`, `safe` where the default rules do not fit) and put its id in a group of the test.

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

A cell is a profile x size x CPU (x network) combination measured by `tests/perf/scenarios.js` (`measureCell`). To add a metric, record it in `interactions()` or `collectBoot()` and register it in `flatten()` (and in `COLUMNS` of `tests/perf/report.js` if it should be a headline column). In-page probes (`tests/perf/probes.js`) are serialised into the page, so they cannot use anything from their module scope. Gate on main-thread numbers with `--images raster` (see the mock provider above). See [PERFORMANCE.md](PERFORMANCE.md) for the budgets and the forensics tools below for finding *why* a number moved.

### Conventions that keep the suites honest

- Use the profile helpers (`app.back()`, `app.closePlayerUi()`) instead of profile-specific keys when the behaviour is the same.
- A test that needs a slow path (a 25 s timeout) is gated behind `SL_SLOW`.
- A known app bug gets `{ todo: 'reason' }`, never a deleted or weakened assertion.
- Put a timing budget in a robust test only as a generous guard against pathological slowness; precise numbers belong to the perf suite.
- When a fix changes behaviour that an old test pinned, change the test in the same commit and say why in the message.

## Performance forensics (`tests/perf/forensics/`)

The perf suite says *that* a number moved; these tools say *why*. All of them need one Chrome and nothing else running, write under `tests/reports/forensics/<label>/` (git-ignored) and are described with their options in the header comment of each file. The host is shared and noisy (identical variants differ by about 200 ms in boot wall time), so prefer the interleaved tools (`ab.js`, `series.js`, `css-bench.js`, `card-bench.js`) to two sequential runs.

| Tool | Use |
|---|---|
| `collect.js --root DIR --label NAME --profile tv --cpu 6 --reps 4 [--images raster] [--phases cold,warm,tab,chip,search,dpad,play]` | records a Chrome trace and a V8 CPU profile per phase (cold boot, warm boot, tab and chip switches, search burst, D-pad, play start) and a per-phase `summary.json`; `--variants` boots rewritten copies of the app (see `experiment.js`) |
| `report.js --base LABEL --head LABEL [--dir tv-6x] [--section phases\|buckets\|events\|scripts\|functions\|ranked]` | side-by-side medians of two collected labels: where main-thread time went |
| `series.js --roots base=DIR,head=DIR --prefix NAME` | runs `collect.js` for several roots round-robin so drifting host load hits every root alike |
| `ab.js --root DIR --variants a,b --scenarios tab,chip,rerender,dpad --rounds 8 --cpu 6` | in-page A/B: toggles variants (injected CSS, patched app functions) inside one running page and measures them alternately; "wins" counts rounds faster |
| `js-ab.js --root DIR --switch progressive\|debounce\|inplace\|custom [--off EXPR --on EXPR] --scenarios tab,chip,burst,zap,dpad,play --rounds 8 --cpu 6` | in-page A/B of the JS render-pipeline switches (config objects of `js/app.js`: `LIST_HEAD`, `SEARCH_DEBOUNCE`, `PLAY_IN_PLACE`, or two expressions of your own): latency of every action and the main-thread busy time over the scenario, idle work included, as medians, paired differences and rounds won |
| `experiment.js`, `variants.js` | boot the app under variants of its own files against a control; compact comparison table |
| `css-bench.js`, `card-bench.js`, `css-stats.js`, `sizes.js`, `probe-layers.js` | micro-benchmarks and static inventories: style/layout cost of the stylesheets and of a 300-card grid, selector kinds and costly declarations, script and CSS sizes (raw, gzip, minified), composited layers and paint properties |
| `waterfall.js TRACE`, `recalcs.js TRACE` | read a recorded trace like the DevTools Performance panel: long tasks, every style recalculation and layout with its trigger (`analyze.js` and `trace.js` are the libraries behind the analysis and the recording) |
| `snapshot.ps1 <name>` | copies the working tree (uncommitted edits included) to `tests/.cache/sl-<name>` so a long measurement keeps a fixed copy while you keep editing |

Method that held up in the sprint: measure the baseline and the head in the same interleaved series, confirm a suspect with an in-page A/B (8 to 10 rounds), then ship the fix and re-run the series. The numbers are in [PERFORMANCE.md](PERFORMANCE.md).

## Android on-device scenarios (`tests/android/`)

`node tests\android\run.js list` prints them; each scenario runs inside `saveState()` / `restoreState()` (display size, font scale, rotation, theme, animations and navigation mode always come back), writes `report-<scenario>-<time>.json` (default folder `%TEMP%\sl-android`) and exits non-zero when a check fails or a crash or ANR line shows up in logcat. Common options: `--apk=path` (install first), `--out=dir`. Full map, device matrix and emulator pitfalls: [ANDROID.md](ANDROID.md).

| Scenario | Checks |
|---|---|
| `startup`, `trace`, `launch`, `splash`, `ab` | cold-start timing, the `Startup` log timeline, the frame timeline (no white flash or blank frame between splash and page), the splash waiting for the first paint while every poster fails, A/B of two APKs |
| `memory`, `huge`, `posters`, `cycles` | meminfo through boot, scrolling, playing and closing; a 58,000-item catalog; 600x900 to 2000x3000 posters; open/close cycles must not grow Activities or WebViews |
| `http`, `poster-host` | huge JSON through Capacitor HTTP vs `fetch` vs XHR; a title still starts while a poster host never answers |
| `crash`, `service`, `back`, `plugins`, `matrix` | renderer crashes and process death, media notification and foreground service, the Back chain on the device and Back at the root parking the task, every Capacitor plugin answers, screens x densities x font scales x orientations x themes |

## Real-provider smoke test (`tests/real/check.js`, manual)

The suites above never touch a real account. When you want the same flows against your own provider (a catalog of tens of thousands of items, real posters, a real `.mkv`), run the manual check; no runner globs it:

```powershell
$env:SL_REAL_PW = '<password>'                       # typed into the real login form; never printed, never saved
node tests\real\check.js --profile tv --cpu 6 --label real-tv                       # TV profile (Web0S UA, 1920x1080), CPU throttled 6x
node tests\real\check.js --profile tv --cpu 6 --ipk dist\com.streamline.iptv_1.2.0_all.ipk --label real-ipk   # the packaged LG bundle from file://
node tests\real\check.js --profile mobile --cpu 4 --label real-mobile --play 0      # phone profile, no playback
node tests\real\check.js --profile tv --cpu 6 --play 0 --next 1 --label real-next    # also plays two episodes of a real series, the second through the Next episode button
node tests\real\check.js --profile tv --cpu 6 --play 0 --reconnect 1 --label real-reconnect   # plays a real movie, breaks the stream, and checks it is asked for again and carries on where it stopped
```

It starts `server.js` on a free port (or extracts the `.ipk` with pure Node and opens it from `file://` with the flags that mimic the webOS web view), logs in through the form (server and user come from the form's own prefilled values, or `SL_REAL_SERVER` / `SL_REAL_USER`), then reports the first load, two warm boots under the throttle, tab switches, search timings (including a typo), opening a series, D-pad latency on the TV profile, one movie played for a few seconds (then closed) and the History row alignment (`--next 1` adds the two-episode check, each stream closed before the next starts). Screenshots land in `tests/reports/real/<label>/`; every printed line is masked. **It plays one stream at a time: an account usually allows a single connection, so do not run it while anyone is watching.**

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

`.github/workflows/ci.yml` runs on pushes to `master`/`main` and on pull requests, Node 22, `ELECTRON_SKIP_BINARY_DOWNLOAD=1` (the workflow has not run on GitHub yet: it was only checked locally, see [STATUS.md](STATUS.md)):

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
| `SL_FIT_FACTORS`, `SL_SHOTS` | `design-fit-screens` (`SL_SHOTS` also `design-fit`) | text factors of the stress (`1,1.15,1.3`, default `1.15`); save a screenshot of every screen |
| `STREAMLINE_MAX_WIRE_MB`, `STREAMLINE_MAX_DECODED_MB`, `STREAMLINE_REQUEST_DEADLINE_MS`, `STREAMLINE_HANG_RELOAD_MS` | Electron main process | shrink the limits so tests can hit them with small payloads |
| `STREAMLINE_DIST_DIR`, `STREAMLINE_PACKAGER` | `build-lg-tv.js` | move the output; `auto`, `ares` or `builtin` packager |
| `PORT`, `HOST`, `PROXY_ALLOW_LOOPBACK`, `PROXY_ALLOW_CROSS_SITE`, `PROXY_ALLOWED_HOSTS` | `server.js` | proxy policy and port; each has a flag (`--port`, `--host`, `--allow-loopback`, `--allow-cross-site`, `--allowed-hosts`) that wins (the harness sets `PORT` and `PROXY_ALLOW_LOOPBACK`) |
| `ANDROID_HOME`, `ANDROID_SERIAL`, `SL_CDP_PORT`, `SL_OUT` | `tests/android` | SDK path, device, DevTools port (9222), report folder |
