---
applyTo: "js/app.js,js/core/**"
---
# `js/app.js` and `js/core/**`: data layer and app regions

`js/app.js` (about 4,100 lines) is a classic script with top-level `let`/`const`/functions shared by the whole page. It is organised in regions (see the map in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)); keep each region cohesive and add code to the region it belongs to.

## Rules

1. **No behaviour change without a test.** Pure logic (title cleaning, search ranking, M3U parsing, group index, history/progress maths, caches) must have a unit test in `tests/unit/` before you refactor it. For playback, network or UI flows add an e2e/robustness test against the **mock provider**, never a real server.
2. **Classic scripts only.** No `import`/`export`, no `<script type="module">`, no bundler. Modules shared with Node tests under `js/core/**` must be UMD-style (attach to `window` in the browser, `module.exports` in Node) and must not touch the DOM at load time.
3. **Dependencies point one way:** `app.js` may use `Platform`, `Events`, `NativeBridge`, `DialogManager`, `BackNavigator`, and `js/core/*`. `js/core/*` must not read `app.js` globals. Mobile modules must not read `app.js` globals either (they use `Events` and the hidden action buttons).
4. **Shared code must not regress any platform.** Anything that runs for every profile is checked at `?mobile=1`, `?tv=1`, and `?desktop=1` (+ `tvMode=false`). Platform differences are `Platform.profile` flags or `tvMode`, not user-agent sniffing.
5. **Events are the only way to tell other modules something happened** (`Events.emit('domain:verb', payload)`). New event: add it to the catalogue in `docs/ARCHITECTURE.md` (name, payload, emitter, listeners). Intents sent *to* app.js are handled in the block that starts with `// Intents sent by UI modules`.
6. **Playback goes through one funnel.** Every failure ends in `failStep` (advance the engine while starting) or `failPlayback` (error card). Do not add per-engine `onerror` handlers; tune `SUPERVISOR`. Movie files never go to hls.js (`modesForUrl`).
7. **Never log or persist secrets in new places.** Use `logApp` (it redacts passwords and `/live|movie|series/<user>/<pass>/` URLs). History stores no credentialed URL when Xtream ids exist (`recordHistory`). Do not add real hosts, users or passwords to defaults, fixtures or tests.
8. **Keep `render()` cheap.** It runs on many events (including every `pause`). Lists are capped (`slice(0,500)`, `CARD_ROW_LIMIT=20`, `CARD_ROWS_MAX=14`). Do not add work per `timeupdate` beyond what exists.
9. **Dialogs and Back** stay in sync: a new dialog id goes into `DialogManager.configure({order})` and gets a `BackNavigator` handler with the matching priority (`openDialogHandler(id,priority)`).
10. **Persisted data is a contract.** localStorage keys, the IndexedDB `kv` store (`catalogV3`, `seriesEps:*`, `subSearch:*`, `subCm:*`, `subCues:*`) and the Electron `catalog-cache.json` already exist on user devices: change shapes only with a migration path (see the `cacheV2` and legacy `cache` fallbacks in the boot code). Large data goes through `idbCache` (IndexedDB), never `store` (localStorage: about 5 MB quota, and `store.set` swallows the error silently).

## Where things are

| Need | Look at |
|---|---|
| Catalog load/normalise/cache | `loadViaXtream`, `parseM3UCatalog`, `hydrateCatalog`, `serializeCatalogForDisk`, `persistCatalog`, `setCatalog`, boot IIFE at the end of the file |
| Playback | `play`, `buildPlayPlan`, `modesForUrl`, `tryPlay`, `failPlayback`, `playFailure`, the `<video>` listener block |
| TV navigation | `setTvFocus`, `moveTvFocus`, `moveInCards`, `activateTvFocused`, the global `keydown` handler |
| Back | `BackNavigator.register` calls near `handleTvBack` |
| Search | `parseQuery`, `scoreItemMatch`, `filterAndRankItems` |

## Verify

`npm.cmd test`; then the three-profile browser check from [AGENTS.md](../../AGENTS.md). For playback changes also run the mock-provider fault scenarios (`npm.cmd run test:robust` when present).

> **Planned / in-flight:** the data-layer extraction (`js/core/storage.js`, `lru.js`, `text.js` and more) moves functions out of `app.js` and adds `<script>` tags to `index.html`. After merging, update the region map and "Where things are" table, and keep the UMD rule above.
