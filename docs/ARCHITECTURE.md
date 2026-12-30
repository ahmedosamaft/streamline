# Streamline architecture

How the code is put together (version 1.2.0), verified against `master` after the overnight quality sprint (every sprint branch merged, `c69e59a`). Entry point for agents: [AGENTS.md](../AGENTS.md). Deep dives: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md), [TESTING.md](TESTING.md), [ANDROID.md](ANDROID.md), [PERFORMANCE.md](PERFORMANCE.md), [VIBE-CODING.md](VIBE-CODING.md), [BUILD-RELEASE.md](BUILD-RELEASE.md). What is still open: [STATUS.md](STATUS.md).

Line numbers are approximate and drift; search for the function names instead.

**Contents:** [1 Runtime model](#1-runtime-model-and-platform-profiles) · [2 Script order](#2-script-load-order-and-why) · [3 Module map](#3-module-map) · [4 Event catalogue](#4-event-catalogue) · [5 Back chain](#5-backnavigator-handler-chain) · [6 Data flow](#6-data-flow) · [7 Playback](#7-playback-pipeline) · [8 TV navigation](#8-tv-navigation-and-the-on-screen-keyboard) · [9 Electron](#9-electron-main-and-preload) · [10 Android](#10-capacitor-and-the-android-native-layer) · [11 Build pipeline](#11-build-pipeline) · [12 Persistence](#12-persistence-inventory) · [13 Security](#13-secrets-and-privacy) · [14 External services](#14-external-services)

## 1. Runtime model and platform profiles

One page (`index.html`) and one set of scripts run everywhere. Only the shell around the WebView differs.

| Shell | Entry | Page origin | HTTP to the provider | Media requests |
|---|---|---|---|---|
| LG webOS TV | `.ipk` containing the staged bundle (`dist/lg-webos`) | `file://` | `fetch` straight to the provider; XHR fallback; optional "TV Companion Proxy" URL (`#proxyUrl`, `store 'proxyUrl'`) | direct, or `proxyUrl/proxy?url=` |
| Windows (Electron) | `main.js`: `win.loadFile('index.html')` | `file://` | IPC `http:request` (Node `http`/`https`, own User-Agent, redirects, TLS relax, cancellable); `webSecurity:false` | Chromium network stack, headers rewritten in `session.defaultSession.webRequest.onBeforeSendHeaders` |
| Android (Capacitor) | WebView on `android/app/src/main/assets/public` (copy of `www/`) | `http://localhost` (`androidScheme: http`) | `fetch`/XHR patched by `CapacitorHttp` (native HTTP, no CORS); cleartext allowed | direct URL |
| LAN browser | `server.js` serves an allow-list of the repo root | `http://<host>:8787` | `/ping` answers `ok` so `proxy=true`: every request goes `/proxy?url=...&ua=...` | `/proxy` (Range passthrough) |

`const api=window.streamline||null` in `js/app.js` is the Electron bridge (only the preload defines it); when it is `null` the code uses `fetch` with an XHR fallback (`singleRequest`, `xhrRequest`).

### Platform detection (`js/platform.js`)

```text
isSmartTv   = UA matches /web0s|webos|netcast|smarttv|smart-tv|lgtv|hbbtv|tizen|vidaa|bravia|viera/i  OR window.PalmSystem OR window.webOS
isNativeApp = window.Capacitor.isNativePlatform()                      (Capacitor injects window.Capacitor before the page scripts run)
looksMobile = UA matches android|iphone|ipad  AND NOT tv|aft[a-z]|bravia|crkey  AND no PalmSystem
forced      = ?mobile=1 -> 'mobile'  else ?tv=1 -> 'tv'  else ?desktop=1 -> 'desktop'      (in that precedence)
isMobile    = forced ? forced==='mobile' : (!isSmartTv && (isNativeApp || looksMobile))
profile     = isMobile ? mobile : ((isSmartTv || forced==='tv') ? tv : desktop)
```

The overrides exist for previews and tests. `?desktop=1` helps only when the user agent would otherwise look like a phone; on a real TV user agent the profile is still `tv`. `Platform` is frozen and exports `profile`, `isMobile`, `isSmartTv`, `isNativeApp`, `forceTvQuery` (`?tv=1`), `fx` and `PROFILES`.

| Query | Effect | Read by |
|---|---|---|
| `?mobile=1`, `?tv=1`, `?desktop=1` | force the profile | `js/platform.js` |
| `?lite=1`, `?lite=0` | force the `fx-lite` rendering profile on or off | `Platform.fx.refresh` |
| `?theme=<key>` | use (and store) that theme | `Theme.initial` |

### Profile flags (Strategy)

| Flag | desktop | tv | mobile | Read by |
|---|---|---|---|---|
| `dialogPresentation` | `modal` | `modal` | `page` | `DialogManager.presenterFor` |
| `nativeVideoControls` | true | true | false | `applyTvModeState`: `video.controls = !tvMode && flag` |
| `fullscreenBar` | true | true | false | the TV-style fullscreen control bar (`showFsCtrlBar`) |
| `fullscreenApi` | true | true | `!isNativeApp` | `syncStageFullscreen`: HTML5 Fullscreen API only when true and not in TV mode |
| `lockLandscapeInFullscreen` | false | false | true | `setMobileLandscape` calls `NativeBridge.lockLandscape` |
| `heroMeta` | rate, year, genre, group, ago | same | rate, year, ago | `heroMetaHtml` |
| `gridCap` | 500 | 500 | 500 | `renderCardsView`: cards drawn in one grid; the rest stays behind a "Showing first N of M items" note |
| `searchCap` | 500 | 120 | 500 | `renderCardsView`: cards drawn for a search; on a TV every keystroke redraws on a slow CPU, so the best 120 are shown |

The unused flags `dpadNavigation`, `onScreenKeyboard` and `nativeFullscreen` were removed: the D-pad and the keyboard are gated by `tvMode`, dialog state and `isMobile`.

### Rendering profile: `Platform.fx`

`Platform.fx` decides the `fx-lite` class on `<body>` (no backdrop blur, flat shadows, short transitions, no looping animation; see [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md)). `fx.mode` is `'auto' | 'full' | 'lite'` (stored under `fx`, Settings row "Visual effects", `#fxSeg`). Auto means lite on the TV profile, on devices reporting 2 GB of memory or less, or 4 cores or less; Full and Lite are explicit; `?lite=1|0` beats everything. `fx.set(mode)` stores the choice, refreshes the class and emits `fx:change`. Code that animates from JavaScript asks `Platform.fx.lite` (for example `motionOk()` and the hero tick in `app.js`).

### TV mode is a setting, not a platform

`tvMode` (`js/app.js`) = `!isMobile && Boolean(store.get('tvMode', true) || isSmartTv || ?tv=1)`. So the app **starts in TV mode on every non-mobile profile** (the stored default is `true`); a smart TV or `?tv=1` forces it at boot; the Settings button `#tvModeBtn` toggles it and stores it; mobile is always `false`. To test the desktop experience use `?desktop=1` **and** `localStorage.tvMode = 'false'` (values are JSON; the test harness seeds this for its desktop profile).

### Body and root classes

| Class | Set by | Meaning |
|---|---|---|
| `mobile` | `js/platform.js` (it is the first script in `<body>`, so the first layout is already final), then `js/app.js` once at boot from `Platform.isMobile` | the whole mobile UI; every rule of `styles/mobile.css` hangs on it |
| `tv-mode` | `js/platform.js` early (the stored `tvMode`, default on, a TV user agent or `?tv=1`), then `applyTvModeState` (boot, Settings toggle) | 10-foot sizes, D-pad navigation, remote legend |
| `fx-lite` | `Platform.fx.refresh` | flat rendering profile |
| `no-media` | `<body class="no-media">` in `index.html`, then `render()` (`!cur`) | no player open: `<main>` hidden, catalog uses the full width |
| `stage-fs` | `setFullscreen` / `exitFullscreenMode` | CSS fullscreen of `#stage` (also used when the HTML5 API is unavailable) |
| `search-kbd-open` | `openVirtualKeyboard` / `closeVirtualKeyboard` for `#q` | search keyboard docked left, results right |
| `hide-footer` | `applyFooterState` | hides the colour-key legend `#tvRemoteBar` |
| `m-bar-hidden` | `HidingTopBar` in `js/mobile.js` | top bar slid away while scrolling down |
| `pip` | `PlaybackSession` on the native `pip` event | system picture-in-picture window: only the picture is shown |
| `mini` | `MiniPlayer.set` in `js/mobile-player.js` | in-app mini player docked above the bottom navigation |
| `mini-drag`, `mini-anim` | `MiniPlayer` | transient states while dragging / animating the picture |
| `<html data-glass="light\|dark" data-glass-app="mobile\|desktop">`, `body.glass-simple` | `Glass` (`js/glass.js`) | the Glass style is on, and in its simple form; absent in the classic style, on a TV and in TV mode ([DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#glass-the-second-app-style)) |
| `<html data-theme="...">` | `Theme.apply` (`js/theme.js`) | colour theme (also stored as `theme`, mirrored into `<meta name="theme-color">`) |

## 2. Script load order and why

`index.html` is the manifest. No `defer`, no modules: scripts run in document order.

| Where | File | Needs | Why here |
|---|---|---|---|
| head | `<script id="playback-libs" type="application/json">` | none | data, not code: the locations of `hls.js` and `mpegts.js` (`node_modules/...`); `scripts/stage-web.js` rewrites them to `vendor/...` |
| head | `js/core/redact.js` | none | the shared credential redactor; the safety net right after it logs through it |
| head | `js/safety-net.js` | `StreamlineCore.Redact` (soft), `Events` (lazy) | catches errors of every later script; boot guard, toasts, offline banner |
| head | `js/lib-loader.js` | the JSON block above | `LibraryLoader`: loads hls.js / mpegts.js on first use, nothing at page load |
| head | `styles/tokens.css`, `app.css`, `player.css`, `mobile.css` | none | tokens first, mobile last so its `body.mobile` rules win at equal specificity |
| head | `js/theme.js`, `js/ui-kit.js` | none | the theme is applied before the first paint (no flash); `UI` builders are pure strings |
| 1 (first thing in `<body>`) | `js/platform.js` | none | everything else asks `Platform`; it also puts `mobile` / `tv-mode` on `<body>` before the first layout (a desktop layout that `app.js` redid afterwards was about a quarter of the TV's boot main-thread work) |
| 2 | `js/events.js` | none | `Events` bus |
| 3 | `js/native-bridge.js` | `Platform`, `Events` | picks the adapter once at load; turns native memory pressure into `memory:low` |
| 4 | `js/dialogs.js` | `Platform`, `Events` | emits `dialog:*` |
| 5 | `js/navigation.js` | none | `BackNavigator` |
| 6 | `js/core/text.js`, `lru.js`, `storage.js`, `m3u.js`, `catalog.js`, `refresh.js`, `library.js`, `search.js`, `subtitles.js`, `memory.js` | each needs the ones before it | the data layer; `tests/unit/core-umd.test.js` fails when the tags and their order disagree with the dependencies |
| 6b | `js/list-chunks.js` | none (UMD, `ListChunks`) | writes the tail of a long list in idle chunks; `app.js` creates its one tail at load, and the start-up idle gate (`ListChunks.gate`) that holds the idle slots of the tail, the search warm-up and the hero backdrop until the first load is over (`tests/unit/list-chunks.test.js` pins the position and the gate) |
| 7 | `js/app.js` | 1 to 6, DOM | registers back handlers; the boot IIFE at its end calls `setCatalog(fastBootV1)` **synchronously**, before the mobile scripts exist, then ends with `SafetyNet.markReady()` |
| 8 | `js/mobile.js` | `Platform`, `Events`, `NativeBridge`, DOM ids | exits at once unless mobile; subscribes with `{replay:true}` (see below) |
| 9 | `js/mobile-player.js` | the same + `BackNavigator` | needs the player DOM built by `index.html`; registers the `miniplayer` back handler |

Why it matters:

- **Replay.** `app.js` emits `catalog:change` during its synchronous boot, before `mobile.js` has subscribed. `Events.on(name, fn, {replay:true})` hands late subscribers the latest payload; `SettingsPage` relies on it.
- **Classic scripts** because the LG and Android bundles load from `file://` or a custom origin where module scripts are unreliable, and because there is no build step. Do not introduce `import`/`export`. Modules shared with Node tests are UMD (`(function(root,factory){...})`): `StreamlineCore.*` registers on `window`, `module.exports` under Node.
- **Global scope.** Top-level `function` declarations in `app.js` are `window` properties (tests can read and wrap them, e.g. `render`); top-level `let`/`const` (`cur`, `catalog`, `sec`, `shownItems`, `uiLogs`) are global bindings reachable from `page.evaluate` but not from `window.x`. Mobile modules deliberately do not use them.
- **Back order is by priority, not by load order**: `miniplayer` registers last but sits at priority 85.
- New script: add the `<script>` tag here. `scripts/stage-web.js` copies the whole `js/` and `styles/` folders, so staging needs no change, and Electron's `files` globs (`js/**/*`, `styles/**/*`) already cover them. A new **core** module also needs an entry in `ORDER` of `tests/unit/core-umd.test.js` (recipe: [VIBE-CODING.md](VIBE-CODING.md)).

## 3. Module map

| File | Lines | Role | Pattern | Public surface |
|---|---|---|---|---|
| `js/platform.js` | 113 | detection, capability profiles (incl. `gridCap` / `searchCap`), rendering profile, early body classes | Strategy | `Platform` (`profile`, `fx`, ...) |
| `js/events.js` | 28 | publish/subscribe | Observer | `Events.on/off/emit` |
| `js/native-bridge.js` | 110 | native shell features | Adapter | `NativeBridge` |
| `js/dialogs.js` | 78 | opens/closes `<dialog>`s, presenter per platform | Facade + Strategy | `DialogManager` |
| `js/navigation.js` | 26 | ordered back handlers | Chain of Responsibility | `BackNavigator` |
| `js/safety-net.js` | 241 | global error handling, boot guard, offline banner | | `SafetyNet` |
| `js/lib-loader.js` | 76 | lazy hls.js / mpegts.js | | `LibraryLoader` |
| `js/list-chunks.js` | 166 | progressive list painting: the first cards of a long list at once, the rest in idle chunks of about 12 ms; the start-up idle gate | | `ListChunks.create` (`start`, `flush`, `through`, `cancel`, `pending`, `written`, `budgetMs`), `ListChunks.gate` (`request`, `cancel`, `open`, `opened`) |
| `js/glass.js` | 390 | the Glass style: when it is on, page light, lens, simple glass, frame watch | UMD | `Glass` |
| `js/theme.js` | 64 | theme registry, legacy-key migration | registry | `Theme` |
| `js/ui-kit.js` | 182 | pure markup helpers and a few DOM hooks | | `UI` (`esc`, `hash`, `hue`, `hueClass`, `dir`, `initials`, `flags`, `badgesHtml`, `ratingValue`, `ico`, `streams`, `state`, `hint`, `correctedHint`, `chip`, `skeleton`, `watchImages`) |
| `js/core/text.js` | 238 | escaping, titles, formatting, search folding | pure | `StreamlineCore.Text` |
| `js/core/lru.js` | 94 | bounded map with eviction | pure | `StreamlineCore.LRU` |
| `js/core/storage.js` | 328 | never-throwing localStorage store, IndexedDB kv, key registry | | `StreamlineCore.Storage` |
| `js/core/m3u.js` | 107 | M3U/EXTINF parser | pure | `StreamlineCore.M3U` |
| `js/core/catalog.js` | 533 | hydrate/serialise, M3U classification, group index, Xtream list mapping, section merge, `added` times | pure | `StreamlineCore.Catalog` |
| `js/core/refresh.js` | 126 | what a background refresh may ask for and replace: source check, sections due, failure back-off | pure | `StreamlineCore.Refresh` |
| `js/core/library.js` | 253 | favourites, history, progress, per-section lookups | pure | `StreamlineCore.Library` |
| `js/core/search.js` | 566 | indexed search with Arabic folding and typo tolerance | | `StreamlineCore.Search` |
| `js/core/subtitles.js` | 507 | subtitle parsing, language codes, result ranking | pure | `StreamlineCore.Subtitles` |
| `js/core/memory.js` | 112 | memory-pressure policy | | `StreamlineCore.Memory` |
| `js/core/redact.js` | 331 | credential redactor shared by renderer, safety net and Electron main | pure | `StreamlineCore.Redact` |
| `js/app.js` | ~4.0k | state and DOM: catalog, player, subtitles UI, keyboard, TV navigation, boot | (regions below) | globals; listens to `player:*` intents |
| `js/mobile.js` | 187 | mobile features: `SettingsEntry`, `SearchHint`, `HidingTopBar`, `SettingsPage`, `StatusBarTone`, `PlaybackSession` | feature modules with `init()` | none |
| `js/mobile-player.js` | 604 | overlay (`AppButtons`, `Overlay`, `Controls`, `COMMANDS`, `Gestures`, `Scrubber`, `Orientation`, `FailureCard`, `MiniPlayer`, `Session`) | feature modules | none |
| `styles/tokens.css` | 128 | the only file with raw colours, sizes, timings; themes; TV/mobile scales; fx-lite | | CSS variables |
| `styles/app.css` | 491 | base, shell, controls, catalog, dialogs, settings, `body.tv-mode`, fx-lite switches | | |
| `styles/player.css` | 126 | stage, now-playing, fullscreen bar, subtitles | | |
| `styles/mobile.css` | 304 | everything under `body.mobile` | | |
| `main.js` / `preload.js` | 563 / 20 | Electron main process / `window.streamline` | Adapter | IPC channels (section 9) |
| `server.js` | 752 | allow-listed static server, `/ping`, hardened `/proxy`, command-line flags | | `--port`, `--host`, `--allow-loopback`, `--allow-cross-site`, `--allowed-hosts` and their env variables (section 11) |

### The data layer (`js/core/*`), what each module owns

| Module | Main API (all pure or injected; unit-tested in `tests/unit/core-*.test.js`) |
|---|---|
| `Text` | `esc`, `norm`, `cleanTitle`, `dispName`, `itemTitle`, `fmtCount`, `fmtTime`, `fmtAgo`, `fmtSize`, `urlBaseName`, `fold` / `foldInto` / `tokenize` (the canonical search form: case, Latin diacritics, Arabic alef/hamza/ya/taa-marbuta variants, tashkeel, tatweel, digit scripts) |
| `LRU` | `new LRU(max)` or `{max, maxCost, cost, canEvict, onEvict}`: `get`, `peek`, `set`, `touch`, `delete`, `trimTo(n)`, `size`; pinned entries (`canEvict` false) are skipped |
| `Storage` | `create(window)` returns `{store, kv, onIssue, report}`. `store.get(key, fallback, guard)` (guard: `'array'`, `'object'`, `'string'`, `'number'`, `'boolean'`, a range/shape guard such as `'unit'` 0..1, `'fontSize'` 8..120, `'hexColor'`, `'urlOrEmpty'` (see `GUARDS`), or a function) never throws and returns the fallback for a missing, damaged or wrongly shaped value; `store.set` returns a boolean and, on a full quota, drops regenerable caches first (`REGENERABLE_KEYS`: `cache`, `cacheV2`, `fastBootV1`, in that order). `kv` is the promise-based IndexedDB cache with a small in-memory LRU (`get`, `set`, `remove`, `keys`, `dropMemory`, `evictRegenerable`). `KEYS` is the registry of everything persisted (each localStorage key names its `guard`; preferences carry `setting: true`); `RETIRED_KEYS` lists dead keys that start-up removes |
| `M3U` | `parse(text, onEntry?, {attrs})`: one tolerant pass, BOM/CRLF, quoted attributes with commas, `#EXTGRP` |
| `Catalog` | `hydrate`, `serialize`, `persistPayload`, `partialOf`, `fastBootSnapshot`, `buildGroupIndex`, `fromM3U`, `classifyEntry`, `parseEpisodeName`, `seriesEpisodes`, `xtreamSection`, `mergeSections`, `sameAccount`, `sectionLabels`, `describeFailure`, `findPreferredVodGroup`, `dedupe` |
| `Refresh` | `plan({trigger, cache, failedAt, now, hasLogin})` says whether a refresh runs, for which sections and whether `/get.php` may be tried; `mayReplace(trigger, saved, result, opts)`; `settleFailures(record, {requested, failed, now})`; `sourceOf(saved)` / `sourceOfLoad(xtSession)`; `cooling`, `describeWait`; `SECTIONS`, `STALE_MS` (4 h), `BACKOFF_MS` (10 min) |
| `Library` | `loadWatchState(store)`, `makeHistoryEntry`, `pushHistory`, `hydrateHistoryItem`, `createSeriesLookup`, `isFav`, `toggleFav`, `getProg`, `sectionView(pool)` (`byGroup`, `favoriteItems`, `continueItems`, counts), `dropViews` |
| `Search` | `parseQuery`, `rank`, `search(pool, query, opts)` returning `{items, total, corrected?}`, `warm(getPools)`, `refresh(pool, item)`, `clearMemo`, `dropVocabulary`, `dropIndexes`, `stats`, `onError`, `typingPace(options)` (how long to wait after a key before searching: `key(now)`, `rendered(ms)`) |
| `Subtitles` | `parse` (SRT, WebVTT, ASS/SSA, MicroDVD), `decodeText`, `activeAt`, `shiftWindow`, language helpers (`LANGUAGES`, `normLang`, `langName`), source mappers (`fromServer`, `fromOpenSubtitles`, `fromOpenSubtitlesRest`, `fromHlsTracks`), `rank`, `filterByLanguage`, translation batching |
| `Memory` | `create({log})` returns a governor (`add(level, name, drop)`, `handle(info)`, `underPressure()`, `releases()`); `registerDataLayer(governor, parts)` registers the data layer's caches |
| `Redact` | `text(x)` / `url(x)` / `object(x)` (copy with secrets masked), `register(secret)`, `forget()`, `isSecretName(name)` |

### `js/app.js` regions (approximate lines)

| Lines | Region | Main names |
|---|---|---|
| 1 to 125 | state and constants | `$`, `api`, `Core`, `store`, `idbCache`, `catalog`, `xtSession`, `savedCatalog`, `cur`, `sec`, `fav`, `historyList`, `watchProg`, `seriesLast`, `SUPERVISOR`, `RECONNECT`, `SEARCH_DEBOUNCE`, `tvMode`, `DialogManager.configure` (focus is handed back through `{el, desc}` entries), `captureTvFocusDescriptor`, `restoreTvFocusDescriptor` |
| 126 to 239 | log, favourites, history | `logApp`, `pushLogEntry`, `renderLogs`, `openLogs`, `persistWatchState`, `recordHistory`, `renderStageIdlePrompt`, `toggleFav` |
| 240 to 429 | catalog glue | `persistCatalog`, `seriesEpisodeCache`, `memoryGovernor`, `setCatalog`, `refreshFailures`, `noteRefresh`, `reportRefresh`, `applyLoaded`, `openSeries` |
| 430 to 660 | thumbnails, hero, cards | `renderThumb`, `setHtml` / `setText` / `paintChips` / `paintList` (skip an identical write), `paintChunked`, `markPlaying`, `revealCard`, `LIST_HEAD`, `listTail`, `PLAY_IN_PLACE`, `enterView`, `buildCard`, `paintHeroBackdrop`, `drawHero`, `startHeroRotation`, `renderCardsView` |
| 661 to 940 | list rendering | `render()` |
| 941 to 1084 | seek, resume, progress | `scheduleWatchSave`, `seekBy`, `seekTo`, `applyResumeIfNeeded`, `updatePlaybackProgress`, `onPlaybackEnded` |
| 1085 to 1322 | playback pipeline | `setStageStatus`, `teardown`, `failPlayback`, `playFailure`, `modesForUrl`, `normalizeProxyAddress`, `customProxyBase`, `proxyFailure`, `buildPlayPlan`, `play`, `tryPlay`, `step` |
| 1323 to 1509 | HTTP | `NET`, `fetchBuffered`, `singleRequest`, `fetchWithFallback`, `httpHint`, `describeNetworkError` |
| 1510 to 1850 | Xtream load, playlist dialog, click delegation, hero swipe | `loadViaXtream`, `beginLoad`, `loadPlaylist` |
| 1851 to 2370 | subtitles UI | `normalizeSubLook`, `applySubAppearance`, `searchOnlineSubtitles`, `selectSubtitleItem`, `translateActiveSubtitles`, `openSubDialog` |
| 2371 to 2763 | closing, fullscreen, video events | `closePlayer`, `setFullscreen`, `isolated`, the `<video>` listener block, `#q` handler |
| 2764 to 2913 | on-screen keyboard, option picker | `openVirtualKeyboard`, `closeVirtualKeyboard`, `openTvSelectPicker` |
| 2914 to 3418 | TV navigation | `visibleRect`, `defaultTvFocus`, `settleTvFocus`, `setTvFocus`, `collectFocusables`, `moveInCards`, `moveTvFocus`, `activateTvFocused` |
| 3419 to 3518 | Back and modes | `openDialogHandler`, `BackNavigator.register`, `handleRootBack`, `handleTvBack`, `cycleSectionTab`, `applyTvModeState` |
| 3519 to 3800 | LG system events, keys | `keyboardStateChange`, `REMOTE_SHORTCUT_CODES` / `REMOTE_SHORTCUT_KEYS`, global `keydown` / `keyup`, the `settleTvFocus` key listener |
| 3801 to 3976 | start-up | saved login, theme picker, `bootStage`, `reportRefreshKept`, `refreshCatalogInBackground`, `refreshIfDue`, the boot IIFE |

Rule of thumb for new code: pure logic goes to `js/core/` with a unit test; DOM and state glue stays in the right region of `app.js` (do not scatter it); mobile-only features go to `js/mobile*.js`.

## 4. Event catalogue

`Events` (`js/events.js`) is a synchronous bus. `Events.on(name, fn, {replay:true})` returns an unsubscribe function and, with `replay`, calls `fn` at once with the latest payload (every `emit` stores its payload). Listeners run in subscription order; a listener that throws is caught, logged with `console.error('[Events] listener for "<name>" failed')` and does not stop the others. Names are `domain:verb`. The catalogue below was produced by searching every `Events.emit/on` in `js/`; keep it current when you add one.

### Events on the bus

| Event | Payload | Emitter | Listeners |
|---|---|---|---|
| `dialog:open` | the `<dialog>` element | `DialogManager.open` (`js/dialogs.js`), only when the dialog was closed | `SettingsPage` (mobile.js): re-renders when `dlg.id==='settingsDlg'` |
| `dialog:close` | the `<dialog>` element | `DialogManager.close` | `app.js` (closing `#dlg` cancels the load in flight); `Session` (mobile-player.js): shows the overlay controls again if a title is open |
| `catalog:change` | `{server, live, vod, series}`: base URL of the Xtream session or `''`, and the three counts | `setCatalog` (app.js) | `SettingsPage` (mobile.js), with `replay:true` |
| `catalog:refresh-failed` | `{reason:string, sections:string[], kept:string[], source:'xtream'\|'m3u'\|null}`: what a refresh could not deliver, which of those saved lists stay on screen, and the source of the saved catalog | `reportRefresh`, `reportRefreshKept`, the first-load failure in `refreshCatalogInBackground` (app.js) | nobody yet: a UI may show a quiet "showing saved list" hint (subscribe with `replay:true`) |
| `theme:change` | theme key string, e.g. `'ember'` | `applyTheme` (app.js, after `Theme.apply`), `Glass.setStyle` (glass.js: the page colour changed) | `StatusBarTone` (mobile.js), `Glass` (glass.js) |
| `tv-mode:change` | `{on}` | `applyTvModeState` (app.js) | `Glass` (glass.js): off in TV mode |
| `fx:change` | `{mode, lite}` | `Platform.fx.set` (platform.js) | `wireEffectsSwitch` (ui-kit.js): updates the Settings segmented control; `Glass` (glass.js): full or simple |
| `memory:low` | `{level:'moderate'\|'low'\|'critical', background:boolean, trim:number}` | `NativeBridge` adapter, from the Android `Shell` plugin's `memory` event (js/native-bridge.js) | `app.js`: `memoryGovernor.handle(info)` |
| `net:offline`, `net:online` | none | `SafetyNet` (js/safety-net.js), from the browser `offline` / `online` events | `app.js`: `net:online` retries a failed playback (when `lastFailureRetryable`) and asks `Refresh.plan` again after a refresh that failed for lack of a connection (`refreshRetry`) |
| `player:open` | the item being played (`cur`: `id, kind, name, url, altUrl, isVod, group, logo, ...`) | `play()` (app.js), after `render()` | `StatusBarTone`, `PlaybackSession` (mobile.js); `MiniPlayer`, `Session` (mobile-player.js) |
| `player:status` | `{state, text, retryable?, reconnecting?, attempt?, attempts?}`, `state` is `loading`, `ready` or `error`; `retryable:false` means the device cannot play the container; `reconnecting:true` (state `loading`) says a stream that failed is being asked for again, attempt `attempt` of `attempts` | `setStageStatus` (app.js) | `PlaybackSession` (mobile.js); `FailureCard`, `MiniPlayer`, `Session` (mobile-player.js) |
| `player:close` | none | `closePlayer` (app.js) | `StatusBarTone`, `PlaybackSession`, `MiniPlayer`, `Session` |
| `player:pip` | `{active:boolean}` the system PiP window opened or closed | `PlaybackSession` (mobile.js), from the native `pip` event | `Session` (mobile-player.js) |
| `player:mini` | `{active:boolean}` the in-app mini player docked or expanded | `MiniPlayer.set` (mobile-player.js) | `StatusBarTone` (mobile.js) |

### Intents (events that ask the owner of the player to do something)

| Event | Payload | Sent by | Handled by |
|---|---|---|---|
| `player:retry` | none | `FailureCard` ("Try again") | app.js: `play(cur)` |
| `player:seek-to` | `{time:seconds}` | `Scrubber.finish`; `PlaybackSession.ACTIONS.seekTo` (native seek bar) | app.js: `seekTo(time)` |
| `player:set-fullscreen` | `{on:boolean, lock?:boolean}`; `lock:false` skips the orientation lock | `COMMANDS.dismiss`, `COMMANDS.episodes`, `Orientation.apply` (mobile-player.js) | app.js: `setFullscreen(on, {lock})` |
| `player:enter-pip` | none | `COMMANDS.pip` (mobile-player.js) | `PlaybackSession` (mobile.js): pushes state, then `NativeBridge.playback.enterPip()` |

### Native to JS (Capacitor listeners, reached through `NativeBridge`)

| Source | Payload | Consumed by |
|---|---|---|
| `Playback` plugin event `action` | `{action:'play'\|'pause'\|'seekBack'\|'seekForward'\|'seekTo'\|'stop', position?:seconds}` | `NativeBridge.playback.onAction` -> `PlaybackSession.ACTIONS` (presses the app's own buttons / sends `player:seek-to`) |
| `Playback` plugin event `pip` | `{active:boolean}` | `NativeBridge.playback.onPipChange` -> `body.pip` and `player:pip` |
| `Shell` plugin event `device`, call `deviceState()` | `{powerSave, lowRam, memoryGb}` | `NativeBridge.onDeviceState` -> `Glass.device` |
| `Shell` plugin event `memory` | `{level, background, trim}` | `NativeBridge.onMemoryPressure` -> `memory:low` |
| `App` plugin event `backButton` | none | `NativeBridge.onHardwareBack(cb)` -> `handleTvBack()`, then `exitApp()` when nothing handled it (on Android that is `App.minimizeApp()`: the task is parked, not finished) |

### Other browser events the app depends on

`popstate` (Back through the history entries pushed by `pushTvBackHistory`), `keydown`/`keyup` captured on `window` (all remote and keyboard handling), `keyboardStateChange` (webOS on-screen keyboard visibility), `visibilitychange` / `pagehide` / `beforeunload` (progress is flushed, background-resume logic in `PlaybackSession`), `fullscreenchange`, `matchMedia('(orientation:landscape) and (max-height:500px)')` and `screen.orientation` `change` (auto-fullscreen), pointer events (hero swipe, scrubber, mini-player drag), and the window `error` / `unhandledrejection` events owned by `SafetyNet`.

Rules: emit from the module that owns the fact; keep payloads small, plain and documented here; never emit from a hot path (`timeupdate`); prefer intents (`player:*`) over reaching into another module's internals.

## 5. BackNavigator handler chain

`BackNavigator.register({id, priority, canHandle, handle})` keeps handlers sorted by ascending `priority`. `dispatch()` asks them in that order; the first whose `canHandle()` is true runs `handle()` and consumes the Back. A new closable layer is one more `register` call.

| Priority | id | Registered in | `canHandle` | `handle` |
|---|---|---|---|---|
| 10 | `vkbdDlg` | app.js `openDialogHandler` | on-screen keyboard open | `closeVirtualKeyboard(false)`: closes without submitting |
| 20 | `tvSelectDlg` | app.js | option picker open | clicks `#tvSelectClose` (cancel; focus returns to the `<select>`) |
| 30 | `tvExitDlg` | app.js | exit dialog open | closes it (Cancel: keep watching) |
| 40 | `logDlg` | app.js | logs open | closes it |
| 50 | `subDlg` | app.js | subtitles open | closes it |
| 60 | `dlg` | app.js | Add playlist open | closes it |
| 70 | `settingsDlg` | app.js | settings open | closes it |
| 80 | `fullscreen` | app.js | `isFullscreen()` | `exitFullscreenMode` |
| 85 | `miniplayer` | js/mobile-player.js (**mobile only**) | `MiniPlayer.covering()`: a title is open and the expanded player is on screen (not docked, not fullscreen, not PiP) | `minimize()` when `canMinimize()` (not failed); a failed stream cannot be docked, so it closes the player (`AppButtons.press('close')`) |
| 90 | `series` | app.js | `sec==='series' && activeSeries` | closes the series page (`activeSeries=null`, `render()`, focus the series row) |
| 100 | `player` | app.js | `Boolean(cur)` | `closePlayer` (this also closes a docked mini bar) |
| after the chain | `handleRootBack` | app.js | smart-TV user agent | opens `#tvExitDlg`; otherwise `webOS.platformBack()` when that exists; otherwise "not handled" (Android then calls `NativeBridge.exitApp()`: `App.minimizeApp()`, the task moves to the back and the next launch is a hot start on the same page; [ANDROID.md](ANDROID.md#back-at-the-root)) |

Consequences on **mobile**: with the expanded player open Back goes dialogs, fullscreen, then shrinks the player to the mini bar (even over a series page), then the series page closes, and a docked mini bar is a persistent bar that Back closes last. On **TV and desktop** `js/mobile-player.js` returns at once, no `miniplayer` handler exists and the order is unchanged: dialogs, fullscreen, series, player.

Where Back comes from: `keydown` and `keyup` of `GoBack`/461, `XF86Back`, `BrowserBack`, `Escape` (and `Backspace` when no text field is being typed in), `popstate`, and on Android `NativeBridge.onHardwareBack`. `handleTvBack` ignores a second Back within 250 ms and, after a layer consumed one, pushes a guard history entry so the next Back still produces a `popstate` (`appinfo.json` has `disableBackHistoryAPI:false`). History entries are pushed at boot, on every dialog open (`DialogManager` `beforeOpen` hook), when a series opens, when the first player opens and when fullscreen starts.

`DialogManager.configure({order})` lists the same dialogs as priorities 10 to 70 (`vkbdDlg, tvSelectDlg, tvExitDlg, logDlg, subDlg, dlg, settingsDlg`) and decides which open dialog the D-pad serves (`DialogManager.active()`); keep the two in the same order. `vkbdDlg`, `tvSelectDlg` and `tvExitDlg` are always modal, even on mobile.

## 6. Data flow

```text
sources                  fetch + map (per section)                       merge + apply                           cache layers                                  render
Xtream player_api.php --> loadViaXtream --> Catalog.xtreamSection  --+
Xtream /get.php (M3U)  -> parseM3UCatalog = Catalog.fromM3U          +--> applyLoaded: Catalog.mergeSections --> setCatalog --+--> persistCatalog:
M3U URL, file, paste  --+                                                                                                  |     localStorage fastBootV1  (<= 220 movies)
                                                                                                                           |     IndexedDB catalogV3       (everything)
                                                                                                                           |     Electron IPC catalog-cache.json  (else localStorage cacheV2)
                                                                                                                           +--> buildGroupIndex, Search.warm, render()
boot order:  fastBootV1  ->  catalogV3 (or Electron disk)  ->  cacheV2  ->  legacy "cache"  ->  refreshIfDue: Refresh.plan (nothing saved, a snapshot only, older than 4 h, or sections missing)
```

### Xtream load (`loadViaXtream`)

1. `normalizeServerUrl`: adds `http://` when the scheme is missing and strips a trailing `/get.php`, `/player_api.php` or `/xmltv.php` plus trailing slashes. The password is registered with `Core.Redact.register` (and with the Electron main process, `api.registerSecret`) before anything is logged.
2. `player_api.php?username&password` returns `user_info`: `auth=0` is an error ("Invalid username or password"), a non-`active` status is an error, `active_cons >= max_connections` is only a warning. `allowed_output_formats` decide `primaryExt` (`m3u8`, else `ts`) and `altExt`.
3. **Movies first**: `get_vod_categories` + `get_vod_streams` in parallel, mapped by `Catalog.xtreamSection('vod', ...)`; when there is no movie catalog yet, an immediate `setCatalog` + a partial `persistCatalog` lets the default Movies screen render while the rest loads. The movies come first on the wire, but the lists after them are not held back by the work on the screen: as soon as the movie answer has arrived (before it is parsed and drawn) `askRest()` sends `get_live_*` and `get_series_*` together, so they are being answered while the first screen is built (parsing and the first layout take hundreds of ms on a TV or a phone at 4x, which used to leave the connection idle).
4. `get_live_*`, then `get_series_*` are read in that order from the requests already in flight (a cancelled load drops them without an unhandled rejection). Episodes are loaded on demand by `openSeries` (`get_series_info&series_id=`, mapped by `Catalog.seriesEpisodes`) and cached under `seriesEps:<id>` (cached copy shown first, then refreshed).
5. If `player_api` fails or is empty and the viewer pressed Load (or nothing is saved yet): `/get.php?...&type=m3u_plus&output=ts` then `m3u8`, parsed by `Catalog.fromM3U`. A background refresh of a saved catalog passes `{m3uFallback:false}` and never tries it (see "A saved catalog is refreshed, never swapped").
6. Requests go through `fetchWithFallback`, which retries with the next User-Agent (`getUaCandidates`: the saved `workingUA` first, then `AUTO_UAS`) on 401, 403, 405, 406, 429 or 520. Every request takes an `AbortSignal`: `beginLoad()` creates the scope of the load in flight (the "+ Playlist" dialog or the start-up refresh); starting another one or closing the dialog aborts it, and a cancelled load never touches the screen.
7. HTTP limits (`NET` in `app.js`): 25 s to the first byte, 25 s of silence, 100 MB body cap (`fetchBuffered`). Failures are described for humans by `describeNetworkError` / `httpHint` / `formatHttpError`.

**Sections fail independently.** `xtreamSection` tells a healthy empty list from a failed one (HTTP error, HTML page, truncated JSON, a bare `false`); junk rows are skipped and counted. `applyLoaded` runs `Catalog.mergeSections(prev, next, failed, {sameAccount, degraded, skipped})`: a failed section keeps what was saved for the same account (`kept`), a section that was not asked for (`skipped`) keeps it too, a section whose category names could not be read keeps the old group names by id, and the cache says what it still lacks (`partial: [...]`; `savedAt` is when something last arrived), so a later start asks for those sections only. `reportRefresh` writes one WARN line, emits `catalog:refresh-failed` and toasts only for a section that is now empty.

**A saved catalog is refreshed, never swapped** (`Core.Refresh`, wired in `refreshIfDue` / `refreshCatalogInBackground`). The catalog records its `source` (`'xtream'`: the `player_api` lists; `'m3u'`: a link, file, paste or the `/get.php` fallback; caches from before the field are told apart by their session). `Refresh.plan` decides at start-up and when the connection returns:

| Situation | Result |
|---|---|
| nothing saved | refresh all sections; `/get.php` may be the fallback (the first load) |
| the viewer pressed Load / changed the playlist | everything, fallback included; replaces what is saved; ignores the back-off |
| saved source `m3u` | not refreshed in the background (INFO line; Load refreshes it) |
| saved `xtream`, only a snapshot, or older than 4 h | all sections, `player_api` only |
| saved `xtream`, `partial: [...]` | only those sections, `player_api` only |
| a due section failed less than 10 minutes ago (`refreshFailedAt`, kept across starts) | left alone (INFO line with the minutes to go) |

With a saved catalog a refresh can only improve it: `mayReplace` refuses a result of another source or login, and a refresh that delivers nothing (every request failed, an HTML page, or three empty lists) leaves the saved list as it is, logs one WARN "Could not refresh, showing saved list", remembers the failure for 10 minutes and emits `catalog:refresh-failed` `{reason, sections, kept, source}` (`kept`: the saved lists that stay on screen; `Events` replays the last one to late subscribers). While offline nothing is remembered; `net:online` plans again.

`Catalog.fromM3U` classifies each entry: series by `SxxExx`, `1x02`, "Episode N" / الحلقة, a `/series/` URL or a series-like group; movies by a `/movie/` URL, a video file extension or a movie-like group (never when the URL is `/live/`); everything else is live.

### Item shapes

| Kind | Fields |
|---|---|
| live | `id:'live:<stream_id>'`, `sId`, `kind:'live'`, `name`, `logo`, `group`, `file`, `ext`, `url`, `altUrl` |
| movie | `id:'vod:<stream_id>'`, `sId`, `kind:'vod'`, `isVod:true`, `name`, `logo`, `group`, `ext`, `file`, `rating`, `year`, `url`, `altUrl`, `added?` (seconds since 1970, only when the provider sent one; the NEW badge reads it; not searchable) |
| series | `id:'series:<series_id>'`, `seriesId`, `kind:'series'`, `name`, `logo`, `group`, `genre`, `rating`, `year`, `episodes` (null until opened), `added?` (the provider's `added`, else its `last_modified`) |
| episode | `id:'ep:<episode_id>'`, `epId`, `seriesId`, `seriesKey`, `kind:'episode'`, `isVod:true`, `seriesName`, `season`, `seasonNum`, `epNum`, `name`, `ext`, `duration`, `logo`, `group`, `url`, `altUrl` |

`Catalog.hydrate` builds stream URLs from the session: `<base>/live/<user>/<pass>/<id>.<primaryExt>`, `<base>/movie/<user>/<pass>/<id>.<ext>`, `<base>/series/<user>/<pass>/<epId>.<ext>`; `altUrl` swaps `mp4` and `mkv` (live: `altExt`). Everything stored on disk is slimmed by `Catalog.serialize` (no URLs for Xtream items) and rebuilt on load. `hydrate` skips non-object entries and reports them in `skipped`; it throws when nothing usable is left, which the start-up guard turns into "drop that cache and ask the provider". The provider's `added` time rides through `serialize`, `hydrate`, the fast-boot snapshot, IndexedDB, localStorage and the Electron disk copy (milliseconds are scaled down to seconds, junk becomes nothing; channels and M3U items get none), so caches written before the field hydrate unchanged and the NEW badge (`UI.flags`) appears once the next refresh brings the times.

### Cache layers and boot

| Layer | Where | Key | Holds | Written by |
|---|---|---|---|---|
| Fast-boot | `localStorage` | `fastBootV1` | up to 220 movies (preferred group + Top 100 IMDB) or the first 160, plus `xtSession`; renders on the first frame | `persistCatalog` |
| Catalog | IndexedDB `streamline_cache_db`, store `kv` | `catalogV3` | the whole catalog + `savedAt`, `source` (+ `partial`); never copied into the in-memory layer | `persistCatalog`, boot |
| Disk (Electron) | `<userData>/catalog-cache.json` through IPC `catalog:save` / `catalog:load`; password encrypted with `safeStorage` (DPAPI) or a base64 fallback | n/a | the whole catalog + session, `savedAt`, `source`, `partial` | `persistCatalog` |
| Legacy | `localStorage` | `cacheV2`, `cache` | `cacheV2` is only written when neither IndexedDB nor the disk took the catalog; `cache` is the old M3U list of version 1, read once to migrate | `persistCatalog` fallback |
| Series, subtitles | IndexedDB `kv` | `seriesEps:<id>`, `subSearch:*`, `subCm:*`, `subCues:*` | episodes of a series; online subtitle lookups and parsed cues | `openSeries`, `fetchSubsForImdb`, `searchOnlineSubtitles`, `selectSubtitleItem` |
| Memory | LRU (64 entries / 20,000 cost) inside `kv` | same keys | read-through copy of IndexedDB values (not `catalogV*`) | `kv.get/set` |

Boot IIFE (end of `app.js`), each step wrapped by `bootStage(name, fn, cleanup)` so a failing step is logged, its cache dropped, and the app still starts: (1) `fast-boot`: `fastBootV1` -> `setCatalog` synchronously; (2) `catalog-cache`: `catalogV3` from IndexedDB, else the Electron disk copy (mirrored into IndexedDB); (3) `legacy-cache` when nothing was loaded: `cacheV2`, then the legacy `cache` list (which has no known source, so the provider's own lists replace it); (4) `refreshIfDue('start')` asks `Refresh.plan` (above) what to fetch, provided a complete saved login exists: when nothing was cached, when only the fast-boot subset exists (`incomplete`: no IndexedDB catalog, outside Electron), when the cache is older than 4 hours, or for the sections a partial cache lacks; the cached UI stays live meanwhile and a refresh that fails for lack of a connection is planned again on `net:online`; (5) with no catalog and no complete login the Add playlist dialog opens.

### Storage rules (what `Core.Storage` guarantees and what you must do)

- Read with a type: `store.get('fav', [], 'array')`. A damaged or wrongly typed value gives the fallback and one WARN in the log, never an exception. Every `store.get()` passes the guard its key names in `Storage.KEYS` (`guard: 'array'`, `'unit'`, `'hexColor'`, ...); `core-keys.test.js` checks it. `watchState` loading drops unusable entries and reports them.
- `store.set` returns `false` instead of throwing; on a quota error it first drops the regenerable caches. Check the result only when it matters.
- Every persisted key must be in `Storage.KEYS`; `tests/unit/core-keys.test.js` scans the scripts and fails when a key is written but never read (or the reverse) or the registry disagrees with the code. Preferences carry `setting: true` and must also be listed in `SETTING_KEYS` of `js/safety-net.js` (the boot-failure card's **Reset settings** removes exactly those; a test keeps both lists equal). Dead keys go to `RETIRED_KEYS` (`lastSec`, `last`, `src`).
- Storage problems flow through `report` / `onIssue` into the app log; do not `console.warn` them.

### Search

`Core.Search` builds an index per catalog array (cached by array identity, rebuilt when the length changes): every name is folded once into one haystack string, a query is a few native `indexOf` scans plus a counting sort. Every query token must occur in the item's name or its other searchable text (file name, series name, extension, year, genre, episode titles). Tiers on the name, best first: exact, word-prefix, prefix, whole word, word start, contains, all tokens, anywhere. For series cards the phrase tiers ignore episode markers (`s01e02`, `ep3`, `season`). `Search.warm(getPools, schedule)` folds the three catalogs in the background after `setCatalog` (idle tasks of `SLICE` = 1024 titles, about 7 ms on a 6x throttled CPU, so one task stays under a frame; the app passes `bootIdle` as the scheduler, so the first slot comes after the start-up has settled, and a query that arrives earlier builds the index itself) unless the app is under memory pressure; `Search.refresh(pool, item)` re-indexes one series after its episodes loaded.

A query that finds nothing is retried with each long unknown word replaced by its most common one-edit neighbour; the result then carries `corrected` (the text actually searched), exposed on the array returned by `rank()` as a non-enumerable `corrected`. Typing is paced by `Core.Search.typingPace` (options in `SEARCH_DEBOUNCE`): the first key of a burst waits 140 ms, every further key less than 300 ms after the last one adds 110 ms (three times at most, 450 ms cap) and, inside a burst, the wait is at least twice what the last search render cost, so a typed word is one or two renders instead of one per letter, while a lone key (the on-screen keyboard) is still answered after 140 ms; **Done** on the on-screen keyboard searches at once, and so does closing it with Back right after a key (`runSearch`: it runs while the ring is still in the keyboard, because a search that ran after the hand-back would scroll the list from under the ring; the paced search ends with `settleTvFocus()` for the same reason). `Library.sectionView(pool)` gives per-section lookups (`byGroup`, `favoriteItems`, `continueItems`) cached per array; the id and url maps behind `continueItems` are built only when something was favourited or watched (a 32k catalog without progress costs 0.03 ms instead of 31 ms). `Catalog.buildGroupIndex` pins groups first: movies "2026 Arabic" and "Top 100 IMDB"; series groups matched by `SERIES_PIN_RES` (excluding `SERIES_PIN_EXCLUDE`); the first pinned series group is the Series default.

### Render and watch state

`render()` chooses the view: History tab, an open series page (seasons + episodes), or a section. With no player open (or the search keyboard open) a section is the hero plus poster rows (`renderCardsView`: up to `CARD_ROWS_MAX = 14` rows of `CARD_ROW_LIMIT = 20` cards) or a grid for a chosen category; with a player open it is a vertical list. A grid shows at most `Platform.profile.gridCap` cards (a search `searchCap`: 120 on the TV, else 500) followed by "Showing first N of M items", and the vertical list is capped at 500. **An identical write is skipped:** `setHtml(el, html)` / `paintList(html, rows)` remember the markup last written to a container (a `WeakMap`), so the second render of every boot (fast-boot snapshot, then the IndexedDB catalog), a keystroke that leaves the results as they were and a refresh that brings nothing new keep their nodes, images, scroll offset and focus ring; the chips, series navigation, counters and `drawHero` use the same rule. Anything that changes markup (a favourite, progress, the theme, the language) still writes. **A long list is painted progressively** (`paintChunked`, `js/list-chunks.js`): every card string is built up front (so the identical-write check and the `shownItems` indexes are what they were) but only the head goes into the DOM at once: `LIST_HEAD.cards` cards of a grid (48, 24 on a phone), 24 results of a search, 24 rows beside the player (always including the open title), or the hero and whole rows of the poster-rows view until that many cards are covered. The rest is appended in idle chunks (`listTail`, about 12 ms of work each, measured with a forced layout; a row of cards goes in one piece) up to `LIST_HEAD.fill` = 3 heads (144 cards of a grid on the TV and desktop, 72 on a phone), and further only on demand: a scroll that comes within two screens of the end writes the next chunk at once, the D-pad mover writes `LIST_HEAD.ahead` = 40 cards beyond the focus before it moves, and whatever looks for a card by id or index calls `revealCard` first (the focus restore, Back from a series, closing the player). The next write of the list cancels what is left, and search results wait `LIST_HEAD.typing` = 1000 ms of quiet before their idle slots start (the next key replaces the list, so the tail of a half-typed word is never written). A list that is scrolled and stays the same view is written whole (a shorter one would clamp its scroll offset). A new view that replaces a scrolled list starts at the top. **The playing row is marked in place** (`markPlaying`, switch `PLAY_IN_PLACE`): the open title's class is not part of the list markup beside the player, so zapping from one title to the next (CH+ and CH-, another channel, `step`) leaves the rows as they are and only moves the mark, while anything that changes a row (a favourite, a progress badge) still changes the markup and writes the list. A zap into the part of a long list that is not written yet writes the rows up to that title first (`markPlaying` calls `revealCard`), so the row exists to be marked, scrolled into view and focused. **The category chips keep their nodes** (`paintChips`): the same names in the same order only change their counts and marks, so a keystroke or a favourite does not rewrite and restyle twenty buttons. Tests that count cards call `app.listSettled()`, which completes the list (`listTail.flush(Infinity)`) the way scrolling to the end would. `enterView` fades a *new* view in (opacity only, 160 ms, never on the first render, never with fx-lite or reduced motion, finished by a 320 ms timer so the list can never stay dimmed). The hero shows 5 picks (random per `section::group::count`, cached in `heroRandomState`), rotates every `HERO_MS = 9000` ms (100 ms tick, 250 ms in lite); fx-lite draws no canvas backdrop, and elsewhere the backdrop is painted from the poster into a 3x2 software canvas (`willReadFrequently`: no GPU texture to create) in an idle slot after the start-up has settled (`paintHeroBackdrop`; `HERO_BG_WAIT_MS` = 1 s is its idle timeout) so the poster's decode never sits in front of the first screen or between two answers of the provider; a hero drawn again before that leaves the old canvas unpainted. **Start-up idle gate** (`bootIdle = ListChunks.gate({maxWaitMs: BOOT_IDLE_MAX_MS})`, `BOOT_IDLE_MAX_MS` = 2.5 s): preparation that nobody waits for (the idle chunks of a list tail, the search warm-up and the hero backdrop all ask for their idle slots through it) is not asked for until the boot block has finished its first load (`bootIdle.open()` after `refreshIfDue('start')` or when it throws), or 2.5 s after the script started, whichever comes first; with nothing saved the catalog arrives in three answers and an idle task between two of them delays the next answer by its own length (the 3x2 canvas alone blocked the main thread for 70 to 90 ms the first time). Scrolling, the D-pad, `revealCard` and a query do not wait for the gate. Watch state: `watchHistory` (max 250 entries, no credentialed URL when Xtream ids exist), `watchProg` (position, duration, percent, completed), `seriesLast`; progress is held in memory on every tick and written lazily (`WATCH_SAVE_MS = 1500`), and flushed on `pagehide`, `beforeunload`, `visibilitychange` (hidden) and `closePlayer`.

### Memory pressure (`Core.Memory`)

Android's `onTrimMemory` becomes `memory:low {level, background, trim}`. `Core.Memory.registerDataLayer` registers only what can be rebuilt, cheapest first, cumulative by level:

| Level | Dropped |
|---|---|
| `moderate` | the typo word lists, the remembered search results, half of the cached series episode lists |
| `low` | + the search index, the in-memory copies of IndexedDB entries |
| `critical` | + the remaining episode lists, the list lookups (`Library.dropViews`) |

Never dropped: the catalog behind the visible list, favourites, history, watch progress, the playing item, the series on screen (the episode LRU `seriesEpisodeCache` pins them). One log line per drop that freed something. After a `low` or `critical` event `memoryGovernor.underPressure()` is true for two minutes and `setCatalog` does not warm the search index. The cap of the episode LRU is 40 series.

## 7. Playback pipeline

### Engine selection and the play plan

`modesForUrl(url, isVod)` returns the engines to try, in order:

| URL | Engines | Why |
|---|---|---|
| path ends in `.m3u8` (a query may follow) | `hls`, `native`, `ts` | HLS playlist |
| movie file: `.mp4 .mkv .webm .mov .m4v .avi` | `native`, `ts` | a movie file is never a playlist: hls.js would only download the movie for nothing |
| anything else, on demand | `native`, `ts`, `hls` | |
| anything else, live | `ts`, `hls`, `native` | |

Engines: `hls` = hls.js (`lowLatencyMode` for live, `startPosition` = resume point), `ts` = mpegts.js (`isLive` for live), `native` = `video.src`. `buildPlayPlan(item)` lists those steps for `item.url`, then for `item.altUrl` when it differs (`mp4` and `mkv` swapped for movies; the second live format for channels). When a proxy is active (`proxy`, set by `server.js`'s `/ping`, or a custom `proxyUrl`) every URL is wrapped by `buildProxyUrl` (`/proxy?url=...&ua=...`). The custom address (the "TV Companion Proxy" field) is validated by `normalizeProxyAddress(raw)`, which returns `{base}` or `{error}`: it adds a missing `http://` (a remote has to type `192.168.1.100:8787`), strips a pasted `/proxy` tail, a query, a fragment and trailing slashes, and refuses spaces, credentials, other schemes and values over 2048 characters. `customProxyBase()` parses the saved value again on every use, so a damaged one is never used, and `loadPlaylist` checks only a visible field and saves the normalised address. A request that fails with a bare `Failed to fetch` while a custom address is set becomes an `E_PROXY` error ("Could not reach the proxy at ... started with --allow-cross-site", `proxyFailure`), because the browser hides the proxy's 403 from the page.

**Libraries load on demand.** `ENGINE_LIBRARY = {hls:'hls', ts:'mpegts'}`; `tryPlay` is `async` and awaits `LibraryLoader.load(name)`, which resolves the library or `null` (never rejects; one in-flight promise per library; a failure is not remembered, so the next play retries). An engine whose library cannot load is skipped exactly like an unsupported one. The native engine needs no library, so a movie starts without ever loading ~630 KB of JavaScript.

### `play(item, {fromStart})` and generations

1. Hydrates a history entry into a full item (`hydrateHistoryItem`) and returns when there is no URL.
2. **`const gen = ++playGen`.** Every `play()` and `closePlayer()` starts a new generation. Engine events, supervisor timers and library loads of an older generation compare against `playGen` and drop out, so zapping A, B, C always ends with exactly C playing. The previous engine and `<video>` are torn down immediately, not when the new engine is ready.
3. Saves the previous title's progress, clears its subtitles, sets `cur`, pushes a back-history entry for the first player.
4. Works out `resumeTarget` from `watchProg` (a saved position of 5 s or more that is not completed; `fromStart` clears it), records history, sets `#title` and `#sub`.
5. `setStageStatus('loading', ...)`, `render()`, **`Events.emit('player:open', item)`**.
6. Builds the plan, arms the start timer, calls `tryPlay(item, plan, 0, gen)`.

`tryPlay(item, plan, i, gen)` tears down the previous engine, records `activeStep=i`, sets `failStep` to "advance to step i+1", and starts the engine. A step that fails calls `failStep(reason)`; a late event from a step that was already replaced is ignored (`gen !== playGen || activeStep !== i`). With no steps left, `failPlayback`.

### The supervisor: a stream plays or ends in an error card, never an endless spinner

| Constant (`SUPERVISOR`) | Value | Effect |
|---|---|---|
| `startMs` | 45000 | no data event (`loadeddata`, `canplay`, `playing`, `timeupdate`) within 45 s: `failPlayback('Timed out waiting for the stream to start')` |
| `stallMs` | 30000 | `waiting` with `readyState<3` for 30 s while playing: `failPlayback('Playback stalled ...')` |
| `mediaRecoveries` | 2 | hls.js `recoverMediaError()` attempts (fatal `MEDIA_ERROR` or a `<video>` error in `hls` mode) before the engine is abandoned |

One `error` listener on the `<video>` serves every engine: hls.js recovers first; while still starting it hands over to the next engine (`failStep`), after playback began it shows the error card (`failPlayback`). Do not add per-engine `onerror` handlers; tune the constants. `playFailure(item)` chooses the text: an unsupported container (`.mkv`/`.avi` where `canPlayType` answers empty) is final (`retryable:false`, "This device can't play MKV files ..."); offline says so; HTTP 401/403 names a blocked or expired account or the connection limit; 404 a removed stream; 429 rate limiting; 5xx a server problem; a timeout or stall says the stream stopped responding; otherwise a generic line. The result is `setStageStatus('error', text, {retryable})`, which updates `#msg` and emits `player:status`. `failPlayback` also tears down the engine and empties the `<video>` so a dead stream keeps no connection or decoder. When `net:online` arrives while an error with `lastFailureRetryable` is showing, the title is retried automatically.

### Reconnect: a failed stream is asked for again before the card appears

| Constant (`RECONNECT`) | Value | Effect |
|---|---|---|
| `attempts` | 5 | how many times `failPlayback` asks for the same title again before it shows the error card |
| `delayMs` | 3000 | the wait before each attempt (the stream is released during it, so the account never holds two connections) |
| `healthyMs` | 10000 | a stream that then plays for this long (`playing` without `waiting`, `emptied` or `error` in between) has earned a fresh set of attempts for the next trouble |

`failPlayback` is the one funnel (every step failed, a start timeout, a stall, a `<video>` error while playing). Before it shows the card it reads where the stream stopped (`stoppedAt`: the playback position of a movie or episode, the saved place if that was never reached, 0 for a channel), saves the progress, releases the element and calls `scheduleReconnect`, which sets the stage status to `loading` with "Connection lost. Reconnecting (attempt n of 5)..." (the event carries `reconnecting`, `attempt`, `attempts`; the phone shows it under the spinner) and arms `reconnectTimer`. When it fires, `play(item, {reconnect:true, resumeAt})` starts again at that position: the same open title, so `player:open` is not emitted again (a docked player stays docked), the subtitles stay, and the status line is the same. Nothing is asked for when: `playFailure` says `retryable:false` (the device cannot open the container); the failure carries `auto:false` (HTTP 404, a stream that is gone, and 429, a server that asks for patience: the viewer may retry, the app does not); the device is offline (the card says so and `net:online` resumes, no attempt is used); or the attempts are spent, when the card says "Tried 5 times to reconnect." in front of the usual text and logs one `ERROR` (each earlier attempt logs one `WARN`). Any `play()` that is not a reconnect (another title, zapping, "Try again", the online resume) and `closePlayer()` cancel the pending attempt and start the count over, and a late signal of the dead stream while an attempt is pending is ignored. `RECONNECT.attempts = 0` switches it off: the test harness does that in every page it loads (`quietReconnect`), because tests of failures want the card at once; `tests/e2e/player-reconnect.test.js` turns it on again.

The `<video>` event handlers run through `isolated(...steps)`: each step is guarded, so a throwing subtitle or control update cannot stop the progress update after it (`SafetyNet.report` logs it).

### Status, resume, progress, end

`clearLoadingMsg()` (first data) cancels the start timer and emits `player:status {state:'ready'}`. `applyResumeIfNeeded()` seeks to `resumeTarget` once the duration is known (hls: also on `MANIFEST_PARSED`). `updatePlaybackProgress()` stores position, duration and percent (a title counts as completed when the position is within 20 s of the end or past 96 percent, for durations over 30 s) and `seriesLast` for episodes. `onPlaybackEnded()` marks completion and auto-advances to the next episode. **Next episode:** `Core.Catalog.nextEpisode(series, ep)` / `seriesOfEpisode(list, ep)` (pure, unit-tested) find the episode after the open one (the list is in season/episode order, so a season boundary is crossed); `nextEpisodeOf(item)` in `js/app.js` is what both the auto-advance and the buttons use. `syncNextEpisodeButtons()` (called by `render()`) shows `#nextEpBtn` (now-playing actions; the phone overlay mirrors it as `data-act="next"`, class `can-next`) and `#fsNextBtn` (fullscreen bar) only while the open title is an episode with a following one; `playNextEpisode()` is their click, the `N` key and the Next-track media key (`MediaTrackNext`, 176). An episode resumed from the history plays before its series' episodes are known, so `play()` calls `ensureSeriesEpisodes()`, which loads them quietly (the IndexedDB copy, else `get_series_info` through `fetchSeriesEpisodes`, one load per series) and then shows the button. `step(d)` (CH up/down, PageUp/PageDown) plays the previous or next item of the current list. `closePlayer()` bumps the generation, saves progress, leaves fullscreen, stops the supervisor and engines, clears `src`, renders and emits `player:close`.

### Safety net (`js/safety-net.js`)

Loaded first so it sees every later script. Window `error` and `unhandledrejection` events are logged (the app forwards them into its log with `SafetyNet.subscribe`) and shown as a small toast, rate limited (one per 5 s, three per minute); benign noise (`ResizeObserver loop`, aborted plays) is ignored. **Boot guard:** if the app script throws before `SafetyNet.markReady()`, or does not finish within 25 s, a card "Streamline hit a problem while starting" offers **Reload**, **Clear cached catalog** (only the catalog snapshots and the cache database) and **Reset settings** (only the preferences listed in `SETTING_KEYS`, which the registry marks `setting: true`); logins, favourites, history and progress always stay. **Connectivity:** an offline banner and the `net:offline` / `net:online` events. All messages pass through `StreamlineCore.Redact` (two regex rules remain as a fallback if it failed to load). `SafetyNet.guard(name, fn, fallback)` wraps a feature entry point; `SafetyNet.toast(text, {kind, ms})` is the way to show a short message.

### Mobile overlay (`js/mobile-player.js`)

A thin view over the existing player: it reads state from the `<video>`, the app's hidden buttons (mirrored with a `MutationObserver`) and the `player:*` events, and sends commands by pressing those buttons or emitting intents. The button row under the video stays in the DOM (hidden by CSS) because the overlay presses it.

| Module | Job |
|---|---|
| `AppButtons` | maps names to `#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#nextEpBtn`, `#fs`, `#closePlayerBtn`; `press`, `shown`, `on`, `observe` |
| `Overlay` | builds `.mp` inside `#stage` (before `#subOv`) and mirrors state as classes: `paused live loading err fav cc can-restart can-episodes can-pip show scrub` |
| `Controls` | show / auto-hide after 3.5 s (`AUTO_HIDE_MS`); pinned while paused, loading, failed or scrubbing |
| `COMMANDS` | what each button does (press an app button or emit `player:set-fullscreen` / `player:enter-pip`) |
| `Gestures` | one tap toggles the controls; a quick second tap (`DOUBLE_TAP_MS` 280) on the left or right third skips -/+10 s (`SKIP_SECONDS`) and keeps counting |
| `Scrubber` | drag the progress bar; commits `player:seek-to` on release (VOD only, live has no seek bar) |
| `Orientation` | turned sideways (landscape-shaped window **and** rotated screen) enters fullscreen with `lock:false`; leaves when turned back, only if it entered |
| `FailureCard` | adds "Try again" (only when `retryable!==false`) and "Close" to `#msg` on error |
| `MiniPlayer` | the in-app mini player (below) and the `miniplayer` Back handler |
| `Session` | connects `player:*`, `dialog:close`, `player:pip` and `<video>` events to the above |

### Mini player (mobile)

Dragging the picture down (or the top-left chevron) shrinks it into a 60 px bar (`--mini-h`) right above the bottom navigation while the catalog stays usable. The `<video>` element is never moved or re-created: `body.mini` re-lays `<main>` as the bar, a hairline progress runs along its top edge (the track is `main::before`, the played part `.mini-bar::after` with its width from `--p`, which is set on the bar so the per-tick update restyles only the bar), and the move is a FLIP animation (Web Animations API, `MINI_MOVE_MS` 240). A drag docks when it travels more than `min(30% of the picture height, 90 px)`, or when it travels more than 24 px at a speed above 0.45 px/ms (`MINIMIZE_FLING`, a quick flick); otherwise it springs back. Tap the bar or swipe up to expand; the cross stops the player. The same tracker takes the picture into fullscreen (swipe up on the inline picture) and out of it (swipe down in fullscreen, except from the top `SYSTEM_EDGE` 24 px, which belong to the status bar), with the same distance and flick rules; both go through `player:set-fullscreen`. The click that ends a drag is swallowed for 350 ms. Picking another title or a playback error expands it; turning the phone does **not** (the bar stays a bar, `Orientation.apply` returns early while docked), but expanding while the phone is already sideways goes straight to fullscreen. Every mini rule is scoped `:not(.pip)`, so the system PiP window shows only the picture. Velocity comes from `performance.now()` samples, which is why scripted drags need real delays between moves.

### Background playback and picture-in-picture (Android; `PlaybackSession` in `js/mobile.js`)

Once a title actually plays (`playing`), `PlaybackSession.push()` sends `NativeBridge.playback.update({title, subtitle, playing, live, position, duration, ratio, rect})` on `playing`, `pause`, `seeked`, `durationchange`, `loadedmetadata` and stage resize; `ended`, a failed stream (`player:status` error) and `player:close` end the session with `playback.stop()`. Native buttons come back as one `action` event and are turned into presses of the app's own buttons (`ACTIONS`: `play`, `pause`, `seekBack`, `seekForward`, `seekTo`, `stop`). The WebView pauses a playing `<video>` when the page is hidden (app left, PiP window closed, screen off), sometimes again right after the first resume: `carryOnInBackground` resumes a title that was playing, at most 5 times within 10 s (`BACKGROUND_RESUME_TRIES`, `BACKGROUND_RESUME_MS`), and respects a pause the user asked for natively. The notification, lock screen and headset live in the foreground service; the audio focus is left to the WebView (requesting it natively makes the WebView pause itself). Native side: section 10 and [ANDROID.md](ANDROID.md).

### Subtitles (short)

`subState` holds the active cues and the look (size, colours, background alpha, delay; persisted). The look is forced into type and range by `normalizeSubLook()` before it reaches a style sheet (size 8 to 200 px, `#rgb` / `#rrggbb` colours, background opacity 0 to 1; anything else falls back to 24 px, white, black, 0.75) and written back. Parsing, language codes, ranking and translation batching are pure and live in `Core.Subtitles`. Sources: subtitles the IPTV server lists for an Xtream movie (`get_vod_info&vod_id=`, ranked first), in-manifest HLS tracks, Stremio's OpenSubtitles add-on and Cinemeta lookup, `rest.opensubtitles.org` (section 14), and local `.srt/.vtt/.ass/.ssa/.sub/.txt` files. Text is decoded with a charset hint (`decodeClientBuffer`; Electron `decodeTextBuffer`), parsed to cues and drawn into `#subOv` by a 100 ms ticker (`ensureSubTicker`, `renderSubOverlayNow`), with a native `TextTrack` fallback in fullscreen. Auto-translation uses Google's public translate endpoint. Results are cached in IndexedDB.

## 8. TV navigation and the on-screen keyboard

TV focus is a class, not browser focus: `setTvFocus(el)` removes `.tv-focus` from the previous element, adds it to `el`, scrolls it into view and calls `el.focus({preventScroll:true})` (inputs, selects and textareas are blurred instead, so the system keyboard does not pop up). `collectFocusables()` gathers the focusable elements in one pass (`getFocusableCandidates()` returns its `els`): inside the top dialog (`DialogManager.active()`) its buttons, inputs, selects, `.subitem`, `.tv-opt`, `#logBox`; otherwise the header, rail, `#stage`, `#continueStageBtn`, `.acts button`, `#seriesNav button`, `#groups .g`, and in `#list` the hero buttons, `.ch`, `.star`, `.del-h` and empty-state buttons. Visibility is `visibleRect(el)` (cached rect, `checkVisibility()` on Chromium 105+). D-pad handling is active when `(tvMode || a dialog is open) && !isMobile`. Focus survives re-rendering: `render()` captures a descriptor of the focused element (`captureTvFocusDescriptor`) and restores it (`restoreTvFocusDescriptor`). **The ring is never lost:** `settleTvFocus()` runs after every non-arrow key (a capture-phase `keydown` listener, one `requestAnimationFrame` later, once the key's own work has settled), after a dialog closes and after the paced search has drawn the list (`runSearch` scrolls it to the top). If the focused element is no longer rendered (a title or a dialog closed, a list was drawn again), the ring goes to the layer that is up now (`getDefaultFocusInDialog(dialog)` for an open dialog, else `defaultTvFocus()`: the open title's card, the hero Play button, the first card, a category chip, the rail, Settings); if it is rendered but a redraw scrolled it out of the window, it is scrolled back. Dialogs hand the focus back through `{el, desc}` entries (`DialogManager` hooks `beforeOpen` / `afterClose`): the same element when it is still visible, else the element at the same place (the descriptor), else `settleTvFocus()`. The mover was optimised in the sprint and is held to the pre-optimisation behaviour by an oracle test (`tests/e2e/player-tvnav.test.js`), so **any change to focus movement needs that test green**; `tests/e2e/player-tvdialogs.test.js` covers focus hand-back and key gating for every dialog.

### Key handling order (global `keydown`, capture phase on `window`)

1. **Back** keys (`GoBack`/461, `XF86Back`, `BrowserBack`, `Escape`, `Backspace` when not typing) -> `handleTvBack()` (section 5).
2. **Keyboard open:** colour keys (Red delete, Green done, Yellow space, Blue language), Rewind clear, CH up shift, CH down symbols, arrows move through the keys (rows wrap), Enter presses the focused key, physical keys type.
3. **Native text input focused** (TV IME): Enter blurs.
4. `webosKeyboardVisible` (system keyboard shown): ignore the rest.
5. **An open dialog owns the remote:** while any dialog is open, the colour keys (403 to 406), the transport keys (Play 415, Pause 19, Stop 413, Rewind 412, Fast-forward 417, `MediaPlay`, `MediaPause`, `MediaPlayPause`, `MediaStop`, `MediaRewind`, `MediaFastForward`) and the channel keys (427/428, `ChannelUp`, `ChannelDown`, PageUp, PageDown) do nothing to the page behind it (`REMOTE_SHORTCUT_CODES` / `REMOTE_SHORTCUT_KEYS`; they are `preventDefault`ed, except that PageUp/PageDown may still scroll a long dialog). A side effect that is still to be decided is that the remote's Play/Pause no longer reaches a title playing under a dialog ([STATUS.md](STATUS.md)).
6. **Colour and media keys:** Red favourite (`toggleFavFromRemote`), Green search + keyboard, Yellow subtitles, Blue next section (`cycleSectionTab`: History, Movies, Series, Channels), Play 415, Pause 19, Stop 413 (closes the player), Rewind 412 / Fast-forward 417 (seek 10 s with burst acceleration), CH up/down 427/428 and PageUp/PageDown (`step`).
7. **Fullscreen** (no dialog): Enter/Space pause + control bar; Left/Right scrub the timeline (10 s steps that grow to 20, 30 and 60 s on rapid repeats); Up/Down move between timeline and buttons.
8. **5-way navigation:** arrows -> `moveTvFocus(dir)`, Enter -> `activateTvFocused()`.
9. **Desktop shortcuts** (arrows seek/volume, `C`, `[`, `]`, `/`, `F`, `M`, Space) when no dialog is open.

### `moveTvFocus(dir)` zones, in the order it checks them

The subtitles dialog (row-based, so colour swatches are reachable); then, when the focused element is inside it: 1 keyboard rows, 2 option picker, 3 log box scroll, 4 subtitle results, 5 the main list (`moveInCards` for the hero and poster rows/grid; vertical rows with `.star`/`.del-h` while a player is open), 5b the player frame `#stage` (Right to the active row, Down to the action buttons, Left to the rail), 5c `#seriesNav`, 6 `#groups` chips, 7 the left rail (`#rail .rail-btn, #rail .sec`; Right enters the content). Anything else falls back to geometric scoring over the focusable candidates (`primary distance + perpendicular offset`, overlap preferred). Hero buttons Right: Play, Favorite, swapper; the swapper's Left/Right change the pick and hand focus to the rail or the first card at the edges. A Left from the first poster focuses the rail (`focusRail`).

### On-screen keyboard and option picker

`openVirtualKeyboard(el)` opens `#vkbdDlg` for any text, search, URL, password, number or textarea field (in TV mode a capture-phase click listener intercepts clicks on inputs and selects; `select` opens `#tvSelectDlg`). `vkState` keeps `target`, `mode` (`lower`, `upper`, `sym`), `lang` (`en`, `ar`) and password visibility. Layouts `VK_ROWS`: `en_lower`, `en_upper`, `sym`, `ar` (6 columns), a number pad for `type=number`; a quick-chip row per field (`getQuickChipsForInput`: server, ports and TLDs for the server field; user-name symbols; URL fragments; M3U fragments; search tags such as 4K, FHD, AR for the search box). `applyVkInputChange` writes the value and dispatches `input` and `change` on the real field, so the field's own listeners (the paced search debounce, the Xtream login draft saver) work unchanged. The search box uses `search-dock` (keyboard left, results right, `body.search-kbd-open`). **Done** closes and submits (search renders at once, subtitle query searches); **Back** closes it and runs a search that is still waiting for its pause first; the "TV IME" button hands the field to the native input (`allowNativeInputFocus`). Icons are inline SVG (`SVG_IC`), because webOS fonts lack many glyphs.

## 9. Electron main and preload

`main.js` (Node, full privileges) and `preload.js` (the only bridge) are small and separate from the page: `webPreferences` has the default `contextIsolation`, no `nodeIntegration`, `webSecurity:false` (no CORS limits for playlists and streams), `autoplayPolicy:'no-user-gesture-required'` and `backgroundThrottling:false` (a covered window keeps playing, so timers and the stall supervisor must not be throttled). The page sees only `window.streamline`.

| `window.streamline` | IPC channel | Main-process work |
|---|---|---|
| `httpRequest(opts)` | `http:request` (invoke) | `nodeHttpRequest`: GET with the chosen User-Agent, up to 5 redirects, gzip/brotli/deflate decoding bounded against decompression bombs, charset decoding, wire and decoded size caps, per-request timeout and overall deadline; relaxes TLS for a host after a certificate error (logged as WARN). `opts`: `url`, `ua`, `charsetHint`, `timeoutMs`, `requestId` |
| `abortRequest(requestId)` | `http:abort` (send) | cancels the request registered under that id (`activeRequests`); the page calls it when a load is cancelled |
| `setUserAgent(ua)` | `net:set-ua` | `currentUA`, applied to every request in `webRequest.onBeforeSendHeaders` (also media and hls.js requests); `Origin` and `Referer` are always stripped, `Sec-Fetch-*` and `sec-ch-ua*` unless the UA is a browser UA |
| `registerSecret(s)` | `log:register-secret` | `Redact.register(s)` in the main process |
| `saveCatalog(data)` / `loadCatalog()` | `catalog:save` / `catalog:load` | `catalog-cache.json` in `userData` (written array by array to a `.tmp` file, then renamed; saves run one at a time in arrival order, because a first load saves twice a few milliseconds apart) with `version`, `savedAt` (the page's own timestamp, ISO text), `source` (`'xtream'`, `'m3u'` or `null`) and `partial` (sections still missing); the session password is encrypted with `safeStorage` (DPAPI) or base64 (`encMode`) and decrypted on load |
| `log(level, msg, details)` | `log:write` (send) | `addLog`: redacts with `js/core/redact.js`, keeps 600 entries, appends to `<userData>/logs/streamline.log` (emptied at start-up when above 2 MB) and pushes `log:entry` to all windows |
| `getLogs()`, `clearLogs()`, `openLogFile()` | `log:get-all`, `log:clear`, `log:open-file` | log viewer support |
| `onLog(cb)` | `log:entry` (main to renderer) | live log lines |
| `toggleDevTools()` | `win:devtools` | also bound to F12 and Ctrl+Shift+I; F11 toggles fullscreen |

Environment knobs (they exist so tests can exercise the limits with small payloads): `STREAMLINE_MAX_WIRE_MB` (80), `STREAMLINE_MAX_DECODED_MB` (256), `STREAMLINE_REQUEST_DEADLINE_MS` (300000), `STREAMLINE_HANG_RELOAD_MS` (20000).

**Resilience.** A renderer that crashed or hung is reloaded (`recoverWindow`: at most 3 times in 60 s, then an error dialog with Reload / Quit); `render-process-gone`, `unresponsive` / `responsive`, `child-process-gone` and `did-fail-load` are logged; a main-frame navigation cancels every request in flight (same-document `pushState` does not). Window: 1360x840 (minimum 900x600), single-instance lock, no menu, `loadFile('index.html')`.

## 10. Capacitor and the Android native layer

Summary here; the full map, build, device tooling and crash handling are in [ANDROID.md](ANDROID.md).

`capacitor.config.json`: `appId com.streamline.iptv`, `webDir www`, `backgroundColor #0B0C14`, `server.androidScheme http`, `server.cleartext true`, `android.allowMixedContent true`, `CapacitorHttp.enabled true`, `StatusBar {overlaysWebView:false, backgroundColor:#0B0C14, style:DARK}`, `SystemBars {style:DARK, initialViewportFitValueHint:cover}`. The manifest sets `usesCleartextTraffic`, `windowSoftInputMode=adjustResize`, `supportsPictureInPicture`, `launchMode=singleTask`, and `configChanges` for orientation, screen size, density, font scale and more (the activity is not recreated on rotation or a font-size change). SDK: `minSdk 24`, `compileSdk`/`targetSdk 36`, Java 21.

### Capacitor plugins the page uses (all through `NativeBridge`)

| Plugin | From | Used for |
|---|---|---|
| `App` | `@capacitor/app` | `backButton` listener, `minimizeApp()` (Back at the root parks the task; `exitApp()` would finish the activity and is not used), `getInfo()` (version for Settings) |
| `ScreenOrientation` | `@capacitor/screen-orientation` | `lock({orientation:'landscape'})` / `unlock()` for fullscreen |
| `StatusBar` | `@capacitor/status-bar` | `hide()`/`show()` (immersive fullscreen), `setStyle`, `setBackgroundColor` |
| `SystemBars` | Capacitor core | `setStyle({style, bar:'StatusBar'})` |
| `CapacitorHttp` | Capacitor core | patches `fetch`/XHR to native HTTP: no CORS, cleartext works |
| `Playback` | this repo (`PlaybackPlugin`) | native media session and picture-in-picture |
| `Shell` | this repo (`ShellPlugin`) | `ready()` (first paint: the launch splash can go), `setBackdrop({color, remember})`, `deviceState()`, events `memory` and `device` (battery saver switched) |

### Status bar rule

`NativeBridge.setStatusBarBackdrop(color)` is given the colour painted behind the bar (`StatusBarTone`: black on the watch page, the theme `--bg` elsewhere, including while the mini player is shown). It derives light or dark icons and sets **both** `SystemBars` and `StatusBar` to the same style (and `StatusBar` background colour below Android 15): each re-applies the last style it received on configuration changes such as rotation, so setting only one lets a stale value win (icons stayed white on a white page). `NativeBridge.setWindowBackdrop(color, {remember})` additionally tells the native window and WebView the page colour (`Shell.setBackdrop`) so no other colour shows before the first frame or while resizing.

### Java classes (`android/app/src/main/java/com/streamline/iptv/`)

| Class | Job |
|---|---|
| `StreamlineApplication`, `Startup` | the process-wide `Application` only stamps the start-up timeline; `Startup.mark(step)` logs `+N ms <step>` under the logcat tag `Startup` (`adb logcat -s Startup`): application, activity, bridge up, page started / commit visible / loaded, window focused, page painted (or "page failed to load" when the main frame fails: both release the launch splash). Read by `tests/android/run.js trace` and `splash` |
| `MainActivity` | `BridgeActivity`; registers `PlaybackPlugin` and `ShellPlugin` before `super.onCreate` and installs `MainFrameWebViewClient` right after it; shows `LaunchSplash`; the `renderGuard` WebView listener recreates the activity when the WebView renderer dies (`MAX_RENDERER_LOSSES = 3` within `RENDERER_LOSS_WINDOW_MS` = 60 s: the 4th loss ends the app quietly with a toast; recreated only when visible, a PiP window just closes) and releases the splash when the page itself fails to load (`onReceivedError`); text zoom follows the system font scale |
| `MainFrameWebViewClient` | `BridgeWebViewClient` that passes only main-frame errors on to the `WebViewListener`s: Capacitor reports every failed request, a poster on a dead host included, and the splash must not go before the page has painted |
| `LaunchSplash`, `Backdrop` | brand splash over the WebView until `Shell.ready()` (8 s safety limit); remembered page colour for the window and WebView |
| `ShellPlugin` | Capacitor plugin `Shell`; maps `onTrimMemory` levels to the JS event `memory` |
| `PlaybackPlugin` | Capacitor plugin `Playback`. JS to native: `isPipSupported()`, `update({title, subtitle, playing, live, position, duration, ratio, rect})`, `stop()`, `enterPip()`. Native to JS events: `action` and `pip`. Asks `POST_NOTIFICATIONS` once (Android 13+) with the first `update` |
| `PlaybackService` | foreground service (`mediaPlayback`): `MediaSession`, notification with transport buttons (live has no seek), headset and Bluetooth buttons, "becoming noisy" pause; keeps the process alive; stops with the task. Does **not** request audio focus. If Android refuses it (background start limits), `refused` stops retries and the player keeps working |
| `PictureInPicture` | PiP params (aspect ratio clamped to 2.38, actions rewind / play-pause / forward, source rect, `setAutoEnterEnabled` on Android 12+, `onUserLeaveHint` before) |
| `MediaActions` | one broadcast (`com.streamline.iptv.MEDIA_ACTION`) with `name` and optional `positionMs`; `PendingIntent` factory for system-drawn buttons |
| `NowPlaying` | value object for the service intent |

```text
<video> events, player:*  -> PlaybackSession.push() -> NativeBridge.playback.update -> Playback.update -> PlaybackPlugin.publish
                                                                                       |-> PictureInPicture.update (params, auto-enter)
                                                                                       '-> PlaybackService (MediaSession + notification; startForegroundService)
notification / lock screen / headset / PiP buttons -> MediaActions broadcast -> PlaybackPlugin receiver -> notifyListeners('action') -> PlaybackSession.ACTIONS -> app buttons
Activity PiP mode change -> notifyListeners('pip') -> body.pip + Events 'player:pip'
Android onTrimMemory -> ShellPlugin.notifyListeners('memory') -> NativeBridge.onMemoryPressure -> Events 'memory:low' -> Core.Memory governor
page first paint (FCP) -> Capacitor adapter in native-bridge.js -> Shell.ready() -> MainActivity.onFirstPaint -> LaunchSplash.dismiss
```

Constraints that shaped it: a freshly started app rejected a scripted `video.play()` until the first real touch (observed on the emulator; Capacitor's `Bridge` already sets `setMediaPlaybackRequiresUserGesture(false)`); Capacitor's `BridgeWebChromeClient.onShowCustomView` immediately hides the custom view, so the HTML5 Fullscreen API cannot work and fullscreen is CSS (`body.stage-fs` + `ScreenOrientation` + `StatusBar.hide`); Android does not allow `startForegroundService` while the app is in the background (swallowed, playback continues).

## 11. Build pipeline

```text
index.html + js/ + styles/ + node_modules/{hls.js,mpegts.js}/dist + icon.ico
        |  scripts/stage-web.js  stageWeb(outDir): copies, rewrites the playback-libs paths to vendor/ (fails loudly if one is missing or any node_modules/ path is left)
        |-- build-lg-tv.js  -> dist/lg-webos/ (+ appinfo.json, the committed icon.png 80x80 / largeIcon.png 130x130)
        |                      -> ares-package (else the built-in Node packager) -> dist/com.streamline.iptv_<version>_all.ipk
        |-- build-android.js -> www/ -> npx cap sync android -> android/app/src/main/assets/public
        |                      -> android\gradlew.bat assembleDebug -> android/app/build/outputs/apk/debug/app-debug.apk
        '-- electron-builder (package.json "build": main.js, preload.js, index.html, styles/**, js/**, icon.ico, package.json + only hls.min.js and mpegts.js from node_modules)
                               -> dist/Streamline Setup <version>.exe, dist/Streamline <version>.exe (portable)
scripts/build-brand.js: assets/brand/*.svg -> icon.png, largeIcon.png, icon.ico, Android mipmaps and splash mark (needs playwright-core and Chrome; run it only when the brand changes)
```

`stageWeb` recreates `<out>/vendor`, copies `hls.min.js` and `mpegts.js` there, copies `icon.ico`, `styles/` and `js/` recursively and writes `index.html` with the library paths in the `playback-libs` block rewritten (`rewriteLibraryPaths`). New files under `js/` or `styles/` ship automatically (the copy is recursive) but still need their tag in `index.html`. `build-lg-tv.js` keeps the committed brand `icon.png` / `largeIcon.png` and rebuilds them from `icon.ico` only when one is missing; `STREAMLINE_DIST_DIR` moves its output away from `./dist`, `STREAMLINE_PACKAGER=auto|ares|builtin` picks the packager. `build-android.js --no-sync` only stages `www/`; with sync it runs `cap sync` and then makes the Gradle paths relative again (`keepGradlePathsPortable`). The Electron app loads `index.html` straight from the repo layout, so its libraries come from `node_modules` (the packaged app from `app.asar/node_modules`, where `build.files` keeps only those two files and the licences; [BUILD-RELEASE.md](BUILD-RELEASE.md) section 5, checked by `tests/robust/electron-packaged.test.js`). `server.js` maps `/vendor/hls.min.js` and `/vendor/mpegts.js` to `node_modules` as well. CI (`.github/workflows/ci.yml`): `npm test`, the Android staging and the LG package on Node 22, plus the e2e suite on system Chrome (the workflow has not run on GitHub yet: [STATUS.md](STATUS.md)). The Android release variant (`minifyEnabled` + `shrinkResources` with R8, keep rules for the two plugins in `android/app/proguard-rules.pro`) is built for local checks by `node tests/android/release.js` and signed with the debug key; there is no release signing key. Full commands and troubleshooting: [BUILD-RELEASE.md](BUILD-RELEASE.md).

### `server.js` (LAN browser build and test server)

A zero-dependency Node server. Static files come from an **allow-list**: `index.html`, the three icons, `js/` and `styles/` assets, and the two libraries (`vendor/...` aliases); path segments are checked (no dot files, no Windows device names, case-insensitive matching). Responses are gzipped (32 MB cache), carry ETags, `no-cache` for app files (a cheap 304 revalidation, so edits show up on the TV at once), `max-age=3600` for icons and `max-age=86400` for the libraries. `/ping` answers `ok`. `/proxy?url=...&ua=...` forwards GET/HEAD/OPTIONS with Range passthrough, rewrites HLS manifests (only real playlists), aborts the upstream request when the viewer leaves, relaxes TLS per host after certificate errors, and is guarded:

| Rule | Behaviour |
|---|---|
| targets | link-local, unspecified, multicast, reserved, cloud-metadata addresses and the server itself are always refused; loopback is refused unless `--allow-loopback` (`PROXY_ALLOW_LOOPBACK=1`); the DNS answer is checked again at connect time (`guardedLookup`, anti DNS rebinding) and every redirect is re-checked |
| callers | cross-site browser requests (`Sec-Fetch-Site: cross-site` or a foreign `Origin`) get 403 and no CORS headers, unless `--allow-cross-site` (`PROXY_ALLOW_CROSS_SITE=1`, which is what `npm run tv-server:companion` sets): the "TV Companion Proxy" setting of the webOS and Android apps calls the server from `file://` or `http://localhost` |
| Host header | must be an IP, `localhost`, a single-label name, a name ending in `.localhost`, `.local`, `.lan`, `.home`, `.home.arpa`, `.internal` or `.localdomain`, the machine's own hostname, or listed in `--allowed-hosts=a,b` (`PROXY_ALLOWED_HOSTS`) (DNS-rebinding guard) |
| responses | `nosniff` and `Content-Security-Policy: sandbox` on proxied bodies |
| other settings | `--port=N` / `PORT` (8787 default, `0` = pick a free port), `--host=ADDRESS` / `HOST` (`0.0.0.0`; `127.0.0.1` keeps it on this machine), `PROXY_TIMEOUT_MS` (25000), `PROXY_MAX_BYTES` (80 MB) (variables only) |

Every setting is a command-line flag and an environment variable. A flag wins over its variable, `--flag=false` turns a switch off, and `node server.js --help` lists them (an unknown option is refused with a "did you mean" hint and exit code 2). The flags read the same in cmd, PowerShell and a Unix shell, so nobody needs `$env:` syntax (PowerShell passes `--allowed-hosts a,b` as separate arguments; the names after a list flag belong to it). `npm run tv-server` is `node server.js`, the same-origin LAN server; `npm run tv-server:companion` is `node server.js --allow-cross-site`. The start-up banner prints one line per security setting and what set it (`securityLines`): loopback targets, cross-site callers, extra Host names. `readSettings(env, argv)` and `securityLines(settings)` are exported for tests, next to `createServer`, `resolveStaticPath`, `targetBlockReason`, `crossSiteReason` and `hostAllowed`. Tests: `tests/robust/player-server.test.js` (static allow-list, proxy rules, flags and the banner), `tests/e2e/player-proxy-security.test.js`, and the Companion flow `tests/e2e/player-companion.test.js` ([TESTING.md](TESTING.md)).

## 12. Persistence inventory

Everything persisted is registered in `Core.Storage.KEYS` (the unit test `core-keys.test.js` keeps this table and the code honest; each localStorage key also names the `guard` its reads must pass, and preferences are flagged `setting`). `localStorage` values are JSON text.

| Key | Where | Holds | Notes |
|---|---|---|---|
| `xtMeta` | localStorage | `{s, u, p}`: server, user, **password** of the Xtream login form | read at boot; saved on every keystroke in the form; a secret, never export it |
| `fastBootV1`, `cacheV2`, `cache` | localStorage | catalog snapshots (section 6) | cache keys: `fastBootV1` and `cacheV2` contain the Xtream session with the password; `cache` is legacy (read once) |
| `refreshFailedAt` | localStorage | `{live?, vod?, series?}`: when each section last failed to refresh, ms | a failed section is not asked for again for 10 minutes, across starts; cleared by a success or a Load |
| `catalogV3` | IndexedDB | full catalog `{live, vod, series, xtSession, savedAt, source, partial?}` | rebuildable; `source` is `'xtream'` or `'m3u'` |
| `seriesEps:*`, `subSearch:*`, `subCm:*`, `subCues:*` | IndexedDB | episodes of a series, online subtitle lookups, parsed cues | rebuildable; dropped first when space runs out |
| `watchHistory`, `watchProg`, `seriesLast`, `fav` | localStorage | history (max 250), progress, last episode per series, favourite ids | |
| `theme`, `fx`, `tvMode`, `hideFooter`, `vol` | localStorage | theme key, `'auto'` / `'full'` / `'lite'`, booleans, volume | `tvMode` is not written on mobile |
| `proxyUrl`, `uaChoice`, `workingUA` | localStorage | proxy URL, User-Agent choice, the UA that last worked | |
| `subSize`, `subColor`, `subBgColor`, `subBgAlpha`, `subLang`, `subLangPref` | localStorage | subtitle look and language | |
| `lastSec`, `last`, `src` | localStorage | retired: written by old builds, never read | removed at start-up (`RETIRED_KEYS`) |

IndexedDB `streamline_cache_db` (version 1), object store `kv`. Electron `userData`: `catalog-cache.json`, `logs/streamline.log`. Android `SharedPreferences`: `playback` (`askedForNotifications`) and `backdrop` (the remembered page colour).

## 13. Secrets and privacy

- The password lives in `xtMeta`, in the `xtSession` inside `fastBootV1`/`catalogV3`/`cacheV2`, in memory (`xtSession.pass`) and in stream URLs built at runtime. In Electron the on-disk catalog copy stores it encrypted (DPAPI when available). The other stores are plain JSON in the app's private storage. Never dump these stores into logs, reports, screenshots or fixtures.
- **Every log passes through `Core.Redact`**: `logApp` redacts in the page, `main.js` redacts with the same module, `SafetyNet` redacts its own entries. It masks query credentials (`?username=&password=`), `user:pass@host`, the `<user>/<pass>` pair in `/live|movie|series|...` paths, `Authorization`/`Cookie`/Bearer values, JWTs, secret-looking keys in JSON and plain text, and every `register`ed secret (raw and URL-encoded). The app registers the saved password at start-up and every password it uses (`setCatalog`, `loadViaXtream`). New code that logs a URL or an object with credentials uses `logApp(...)`, `Core.Redact.text(x)` or `Core.Redact.object(x)`, never a raw `console.log`.
- `recordHistory` stores no URL for Xtream items (ids only; URLs are rebuilt from the session), so history never contains credentials.
- The repo pre-fills a provider URL as a default (`DEFAULT_XT_SERVER` in `js/app.js`, and in the Add playlist markup in `index.html`); the user name ships empty. Do not add more such data, never copy those values into docs, tests or fixtures, and never add a password. Tests use the mock provider (`demo`/`demo`).
- `server.js` listens on `0.0.0.0` by default and is hardened (section 11), but it is still meant for a trusted network. Without `--allow-cross-site` (`PROXY_ALLOW_CROSS_SITE`) it sends no CORS headers.
- After a certificate error (self-signed provider certificates are common) `main.js` and `server.js` retry that host with relaxed TLS verification for the rest of the session (a WARN is logged in Electron). Streams from such hosts are not authenticated.
- Android: the WebView storage holds the login in clear text, so the app disables Auto Backup, `adb backup` and device-to-device transfer (`allowBackup=false`, `fullBackupContent=false`, `dataExtractionRules` excluding every domain).
- Accessibility snapshots, `page.content()` and screenshots echo input values (the password once the Add playlist page is open): close it first, and use the mock provider in tests.

## 14. External services

| Service | Used for | Where |
|---|---|---|
| the IPTV provider (Xtream `player_api.php`, `/get.php`, `/live`, `/movie`, `/series`) | catalog and streams | `loadViaXtream`, `openSeries`, `play` |
| `opensubtitles-v3.strem.io`, `rest.opensubtitles.org`, `subs5.strem.io` | subtitle search and download | `fetchSubsForImdb` |
| `v3-cinemeta.strem.io` | title to IMDb id | `searchOnlineSubtitles` |
| `translate.googleapis.com` | subtitle auto-translation | `translateActiveSubtitles` |
| provider logo hosts (`stream_icon`, `cover`) | posters | `renderThumb` (`loading="lazy"`; a failed image falls back to the generated placeholder) |

Tests must stub all of them (see [TESTING.md](TESTING.md); the harness's `isolate` option aborts every non-local request).
