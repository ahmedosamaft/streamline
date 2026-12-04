# Performance

Budgets, how to measure, what was optimised and why, what it costs, the measured results, the **gates** the remaining performance work is judged by and the roadmap. The slowest target is the LG TV (webOS 25, Chromium 120, a weak CPU and little memory), then low-end phones; every performance decision is made for them first. Rules for agents: [AGENTS.md](../AGENTS.md) (rules 10, 14, 15). Suites, harness and the forensics tools: [TESTING.md](TESTING.md). Effects and the `fx-lite` profile: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md). Memory pressure: [ARCHITECTURE.md](ARCHITECTURE.md) section 6. What is still open: [STATUS.md](STATUS.md).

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
| list length | a grid draws at most `Platform.profile.gridCap` (500) cards, a search `searchCap` (TV 120, others 500), followed by "Showing first N of M items"; the vertical list beside a player stops at 500; card rows: 14 rows of 20 |
| first screen | `fastBootV1` holds up to 220 movies and renders on the first frame; the platform classes are on `<body>` before the first layout |
| identical writes | `setHtml` / `paintList` skip a write of the markup a container already shows (the second render of every boot, a keystroke that changes no result, a refresh that brings nothing, a zap to another channel: only the playing mark moves) |
| progressive lists | every card string is built at once, but only the head is written: 48 cards (24 on a phone), 24 search results, 24 rows of the list beside a player; idle chunks of at most 12 ms (`js/list-chunks.js`, asked for through the start-up idle gate, so not before the first load is over) fill the list up to three heads in all (`LIST_HEAD.fill`: 144 cards of a grid on the TV, 72 on a phone) and the rest only on demand: a D-pad move writes 40 cards ahead, a scroll within two screens of the end flushes, focus restore, the playing mark and Back from a series write up to the card they need; a search tail waits for 1 s without a key (`LIST_HEAD.typing`); a list that is already scrolled (same view) is written whole; every render cancels the old tail |
| series episode lists kept in memory | the 40 most recently opened (`seriesEpisodeCache`); the open and the playing series are never dropped |
| IndexedDB in-memory layer | 64 entries / 20,000 cost, never `catalogV*` |
| search results memo | 8 results / 150,000 cost |
| search warm-up | idle tasks of 1,024 titles (about 7 ms on a 6x CPU, under one frame), first asked for when the start-up load is over |
| progress writes | held in memory per tick, written at most every 1.5 s (`WATCH_SAVE_MS`) and on `pagehide` / `visibilitychange` / `closePlayer` |
| logs | 600 entries in the app and in Electron main; the safety net keeps 200 |
| poster fades | a poster is visible as soon as it loads; only a desktop with full effects fades the first 8 images of a burst in (one animation frame, `.fi`); phones, TVs and lite desktops never touch a loaded image |
| hero | a 3x2 software canvas backdrop (none in fx-lite), painted in an idle slot once the start-up load is over (`bootIdle`, at most 2.5 s after the script started); tick 100 ms, 250 ms in lite |
| phone rows | `content-visibility:auto` on poster rows from the third down (`mobile.css`) |
| grid cards | the cards of a grid skip their contents off-screen (`content-visibility:auto`) on the TV (lite effects, 1080p) and on a portrait phone, with `contain-intrinsic-block-size:auto <tallest card>`; the cards of a strip are drawn whole ([DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#skipping-off-screen-cards-content-visibility)) |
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
| `--images svg\|raster` | `svg` (default) serves the mock's SVG posters, comparable with older reports; **`raster` serves PNG bodies (342x513) that cost the page what a real catalog's JPEG posters cost**: an SVG poster is a document of its own that lays out and paints on the main thread (about 670 ms of a 6x TV cold boot, +25 % on the tab-switch p50). Use `raster` for any gate on main-thread time |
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
| `node tests\android\run.js startup\|trace\|launch\|memory\|huge\|http\|cycles\|posters\|ab` | device cold start, first paint, memory, leaks, poster memory ([ANDROID.md](ANDROID.md)) |
| `node tests\perf\forensics\collect.js --root DIR --label NAME --profile tv --cpu 6 --reps 4 --images raster` then `report.js --base A --head B` | the **forensics**: a Chrome trace and a V8 profile per phase (cold, warm, tab, chip, search, dpad, play) and side-by-side medians of where main-thread time went; `series.js`, `ab.js`, `js-ab.js` (in-page A/B of the list, search and playing-mark switches), `css-bench.js`, `card-bench.js`, `waterfall.js` and `snapshot.ps1` complete it ([TESTING.md](TESTING.md#performance-forensics-testsperfforensics)) |
| LG TV: `ares-device.cmd -d tv -r -id com.streamline.iptv` | CPU and memory of the running app on the real TV ([BUILD-RELEASE.md](BUILD-RELEASE.md)) |
| Chrome DevTools Performance with CPU 4x or 6x | one interaction at a time; look for long tasks and forced layouts |

### Method

1. Pick the cells that matter for your change (a list or render change: TV and mobile at `default` and `huge`; a boot change: cold and warm; a style change: scroll and tab p95).
2. Export the code before your change (baseline recipe in [TESTING.md](TESTING.md#oracles-and-baselines)) and run both with the same command; or interleave them with `player-bench --compare` or `forensics/series.js` (round-robin runs, so drifting host load reaches every root alike).
3. This host is shared and noisy: identical variants differ by about +-200 ms in boot wall time. Conclusions come from (a) a series taken in a quiet window and (b) **paired, interleaved comparisons**: an in-page A/B (`forensics/ab.js`: the variant is toggled inside one running page, 8 to 10 rounds, "wins" = rounds faster) or paired boot variants. Repeat when a difference is under about 10 percent.
4. Gate on main-thread numbers with `--images raster`; keep HTTP cache off (the LG app loads from `file://`, nothing is cached).
5. Report the cell, the metric, before and after, and the commit; a speed claim without a number is not accepted.
6. Fix regressions on the TV profile first; a win on desktop that costs the TV is not a win.

## What was optimised and why

| Area | Change | Why / effect | Where |
|---|---|---|---|
| search | one folded haystack per catalog array and a few native `indexOf` scans plus a counting sort, instead of scoring every item per keystroke | in the first compare search p50 fell from about 1,000 ms to about 155 ms at 1x on small and default catalogs (75 to 85 percent less on every cell, except the huge catalog at 6x on the TV profile, where the gain was smaller) | `js/core/search.js` |
| search | index built in idle slices (`Search.warm`, 1,024 titles per task: about 7 ms at 6x, was 4,096) so the first search neither waits nor freezes a slow TV; a search that arrives earlier finishes the work itself | no jank, no cold first query; a warm-up task of 12,000 titles fell from a median 8.74 ms to 1.03 ms at 1x (about 52 to 6 ms on the TV) | `core/search.js`, `setCatalog`, commit `e99ec6f` |
| search | debounce paced by `Core.Search.typingPace` (140 ms for a lone key, growing to at most 450 ms while keys arrive faster than the last render took; time blocked by our own renders does not count as typing speed; it was a flat 1 s, then a flat 140 ms that re-rendered every key); results memoised (8 / 150k cost); typo tolerance only for queries with no match, vocabulary freed 60 s after use; the TV draws at most 120 results (`searchCap`); the first 24 results are written at once and the rest after 1 s without a key; the category chips keep their nodes (`paintChips`: counts and marks change in place) | the 5-key burst "harbo" at TV 6x 1,760 to 1,164 ms busy (the pre-sprint baseline: 674; gate 1,200), mobile 4x 1,289 to 640 ms (baseline 298; gate 1,000); an idle tail that was written for nothing was the biggest part | `SEARCH_DEBOUNCE`, `typingPace`, the `#q` handler, `core/search.js`, `renderCardsView`, commit `2fe61ee` |
| lists | favourites, continue-watching and category lookups come from cached per-array views (`Library.sectionView`) instead of rescanning every title on each render; the id and url maps behind "continue" are built only when something was favourited or watched | 32,000 items without progress: 31 ms to 0.03 ms per render at 1x (about 185 ms saved at 6x on a huge catalog) | `core/library.js`, `render()`, commit `e99ec6f` |
| lists | **identical writes are skipped**: `setHtml` / `paintList` remember the markup last written to `#list`, `#groups`, `#seriesNav` and the hero, so the second render of every boot, a keystroke that changes no result and a refresh that brings nothing keep their nodes, images, scroll offset and focus ring (`#list.rows-mode` is toggled where the layout is decided, the header counters touch only text that changed) | TV 6x, interleaved, 4 reps: tab switch p50 373 to 324 ms (-13 %), chip p50 253 to 231 ms (-9 %), main-thread busy after ready cold 381 to 305 ms (-20 %) and warm 339 to 217 ms (-36 %); an identical `render()` 211 to 35 ms (in-page A/B, 8/8 rounds) | `app.js` `setHtml`, `paintList`, commit `34d3060` |
| lists | playback events never rebuild the list (up to 500 rows): the playing row's bar is updated in place; pause/play label follows the click | no list rebuild on pause; lower main-thread cost during playback | `updatePlaybackProgress`, commit `30a2a1c` |
| lists | **progressive first paint**: every card string is built (the identical-write check and `shownItems` need them), the head is written at once and `js/list-chunks.js` hands the rest to idle chunks (at most 12 ms each, up to three heads in all, then on demand); the D-pad mover, focus restore, Back from a series, the scroll top-up and the playing mark write up to the card they need first | in-page A/B (`forensics/js-ab.js`), 8 rounds, interleaved, off = the whole list in one write. TV 6x: tab p50 487 to 218 ms (paired -266 ms, 8/8), chip 241 to 214 (-36, 7/8), click to playing 776 to 697 (-87, 7/8). Mobile 4x: tab 213 to 77 (-137, 8/8), chip 102 to 70 (-38, 8/8). Main-thread busy over the 8 tab switches, idle chunks included: mobile -328 ms (7/8), TV +134 ms (3/8: the tail costs about what the head saved). Writing the *whole* tail in idle slots, instead of three heads, cost +400 ms busy per scenario for nothing (the bounded fill: -398 ms, 7/8) | `paintChunked`, `revealCard`, `LIST_HEAD`, `listTail`, `js/list-chunks.js`, commit `33a1474` |
| lists | **the playing row is marked in place**: with a title open the list beside the player (up to 500 rows) was written again for every CH+, CH- or other title, because the playing row carried the class `on` in its markup; `markPlaying` sets it after the write, so the markup stays the same and the identical-write skip keeps the rows, images, scroll offset and focus ring | six CH+ steps, in-page A/B, 8 rounds. TV 6x: step to painted 597 to 87 ms (-513, 8/8), busy over the steps 5,154 to 1,617 ms (-3,510, 8/8). Mobile 4x: 393 to 44 ms (-348, 8/8), busy 3,862 to 1,154 ms (-2,707, 8/8) | `markPlaying`, `PLAY_IN_PLACE`, commit `714cc90` |
| boot | `hls.js` and `mpegts.js` (about 630 KB) load on first use; a movie never loads them | cold transfer on a small catalog fell from about 1.2 MB to about 0.36 MB; less to parse before first paint | `js/lib-loader.js` |
| boot | `fastBootV1` (220 movies) paints at once; each boot step is isolated; the raw IndexedDB payload (about 3.5 MB for 58,000 titles) is released once hydrated | fast first frame, lower resident memory | `bootStage`, `persistCatalog` |
| boot | the platform classes (`mobile`, `tv-mode`) go on `<body>` from the first script in it, before the first layout | the first style pass is already final (a desktop layout that `app.js` redid was about a quarter of the TV's boot main-thread work) and nothing flashes | `js/platform.js`, `index.html` |
| boot | the hero backdrop (mobile and desktop; the TV's fx-lite profile draws none) is painted in an idle slot (at most 1 s later, `HERO_BG_WAIT_MS`): decoding the poster for a 3x2 canvas sat in the image's load event in the middle of the boot | mobile 4x cold boot, 6 reps interleaved: main-thread busy until ready 918 to 837 ms (paired -74 ms, 5/6 reps), catalog ready 926 to 900 ms (-20 ms, 4/6); first cards and the warm boot unchanged | `paintHeroBackdrop`, commit `1f60b97` |
| memory | series episode LRU (40), in-memory IndexedDB layer excludes the catalog, `memory:low` drops rebuildable caches cheapest-first, caches are rebuilt lazily | huge catalogs stay inside the TV's heap; heap after interactions fell by about 6 to 20 percent | `core/lru.js`, `core/memory.js`, `app.js` |
| rendering | cheap thumbnails: 24 static hue classes, no per-element custom property, pseudo-elements only on `.nop`; one fade for a whole view; a poster is visible as soon as it loads (no `opacity:0` start, no class toggled per image: see the next rows) | style recalculation per tab switch fell from about 43 ms to about 6 ms (commit `827c0ea`) | `styles/app.css`, `js/ui-kit.js`, `enterView` |
| rendering | `fx-lite`: no backdrop blur, flat shadows, short transitions, no loops; the hero backdrop is a 3x2 canvas stretched by CSS (no blur filter, none at all in lite) | the TV and low-memory devices avoid GPU-heavy effects | `styles/tokens.css`, `Platform.fx`, `paintHeroBackdrop` |
| rendering | phones skip rendering poster rows below the fold (`content-visibility:auto` from the third row down) | less layout and paint on a long home screen | `styles/mobile.css` |
| rendering | **grid cards skip their contents off-screen** (TV with lite effects at 1080p, portrait phone): `content-visibility:auto` with `contain-intrinsic-block-size:auto` = the tallest card, a ring-safe padding cancelled by a negative margin and a negative `scroll-margin`; the cards of a strip are not skipped (they would change the strip's height as they are drawn) | in-page A/B, interleaved, 8 rounds, default catalog, raster posters, master against this tree. **TV 6x**: tab 357 to 239 ms (-146, 7/8), main-thread busy 1290 to 958 ms (layout 334 to 214), chip 180 to 163 ms (-22, 6/8), the home view painted from nothing 117 to 88 ms (-23, 8/8), D-pad key to painted 19.4 to 15.8 ms (-2.6, 6/8), scroll frames 14.7 to 14.8 ms (each 80 % step draws the cards that near the window: about +7 ms busy per step). **Phone 4x**: tab 152 to 105 ms (-55, 7/8), chip 78 to 54 (-28, 8/8), painted from nothing 52 to 37 (-17, 8/8), scroll frames 32 to 25 (-8, 8/8) | `styles/app.css`, `mobile.css`, `tokens.css`, `tests/e2e/card-skip.test.js`, [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#skipping-off-screen-cards-content-visibility) |
| rendering | **no per-image work**: a poster is visible as soon as it loads; the load handler of a phone, a TV or a lite desktop returns at once (it used to add a class to every loaded poster: 77 calls on a warm boot, each a style and paint invalidation), a desktop with full effects fades the first 8 images of a burst in with one `requestAnimationFrame`, and a failed picture is the only per-image event left | in-page A/B, interleaved, 10 rounds, this tree against itself with the old behaviour (`opacity:0` start, a transition, a class per image). **Phone 4x**: main-thread busy over the scenario tab 500 to 425 ms (-75), chip 464 to 384 (-80), painted from nothing 210 to 145 (-64), style -12 to -17 ms each; the time to the first frame is the same (tab 75.2 against 75.3 ms): the cost is paid when the pictures arrive. **TV 6x**: the handler alone is not measurable (tab +1.2 ms 4/10, chip -15.9 6/10, painted from nothing -1.2 ms; boot, 4 interleaved reps: cold ready 1,434 (old) and 1,501 ms, warm ready 819 and 846 ms, inside the +-200 ms between identical runs on this host) | `js/ui-kit.js` `watchImages`, `styles/app.css`, unit tests in `design-system.test.js` |
| rendering | **leaner card markup**: no monogram text on a card whose poster is expected to load (`ui-kit.js` makes it from the title if the picture fails), no empty meta line | elements for 280 cards: vod 1,708 to 1,577 (-7.7 %), series 1,713 to 1,599, live 1,700 to 1,420 (-16.5 %), HTML -7 to -11 %; `buildCard` x280 at 6x: vod 18.8 to 7.2 ms, live 11.1 to 4.1 ms (40/40 rounds); parse + style + layout of 280 cards in strips at 6x (40 interleaved rounds): vod 157.9 to 154.5 ms (20/40), series 183.8 to 172.7 (-11, 28/40), live 146.9 to 139.3 (-8, 26/40); in a grid the markup alone is -5 ms before any skipping (15/20, 11/20 rounds) | `renderThumb`, `buildCard`, `js/ui-kit.js`, [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#generated-poster-fallbacks) |
| TV navigation | the focus mover reads geometry once per key (it was three passes), caches visibility rects, uses `checkVisibility()`, and in vertical lists checks visibility only outward from the focused row | lower D-pad latency; behaviour pinned by an oracle test | `moveTvFocus`, `collectFocusables`, `visibleRect` |
| TV navigation | **the focus ring is static** (no scale, no transition; on a card the ring belongs to the poster and the card keeps `z-index:auto`) | key to painted 34 to 24 ms at 6x CPU (6/6 rounds), main-thread busy over the scenario 1510 to 994 ms; no compositor layer or extra compositing pass per press | `styles/app.css` `.tv-focus`, commit `af70723` |
| player | play generations, lazy libraries, `isolated` video handlers, abortable network layer | no stale work after zapping; teardown plateaus (no leaks over 60 cycles) | `play`, `tryPlay`, `closePlayer` |
| progress | watch state kept in memory and written at most every 1.5 s | a held seek key no longer does three JSON writes per tick on a TV | `scheduleWatchSave` |
| Electron | async gzip decode with large output chunks and size caps, cancellable requests, catalog written array by array, no background throttling | the main process stays responsive during a 30+ MB catalog; a covered window keeps playing | `main.js` |
| server | gzip cache, ETag/304, proxy timeouts, caps and abort on disconnect | fast LAN browser loads, no runaway proxy requests | `server.js` |
| Android | brand splash until first paint, renderer-crash recovery, WebView destroyed with its activity (a recreation used to leak an Activity and a WebView), WebView text zoom instead of recreating, R8 shrink | perceived start time, memory stability | `android/`, [ANDROID.md](ANDROID.md) |

## Known costs and trade-offs

- **Boot work grew.** The core modules, the safety net, the redactor and a design system with more elements per card add script to parse and run and style to resolve before first paint. Measured against the pre-sprint code at TV 6x *before the fixes of the last commits*: cold ready +5 %, cold first cards +11 %, warm ready +30 % (script +72 ms, style +114 ms, paint +21 ms; the restyled elements grew from 1,902 to 2,655), while search, transferred bytes, memory and the work *after* ready got better (the head is lighter after ready: cold -186 ms, warm -142 ms busy). After the progressive first paint and the other fixes the same cells are below the baseline (cold ready -19 %, cold first cards -4 %, warm ready -21 %; see [Results](#after-the-js-render-pipeline-work-r2perf-js)); the extra script and style are still there, the first screen simply draws fewer elements. Use `profile-boot.js` or `forensics/collect.js` to see where boot time goes before adding more.
- **The search index and the typo vocabulary use memory** (a few MB each on a big catalog). They are built lazily, the vocabulary is freed 60 s after its last use, and both are dropped under memory pressure and rebuilt on the next query (about 100 ms for 60,000 titles).
- **Idle warm-up competes with early interaction** on a slow TV; it is skipped while the app is under memory pressure and a query that arrives first builds the index itself.
- **Redaction runs on every log line.** It is linear and bounded, but logging in a hot path is still wrong: never log from `timeupdate` or per-frame code.
- **Lite mode trades polish for speed.** No blur and glow on the TV by design; do not "fix" that without a measurement.
- **Lists stop at `gridCap` / `searchCap` cards** (500; 120 for a search on the TV) so DOM size and style cost stay bounded; the user narrows by search or category.
- **A long list exists in the DOM only in part.** Until the user scrolls, moves the focus or an idle slot finishes the work, a list holds its head (48 cards, 24 on a phone) plus idle fill up to three heads in all; the counters, "Showing first N of M" and the card indexes (`shownItems`) are complete from the first frame, but `#list .ch` is not (tests call `app.listSettled()`), and the desktop scrollbar grows as the tail is written. A list that is already scrolled (same view) is written whole, so the offset survives. The tail costs about what the head saves in total main-thread time (TV 6x, busy over 8 tab switches +134 ms, lower in 3 of 8 rounds); what it buys is latency (tab p50 487 to 218 ms) and a remote that is answered while the tail is still being written (D-pad key to painted unchanged at 17 to 19 ms). Writing the whole tail in idle slots was measurably worse (+400 ms busy per scenario), hence the bound.
- **Idle work competes with the next key.** A tail chunk takes at most 12 ms; a search tail waits for 1 s without a key (`LIST_HEAD.typing`), because a tail written under a typing user is thrown away by the next key (it was the biggest part of the burst's cost).
- **A card costs about 6 elements.** The CSS itself is not the problem (a bisect of selector kinds, `:has()`, masks, shadows and `var()` found each within +-0.3 ms at 1x; the whole 92 KB / 942 selectors cost +0.7 ms first style and +0.6 ms recalc against the baseline shell); the style cost of the head comes from *more elements and per-card work* (300 TV cards: 28.1 ms in the baseline markup, 32.5 ms now, +16 %).
- **Skipped grid cards trade up-front work for work while scrolling.** A skipped card is as tall as the tallest card (a two-line title and the meta line), so a grid row below the fold is up to one caption line taller than it will be (a grid of 197 movies: 8,234 px before it is scrolled, 8,193 px after; a phone grid 4 % taller); it shrinks when it is drawn, below the window, and after a full scroll the layout equals the one without skipping. A list rebuilt while it is scrolled deep (a favourite toggled) keeps its pixel offset over rows that are skipped again, so the content can land up to 0.5 % (TV) or 4 % (phone) of that offset away from where it was (the TV puts the ring back on the same card). Scrolling draws the cards that near the window: about +7 ms of main-thread time per 80 % step at 6x, with the frame time unchanged. The cards of a strip are not skipped: a strip is as tall as its tallest card, which a card that is not drawn cannot say (a strip of channels whose titles are all one line would be a caption line taller, and shrink when scrolled sideways), and skipping a whole strip makes the focus mover draw every row on each key press (measured: D-pad key to painted 36 to 81 ms).
- **Thumbnails stay isolated.** `isolation:isolate` on `.thumb` looks like a layer per poster, but taking it off cost the TV's D-pad about 5 ms per key (median key to painted 24.2 against 19.2 ms, interleaved, 6 rounds; probably because the focused poster's `z-index` then creates and removes a stacking context in the middle of the list); the phones' compositing gain from taking it off was about 80 ms per switch with no change in busy time.
- **SVG posters distort the numbers.** The mock's default posters are SVG documents that lay out and paint on the main thread; gate with `--images raster`.
- **Throttled CPU is an approximation.** 4x and 6x slowdowns do not reproduce a real TV's GPU, memory bandwidth or storage; confirm important TV changes on the device.
- **Perf numbers depend on the machine.** Compare runs from the same machine in the same session.

## Results

The numbers below come from the performance forensics of the sprint (`tests/perf/forensics/`, report `tests/reports/forensics/report.txt`, git-ignored; taken on 30 November 2026 by the host's clock): the pre-sprint code against the merged sprint tree, **before** the perf fixes of the last commits, which are measured separately further down.

| | |
|---|---|
| Machine | one shared Windows host (other agents ran browsers at 85 to 97 % CPU during the runs: identical variants differ by about +-200 ms in boot wall time) |
| Browser | Chrome 158 headless, `Emulation.setCPUThrottlingRate` (TV 6x, mobile 4x); raster and decode threads are **not** slowed by the emulation |
| Baseline | `git archive` of the pre-sprint commit `6afc7bf`, exported to `tests/.cache/sl-baseline` |
| Head | the merged sprint tree (integration) before the perf fixes |
| Series | TV 6x and mobile 4x, 4 reps each, baseline and head interleaved, medians; HTTP cache off (the LG app loads from `file://`); posters served as PNG 342x513 (`--images raster`) |
| Recorded | cold boot (fresh storage), warm boot (catalog cached), 8 tab switches, 6 chip switches, a 5-key search burst ("harbo", keys 140 ms apart), 20 D-pad Down presses (TV), movie start; main-thread milliseconds at the throttle of the run |

A full standard-cell series of `tests/perf/run.js` on the final master has not been recorded; produce one with `node tests\perf\run.js --label final --images raster` and `node tests\perf\compare.js baseline.json final.json --brief` (baseline = a `6afc7bf` export measured on the same machine in the same session).

### TV default 6x (median of 4 reps)

| Phase | Baseline (ms) | Merged tree before the fixes (ms) | Delta | % |
|---|---|---|---|---|
| cold boot: catalog ready | 2479 | 2597 | +118 | +5 % |
| cold boot: first cards painted | 1618 | 1803 | +185 | +11 % |
| warm boot: catalog ready | 1150 | 1501 | +351 | +30 % |
| warm boot: first cards painted | 580 | 604 | +24 | +4 % |
| tab switch p50 (live 546 to 666, series 415 to 483, vod 315 to 337) | 356 | 371 | +15 | +4 % |
| chip switch p50 | 232 | 259 | +27 | +12 % |
| D-pad, 20 presses, main-thread busy | 4738 | 3929 | -809 | -17 % |
| movie start (click to playing) | 2894 | 2641 | -253 | -9 % |
| search burst "harbo", main-thread busy | 614 | 2736 | +2122 | x4.5 |

With the mock's default SVG posters the tab p50 delta is +25 % (343 to 429) instead of +4 %: per-image load handlers times SVG documents. That is why gates use `--images raster`.

### Mobile default 4x (median of 4 reps)

| Phase | Baseline (ms) | Merged tree before the fixes (ms) | Delta | % |
|---|---|---|---|---|
| cold boot: catalog ready | 1501 | 1535 | +34 | +2 % |
| cold boot: first cards painted | 521 | 675 | +154 | +29 % |
| warm boot: catalog ready | 561 | 818 | +256 | +46 % |
| warm boot: first cards painted | 268 | 337 | +69 | +26 % |
| tab switch p50 / busy per 8 switches | 206 / 2808 | 243 / 3691 | +37 / +882 | +18 % / +31 % |
| chip switch p50 / busy per 6 switches | 120 / 2295 | 140 / 3643 | +20 / +1348 | +17 % / +59 % |
| search burst, main-thread busy | 312 | 1672 | +1360 | x5.4 |
| movie start | 1760 | 1732 | -28 | -2 % |

### Where the TV warm boot's +351 ms goes (until catalog ready, busy ms)

Script +72 (169 to 241), style +114 (177 to 290; elements restyled 1,902 to 2,655), task overhead +47, paint +21 (frames 13 to 37), GC +5, parse +5, layout -3, remainder about +75 (requestResource +21 for 287 to 313 requests, compositing, hit tests, image paint +7). The cold boot (+118 ms) is script +44, style +80, layout +60, paint +33, task overhead +16, IPC -13. The IndexedDB read callback is not part of it (20 ms against 22 ms); the search warm-up runs after ready. After ready the merged tree is **lighter** (cold -186 ms, warm -142 ms busy): deferred work moved behind first interactive.

### Measured effect of the fixes shipped since

| Fix | Commit | Measured (TV profile at 6x CPU unless noted) |
|---|---|---|
| skip identical list, chip and hero writes | `34d3060` | tab p50 373 to 324 ms (-13 %), chip p50 253 to 231 ms (-9 %), main-thread busy after ready: cold 381 to 305 ms (-20 %), warm 339 to 217 ms (-36 %), warm busy until ready 1042 to 993 ms (-5 %); an identical `render()` 211 to 35 ms in an in-page A/B (8/8 rounds). Cold and warm ready and first cards were **inconclusive** in that series (cold ready 2011 to 2166, cold first cards 1397 to 1582, overlapping per-rep ranges, read as host noise: nothing of the change runs before the first render); to be re-measured on a quiet machine. Interleaved `ff34d46` against the change, 4 reps, mock default catalog, raster posters |
| static TV focus ring | `af70723` | D-pad key to painted median 34.1 to 24.0 ms (6/6 rounds faster, 500-card grid), main-thread busy over the scenario 1510 to 994 ms |
| lazy library lookup maps | `e99ec6f` | 32,000 items without progress 31.06 to 0.03 ms per render at 1x (about 185 ms at 6x on a huge catalog), 2,000 items 1.03 to 0.01 ms; with progress the maps are still built (27.81 to 22.26 ms) |
| search warm-up in 1,024-title tasks | `e99ec6f` | one task for 12,000 titles: median 8.74 to 1.03 ms, max 9.95 to 3.80 ms at 1x (about 52 to 6 ms median at 6x) |

### After the JS render-pipeline work (`r2/perf-js`)

Progressive lists (`33a1474`), paced search (`2fe61ee`), the in-place playing mark (`714cc90`) and the idle hero backdrop (`1f60b97`), on top of the merged sprint tree and the fixes above. Taken on 30 November 2026 by the host's clock on the same shared host (other agents ran browsers, a Gradle build and an emulator): absolute numbers moved by about +-30 % between sessions (the baseline's own mobile cold ready read 772 ms in one series and 956 to 975 ms in four others), so every cell is an interleaved series (`forensics/series.js`: baseline and head alternate in every rep) or an in-page A/B, `--images raster`, HTTP cache off, medians, paired deltas. Baseline = the `6afc7bf` export; the TV, mobile tab/chip/search/play and huge series ran at `714cc90`, the mobile cold and warm series at the head (the last commit only changes the hero backdrop, which the TV profile does not draw). **Indicative until the quiet-host gate series of [Gates](#gates) is recorded.**

TV default 6x, 3 reps:

| Phase | Baseline (ms) | Now (ms) | Delta | Reps won |
|---|---|---|---|---|
| cold boot: catalog ready | 1706 | 1388 | -319 (-19 %) | 3/3 |
| cold boot: first cards painted | 1081 | 1037 | -46 (-4 %) | 3/3 |
| warm boot: catalog ready | 906 | 720 | -189 (-21 %) | 3/3 |
| warm boot: first cards painted | 443 | 330 | -119 (-26 %) | 3/3 |
| tab switch p50 / main-thread busy over 8 switches | 283 / 3715 | 155 / 3266 | -127 (-45 %) / -537 | 3/3 busy |
| chip switch p50 / busy over 6 switches | 169 / 2691 | 147 / 2467 | -22 (-13 %) / -122 | 2/3 busy |
| D-pad, 20 presses, busy | 3260 | 1800 | -1431 (-44 %) | 3/3 |
| search burst "harbo", busy | 490 | 928 | +454 (x1.9) | 0/3 (gate 1,200: met) |
| movie start (click to playing) | 2031 | 1311 | -709 (-35 %) | 3/3 |

Mobile default 4x (cold: 10 reps; warm: 6 reps; the rest: 3 reps):

| Phase | Baseline (ms) | Now (ms) | Delta | Reps won |
|---|---|---|---|---|
| cold boot: catalog ready | 975 | 977 | +2 (+0 %); the merged tree before this work: 1086 (+11 %) | paired median +53 ms, faster in 4/10 |
| cold boot: first cards painted | 396 | 398 | +1 % | 5/10 |
| warm boot: catalog ready | 456 | 390 | -66 (-15 %); before this work 468 | 6/6 |
| warm boot: first cards painted | 206 | 204 | -1 % (paired -11 ms) | 4/6 |
| tab switch p50 / busy over 8 switches | 141 / 2109 | 61 / 1630 | -80 (-57 %) / -479 | 3/3 busy |
| chip switch p50 / busy over 6 switches | 99 / 1705 | 65 / 1717 | -34 (-35 %) / +12 | 0/3 busy |
| search burst "harbo", busy | 270 | 413 | +143 (x1.5) | 0/3 (gate 1,000: met) |
| movie start (click to playing) | 1431 | 905 | -485 (-34 %) | 3/3 |

A 3-rep mobile series in a quieter window, taken before the hero commit, read cold ready 772 (baseline, 768 to 774 in every rep) against 946 ms (+23 %, 0/3): the hero commit takes about 70 ms of that, and the gate is not closed until a quiet-host series says so (see [Gates](#gates)). Where the remaining mobile cold time goes: the head's main thread is busy 897 ms until ready, of which JavaScript is about 200 ms (`app.js` 73, `core/catalog.js` 28, `ui-kit.js` 17, `core/storage.js` 16, `list-chunks.js` 15) and the rest is native style, layout (one 245 ms first layout, the same as in the baseline) and paint.

Huge catalog (32k movies, 15k series, 11k channels), TV 6x, 3 reps: no cell regressed.

| Phase | Baseline (ms) | Now (ms) | Delta | Reps won |
|---|---|---|---|---|
| cold boot: catalog ready / first cards | 4879 / 2375 | 3419 / 1861 | -30 % / -22 % | 3/3, 3/3 |
| warm boot: catalog ready / first cards | 1983 / 516 | 1660 / 496 | -16 % / -4 % | 3/3, 2/3 |
| tab switch p50 | 717 | 183 | -74 % | 3/3 busy |
| chip switch p50 | 822 | 212 | -74 % | 3/3 busy |
| search burst, busy | 2444 | 1175 | -52 % | 3/3 |

The work after ready grew where the deferred work now runs (huge catalog, busy after ready: cold +212 ms, warm +377 ms; default catalog TV: cold -27 ms, warm -30 ms): the idle fill of a list (at most three heads) and the search warm-up.

In-page A/B (`forensics/js-ab.js`, one running page, a switch toggled between the rounds, 8 rounds, medians of the latency, paired differences of the busy time, rounds won; "off" is the previous behaviour):

| Switch | Scenario | Cell | Off | On | Paired delta | Rounds won |
|---|---|---|---|---|---|---|
| `progressive` | tab switch p50 | TV 6x | 487 ms | 218 ms | -266 ms | 8/8 |
| | chip switch p50 | TV 6x | 241 ms | 214 ms | -36 ms | 7/8 |
| | click to playing | TV 6x | 776 ms | 697 ms | -87 ms | 7/8 |
| | busy over 8 tab switches, idle chunks included | TV 6x | | | +134 ms | 3/8 |
| | tab switch p50 | mobile 4x | 213 ms | 77 ms | -137 ms | 8/8 |
| | chip switch p50 | mobile 4x | 102 ms | 70 ms | -38 ms | 8/8 |
| | busy over 8 tab / 6 chip switches | mobile 4x | | | -328 / -82 ms | 7/8, 7/8 |
| `progressive`, whole tail in idle slots vs the bounded fill (`fill` = 3) | busy over 8 tab / 6 chip switches | TV 6x | 1680 / 1481 ms | 1274 / 1206 ms | -398 / -288 ms | 7/8, 7/8 |
| `inplace` | zap (CH+) step to painted, 6 steps | TV 6x | 597 ms | 87 ms | -513 ms | 8/8 |
| | busy over the 6 steps | TV 6x | 5154 ms | 1617 ms | -3510 ms | 8/8 |
| | zap step to painted / busy | mobile 4x | 393 / 3862 ms | 44 / 1154 ms | -348 / -2707 ms | 8/8, 8/8 |
| `debounce` (pace alone, burst scenario) | busy over the burst | TV 6x / mobile 4x | | | +7 / -49 ms | no win: the keys of the harness come 500 to 800 ms apart at 6x, so every key renders once whatever the pace; the burst was won by not writing the tail |

What did **not** pay, and why it was left out:

- **One rect read per D-pad move** (roadmap item 5): the focus scan costs 1.7 ms per press at 6x and 1.0 ms with the rects read first (-0.7 ms, 8/8 rounds): invisible next to the 17 to 19 ms key to painted, and a risk for the golden traces of `player-tvnav`. Not shipped.
- **Lazy initialisation after first interactive** (item 6, except the hero): JavaScript is small on the cold path and now below the baseline (TV 6x, `app.js` evaluation until ready: cold 78 to 42 ms, warm 194 to 150 ms; all scripts 95 to 55 ms cold; mobile 4x: about 200 ms of 897 ms in all). What it does is needed for the first render (`catalog.hydrate`, `Library.addIndex`, `Text.foldInto`) or already runs after ready (the search warm-up); the time is native style, layout and font shaping (a first layout of 245 ms at 4x, the same in the baseline). The hero backdrop does not exist on the TV (fx-lite), so only its mobile and desktop paint was worth moving.
- **A flat longer search debounce**: see the `debounce` row; it only delays the answer (+366 ms) and does not lower the cost of a burst in which every key is already a separate render.

### After the start-up idle gate and the early requests (`r3/mobile-cold`)

The quiet-host series of 4 December 2026 showed the one open gate: mobile 4x cold catalog ready at +2 % to +9 % over the baseline (935 against 921 ms; 950 against 868 in the first series), where the traces put the extra 50 ms into `FunctionCall` (callbacks from idle slots, 9.8 to 62.9 ms before ready), of which the hero backdrop's decode and `drawImage` was 37 ms. The cause is the shape of a cold start: the catalog arrives in three answers (movies, channels, series), and an idle slot that falls between two of them (the tail of the list, the search index, the backdrop all ask for one as soon as they exist) delays the next answer by the length of its task. Two changes:

- **`ListChunks.gate`** (`js/list-chunks.js`, `bootIdle` in `js/app.js`): idle requests made before the start-up load is over wait, and are handed to the real `requestIdleCallback` when the boot IIFE ends (or `BOOT_IDLE_MAX_MS` = 2.5 s after the script started, whichever comes first). The list tail, the search warm-up and the hero backdrop use it; a query typed before the index exists builds it itself.
- **Early requests** (`askRest()` in `loadViaXtream`): the channels and the series are asked for as soon as the movie answer has arrived, before it is parsed and drawn (parsing and the first layout take hundreds of ms at 4x and 6x, during which the connection used to sit idle), and read in the same order as before. A cancelled load leaves no unhandled rejection.

Interleaved, `--images raster`, HTTP cache off, medians, the host idle (3 % CPU). "Before" is the tree without these two changes.

Mobile 4x, default catalog, 5 reps:

| Phase | Baseline (ms) | Before (ms) | Now (ms) |
|---|---|---|---|
| cold boot: catalog ready | 921 | 935 (+2 %) | 729 (-21 %) |
| cold boot: first cards painted | 371 | 363 (-2 %) | 371 (+0 %) |
| warm boot: catalog ready | 446 | 386 (-13 %) | 382 (-14 %) |
| warm boot: first cards painted | 195 | 203 (+4 %) | 200 (+3 %) |

TV 6x, default catalog, 4 reps:

| Phase | Baseline (ms) | Before (ms) | Now (ms) |
|---|---|---|---|
| cold boot: catalog ready | 1594 | 1395 (-12 %) | 1290 (-19 %) |
| cold boot: first cards painted | 1002 | 918 (-8 %) | 938 (-6 %) |
| warm boot: catalog ready | 737 | 562 (-24 %) | 561 (-24 %) |
| warm boot: first cards painted | 342 | 260 (-24 %) | 258 (-25 %) |
| tab switch p50 | 240 | 119 (-51 %) | 118 (-51 %) |
| chip switch p50 | 141 | 109 (-23 %) | 104 (-27 %) |
| D-pad, 20 presses, busy | 2795 | 1368 (-51 %) | 1349 (-52 %) |
| search burst "harbo", busy | 420 | 743 (+77 %) | 743 (+77 %) |
| movie start, busy | 2345 | 1511 (-36 %) | 1477 (-37 %) |

The work did not disappear, it moved behind the first screen: the busy time after ready on a TV cold boot went from 226 to 324 ms (the baseline's was 337 ms). The earlier mobile tab, chip, search and movie-start numbers of the same quiet host (4 reps, the tree before the gate): tab p50 120 to 44 ms, chip p50 71 to 43 ms, search burst busy 190 to 326 ms, movie start busy 924 to 575 ms. The huge catalog (32k movies, 3 reps, before the gate): cold ready 4,013 to 3,050 ms, tab p50 513 to 120 ms, search burst busy 1,605 to 871 ms; it was not re-run with the gate.

### Other measurements worth keeping

- **CSS is not the problem.** Bisect at 1x, 25 rounds, interleaved (`css-bench.js`): the head's 92,764-byte CSS costs 2.60 ms first style and 1.60 ms recalc against 1.90 / 1.00 for the baseline's own shell and CSS; without `mobile.css` 2.40 / 1.60, without `player.css` 2.40 / 1.60, with `var()` baked to literals 2.30 / 1.40; removing `:has()`, `:not()`, pseudo-elements, masks, shadows, transitions, gradients or `calc()` stays within +-0.3 ms each. Static CSS grew from 71.2 to 92.8 KB, 698 to 780 rules, 823 to 942 selectors, `var()` uses 328 to 886. The head's style cost is **more elements and per-card work**: 300 TV cards cost 32.5 ms (parse 3.7, style 6.6, layout 22.2) against 28.1 ms (+16 %, about +26 ms at 6x).
- **Bundling and minifying are not worth it yet.** JS raw 230 to 356 KB (the data layer +97 KB, safety net 10.6, ui-kit 7.6, theme 3.1, lib-loader 3.1), minified 160 to 233 KB (minifying saves 34 % of the merged tree), the merged tree gzips to 154 KB, or 104 KB minified; CSS raw 69.5 to 90.6 KB, minified 64.6 to 81.5 KB; `index.html` 21.6 to 26.5 KB. The main-thread cost of all that script is small (V8 compile 4 to 6 ms at 6x, evaluation of every file except `app.js` about 14 ms); in paired `file://` boots a bundle helped warm and hurt cold, inside the noise, with an expected gain of at most 25 to 40 ms (and `ares-package` minifies the `.ipk` anyway). If wanted: concatenate only the 16 scripts at the end of `<body>`, in order.
- **Deferrals already in place.** hls.js and mpegts.js are lazy (the baseline paid 13.6 + 6.1 ms of evaluation and 650 KB on a cold 6x boot); the search warm-up runs after ready; the hero paint is 2.6 ms in steady state and 41 ms only on the first decode.
- **Compositing.** On the TV `PaintArtifactCompositor::Update` took 66 ms per D-pad press, 34 % of the D-pad's busy time, because of the focus ring's transform and transition (fixed by the static ring); on phones every poster `<img>` starting at `opacity:0` with a transition created 112 effect nodes against 9 (removed: a poster is visible as soon as it loads; the 120 isolated `.thumb` boxes stay, see "Known costs").

### Real provider, real catalog (`tests/real/check.js`, 2026-11-30, merged master)

A 58,000-title catalog (32.5k movies, 15.9k series, 11.4k channels) from the owner's real provider, TV profile (Web0S user agent, 1920x1080), Chrome with a 6x CPU throttle, posters from the real servers. Absolute numbers carry the usual +-30 % on a shared machine; the runs are repeatable enough to compare branches.

| Cell | server.js | packaged `.ipk` from `file://` |
|---|---|---|
| first load after login (1x, network bound) | 5.5 s | 7.8 to 14.7 s |
| warm boot to catalog ready (6x) | 1.03 to 1.17 s | 1.23 to 1.55 s |
| tab switch (6x): series / channels / movies / history | 0.86 / 0.81 / 0.19 / 0.06 s | 1.0 / 0.86 / 0.22 / 0.04 s |
| search at 6x, 3 to 8 typed letters, to settled list | 1.1 to 2.3 s | 1.1 to 2.2 s |
| D-pad key to painted frame, median (6x) | 97 to 121 ms | 97 to 108 ms |
| JS heap / DOM nodes after boot | 91 to 129 MB / 1,083 | 99 to 119 MB / 1,083 |
| 1080p `.mkv` movie (H.264 + AAC) | plays, start about 3.6 to 7 s, closes cleanly | plays, start 3.6 s |

Page errors: none. The default series group is `EG | مسلسلات مصرية`. `get_series_info` is the slowest provider call (0.6 s typical, 9 to 14 s on a slow answer); the page shows "Loading seasons & episodes…" meanwhile.

### Measurement artifacts to know about

- SVG posters (the mock default): +25 % tab p50 for the merged tree instead of +4 %; use `--images raster` for gates. The mock's "Huge Poster Movie" is a 3 MB SVG document in SVG mode (a 350 to 800 ms single task at 6x) and a 1500x2250 PNG in raster mode.
- Earlier `tests/perf` reports showed negative warm columns for script, layout, style and task time (the counters restart per document and the old code subtracted the previous document); fixed in `tests/perf/scenarios.js`, so re-run to get valid warm numbers.
- Playwright request interception breaks cross-origin provider requests in this setup; the forensics serve variants as copies instead (`tests/.cache/vroot`).
- `ProxyMain::Stop` (a compositor handshake of 140 to 260 ms in cold boots) appears in both trees and is a reload/teardown artifact: ignore it.

### Earlier standard-cell compare (indicative)

An earlier `tests/perf/run.js` compare of the pre-sprint export against the integration branch at `c090558` (an earlier tree state than the forensics above; Chrome 158, 3 runs per cell, **SVG posters**, so the main-thread columns are pessimistic for the merged tree). It is kept for what the forensics do not cover: search, memory and bytes. Each cell reads baseline to merged tree.

| Cell | Cold ready (ms) | Warm ready (ms) | Search p50 (ms) | Tab p50 (ms) | Heap after boot (MB) | Cold bytes (kB) |
|---|---|---|---|---|---|---|
| mobile/default/4x | 1,775 to 2,177 (+23 %) | 503 to 925 (+84 %) | 2,041 to 302 (-85 %) | 309 to 459 (+48 %) | 5.71 to 5.13 (-10 %) | 2,169 to 1,354 (-38 %) |
| mobile/huge/1x | 856 to 1,034 (+21 %) | 233 to 309 (+32 %) | 1,082 to 214 (-80 %) | 90 to 100 (+10 %) | 39.3 to 31.4 (-20 %) | 23,559 to 22,744 (-3 %) |
| tv/default/6x | 3,067 to 3,854 (+26 %) | 1,221 to 1,951 (+60 %) | 2,698 to 671 (-75 %) | 559 to 855 (+53 %) | 5.72 to 5.14 (-10 %) | 2,185 to 1,374 (-37 %) |
| tv/huge/6x | 6,386 to 7,625 (+19 %) | 2,173 to 2,788 (+28 %) | 2,581 to 1,660 (-36 %) | 684 to 998 (+46 %) | 39.3 to 31.3 (-20 %) | 23,575 to 22,765 (-3 %) |
| desktop/default/1x | 538 to 421 (-22 %) | 154 to 160 (+4 %) | 1,021 to 162 (-84 %) | 75 to 89 (+17 %) | 5.60 to 5.05 (-10 %) | 2,195 to 1,380 (-37 %) |

What it shows, and still holds: search is 75 to 85 % faster everywhere except the huge catalog on the TV (-36 %), memory after boot is 6 to 20 % lower, a cold small-catalog boot transfers 70 % fewer bytes (the libraries load lazily). What it overstated: the main-thread columns (cold, warm, tab), which the later raster-poster series puts at +5 %, +30 % and +4 % on the TV; and the play-start deltas (+13 to +60 % here), which the later series did not reproduce (-9 % on the TV, -2 % on mobile).

Android device numbers (`startup`, `trace`, `memory`, `huge` scenarios: device, build, median cold start in ms, peak PSS in MB) have not been recorded in this document; add them to a second table when they are measured on a quiet host.

## Gates

A gate is a rule the remaining performance work is judged by: it passes when the merged tree is not worse than the pre-sprint baseline on the same machine, in the same interleaved series (`forensics/series.js`), with `--images raster`. "Baseline" and "Now" below are medians of one interleaved series per cell, taken on a quiet host (3 % CPU, no other browser, build or emulator running) on 4 December 2026 with the merged tree (all of `r2/*` and `r3/mobile-cold`): TV 6x and mobile 4x cold and warm boots 4 and 5 reps, the other phases 4 reps ([the numbers](#after-the-start-up-idle-gate-and-the-early-requests-r3mobile-cold)); thin margins are named. Not measured on the real TV or a real phone: those numbers need the device.

### TV, default catalog, 6x CPU

| Gate | Baseline (ms) | Now (ms) | Status |
|---|---|---|---|
| cold boot: catalog ready at most the baseline | 1594 | 1290 (-19 %) | met |
| cold boot: first cards at most the baseline | 1002 | 938 (-6 %) | met |
| warm boot: catalog ready at most the baseline + 5 % | 737 (limit 774) | 561 (-24 %) | met |
| warm boot: first cards at most the baseline | 342 | 258 (-25 %) | met |
| tab switch p50 at most the baseline | 240 | 118 (-51 %) | met |
| chip switch p50 at most the baseline | 141 | 104 (-27 %) | met |
| D-pad, 20 presses, busy at most the baseline | 2795 | 1349 (-52 %) | met |
| search burst (5 keys) busy at most 1,200 ms | 420 | 743 | met (+77 % against the baseline, 457 ms under the limit) |
| movie start (busy) at most the baseline | 2345 | 1477 (-37 %) | met |
| the huge catalog must not regress | 4013 cold ready, 513 tab p50, 1605 search busy | 3050 (-24 %), 120 (-77 %), 871 (-46 %) | met: every cell faster (measured before the start-up gate, which does not touch lists after boot) |

### Mobile, default catalog, 4x CPU

| Gate | Baseline (ms) | Now (ms) | Status |
|---|---|---|---|
| cold boot: catalog ready at most the baseline + 2 % | 921 (limit 939) | 729 (-21 %) | met |
| cold boot: first cards at most the baseline | 371 | 371 (+0 %) | met |
| warm boot: catalog ready at most the baseline | 446 | 382 (-14 %) | met |
| warm boot: first cards at most the baseline | 195 | 200 (+3 %) | **thin**: +5 ms in this series and +5 ms in the one before it (161 to 166), inside the run-to-run noise of a 4-rep median; nothing was found that would cost it |
| tab and chip switch p50 at most the baseline | 120 / 71 | 44 / 43 | met (-63 % / -40 %) |
| search burst busy at most 1,000 ms | 190 | 326 | met |
| movie start (busy) at most the baseline | 924 | 575 (-38 %) | met |

What is left: the real TV and a real phone (the numbers above are Chrome with a CPU throttle: they approximate the processor, not the GPU, memory bandwidth or storage), and the Android device numbers.

## Roadmap (what is done, what is left)

`r2/perf-js` carries items 1, 3, 4 and part of 6 (it merged `wip/perf-js`); item 2 is `r2/perf-css`. Both are merged. Numbers: [Results](#after-the-js-render-pipeline-work-r2perf-js), design: [ARCHITECTURE.md](ARCHITECTURE.md) (the list pipeline paragraph of section 4).

| # | Item | Status | Result (TV 6x unless noted) |
|---|---|---|---|
| 1 | **Progressive first paint of lists**: write the head (the hero and the first 48 cards, 24 on a phone, 24 search results) and hand the rest to idle chunks | **done**: `dbb4009` (merge of `wip/perf-js`, `js/list-chunks.js`), `33a1474` | tab p50 487 to 218 ms (-266, 8/8), chip -36 ms, click to playing -87 ms; mobile 4x tab 213 to 77 ms; cold ready -84 ms, cold first cards -80 ms, warm ready -25 ms against the tree before it (4 reps); huge catalog tab p50 717 to 183 ms against the baseline |
| 2 | **content-visibility on grid cards, posters without an `opacity:0` start, a batched image handler.** Cards get the ring's room as padding cancelled by a negative margin (paint containment would clip the 12 px TV ring) and an estimated `contain-intrinsic-size`; only a desktop with full effects fades the first 8 images of a burst in, in one animation frame. Rejected from the prototype: skipping the cards of a strip, and taking `isolation` off the thumbnails ("Known costs") | **done**: `r2/perf-css`, verified by `tests/e2e/card-skip.test.js`, the e2e files of the checklist and parity screenshots | in-page A/B against master (see the rendering row above): TV 6x tab -146 ms, chip -22 ms, painted from nothing -23 ms; phone 4x tab -55 ms, chip -28 ms. Overlaps with item 1 (the tests agent measured -233 ms for both against -216 ms for progressive alone on the tab): the combined series of the merged tree (4 December, [below](#after-the-start-up-idle-gate-and-the-early-requests-r3mobile-cold)) reads tab p50 -51 % and chip p50 -27 % against the baseline on the TV |
| 3 | **Search: adaptive debounce and cheaper results** | **done**: `2fe61ee` | burst "harbo" busy 1,760 to 1,164 ms (TV, gate 1,200) and 1,289 to 640 ms (mobile, gate 1,000) against the tree before it |
| 4 | **Movie start without rebuilding the list**: the playing row is marked in place | **done**: `714cc90` | zapping step to painted 597 to 87 ms (8/8), busy -3,510 ms; click to playing 2031 to 1311 ms against the baseline |
| 5 | **Forced-layout reads once per move** | **rejected**: -0.7 ms per D-pad press (8/8), a risk for the golden traces | see [Results](#after-the-js-render-pipeline-work-r2perf-js) |
| 6 | Smaller boot items: lazy vocabulary and monogram initials, hero backdrop on idle, dialogs and the SVG sprite out of the first parse, one `rAF`-batched pass for image load handlers, fewer re-renders | hero backdrop on idle **done** (`1f60b97`); idle work held until the first load is over and the channels and series asked for early **done** (`r3/mobile-cold`: mobile cold ready -21 %, TV cold ready -19 % against the baseline); the rest **left**: JavaScript is already small on the cold path (about 200 ms of 897 ms on mobile), the vocabulary and the initials are not on it, the image handler is the batched one of `perf-css` | warm ready is below the baseline (-24 % TV, -14 % mobile) |

Left to do: the real TV (see [Gates](#gates) and [STATUS.md](STATUS.md)); the tunable knobs of the list pipeline, if the TV asks for it (`LIST_HEAD.cards`, `fill`, `typing`, the 12 ms chunk budget in `listTail`, `BOOT_IDLE_MAX_MS`).

## Performance checklist for a change

- [ ] Does it add work per frame, per keystroke or per list item? Measure it; cap it.
- [ ] Does it write a long list, or look for a card by index or id? Write through `paintChunked` and look cards up through `revealCard` (the tail may not be in the DOM yet); a test that counts cards calls `app.listSettled()` first.
- [ ] Does it add a blur, shadow, filter or loop? Give it a flat `body.fx-lite` variant.
- [ ] Does it hold a big structure? Make it rebuildable and register it with `Core.Memory`; never keep a second copy of the catalog.
- [ ] Does it add a script or a library? Load it lazily if it is not needed for the first screen; keep it classic and UMD.
- [ ] Does it write storage? Batch and debounce; never `JSON.stringify` the whole catalog on the main thread in a hot path.
- [ ] Does it change the D-pad mover, `render()` or `renderThumb`? Run `player-tvnav.test.js`, `test:robust --file throttle` and a perf compare on the TV profile.
