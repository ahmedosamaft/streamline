# Performance

Budgets, how to measure, what was optimised and why, and what it costs. The slowest target is the LG TV (webOS 25, Chromium 120, a weak CPU and little memory), then low-end phones; every performance decision is made for them first. Rules for agents: [AGENTS.md](../AGENTS.md) (rules 10, 14, 15). Suites and harness: [TESTING.md](TESTING.md). Effects and the `fx-lite` profile: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md). Memory pressure: [ARCHITECTURE.md](ARCHITECTURE.md) section 6.

## Targets and budgets

There are two kinds of numbers: **hard budgets** that fail a test, and **measurements** that the perf suite records and compares against a baseline (no pass/fail; changes under 5 percent count as noise).

### Hard budgets (enforced by tests)

| Budget | Where |
|---|---|
| search index of 60,000 titles builds in under 150 ms (best of 5); a query's p95 is under 15 ms | `tests/unit/core-search.test.js` |
| the index is rebuilt after a memory drop and the first query answers within 400 ms (build budget 150 ms); the first typo fix builds its word list in under 1.5 s | `core-search.test.js` |
| `hydrate` + group index of a 58,000-item Xtream catalog under 400 ms | `tests/unit/core-catalog.test.js` |
| the redactor stays linear on pathological input (bounded to 200,000 characters, typically 1 to 10 ms) | `tests/unit/core-redact.test.js` |
| at **4x CPU slowdown** (scaled by `cpu / 4`): catalog ready in 25 s, a tab switch 2.5 s, category chips 7.5 s, search 6 s, opening a series 8 s, starting a movie or episode 20 s, the page never frozen for more than 4 s | `tests/robust/throttle.test.js` (also 6x on the TV profile) |
| the huge catalog (32k movies, 15k series, 11k channels) boots with the JS heap capped at 512 and 256 MB; 192 and 128 MB are reported, not required (`SL_HEAP_MUST_PASS`) | `tests/robust/heap-limit.test.js` |
| 60 open/close cycles of the player, the series page and an aborted start: heap, DOM nodes and listeners plateau | `tests/robust/leaks.test.js`, `tests/e2e/player-teardown.test.js` |
| a heavy saved state starts within 15 s and the page answers within 1.5 s; failures keep the page responsive (typically 400 to 800 ms windows) | `tests/robust/storage.test.js`, `network.test.js`, `api-faults.test.js`, `environment.test.js` |

### Structural budgets (rules in the code)

| Item | Value |
|---|---|
| list length | 500 items per list (`Showing first 500 of N`); card rows: 14 rows of 20 |
| first screen | `fastBootV1` holds up to 220 movies and renders on the first frame |
| series episode lists kept in memory | the 40 most recently opened (`seriesEpisodeCache`); the open and the playing series are never dropped |
| IndexedDB in-memory layer | 64 entries / 20,000 cost, never `catalogV*` |
| search results memo | 8 results / 150,000 cost |
| progress writes | held in memory per tick, written at most every 1.5 s (`WATCH_SAVE_MS`) and on `pagehide` / `visibilitychange` / `closePlayer` |
| logs | 600 entries in the app and in Electron main; the safety net keeps 200 |
| poster fades | only the first 8 images of a burst fade in |
| hero | 32x48 canvas backdrop; tick 100 ms, 250 ms in lite |
| network (`NET`) | 25 s to first byte, 25 s of silence, 100 MB body cap; Electron: 80 MB wire / 256 MB decoded, 5 min deadline |

## How to measure

Use the perf suite for page-level numbers, the unit budgets for algorithms, DevTools or the device tools for anything native. Always measure **before and after** with the same tool on the same machine, one browser at a time, nothing else heavy running.

### The perf suite (`tests/perf/`)

```powershell
node tests\perf\run.js --label dev                       # the standard cells (below), 3 runs each
node tests\perf\run.js --label dev --profile tv --size default --cpu 6 --runs 5
node tests\perf\run.js --list                            # print the cells without running
node tests\perf\compare.js baseline.json dev.json --brief   # one line per cell: A -> B and the change
node tests\perf\compare.js baseline.json dev.json --all --cell tv/default/6x
```

| Flag | Meaning |
|---|---|
| `--label NAME` | the report is `tests\reports\NAME.json`; screenshots go to `tests\reports\shots\NAME` |
| `--root DIR` | measure another checkout, for example a baseline export ([TESTING.md](TESTING.md#oracles-and-baselines)) |
| `--profile`, `--size`, `--cpu`, `--net` | pick cells (`small,default,huge`; CPU slowdown `1,4,6`; network `none`, `fast3g`, `slow3g`, `4g`) |
| `--full` | every profile x size x CPU combination |
| `--runs N` | boot repetitions per cell (default 3; huge defaults to 2) |
| `--no-interact` | boot only |
| `--note TEXT` | free text kept in the report (needed for roots without git info) |

Standard cells: mobile small 1x, default 1x, default 4x, default 4x on fast 3G, huge 1x; TV small 1x, default 1x, default 6x, huge 6x; desktop small, default, huge at 1x. The CPU throttle (`Emulation.setCPUThrottlingRate`) approximates a phone at 4x and the TV at 6x; the provider caches its big lists (`cacheLists`) so timings do not include generation. The first page of a fresh browser is booted once and thrown away.

Each cell records (medians over the runs; every number is lower-is-better except fps):

| Key | Meaning |
|---|---|
| `cold.*`, `warm.*` | cold boot (fresh storage) and warm boot (reload with the catalog cached): `fcp`, `lcp`, `firstCards` (first cards on screen), `catalogReady`, `heapMB`, `nodes`, `listeners`, `longTaskCount`, `longTaskMs`, `blockingMs`, `scriptMs`, `layoutMs`, `styleMs`, `taskMs`, `bytesTotal`, `bytesScript`, `bytesCss`, `bytesApi`, `bytesImage`, `requests`, `appJsBytes`, `vendorJsBytes`, `cssBytes`, `pageErrors` |
| `search.first.*`, `search.next.*` | first and following searches: `dom` and `paint` time (two animation frames after the DOM change), `render` (time inside `render()` when the probe is installed), p50 and p95 |
| `tab.*`, `chip.*` | section switches and category switches: `paint`, `script`, `render` |
| `scroll.*` | scroll jank over a long list: `frames`, `over50`, `over100`, `maxMs`, `p95Ms`, `fps`, `longTaskMs`, `layoutCount` |
| `series.open.p50`, `series.back.p50` | opening a series and coming back |
| `dpad.*` | TV only: key-to-focus and key-to-paint latency (`focus.p50`, `paint.p50`, `paint.p95`, `paint.max`) |
| `play.startMs` | movie start |
| `after.*` | heap, DOM nodes and listeners after about 25 interactions; `after.heapGrowthMB` |

The headline columns (`COLUMNS` in `tests/perf/report.js`) are: cold FCP, cold cards, cold ready, warm ready, search first / p50 / render, tab p50 / p95 / render, chip p50, jank over 50 ms, scroll fps, D-pad p95, heap after boot and after, nodes, long tasks, cold bytes and play start.

### Other tools

| Tool | Use |
|---|---|
| `node tests\perf\profile-boot.js --root DIR --profile tv --size default --cpu 6` | CPU-profiles a cold and a warm boot and prints self time per script and the hottest functions: where boot time goes |
| `node tests\perf\player-bench.js --root DIR --label NAME [--only boot,leak,dpad,seek,playcpu]` | TV boot at 6x, player open/close leaks, D-pad latency on a 500-card grid, seek and pause cost with a large history, steady-state playback CPU; `--compare DIR` interleaves two checkouts |
| `node tests\perf\player-electron-bench.js --root DIR [--compare DIR]` | Electron main process: a large gzip catalog through the IPC HTTP client (round trip, main-thread stall, peak RSS) |
| `app.metrics({ gc })`, `app.measureFrames(fn)`, `app.lag()`, `app.bootMarks()`, `app.resources()` | the same measurements inside a one-off test or script ([TESTING.md](TESTING.md#the-harness-testshelpersharnessjs)) |
| `tests/perf/probes.js` | in-page timers (`probeClick`, `probeSearch`, `probeSeries`, a D-pad probe, a `render()` wrapper); serialised into the page, so they cannot use module scope |
| `node tests\android\run.js startup\|launch\|memory\|huge\|http` (and `cycles`, `trace`, `ab` on sprint/android) | device cold start, first paint, memory, leaks ([ANDROID.md](ANDROID.md)) |
| LG TV: `ares-device.cmd -d tv -r -id com.streamline.iptv` | CPU and memory of the running app on the real TV ([BUILD-RELEASE.md](BUILD-RELEASE.md)) |
| Chrome DevTools Performance with CPU 4x or 6x | one interaction at a time; look for long tasks and forced layouts |

### Method

1. Pick the cells that matter for your change (a list or render change: TV and mobile at `default` and `huge`; a boot change: cold and warm; a style change: scroll and tab p95).
2. Export the code before your change (baseline recipe in [TESTING.md](TESTING.md#oracles-and-baselines)) and run both with the same command; or interleave them with `player-bench --compare`.
3. Repeat when the difference is under about 10 percent: the machine's own load moves numbers by that much.
4. Report the cell, the metric, before and after, and the commit; a speed claim without a number is not accepted.
5. Fix regressions on the TV profile first; a win on desktop that costs the TV is not a win.

## What was optimised and why

| Area | Change | Why / effect | Where |
|---|---|---|---|
| search | one folded haystack per catalog array and a few native `indexOf` scans plus a counting sort, instead of scoring every item per keystroke | in the first compare search p50 fell from about 1,000 ms to about 155 ms at 1x on small and default catalogs (75 to 85 percent less on every cell, except the huge catalog at 6x on the TV profile, where the gain was smaller) | `js/core/search.js` |
| search | index built in idle slices (`Search.warm`, about 4 ms each) so the first search neither waits nor freezes a slow TV; a search that arrives earlier finishes the work itself | no jank, no cold first query | `core/search.js`, `setCatalog` |
| search | debounce 140 ms (was 1 s); results memoised (8 / 150k cost); typo tolerance only for queries with no match, vocabulary freed 60 s after use | responsive without wasted work | `SEARCH_DEBOUNCE_MS`, `core/search.js` |
| lists | favourites, continue-watching and category lookups come from cached per-array views (`Library.sectionView`, about 5 ms to build for 32k items) instead of rescanning every title on each render | cheaper `render()` on big catalogs | `core/library.js`, `render()` |
| lists | playback events never rebuild the list (up to 500 rows): the playing row's bar is updated in place; pause/play label follows the click | no list rebuild on pause; lower main-thread cost during playback | `updatePlaybackProgress`, commit `30a2a1c` |
| boot | `hls.js` and `mpegts.js` (about 630 KB) load on first use; a movie never loads them | cold transfer on a small catalog fell from about 1.2 MB to about 0.36 MB; less to parse before first paint | `js/lib-loader.js` |
| boot | `fastBootV1` (220 movies) paints at once; each boot step is isolated; the raw IndexedDB payload (about 3.5 MB for 58,000 titles) is released once hydrated | fast first frame, lower resident memory | `bootStage`, `persistCatalog` |
| memory | series episode LRU (40), in-memory IndexedDB layer excludes the catalog, `memory:low` drops rebuildable caches cheapest-first, caches are rebuilt lazily | huge catalogs stay inside the TV's heap; heap after interactions fell by about 6 to 20 percent | `core/lru.js`, `core/memory.js`, `app.js` |
| rendering | cheap thumbnails: 24 static hue classes, no per-element custom property, pseudo-elements only on `.nop`; one fade for a whole view; first 8 images of a burst fade | style recalculation per tab switch fell from about 43 ms to about 6 ms (commit `827c0ea`) | `styles/app.css`, `js/ui-kit.js`, `enterView` |
| rendering | `fx-lite`: no backdrop blur, flat shadows, short transitions, no loops; hero backdrop is a 32x48 canvas stretched by CSS (no blur filter) | the TV and low-memory devices avoid GPU-heavy effects | `styles/tokens.css`, `Platform.fx`, `paintHeroBackdrop` |
| TV navigation | the focus mover reads geometry once per key (it was three passes), caches visibility rects, uses `checkVisibility()`, and in vertical lists checks visibility only outward from the focused row | lower D-pad latency; behaviour pinned by an oracle test | `moveTvFocus`, `collectFocusables`, `visibleRect` |
| player | play generations, lazy libraries, `isolated` video handlers, abortable network layer | no stale work after zapping; teardown plateaus (no leaks over 60 cycles) | `play`, `tryPlay`, `closePlayer` |
| progress | watch state kept in memory and written at most every 1.5 s | a held seek key no longer does three JSON writes per tick on a TV | `scheduleWatchSave` |
| Electron | async gzip decode with large output chunks and size caps, cancellable requests, catalog written array by array, no background throttling | the main process stays responsive during a 30+ MB catalog; a covered window keeps playing | `main.js` |
| server | gzip cache, ETag/304, proxy timeouts, caps and abort on disconnect | fast LAN browser loads, no runaway proxy requests | `server.js` |
| Android | brand splash until first paint, renderer-crash recovery, WebView destroyed with its activity (a recreation used to leak an Activity and a WebView), WebView text zoom instead of recreating, R8 shrink **(sprint/android)** | perceived start time, memory stability | `android/`, [ANDROID.md](ANDROID.md) |

## Known costs and trade-offs

- **Boot work grew.** The core modules, the safety net and the redactor add script to parse and run before first paint. An early compare showed cold and warm "catalog ready" slower than the pre-sprint code on small catalogs while search, transferred bytes and memory were better; check the results table below, and use `profile-boot.js` to see where boot time goes before adding more.
- **The search index and the typo vocabulary use memory** (a few MB each on a big catalog). They are built lazily, the vocabulary is freed 60 s after its last use, and both are dropped under memory pressure and rebuilt on the next query (about 100 ms for 60,000 titles).
- **Idle warm-up competes with early interaction** on a slow TV; it is skipped while the app is under memory pressure and a query that arrives first builds the index itself.
- **Redaction runs on every log line.** It is linear and bounded, but logging in a hot path is still wrong: never log from `timeupdate` or per-frame code.
- **Lite mode trades polish for speed.** No blur and glow on the TV by design; do not "fix" that without a measurement.
- **Lists stop at 500 items** so DOM size and style cost stay bounded; the user narrows by search or category.
- **Throttled CPU is an approximation.** 4x and 6x slowdowns do not reproduce a real TV's GPU, memory bandwidth or storage; confirm important TV changes on the device.
- **Perf numbers depend on the machine.** Compare runs from the same machine in the same session.

## Results (to be filled at the end of the sprint)

Fill this table from the final perf report so the numbers have an owner and a date:

```powershell
node tests\perf\run.js --label final                       # on the merged master
node tests\perf\compare.js baseline.json final.json --brief   # baseline = pre-sprint export (commit 6afc7bf), measured on the same machine
```

| | |
|---|---|
| Machine, Chrome version, date | _to be filled_ |
| Baseline | _pre-sprint export `6afc7bf`, report `baseline.json`_ |
| Final | _commit and report_ |

| Cell (profile/size/CPU) | Cold ready (ms) | Warm ready (ms) | Search p50 (ms) | Tab p50 (ms) | D-pad p95 (ms) | Jank > 50 ms | Heap after (MB) | DOM nodes | Cold bytes (kB) | Play start (ms) |
|---|---|---|---|---|---|---|---|---|---|---|
| mobile/small/1x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | n/a | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| mobile/default/4x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | n/a | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| mobile/huge/1x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | n/a | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| tv/default/1x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| tv/default/6x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| tv/huge/6x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| desktop/default/1x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | n/a | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| desktop/huge/1x | _TBD_ | _TBD_ | _TBD_ | _TBD_ | n/a | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

Write each cell as `baseline -> final (change)`, taken from `compare.js --brief`. Add the Android device numbers (`startup`, `memory`, `huge` scenarios: device, build, median cold start in ms, peak PSS in MB) in a second table when they are measured.

## Performance checklist for a change

- [ ] Does it add work per frame, per keystroke or per list item? Measure it; cap it.
- [ ] Does it add a blur, shadow, filter or loop? Give it a flat `body.fx-lite` variant.
- [ ] Does it hold a big structure? Make it rebuildable and register it with `Core.Memory`; never keep a second copy of the catalog.
- [ ] Does it add a script or a library? Load it lazily if it is not needed for the first screen; keep it classic and UMD.
- [ ] Does it write storage? Batch and debounce; never `JSON.stringify` the whole catalog on the main thread in a hot path.
- [ ] Does it change the D-pad mover, `render()` or `renderThumb`? Run `player-tvnav.test.js`, `test:robust --file throttle` and a perf compare on the TV profile.
