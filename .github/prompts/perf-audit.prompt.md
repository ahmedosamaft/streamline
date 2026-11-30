---
description: Measure and improve Streamline performance on Android, TV and desktop with before/after numbers (startup, render, scrolling, playback start, memory).
agent: agent
argument-hint: platform and scenario to audit (cold start, search, scrolling, playback, memory) or "all"
---
# Performance audit

**Goal.** Find the few things that make `${input:scope:Platform and scenario, or "all"}` slow or heavy, fix them one at a time, and prove each fix with numbers. The TV (webOS 25, Chromium 120, a weak CPU/GPU) is the slowest target and sets the budget; Android phones come second.

## Read first

- [AGENTS.md](../../AGENTS.md) rule 12 and [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md) (performance rules).
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): data flow (boot order and cache layers) and playback pipeline.
- `js/app.js`: `render()`, `renderCardsView`, `filterAndRankItems`, `persistCatalog`, `startHeroRotation`, the `<video>` listener block.

## Scale to test with

A large provider has about 32k movies, 11k channels and 16k series. Use the mock provider's large preset (or a synthetic catalog of that size) with **local images only**; never a real account (one stream, credentials).

## Suspects to measure first (from reading the code, not yet proven)

| Suspect | Why |
|---|---|
| `render()` on every `pause` event and many clicks | rebuilds up to 500 list items or 14 rows x 20 cards with `innerHTML` |
| search while a query is active | `render()` re-ranks all of live, movies, series and history every call (`filterAndRankItems`); there is no search index |
| hero rotation timer | 100 ms interval calling `isElVisible` (computed style + layout read) |
| `timeupdate` | `renderSubOverlayNow()` every tick |
| `persistCatalog` | maps and structured-clones the whole catalog into IndexedDB after each load |
| big JSON | `JSON.parse` of `get_vod_streams` and friends runs synchronously on the main thread (and through `CapacitorHttp` on Android); Electron buffers up to 80 MB and returns it as a string over IPC |
| `idbCache` / `memCache` | keeps every value it reads or writes (a second copy of the catalog, every series' episodes) with no eviction |
| per-item `_n` / `_q` strings | cached lazily on every item the first time you search: memory grows with the catalog |
| script weight | `hls.js` (about 404 KB) and `mpegts.js` (about 213 KB) are render-blocking `<script>`s in `<head>` |
| CSS effects | `filter:blur(40px)` on `.hero-bg`; `backdrop-filter` on `.msg`, `.seekhud`, `.fs-btns .pill`; large focus shadows; `scale(1.06)` focus cards on TV |

## Steps

1. **Define scenarios** and run each three times, keep the median: (a) cold start with fast-boot, (b) cold start from IndexedDB, (c) home render, (d) switch section and open a category grid, (e) open a series, (f) search a common word, (g) scroll a long grid, (h) start playback and pause/resume, (i) mini-player drag (mobile), (j) 10 minutes idle (hero timer) then memory.
2. **Measure per profile** (`?mobile=1`, `?tv=1`, `?desktop=1` + `localStorage.tvMode='false'`): DevTools Performance with CPU throttling x4 (phone) and x6 (TV proxy); long tasks (`new PerformanceObserver(list => list.getEntries().forEach(e => console.log(e.duration))).observe({type:'longtask', buffered:true})`); `document.querySelectorAll('*').length`; JS heap (CDP `Performance.getMetrics` or `performance.memory`). To time `render()` without editing code, wrap it from the console: `const r = render; window.render = function(...a){ const t = performance.now(); r.apply(this, a); window.__ms = (window.__ms||[]).concat(performance.now()-t) }` (top-level functions of a classic script are writable globals).
3. **Android:** emulator or device with the debug APK: `adb shell dumpsys gfxinfo com.streamline.iptv reset`, perform the scenario, `adb shell dumpsys gfxinfo com.streamline.iptv` (janky frames), `adb shell dumpsys meminfo com.streamline.iptv`; attach Chrome DevTools to the WebView (`adb forward` + `chrome://inspect`) for the Performance panel. See [BUILD-RELEASE](../../docs/BUILD-RELEASE.md) for adb paths.
4. **TV:** `ares-install` + `ares-inspect --device tv --app com.streamline.iptv --open` (package with `ares-package --no-minify` for readable traces), then the Performance and Memory panels. CPU and memory of the running app straight from the TV: `ares-device.cmd -d tv -r -id com.streamline.iptv` (add `-s resource.csv -t 1` to log every second). Desktop throttling is only a proxy; final numbers come from the TV.
5. **Rank** the top three offenders by user-visible cost (long task length, dropped frames, start latency, heap).
6. **Fix one offender at a time.** Keep behaviour identical (write the test first for pure logic); typical safe wins: skip `render()` when nothing visible changed, memoise search results per (query, catalog identity), pause timers when hidden, avoid layout reads in tick handlers, defer persistence with idle callbacks, drop or lighten an effect on TV. Re-measure after each fix; revert if it does not help.
7. **No regressions elsewhere:** all three profiles, `npm.cmd test`, `npm.cmd run test:e2e`.

```powershell
npm.cmd run test:perf            # budgets and baselines (when present in this checkout)
```

## Suggested budgets (replace with the numbers in `tests/perf` once it exists)

No long task above 200 ms during normal interaction on the mobile profile at x4 throttle; first usable render from fast-boot under about 1 s on desktop; no frame drops while scrolling rows on the TV; heap after load stable over 10 minutes idle.

## Expected output

A before/after table (scenario, profile, metric, before, after), the code or CSS changes with the reason each helps, anything that could not be measured here (say which device is missing), and the next three suspects. Commit each fix separately (`Perf: ...`).
