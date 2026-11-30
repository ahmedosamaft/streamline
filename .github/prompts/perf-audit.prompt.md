---
description: Measure and improve Streamline performance on TV-class, phone and desktop profiles with the perf suite and before/after numbers (boot, search, scrolling, D-pad, memory, playback start).
agent: agent
argument-hint: platform and scenario to audit (cold start, search, scrolling, playback, memory) or "all"
---
# Performance audit

**Goal.** Find the few things that make `${input:scope:Platform and scenario, or "all"}` slow or heavy, fix them one at a time, and prove each fix with numbers from `tests/perf`. The TV (webOS 25, Chromium 120, a weak CPU/GPU) is the slowest target and sets the budget; Android phones come second.

## Read first

- [docs/PERFORMANCE.md](../../docs/PERFORMANCE.md): budgets, metrics, method, what was optimised and the known costs. [AGENTS.md](../../AGENTS.md) rules 10, 14, 15 and [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md) (performance rules).
- [docs/TESTING.md](../../docs/TESTING.md) "Oracles and baselines" (how to export a baseline) and the `tests/perf/` files: `run.js`, `scenarios.js`, `compare.js`, `profile-boot.js`, `player-bench.js`.
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): data flow (boot order, caches, search) and playback pipeline.

## Rules

- Catalogs come from the **mock provider** (`small`, `default`, `huge` = 32k movies, 15k series, 11k channels) with local images only; never a real account.
- Measure before you change anything, with the same command before and after, one browser at a time, nothing else heavy running. Differences under about 10 percent need repeats.
- A win on desktop that costs the TV is not a win; the CPU throttle (4x phone, 6x TV) is an approximation, confirm important TV changes on the device.

## Steps

1. **Baseline.** Export the code before your change and measure it:

```powershell
New-Item -ItemType Directory -Force tests\.cache\sl-baseline | Out-Null
git archive --format=tar -o tests\.cache\sl-baseline.tar HEAD
tar -xf tests\.cache\sl-baseline.tar -C tests\.cache\sl-baseline
node tests\perf\run.js --label baseline --root tests\.cache\sl-baseline --note "HEAD before the audit"
```

   (or measure the working tree first and keep it as `baseline` before you edit). Narrow the cells to the scenario: `--profile tv --size default --cpu 6 --runs 5`; list them with `--list`.
2. **Locate** the cost. `node tests\perf\profile-boot.js --profile tv --size default --cpu 6` profiles a cold and a warm boot (self time per script and function); `node tests\perf\player-bench.js --only dpad,seek,leak` for D-pad, seeking and teardown; DevTools Performance at 4x/6x for one interaction. In a one-off script use `app.metrics({ gc: true })`, `app.measureFrames(fn)`, `app.lag()`.
3. **Rank** the top three offenders by user-visible cost (long task length, dropped frames, start latency, heap). Suspects that are **known and already fixed** (do not re-investigate): render-blocking hls.js/mpegts.js (lazy now), per-keystroke search scoring (indexed), list rescans (cached views), per-thumbnail custom properties, render on every pause. Check [PERFORMANCE.md](../../docs/PERFORMANCE.md) "Known costs" for the trade-offs before changing them.
4. **Fix one offender at a time.** Keep behaviour identical (write the test first for pure logic; the oracle and golden tests guard search, catalog and TV focus); typical safe wins: skip `render()` when nothing visible changed, memoise per (query, catalog identity), pause timers when hidden, avoid layout reads in tick handlers, defer persistence to idle, drop or flatten an effect (`body.fx-lite`). Re-measure after each fix; revert if it does not help.
5. **Compare**:

```powershell
node tests\perf\run.js --label after --profile tv --size default --cpu 6 --runs 5
node tests\perf\compare.js baseline.json after.json --brief
node tests\perf\compare.js baseline.json after.json --all --cell tv/default/6x
```

6. **Other platforms.** Android: `node tests\android\run.js startup --runs=5`, `memory`, `huge`, `cycles` ([docs/ANDROID.md](../../docs/ANDROID.md)). TV: `ares-install`, `ares-inspect --device tv --app com.streamline.iptv --open` (package with `ares-package --no-minify` for readable traces) and `ares-device.cmd -d tv -r -id com.streamline.iptv` for CPU and memory of the running app. Electron: `node tests\perf\player-electron-bench.js`.
7. **No regressions elsewhere**: `npm.cmd test`, `npm.cmd run test:e2e`, and `node tests\robust\run.js --file throttle` (budgets at 4x and 6x CPU), plus `heap-limit` or `leaks` when memory is involved.

## Expected output

A before/after table (cell, metric, before, after, change) taken from `compare.js`, the code or CSS changes with the reason each helps, anything that could not be measured here (say which device is missing), the next three suspects, and the commit per fix (`perf: ...`). If the change belongs in the results table of `docs/PERFORMANCE.md`, give the numbers to the maintainer.
