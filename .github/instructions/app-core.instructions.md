---
applyTo: "js/app.js,js/core/**"
---
# `js/app.js` and `js/core/**`: data layer and app regions

`js/core/*` is the data layer: eleven UMD modules (`text lru storage m3u catalog refresh library search subtitles memory redact`) that hang off `window.StreamlineCore` in the browser and `require()` under Node, unit-tested in `tests/unit/core-*.test.js`. `js/app.js` (about 3,700 lines) is a classic script with top-level `let`/`const`/functions shared by the whole page; it keeps the **state and the DOM** and calls the core modules. Region map: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) section 3. Keep each region cohesive and add code to the region it belongs to.

## Rules

1. **No behaviour change without a test.** Pure logic (title cleaning, search ranking, M3U parsing, group index, section merge, history/progress maths, caches, redaction) lives in `js/core/` with a unit test in `tests/unit/` **before** you change it; the old behaviour is pinned by golden masters (`tests/unit/core-legacy.js`) and oracles. For playback, network or UI flows add an e2e/robust test against the **mock provider**, never a real server. A bug fix lands with a test that fails without it.
2. **Classic scripts only.** No `import`/`export`, no `<script type="module">`, no bundler. Core modules are UMD (`(function(root,factory){...})`: `module.exports` under Node, `(root.StreamlineCore = root.StreamlineCore || {}).Name = factory(...)` in the browser), `'use strict'`, no DOM and no side effects at load beyond their namespace.
3. **A new core module** needs: the file in `js/core/`, `tests/unit/core-<name>.test.js`, a `<script src="js/core/<name>.js">` tag in `index.html` **after the modules it needs and before `app.js`**, the name in `ORDER` of `tests/unit/core-umd.test.js`, and a staging check (`node build-android.js --no-sync`, `node build-lg-tv.js`). Dependencies point one way: a core module may only use core modules listed before it (it receives anything else, such as `store`, a logger or a clock, by injection).
4. **`app.js` may use** `Platform`, `Events`, `NativeBridge`, `DialogManager`, `BackNavigator`, `SafetyNet`, `LibraryLoader`, `Theme`, `UI` and `Core.*`. Core modules never read `app.js` globals; mobile modules do not either (they use `Events` and the hidden action buttons).
5. **Shared code must not regress any platform.** Anything that runs for every profile is checked at `?mobile=1`, `?tv=1`, and `?desktop=1` (+ `tvMode=false`). Platform differences are `Platform.profile` flags or `tvMode`, not user-agent sniffing.
6. **Events are the only way to tell other modules something happened** (`Events.emit('domain:verb', payload)`). New event: add it to the catalogue in `docs/ARCHITECTURE.md` (name, payload, emitter, listeners). Intents sent *to* app.js are handled in the block that starts with `// Intents sent by UI modules`.
7. **Playback goes through one funnel.** Every failure ends in `failStep` (advance the engine while starting) or `failPlayback` (error card). Do not add per-engine `onerror` handlers; tune `SUPERVISOR`. Movie files never go to hls.js (`modesForUrl`). Every `play()` and `closePlayer()` starts a new generation (`playGen`): async work in the play path (library loads, engine events, timers) compares against it and drops out when stale. Independent updates in `<video>` handlers go through `isolated(...)`. Libraries load through `LibraryLoader`.
8. **Storage is typed and registered.** Read with a guard (`store.get('fav', [], 'array')`), never `JSON.parse(localStorage...)`. Every persisted key is in `Core.Storage.KEYS` with the `guard` its reads pass (`tests/unit/core-keys.test.js` fails when a key is written but not read, or the reverse, or a `store.get()` passes another guard); a preference also gets `setting: true` and an entry in `SETTING_KEYS` of `js/safety-net.js` (the boot-failure card's "Reset settings" removes exactly those). Dead keys go to `RETIRED_KEYS`. Big or rebuildable data goes through `idbCache` (IndexedDB), never `store`. `store.set` returns `false` instead of throwing and evicts regenerable caches first when the quota is hit; problems reach the app log through `onIssue` (do not `console.warn` them). Persisted shapes are a contract: change them only with a migration path (see the `cacheV2` and legacy `cache` fallbacks in the boot code).
9. **Redact every log.** `logApp(level, msg, details)` redacts with `Core.Redact`; anything that may carry a URL, a header or a session goes through it (or `Core.Redact.text/url/object`). Never `console.log` a raw stream URL or `xtSession`. A new place that learns a password calls `Core.Redact.register(pw)` (and `api.registerSecret(pw)` for Electron). History stores no credentialed URL when Xtream ids exist (`recordHistory`). Do not add real hosts, users or passwords to defaults, fixtures or tests.
10. **Memory pressure.** A cache that can be rebuilt registers with `Core.Memory` (`add(level, name, drop)`; `registerDataLayer` for the data layer) and rebuilds lazily; never drop the visible catalog, favourites, history, progress, the playing item or the series on screen; do not warm caches while `memoryGovernor.underPressure()`. Series episode lists are held in `seriesEpisodeCache` (LRU 40, pinned: the open and playing series).
11. **Catalog refresh is per section, and never swaps what is saved** (`Core.Refresh`). A section whose list failed keeps what was cached (`Catalog.mergeSections`); the cache says what it lacks (`partial`) and a later start asks for those sections only, no sooner than 10 minutes after the failure (`refreshFailedAt`). With any saved catalog a background refresh uses `player_api` only: no `/get.php` fallback, nothing of another source (`xtream` / `m3u`) or login replaces it, and a refresh that delivers nothing leaves the list as it is (one WARN, `catalog:refresh-failed`). Only the viewer's Load replaces a saved catalog or tries `/get.php` over one. Do not replace a section with an empty result unless the provider answered healthily with nothing.
12. **Keep `render()` cheap.** It runs on many events. Lists are capped (`slice(0,500)`, `CARD_ROW_LIMIT=20`, `CARD_ROWS_MAX=14`); lookups come from `Library.sectionView`. Do not add work per `timeupdate` beyond what exists; progress is written lazily (`scheduleWatchSave`).
13. **Dialogs and Back** stay in sync: a new dialog id goes into `DialogManager.configure({order})` and gets a `BackNavigator` handler with the matching priority (`openDialogHandler(id,priority)`).
14. **Every network call takes an `AbortSignal`** (`beginLoad()` scopes); a cancelled load never touches the screen.

## Where things are

| Need | Look at |
|---|---|
| Catalog load/normalise/cache | `loadViaXtream`, `applyLoaded`, `setCatalog`, `persistCatalog`, `refreshIfDue`, boot IIFE at the end of the file; pure parts in `core/catalog.js`, `core/refresh.js`, `core/m3u.js` |
| Storage and caches | `Core.Storage.create(window)` (`store`, `idbCache`, `onIssue`), `core/storage.js` `KEYS` |
| Playback | `play`, `buildPlayPlan`, `modesForUrl`, `tryPlay`, `failPlayback`, `playFailure`, the `<video>` listener block |
| Search | `Core.Search` (`rank`, `search`, `warm`), `SEARCH_DEBOUNCE_MS`, `#q` handler |
| TV navigation | `setTvFocus`, `moveTvFocus`, `moveInCards`, `activateTvFocused`, the global `keydown` handler (oracle test: `tests/e2e/player-tvnav.test.js`) |
| Back | `BackNavigator.register` calls near `handleTvBack` |
| Memory | `memoryGovernor`, `core/memory.js` |
| Logs and secrets | `logApp`, `Core.Redact`, `SafetyNet.subscribe` |

## Verify

`npm.cmd test`; then the three-profile browser check from [AGENTS.md](../../AGENTS.md) (`node tests\e2e\run.js`). For failure paths run the matching robust file (`node tests\robust\run.js --file api-faults`, `storage`, `stale-cache`, `credentials`, `zapping`). For render, search or boot changes compare with the perf suite ([docs/PERFORMANCE.md](../../docs/PERFORMANCE.md)).
