---
name: perf-audit
description: "Measure and improve Streamline performance on TV-class, phone and desktop profiles with the perf suite and before/after numbers (boot, search, scrolling, D-pad, memory, playback start)."
disable-model-invocation: true
argument-hint: platform and scenario to audit (cold start, search, scrolling, playback, memory) or "all"
---
# Performance audit

**Goal.** Find the few things that make `${input:scope:Platform and scenario, or "all"}` slow or heavy, fix them one at a time, and prove each fix with numbers from `tests/perf`. The TV (webOS 25, Chromium 120, a weak CPU/GPU) is the slowest target and sets the budget; Android phones come second.

## Read first

- [docs/PERFORMANCE.md](../../docs/PERFORMANCE.md): budgets, metrics, method, what was optimised, the **results, the gates (what is still behind the baseline) and the roadmap**. [AGENTS.md](../../AGENTS.md) rules 10, 14, 15 and [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md) (performance rules).
- [docs/TESTING.md](../../docs/TESTING.md) "Oracles and baselines" (how to export a baseline) and "Performance forensics" (the trace tools), and the `tests/perf/` files: `run.js`, `scenarios.js`, `compare.js`, `profile-boot.js`, `player-bench.js`, `forensics/*`.
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): data flow (boot order, caches, search) and playback pipeline.

## Rules

- Catalogs come from the **mock provider** (`small`, `default`, `huge` = 32k movies, 15k series, 11k channels) with local images only; never a real account. **Use `--images raster` for anything that gates on main-thread time**: the default SVG posters are documents of their own that lay out and paint on the main thread (+25 % on a tab switch) and distort the numbers.
- Measure before you change anything, with the same command before and after, one browser at a time, nothing else heavy running. The host is shared and noisy (about +-200 ms on a boot): prefer **interleaved** comparisons (`forensics/series.js`, `forensics/ab.js`) and repeat differences under about 10 percent.
- A win on desktop that costs the TV is not a win; the CPU throttle (4x phone, 6x TV) is an approximation, confirm important TV changes on the device.

## Steps

1. **Baseline.** The pre-sprint reference is the export of commit `6afc7bf`; for your own change export the code before it. Measure with the same command:

```powershell
New-Item -ItemType Directory -Force tests\.cache\sl-baseline | Out-Null
git archive --format=tar -o tests\.cache\sl-baseline.tar 6afc7bf          # or HEAD before your change
tar -xf tests\.cache\sl-baseline.tar -C tests\.cache\sl-baseline
node tests\perf\run.js --label baseline --root tests\.cache\sl-baseline --images raster --note "6afc7bf"
```

   (or measure the working tree first and keep it as `baseline` before you edit). Narrow the cells to the scenario: `--profile tv --size default --cpu 6 --runs 5`; list them with `--list`.
2. **Locate** the cost. `node tests\perf\profile-boot.js --profile tv --size default --cpu 6` profiles a cold and a warm boot (self time per script and function); the forensics record a trace and a V8 profile per phase and compare two checkouts: `node tests\perf\forensics\collect.js --root . --label head --profile tv --cpu 6 --reps 4 --images raster`, then `report.js --base A --head B --dir tv-6x` (`waterfall.js` and `recalcs.js` read one trace); `node tests\perf\player-bench.js --only dpad,seek,leak` for D-pad, seeking and teardown; DevTools Performance at 4x/6x for one interaction. In a one-off script use `app.metrics({ gc: true })`, `app.measureFrames(fn)`, `app.lag()`.
3. **Rank** the top three offenders by user-visible cost (long task length, dropped frames, start latency, heap) against the **gates** in [PERFORMANCE.md](../../docs/PERFORMANCE.md#gates). Suspects that are **known and already fixed** (do not re-investigate): render-blocking hls.js/mpegts.js (lazy now), per-keystroke search scoring (indexed), list rescans (cached views, lazy maps), per-thumbnail custom properties, render on every pause, identical list rewrites (`setHtml`/`paintList`), the animated TV ring, writing a whole long list before the first paint (progressive: `paintChunked`, `js/list-chunks.js`), a flat search debounce (paced: `Core.Search.typingPace`), rewriting the list beside the player on every zap (the playing mark moves in place), the hero backdrop decode in the boot (idle). **Measured and rejected:** one rect read per D-pad move (-0.7 ms per press) and lazy initialisation of the data layer (JavaScript is about a fifth of the mobile cold path; the rest is native style, layout and paint). The open items are the roadmap table there (content-visibility on cards and a batched image handler in `wip/perf-css`, the quiet-host gate series); `wip/perf-css` holds an unmerged prototype. Check "Known costs" for the trade-offs before changing anything.
4. **Fix one offender at a time.** Keep behaviour identical (write the test first for pure logic; the oracle and golden tests guard search, catalog and TV focus); typical safe wins: skip `render()` when nothing visible changed, memoise per (query, catalog identity), pause timers when hidden, avoid layout reads in tick handlers, defer persistence to idle, drop or flatten an effect (`body.fx-lite`). Confirm a suspect with an in-page A/B first (`node tests\perf\forensics\ab.js --root . --variants ... --scenarios tab,chip,rerender,dpad --rounds 8 --cpu 6`), then ship it. Re-measure after each fix; revert if it does not help.
5. **Compare**:

```powershell
node tests\perf\run.js --label after --profile tv --size default --cpu 6 --runs 5 --images raster
node tests\perf\compare.js baseline.json after.json --brief
node tests\perf\compare.js baseline.json after.json --all --cell tv/default/6x
node tests\perf\forensics\series.js --roots base=tests\.cache\sl-baseline,head=. --prefix gate --reps 4 --profile tv --cpu 6 --images raster   # interleaved, for the gates
node tests\perf\forensics\report.js --base gate-base --head gate-head --dir tv-6x
```

6. **Other platforms.** Android: `node tests\android\run.js startup --runs=5`, `trace`, `memory`, `huge`, `cycles`, `posters` ([docs/ANDROID.md](../../docs/ANDROID.md)). TV: `ares-install`, `ares-inspect --device tv --app com.streamline.iptv --open` (package with `ares-package --no-minify` for readable traces) and `ares-device.cmd -d tv -r -id com.streamline.iptv` for CPU and memory of the running app. Electron: `node tests\perf\player-electron-bench.js`.
7. **No regressions elsewhere**: `npm.cmd test`, `npm.cmd run test:e2e` (the TV navigation oracle `player-tvnav`, `tv-navigation`, `browse`, `search`, `favorites` for list or render changes), and `node tests\robust\run.js --file throttle` (budgets at 4x and 6x CPU), plus `heap-limit` or `leaks` when memory is involved.

## Expected output

A before/after table (cell, metric, before, after, change) taken from `compare.js` or `forensics/report.js`, which **gate** it moves and its new status, the code or CSS changes with the reason each helps, anything that could not be measured here (say which device is missing), the next three suspects, and the commit per fix (`perf: ...`). Update the results and gates tables of `docs/PERFORMANCE.md` (and the open items of `docs/STATUS.md`) in the same change when a number moves.
