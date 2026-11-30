# Streamline architecture

How the code is put together, verified against commit `3f05445` (version 1.2.0). Entry point for agents: [AGENTS.md](../AGENTS.md). How to build things: [VIBE-CODING.md](VIBE-CODING.md). How to build and ship: [BUILD-RELEASE.md](BUILD-RELEASE.md).

Line numbers are approximate and drift; search for the function names instead. Blocks marked **Planned / in-flight** name changes other branches are making; the coordinator refreshes them after merging.

**Contents:** [1 Runtime model](#1-runtime-model-and-platform-profiles) · [2 Script order](#2-script-load-order-and-why) · [3 Module map](#3-module-map) · [4 Event catalogue](#4-event-catalogue) · [5 Back chain](#5-backnavigator-handler-chain) · [6 Data flow](#6-data-flow) · [7 Playback](#7-playback-pipeline) · [8 TV navigation](#8-tv-navigation-and-the-on-screen-keyboard) · [9 Electron](#9-electron-main-and-preload) · [10 Android](#10-capacitor-and-the-android-native-layer) · [11 Build pipeline](#11-build-pipeline) · [12 Persistence](#12-persistence-inventory) · [13 Security](#13-secrets-and-privacy) · [14 External services](#14-external-services)

## 1. Runtime model and platform profiles

One page (`index.html`) and one set of scripts run everywhere. Only the shell around the WebView differs.

| Shell | Entry | Page origin | HTTP to the provider | Media requests |
|---|---|---|---|---|
| LG webOS TV | `.ipk` containing the staged bundle (`dist/lg-webos`) | `file://` | `fetch` straight to the provider; XHR fallback; optional "TV Companion Proxy" URL (`#proxyUrl`, `store 'proxyUrl'`) | direct, or `proxyUrl/proxy?url=` |
| Windows (Electron) | `main.js`: `win.loadFile('index.html')` | `file://` | IPC `http:request` (Node `http`/`https`, own User-Agent, redirects, TLS relax); `webSecurity:false` | Chromium network stack, headers rewritten in `session.defaultSession.webRequest.onBeforeSendHeaders` |
| Android (Capacitor) | WebView on `android/app/src/main/assets/public` (copy of `www/`) | `http://localhost` (`androidScheme: http`) | `fetch`/XHR patched by `CapacitorHttp` (native HTTP, no CORS); cleartext allowed | direct URL |
| LAN browser | `server.js` serves the repo root | `http://<host>:8787` | `/ping` answers `ok` so `proxy=true`: every request goes `/proxy?url=...&ua=...` | `/proxy` (Range passthrough) |

`const api=window.streamline||null` in `js/app.js` is the Electron bridge (only the preload defines it); when it is `null` the code uses `fetch` with an XHR fallback (`singleRequest`).

### Platform detection (`js/platform.js`)

```text
isSmartTv   = UA matches /web0s|webos|netcast|smarttv|smart-tv|lgtv|hbbtv|tizen|vidaa|bravia|viera/i  OR window.PalmSystem OR window.webOS
isNativeApp = window.Capacitor.isNativePlatform()                      (Capacitor injects window.Capacitor before the page scripts run)
looksMobile = UA matches android|iphone|ipad  AND NOT tv|aft[a-z]|bravia|crkey  AND no PalmSystem
forced      = ?mobile=1 -> 'mobile'  else ?tv=1 -> 'tv'  else ?desktop=1 -> 'desktop'      (in that precedence)
isMobile    = forced ? forced==='mobile' : (!isSmartTv && (isNativeApp || looksMobile))
profile     = isMobile ? mobile : ((isSmartTv || forced==='tv') ? tv : desktop)
```

Consequences: the overrides exist for previews and tests. `?desktop=1` helps only when the user agent would otherwise look like a phone; on a real TV user agent the profile is still `tv`. `Platform` is frozen and exports `profile`, `isMobile`, `isSmartTv`, `isNativeApp`, `forceTvQuery` (`?tv=1`) and `PROFILES`.

### Profile flags (Strategy)

| Flag | desktop | tv | mobile | Read by |
|---|---|---|---|---|
| `dialogPresentation` | `modal` | `modal` | `page` | `DialogManager.presenterFor` |
| `nativeVideoControls` | true | true | false | `applyTvModeState`: `video.controls = !tvMode && flag` |
| `fullscreenBar` | true | true | false | `showFsCtrlBar` (the TV-style fullscreen control bar) |
| `fullscreenApi` | true | true | `!isNativeApp` | `toggleFullscreen`: HTML5 Fullscreen API only when true and not in TV mode |
| `lockLandscapeInFullscreen` | false | false | true | `setMobileLandscape` calls `NativeBridge.lockLandscape` |
| `heroMeta` | rate, year, genre, group, ago | same | rate, year, ago | `heroMetaHtml` |
| `dpadNavigation`, `onScreenKeyboard`, `nativeFullscreen` | declared | declared | declared | **not read anywhere today**: D-pad and keyboard are gated by `tvMode` and `isMobile` |

### TV mode is a setting, not a platform

`tvMode` (`js/app.js`) = `!isMobile && Boolean(store.get('tvMode', true) || isSmartTv || ?tv=1)`. So the app **starts in TV mode on every non-mobile profile** (the stored default is `true`); a smart TV or `?tv=1` forces it at boot; the Settings button `#tvModeBtn` toggles it and stores it; mobile is always `false`. To test the desktop experience use `?desktop=1` **and** `localStorage.tvMode = 'false'` (values are JSON; `store` in `app.js` JSON-encodes everything).

### Body and root classes

| Class | Set by | Meaning |
|---|---|---|
| `mobile` | `js/app.js` once at boot from `Platform.isMobile` | the whole mobile UI; every rule of `styles/mobile.css` hangs on it |
| `tv-mode` | `applyTvModeState` (boot, Settings toggle) | 10-foot sizes, D-pad navigation, remote legend |
| `no-media` | `render()` (`!cur`) | no player open: `<main>` hidden, catalog uses the full width |
| `stage-fs` | `toggleFullscreen` / `exitFullscreenMode` | CSS fullscreen of `#stage` (also used when the HTML5 API is unavailable) |
| `search-kbd-open` | `openVirtualKeyboard` / `closeVirtualKeyboard` for `#q` | search keyboard docked left, results right |
| `hide-footer` | `applyFooterState` | hides the colour-key legend `#tvRemoteBar` |
| `m-bar-hidden` | `HidingTopBar` in `js/mobile.js` | top bar slid away while scrolling down |
| `pip` | `PlaybackSession` on the native `pip` event | system picture-in-picture window: only the picture is shown |
| `mini` | `MiniPlayer.set` in `js/mobile-player.js` | in-app mini player docked above the bottom navigation |
| `mini-drag`, `mini-anim` | `MiniPlayer` | transient states while dragging / animating the picture |
| `<html data-theme="...">` | `applyTheme(key)` | colour theme (also stored as `theme`) |

## 2. Script load order and why

`index.html` is the manifest. No `defer`, no modules: scripts run in document order.

| # | File | Needs | Why here |
|---|---|---|---|
| head | `hls.js`, `mpegts.js` (`node_modules/...`; staged bundles rewrite to `vendor/hls.min.js`, `vendor/mpegts.js`) | none | globals `Hls` and `mpegts` must exist before `app.js` plays anything |
| head | `styles/app.css`, then `styles/mobile.css` | none | mobile rules come second so they win at equal specificity, but only inside `body.mobile` |
| 1 | `js/platform.js` | none | everything else asks `Platform` |
| 2 | `js/events.js` | none | `Events` bus |
| 3 | `js/native-bridge.js` | `Platform.isNativeApp` | picks the adapter once at load |
| 4 | `js/dialogs.js` | `Platform`, `Events` | emits `dialog:*` |
| 5 | `js/navigation.js` | none | `BackNavigator` |
| 6 | `js/app.js` | 1 to 5, DOM, `Hls`, `mpegts` | registers back handlers; the boot IIFE at its end calls `setCatalog(fastBootV1)` **synchronously**, before the mobile scripts exist |
| 7 | `js/mobile.js` | `Platform`, `Events`, `NativeBridge`, DOM ids | exits at once unless mobile; subscribes with `{replay:true}` (see below) |
| 8 | `js/mobile-player.js` | the same + `BackNavigator` | needs the player DOM built by `index.html`; registers the `miniplayer` back handler |

Why it matters:

- **Replay.** `app.js` emits `catalog:change` during its synchronous boot, before `mobile.js` has subscribed. `Events.on(name, fn, {replay:true})` hands late subscribers the latest payload; `SettingsPage` relies on it.
- **Classic scripts** because the LG and Electron bundles load from `file://`, where module scripts are unreliable (a maintainer lesson from earlier iterations; not enforced by code), and because there is no build step. Do not introduce `import`/`export`. Modules shared with Node tests must be UMD.
- **Global scope.** Top-level `function` declarations in `app.js` are `window` properties (tests can read and wrap them, e.g. `render`); top-level `let`/`const` (`cur`, `catalog`, `sec`, `shownItems`) are global bindings reachable from `page.evaluate` but not from `window.x`. Mobile modules deliberately do not use them.
- **Back order is by priority, not by load order**: `miniplayer` registers last but sits at priority 95.
- New script: add the `<script>` tag here. `scripts/stage-web.js` copies the whole `js/` and `styles/` folders, so staging needs no change, and Electron's `files` globs (`js/**/*`, `styles/**/*`) already cover them.

> **Planned / in-flight:** the player work adds `js/lib-loader.js` and `js/safety-net.js` and edits `index.html` and `scripts/stage-web.js`; the data-layer work adds `js/core/*.js` (UMD) before `app.js`. After merging, replace the table above with the real order.

## 3. Module map

| File | Lines | Role | Pattern | Public surface |
|---|---|---|---|---|
| `js/platform.js` | 67 | detection and capability profiles | Strategy | `Platform` |
| `js/events.js` | 28 | publish/subscribe | Observer | `Events.on/off/emit` |
| `js/native-bridge.js` | 85 | native shell features | Adapter | `NativeBridge` |
| `js/dialogs.js` | 78 | opens/closes `<dialog>`s, presenter per platform | Facade + Strategy | `DialogManager` |
| `js/navigation.js` | 26 | ordered back handlers | Chain of Responsibility | `BackNavigator` |
| `js/app.js` | 4092 | catalog, search, player, history, subtitles, keyboard, TV navigation, boot | (regions below) | globals; listens to `player:*` intents |
| `js/mobile.js` | 180 | mobile features: `SettingsEntry`, `HidingTopBar`, `SettingsPage`, `StatusBarTone`, `PlaybackSession` | feature modules with `init()` | none |
| `js/mobile-player.js` | 599 | overlay (`Overlay`, `Controls`, `COMMANDS`, `Gestures`, `Scrubber`, `Orientation`, `FailureCard`, `MiniPlayer`, `Session`) | feature modules | none |
| `styles/app.css` | 414 | themes, tokens, rail, hero, cards, dialogs, player card, `body.tv-mode` | | |
| `styles/mobile.css` | 334 | everything under `body.mobile` (shell, dialog pages, overlay, PiP, mini player, settings) | | |
| `main.js` / `preload.js` | 456 / 19 | Electron main process / `window.streamline` | Adapter | IPC channels (section 9) |
| `server.js` | 220 | static server, `/ping`, `/proxy` (HLS manifest rewriting, Range passthrough) | | `PORT` env, default 8787 |

### `js/app.js` regions (approximate lines)

| Lines | Region | Main names |
|---|---|---|
| 1 to 66 | storage and state | `$`, `api`, `store` (JSON in localStorage), `memCache`, `idbCache`, `catalog`, `xtSession`, `cur`, `sec`, `fav`, `historyList`, `watchProg`, `seriesLast`, `SUPERVISOR`, `DEFAULT_XT_*`, `tvMode` |
| 67 to 152 | boot helpers | `pushTvBackHistory`, `DialogManager.configure`, `captureTvFocusDescriptor` / `restoreTvFocusDescriptor` |
| 153 to 215 | subtitle state, logging | `subState`, `AUTO_UAS`, `redactClient`, `logApp`, `pushLogEntry`, `openLogs` |
| 216 to 377 | text, history, favourites | `esc`, `norm`, `cleanTitle`, `dispName`, `itemTitle`, `fmtTime`, `hydrateHistoryItem`, `recordHistory`, `toggleFav` |
| 378 to 495 | search | `parseQuery`, `scoreItemMatch`, `filterAndRankItems` (Arabic alef expansion, exact-match-first) |
| 496 to 741 | catalog model | `hydrateCatalog`, `serializeCatalogForDisk`, `persistCatalog`, `parseM3UCatalog`, `buildCatalogGroupIndex`, `setCatalog` |
| 742 to 844 | series | `openSeries` (episodes on demand) |
| 845 to 1016 | cards and hero | `buildCard`, `heroInner`, `drawHero`, `startHeroRotation`, `openItem`, `renderCardsView` |
| 1017 to 1267 | list rendering | `render()` |
| 1268 to 1390 | seek, resume, progress | `seekBy`, `seekTo`, `applyResumeIfNeeded`, `updatePlaybackProgress`, `onPlaybackEnded` |
| 1391 to 1544 | playback pipeline | `setStageStatus`, `failPlayback`, `playFailure`, `modesForUrl`, `buildPlayPlan`, `play`, `tryPlay`, `step` |
| 1545 to 1792 | HTTP and Xtream | `singleRequest`, `fetchWithFallback`, `xhrRequest`, `loadViaXtream` |
| 1793 to 1970 | playlist dialog, click delegation | `switchDlgTab`, `loadPlaylist`, handlers for `#sections`, `#groups`, `#list`, `#seriesNav` |
| 1971 to 2735 | subtitles and player buttons | `SUB_LANGS`, `parseSubtitlesToCues`, `fetchSubsForImdb`, `searchOnlineSubtitles`, `openSubDialog`, `#playPauseBtn` etc. handlers |
| 2736 to 2932 | closing, fullscreen, video events | `closePlayer`, `toggleFullscreen`, the `<video>` listener block, `#stage` click |
| 2933 to 3221 | on-screen keyboard, option picker | `vkState`, `VK_ROWS`, `openVirtualKeyboard`, `openTvSelectPicker` |
| 3222 to 3643 | TV navigation | `setTvFocus`, `getFocusableCandidates`, `moveInCards`, `moveTvFocus`, `activateTvFocused` |
| 3644 to 3753 | Back and modes | `openDialogHandler`, `BackNavigator.register`, `handleTvBack`, `cycleSectionTab`, `applyTvModeState` |
| 3754 to 3987 | keys | global `keydown` / `keyup` handlers |
| 3988 to 4092 | start-up | saved login, `THEMES` and `applyTheme`, the boot IIFE |

> **Planned / in-flight:** the data-layer extraction moves storage (`idbCache`, `store`), LRU and text helpers (`norm`, `cleanTitle`, search scoring) to `js/core/storage.js`, `lru.js`, `text.js` and possibly more. Update this table when it lands.

## 4. Event catalogue

`Events` (`js/events.js`) is a synchronous bus. `Events.on(name, fn, {replay:true})` returns an unsubscribe function and, with `replay`, calls `fn` at once with the latest payload (every `emit` stores its payload). Listeners run in subscription order; a listener that throws is caught, logged with `console.error('[Events] listener for "<name>" failed')` and does not stop the others. Names are `domain:verb`. The catalogue below was produced by searching every `Events.emit/on` in `js/`; keep it current when you add one.

### Events on the bus

| Event | Payload | Emitter | Listeners |
|---|---|---|---|
| `dialog:open` | the `<dialog>` element | `DialogManager.open` (`js/dialogs.js`), only when the dialog was closed | `SettingsPage` (mobile.js): re-renders when `dlg.id==='settingsDlg'` |
| `dialog:close` | the `<dialog>` element | `DialogManager.close` | `Session` (mobile-player.js): shows the overlay controls again if a title is open |
| `catalog:change` | `{server, live, vod, series}`: base URL of the Xtream session or `''`, and the three counts | `setCatalog` (app.js) | `SettingsPage` (mobile.js), with `replay:true` |
| `theme:change` | theme key string, e.g. `'yt-dark'` | `applyTheme` (app.js) | `StatusBarTone` (mobile.js) |
| `player:open` | the item being played (`cur`: `id, kind, name, url, altUrl, isVod, group, logo, ...`) | `play()` (app.js), after `render()` | `StatusBarTone`, `PlaybackSession` (mobile.js); `MiniPlayer`, `Session` (mobile-player.js) |
| `player:status` | `{state, text, retryable?}`, `state` is `loading`, `ready` or `error`; `retryable:false` means the device cannot play the container | `setStageStatus` (app.js) | `PlaybackSession`, `FailureCard`, `MiniPlayer`, `Session` |
| `player:close` | none | `closePlayer` (app.js) | `StatusBarTone`, `PlaybackSession`, `MiniPlayer`, `Session` |
| `player:pip` | `{active:boolean}` the system PiP window opened or closed | `PlaybackSession` (mobile.js), from the native `pip` event | `Session` (mobile-player.js) |
| `player:mini` | `{active:boolean}` the in-app mini player docked or expanded | `MiniPlayer.set` (mobile-player.js) | `StatusBarTone` (mobile.js) |

### Intents (events that ask the owner of the player to do something)

| Event | Payload | Sent by | Handled by |
|---|---|---|---|
| `player:retry` | none | `FailureCard` ("Try again") | app.js: `play(cur)` |
| `player:seek-to` | `{time:seconds}` | `Scrubber.finish`; `PlaybackSession.ACTIONS.seekTo` (native seek bar) | app.js: `seekTo(time)` |
| `player:set-fullscreen` | `{on:boolean, lock?:boolean}`; `lock:false` skips the orientation lock | `COMMANDS.dismiss`, `COMMANDS.episodes`, `Orientation.apply` (mobile-player.js) | app.js: `toggleFullscreen({lock})` when the state differs |
| `player:enter-pip` | none | `COMMANDS.pip` (mobile-player.js) | `PlaybackSession` (mobile.js): pushes state, then `NativeBridge.playback.enterPip()` |

### Native to JS (Capacitor listeners, reached through `NativeBridge`)

| Source | Payload | Consumed by |
|---|---|---|
| `Playback` plugin event `action` | `{action:'play'\|'pause'\|'seekBack'\|'seekForward'\|'seekTo'\|'stop', position?:seconds}` | `NativeBridge.playback.onAction` -> `PlaybackSession.ACTIONS` (presses the app's own buttons / sends `player:seek-to`) |
| `Playback` plugin event `pip` | `{active:boolean}` | `NativeBridge.playback.onPipChange` -> `body.pip` and `player:pip` |
| `App` plugin event `backButton` | none | `NativeBridge.onHardwareBack(cb)` -> `handleTvBack()`, then `exitApp()` when nothing handled it |

### Other browser events the app depends on

`popstate` (Back through the history entries pushed by `pushTvBackHistory`), `keydown`/`keyup` captured on `window` (all remote and keyboard handling), `keyboardStateChange` (webOS on-screen keyboard visibility), `visibilitychange` (background-resume logic in `PlaybackSession`), `fullscreenchange`, `matchMedia('(orientation:landscape) and (max-height:500px)')` and `screen.orientation` `change` (auto-fullscreen), `beforeunload` (saves progress), pointer events (hero swipe, scrubber, mini-player drag).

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
| 90 | `series` | app.js | `sec==='series' && activeSeries` | closes the series page (`activeSeries=null`, `render()`, focus the series row) |
| 95 | `miniplayer` | js/mobile-player.js (mobile only) | `MiniPlayer.canMinimize()`: a title is open, not failed, not already mini, not fullscreen, not PiP | `MiniPlayer.minimize()` |
| 100 | `player` | app.js | `Boolean(cur)` | `closePlayer` |
| after the chain | `handleRootBack` | app.js | smart-TV user agent | opens `#tvExitDlg`; otherwise `webOS.platformBack()` when that exists; otherwise "not handled" (Android then calls `NativeBridge.exitApp()`) |

Where Back comes from: `keydown` and `keyup` of `GoBack`/461, `XF86Back`, `BrowserBack`, `Escape` (and `Backspace` when no text field is being typed in), `popstate`, and on Android `NativeBridge.onHardwareBack`. `handleTvBack` ignores a second Back within 250 ms and, after a layer consumed one, pushes a guard history entry so the next Back still produces a `popstate` (`appinfo.json` has `disableBackHistoryAPI:false`). History entries are pushed at boot, on every dialog open (`DialogManager` `beforeOpen` hook), when a series opens, when the first player opens and when fullscreen starts.

`DialogManager.configure({order})` lists the same dialogs as priorities 10 to 70 (`vkbdDlg, tvSelectDlg, tvExitDlg, logDlg, subDlg, dlg, settingsDlg`) and decides which open dialog the D-pad serves (`DialogManager.active()`); keep the two in the same order. `vkbdDlg`, `tvSelectDlg` and `tvExitDlg` are always modal, even on mobile.

## 6. Data flow

```text
sources                         normalise                            cache layers                                   render
Xtream player_api.php  --+
Xtream /get.php (M3U)  --+--> loadViaXtream / parseM3UCatalog --> catalog{live,vod,series} --> persistCatalog --+--> localStorage fastBootV1  (<= 220 movies)
M3U URL, file, paste   --+     (hydrateCatalog builds stream URLs)       |                                     +--> IndexedDB  catalogV3      (everything)
                                                                         |                                     +--> Electron IPC catalog-cache.json   (else localStorage cacheV2)
                                                                         +--> setCatalog --> buildCatalogGroupIndex --> render()
boot order:  fastBootV1  ->  catalogV3 (or Electron disk)  ->  cacheV2  ->  legacy "cache"  ->  background refresh when older than 4 h
```

### Xtream load (`loadViaXtream`)

1. `normalizeServerUrl`: adds `http://` when the scheme is missing and strips a trailing `/get.php`, `/player_api.php` or `/xmltv.php` plus trailing slashes.
2. `player_api.php?username&password` returns `user_info`: `auth=0` is an error ("Invalid username or password"), a non-`active` status is an error, `active_cons >= max_connections` is only a warning. `allowed_output_formats` decide `primaryExt` (`m3u8`, else `ts`) and `altExt`.
3. **Movies first**: `get_vod_categories` + `get_vod_streams` in parallel; when there is no movie catalog yet, an immediate `setCatalog` + `persistCatalog` lets the default Movies screen render while the rest loads.
4. `get_live_categories` + `get_live_streams`, then `get_series_categories` + `get_series`. Episodes are loaded on demand by `openSeries` (`get_series_info&series_id=`) and cached under `seriesEps:<id>` (cached copy shown first, then refreshed).
5. If `player_api` fails or is empty: `/get.php?...&type=m3u_plus&output=ts` then `m3u8`, parsed by `parseM3UCatalog`. (Later, the subtitle search for an Xtream movie also calls `get_vod_info&vod_id=` for the IMDb id and any server-listed subtitle URLs.)
6. Requests go through `fetchWithFallback`, which retries with the next User-Agent (`getUaCandidates`: the saved `workingUA` first, then `AUTO_UAS`) on 401, 403, 405, 406, 429 or 520; in Electron a Chromium `fetch` retry covers Cloudflare/TLS checks.

`parseM3UCatalog` classifies each entry: series by `SxxExx`, `1x02`, "Episode N", a `/series/` URL or a series-like group; movies by a `/movie/` URL, a video file extension (`mp4 mkv avi mov m4v wmv flv webm`) or a movie-like group; everything else is live.

### Item shapes

| Kind | Fields |
|---|---|
| live | `id:'live:<stream_id>'`, `sId`, `kind:'live'`, `name`, `logo`, `group`, `file`, `ext`, `url`, `altUrl` |
| movie | `id:'vod:<stream_id>'`, `sId`, `kind:'vod'`, `isVod:true`, `name`, `logo`, `group`, `ext`, `file`, `rating`, `year`, `url`, `altUrl` |
| series | `id:'series:<series_id>'`, `seriesId`, `kind:'series'`, `name`, `logo`, `group`, `genre`, `rating`, `year`, `episodes` (null until opened) |
| episode | `id:'ep:<episode_id>'`, `epId`, `seriesId`, `seriesKey`, `kind:'episode'`, `isVod:true`, `seriesName`, `season`, `seasonNum`, `epNum`, `name`, `ext`, `duration`, `logo`, `group`, `url`, `altUrl` |

`hydrateCatalog` builds stream URLs from the session: `<base>/live/<user>/<pass>/<id>.<primaryExt>`, `<base>/movie/<user>/<pass>/<id>.<ext>`, `<base>/series/<user>/<pass>/<epId>.<ext>`; `altUrl` swaps `mp4` and `mkv` (live: `altExt`). Everything stored on disk is slimmed by `serializeCatalogForDisk` (no URLs for Xtream items) and rebuilt on load.

### Cache layers and boot

| Layer | Where | Key | Holds | Written by |
|---|---|---|---|---|
| Fast-boot | `localStorage` | `fastBootV1` | up to 220 movies (preferred group + Top 100 IMDB) or the first 160, plus `xtSession`; renders on the first frame | `persistCatalog` |
| Catalog | IndexedDB `streamline_cache_db`, store `kv` | `catalogV3` | the whole catalog + `savedAt` | `persistCatalog`, boot |
| Disk (Electron) | `<userData>/catalog-cache.json` through IPC `catalog:save` / `catalog:load`; password encrypted with `safeStorage` (DPAPI) or a base64 fallback | n/a | the whole catalog + session | `persistCatalog` |
| Legacy | `localStorage` | `cacheV2`, `cache` | older copies of the catalog (`cacheV2` is only written when there is no Electron or its IPC save failed; `cache` is the old M3U list, removed after a successful Electron save) | `persistCatalog` fallback |
| Series, subtitles | IndexedDB `kv` | `seriesEps:<id>`, `subSearch:<imdb>:<type>:<s>:<e>:<lang>`, `subCm:<type>:<query>`, `subCues:<id>` | episodes of a series; subtitle search results, title matches, parsed cues | `openSeries`, `fetchSubsForImdb`, `searchOnlineSubtitles`, `selectSubtitleItem` |
| Memory | `memCache` Map inside `idbCache` | same keys | read-through copy of every IndexedDB value | `idbCache.get/set` |

Boot IIFE (end of `app.js`): (1) `fastBootV1` -> `setCatalog` synchronously; (2) `catalogV3` from IndexedDB, else the Electron disk copy (mirrored into IndexedDB); (3) if nothing was loaded yet: `cacheV2`, then the legacy `cache` list; (4) fetch again when nothing was cached, when only the fast-boot subset exists (no IndexedDB catalog and no Electron disk cache) or when the cache is older than 4 hours, provided a complete saved login exists (server, user and password from `xtMeta`, the password possibly restored from the cached session); the cached UI stays live meanwhile; (5) with no catalog and no complete login the Add playlist dialog opens. `setCatalog(next, session, preserveState)` rebuilds the group index, emits `catalog:change`, hides the loader and renders; `sec` defaults to History when watch history exists, else Movies, Channels or Series.

### Search and groups

`parseQuery` normalises the text (`norm`) and expands a non-initial Arabic `ا` to `ا`, `أ`, `إ`; `scoreItemMatch` ranks exact name (1000), variants, prefix (880/840), whole-word phrase (740), substring (620), all tokens (450/400) and index-only matches (250/200); `filterAndRankItems` de-duplicates and sorts. Typing is debounced 1 s (`#q` `oninput`); **Done** on the keyboard searches at once. `buildCatalogGroupIndex` pins groups first: movies "2026 Arabic" and "Top 100 IMDB"; series groups matched by `SERIES_PIN_RES` (excluding `SERIES_PIN_EXCLUDE`); the first pinned series group is the Series default.

### Render and watch state

`render()` chooses the view: History tab, an open series page (seasons + episodes), or a section. With no player open (or the search keyboard open) a section is the hero plus poster rows (`renderCardsView`: up to 14 rows of 20 cards) or a grid for a chosen category; with a player open it is a vertical list. Lists are capped at 500 items. The hero shows 5 picks (random per `section::group::count`, cached in `heroRandomState`), rotates every 9 s (`HERO_MS`, 100 ms tick). Watch state: `watchHistory` (max 250 entries, no credentialed URL when Xtream ids exist), `watchProg` (position, duration, percent, completed), `seriesLast`; progress is computed at most once a second and persisted every 4 s.

> **Planned / in-flight:** the extraction into `js/core/*` will move storage, caches and pure helpers out of `app.js`, and the test harness adds a mock Xtream provider that serves exactly the endpoints and fields listed here. Keep this section as the contract.

## 7. Playback pipeline

### Engine selection and the play plan

`modesForUrl(url, isVod)` returns the engines to try, in order:

| URL | Engines | Why |
|---|---|---|
| path ends in `.m3u8` (a query may follow) | `hls`, `native`, `ts` | HLS playlist |
| movie file: `.mp4 .mkv .webm .mov .m4v .avi` | `native`, `ts` | a movie file is never a playlist: hls.js would only download the movie for nothing |
| anything else, on demand | `native`, `ts`, `hls` | |
| anything else, live | `ts`, `hls`, `native` | |

Engines: `hls` = hls.js (`lowLatencyMode` for live, `startPosition` = resume point), `ts` = mpegts.js (`isLive` for live), `native` = `video.src`. `buildPlayPlan(item)` lists those steps for `item.url`, then for `item.altUrl` when it differs (`mp4` and `mkv` swapped for movies; the second live format for channels). When a proxy is active (`proxy`, set by `server.js`'s `/ping`, or a custom `proxyUrl`) every URL is wrapped by `buildProxyUrl` (`/proxy?url=...&ua=...`).

### `play(item, {fromStart})`

1. Hydrates a history entry into a full item (`hydrateHistoryItem`) and returns when there is no URL.
2. Saves the previous title's progress, clears its subtitles, sets `cur`, pushes a back-history entry for the first player.
3. Works out `resumeTarget` from `watchProg` (a saved position of 5 s or more that is not completed; `fromStart` clears it), records history, sets `#title` and `#sub`.
4. `setStageStatus('loading', ...)`, `render()`, **`Events.emit('player:open', item)`**.
5. Builds the plan, arms the start timer, calls `tryPlay(item, plan, 0)`.

`tryPlay(item, plan, i)` tears down the previous engine, records `activeStep=i`, sets `failStep` to "advance to step i+1", and starts the engine. A step that fails calls `failStep(reason)`; a late event from a step that was already replaced is ignored (`cur!==item || activeStep!==i`). With no steps left, `failPlayback`.

### The supervisor: a stream plays or ends in an error card, never an endless spinner

| Constant (`SUPERVISOR`) | Value | Effect |
|---|---|---|
| `startMs` | 45000 | no data event (`loadeddata`, `canplay`, `playing`, `timeupdate`) within 45 s: `failPlayback('Timed out waiting for the stream to start')` |
| `stallMs` | 30000 | `waiting` with `readyState<3` for 30 s while playing: `failPlayback('Playback stalled ...')` |
| `mediaRecoveries` | 2 | hls.js `recoverMediaError()` attempts (fatal `MEDIA_ERROR` or a `<video>` error in `hls` mode) before the engine is abandoned |

One `error` listener on the `<video>` serves every engine: hls.js recovers first; while still starting it hands over to the next engine (`failStep`), after playback began it shows the error card (`failPlayback`). Do not add per-engine `onerror` handlers; tune the constants. `playFailure(item)` chooses the text: an unsupported container (`.mkv`/`.avi` where `canPlayType` answers empty, e.g. Matroska in a browser built without it) is final (`retryable:false`, "This device can't play MKV files ...", reached within about a second); a timeout or stall says the stream stopped responding; otherwise "Could not play this stream", adding "(server replied N)" only for HTTP 400 and above. The result is `setStageStatus('error', text, {retryable})`, which updates `#msg` and emits `player:status`.

### Status, resume, progress, end

`clearLoadingMsg()` (first data) cancels the start timer and emits `player:status {state:'ready'}`. `applyResumeIfNeeded()` seeks to `resumeTarget` once the duration is known (hls: also on `MANIFEST_PARSED`). `updatePlaybackProgress()` stores position, duration and percent (a title counts as completed when the position is within 20 s of the end or past 96 percent, for durations over 30 s) and `seriesLast` for episodes. `onPlaybackEnded()` marks completion and auto-advances to the next episode. `step(d)` (CH up/down, PageUp/PageDown) plays the previous or next item of the current list. `closePlayer()` saves progress, leaves fullscreen, stops the supervisor and engines, clears `src`, renders and emits `player:close`.

### Mobile overlay (`js/mobile-player.js`)

A thin view over the existing player: it reads state from the `<video>`, the app's hidden buttons (mirrored with a `MutationObserver`) and the `player:*` events, and sends commands by pressing those buttons or emitting intents. The button row under the video stays in the DOM (hidden by CSS) because the overlay presses it.

| Module | Job |
|---|---|
| `AppButtons` | maps names to `#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#fs`, `#closePlayerBtn`; `press`, `shown`, `on`, `observe` |
| `Overlay` | builds `.mp` inside `#stage` (before `#subOv`) and mirrors state as classes: `paused live loading err fav cc can-restart can-episodes can-pip show scrub` |
| `Controls` | show / auto-hide after 3.5 s; pinned while paused, loading, failed or scrubbing |
| `COMMANDS` | what each button does (press an app button or emit `player:set-fullscreen` / `player:enter-pip`) |
| `Gestures` | one tap toggles the controls; a quick second tap on the left or right third skips -/+10 s and keeps counting |
| `Scrubber` | drag the progress bar; commits `player:seek-to` on release (VOD only, live has no seek bar) |
| `Orientation` | turned sideways (landscape-shaped window **and** rotated screen) enters fullscreen with `lock:false`; leaves when turned back, only if it entered |
| `FailureCard` | adds "Try again" (only when `retryable!==false`) and "Close" to `#msg` on error |
| `MiniPlayer` | the in-app mini player (below) and the `miniplayer` Back handler |
| `Session` | connects `player:*`, `dialog:close`, `player:pip` and `<video>` events to the above |

### Mini player (mobile)

Dragging the picture down (or the top-left chevron) shrinks it into a 60 px bar (`--mini-h`) right above the bottom navigation while the catalog stays usable. The `<video>` element is never moved or re-created: `body.mini` re-lays `<main>` as the bar, a hairline progress is `main::before/::after` (width from `--p`), and the move is a FLIP animation (Web Animations API, `MINI_MOVE_MS` 240). A drag docks when it travels more than `min(30% of the picture height, 90 px)`, or when it travels more than 24 px at a speed above 0.45 px/ms (`MINIMIZE_FLING`, a quick flick); otherwise it springs back. Tap the bar or swipe up to expand; the cross stops the player. `holdClick()` swallows the click that ends a drag for 350 ms. Picking another title or a playback error expands it; turning the phone does **not** (the bar stays a bar, `Orientation.apply` returns early while docked), but expanding while the phone is already sideways goes straight to fullscreen. Every mini rule is scoped `:not(.pip)`, so the system PiP window shows only the picture. Velocity comes from `performance.now()` samples, which is why scripted drags need real delays between moves.

### Background playback and picture-in-picture (Android; `PlaybackSession` in `js/mobile.js`)

Once a title actually plays (`playing`), `PlaybackSession.push()` sends `NativeBridge.playback.update({title, subtitle, playing, live, position, duration, ratio, rect})` on `playing`, `pause`, `seeked`, `durationchange`, `loadedmetadata` and stage resize; `ended`, a failed stream (`player:status` error) and `player:close` end the session with `playback.stop()`. Native buttons come back as one `action` event and are turned into presses of the app's own buttons (`ACTIONS`: `play`, `pause`, `seekBack`, `seekForward`, `seekTo`, `stop`). The WebView pauses a playing `<video>` when the page is hidden (app left, PiP window closed, screen off), sometimes again right after the first resume: `carryOnInBackground` resumes a title that was playing, at most 5 times within 10 s (`BACKGROUND_RESUME_TRIES`, `BACKGROUND_RESUME_MS`), and respects a pause the user asked for natively. The notification, lock screen and headset live in the foreground service; the audio focus is left to the WebView (requesting it natively makes the WebView pause itself). Details of the native side: section 10.

### Subtitles (short)

`subState` holds the active cues and the look (size, colours, background alpha, delay; persisted). Sources: subtitles the IPTV server lists for an Xtream movie (`get_vod_info&vod_id=`, ranked first), in-manifest HLS tracks, Stremio's OpenSubtitles add-on and Cinemeta lookup, `rest.opensubtitles.org` (section 14), and local `.srt/.vtt/.ass/.ssa/.sub/.txt` files. Text is decoded with a charset hint (`decodeClientBuffer`; Electron `decodeTextBuffer`), parsed to cues and drawn into `#subOv` by a 100 ms ticker (`ensureSubTicker`, `renderSubOverlayNow`), with a native `TextTrack` fallback in fullscreen. Auto-translation uses Google's public translate endpoint. Results are cached in IndexedDB.

## 8. TV navigation and the on-screen keyboard

TV focus is a class, not browser focus: `setTvFocus(el)` removes `.tv-focus` from the previous element, adds it to `el`, scrolls it into view and calls `el.focus({preventScroll:true})` (inputs, selects and textareas are blurred instead, so the system keyboard does not pop up). `getFocusableCandidates()` is the set of focusable elements: inside the top dialog (`DialogManager.active()`) its buttons, inputs, selects, `.subitem`, `.tv-opt`, `#logBox`; otherwise the header, rail, `#stage`, `#continueStageBtn`, `.acts button`, `#seriesNav button`, `#groups .g`, and in `#list` the hero buttons, `.ch`, `.star`, `.del-h` and empty-state buttons. D-pad handling is active when `(tvMode || a dialog is open) && !isMobile`. Focus survives re-rendering: `render()` captures a descriptor of the focused element (`captureTvFocusDescriptor`) and restores it.

### Key handling order (global `keydown`, capture phase on `window`)

1. **Back** keys (`GoBack`/461, `XF86Back`, `BrowserBack`, `Escape`, `Backspace` when not typing) -> `handleTvBack()` (section 5).
2. **Keyboard open:** colour keys (Red delete, Green done, Yellow space, Blue language), Rewind clear, CH up shift, CH down symbols, arrows move through the keys (rows wrap), Enter presses the focused key, physical keys type.
3. **Native text input focused** (TV IME): Enter blurs.
4. `webosKeyboardVisible` (system keyboard shown): ignore the rest.
5. **Colour and media keys:** Red favourite (`toggleFavFromRemote`), Green search + keyboard, Yellow subtitles, Blue next section (`cycleSectionTab`: History, Movies, Series, Channels), Play 415, Pause 19, Stop 413 (closes the player), Rewind 412 / Fast-forward 417 (seek 10 s with burst acceleration), CH up/down 427/428 and PageUp/PageDown (`step`).
6. **Fullscreen** (no dialog): Enter/Space pause + control bar; Left/Right scrub the timeline (10 s steps that grow to 20, 30 and 60 s on rapid repeats); Up/Down move between timeline and buttons.
7. **5-way navigation:** arrows -> `moveTvFocus(dir)`, Enter -> `activateTvFocused()`.
8. **Desktop shortcuts** (arrows seek/volume, `C`, `[`, `]`, `/`, `F`, `M`, Space) when no dialog is open.

### `moveTvFocus(dir)` zones, in the order it checks them

The subtitles dialog (row-based, so colour swatches are reachable); then, when the focused element is inside it: 1 keyboard rows, 2 option picker, 3 log box scroll, 4 subtitle results, 5 the main list (`moveInCards` for the hero and poster rows/grid; vertical rows with `.star`/`.del-h` while a player is open), 5b the player frame `#stage` (Right to the active row, Down to the action buttons, Left to the rail), 5c `#seriesNav`, 6 `#groups` chips, 7 the left rail (`#rail .rail-btn, #rail .sec`; Right enters the content). Anything else falls back to geometric scoring over `getFocusableCandidates()` (`primary distance + perpendicular offset`, overlap preferred). Hero buttons Right: Play, Favorite, swapper; the swapper's Left/Right change the pick and hand focus to the rail or the first card at the edges. A Left from the first poster focuses the rail (`focusRail`).

### On-screen keyboard and option picker

`openVirtualKeyboard(el)` opens `#vkbdDlg` for any text, search, URL, password, number or textarea field (in TV mode a capture-phase click listener intercepts clicks on inputs and selects; `select` opens `#tvSelectDlg`). `vkState` keeps `target`, `mode` (`lower`, `upper`, `sym`), `lang` (`en`, `ar`) and password visibility. Layouts `VK_ROWS`: `en_lower`, `en_upper`, `sym`, `ar` (6 columns), a number pad for `type=number`; a quick-chip row per field (`getQuickChipsForInput`: server, ports and TLDs for the server field; user-name symbols; URL fragments; M3U fragments; search tags such as 4K, FHD, AR for the search box). `applyVkInputChange` writes the value and dispatches `input` and `change` on the real field, so the field's own listeners (the 1 s search debounce, the Xtream login draft saver) work unchanged. The search box uses `search-dock` (keyboard left, results right, `body.search-kbd-open`). **Done** closes and submits (search renders at once, subtitle query searches); the "TV IME" button hands the field to the native input (`allowNativeInputFocus`). Icons are inline SVG (`SVG_IC`), because webOS fonts lack many glyphs.

## 9. Electron main and preload

`main.js` (Node, full privileges) and `preload.js` (the only bridge) are small and separate from the page: `webPreferences` has the default `contextIsolation`, no `nodeIntegration`, `webSecurity:false` (no CORS limits for playlists and streams) and `autoplayPolicy:'no-user-gesture-required'`. The page sees only `window.streamline`.

| `window.streamline` | IPC channel | Main-process work |
|---|---|---|
| `httpRequest(opts)` | `http:request` (invoke) | `nodeHttpRequest`: GET with the chosen User-Agent, up to 5 redirects, gzip/brotli/deflate decoding, charset decoding, 80 MB cap, 25 s timeout; relaxes TLS for a host after a certificate error (logged as WARN) |
| `setUserAgent(ua)` | `net:set-ua` | `currentUA`, applied to every request in `webRequest.onBeforeSendHeaders` (also media and hls.js requests); `Origin` and `Referer` are always stripped, `Sec-Fetch-*` and `sec-ch-ua*` unless the UA is a browser UA |
| `registerSecret(s)` | `log:register-secret` | adds the password (trimmed and URL-encoded forms) to the redaction set |
| `saveCatalog(data)` / `loadCatalog()` | `catalog:save` / `catalog:load` | `catalog-cache.json` in `userData`; the session password is encrypted with `safeStorage` (DPAPI) or base64 (`encMode`) and decrypted on load |
| `log(level, msg, details)` | `log:write` (send) | `addLog`: redacts, keeps 600 entries, appends to `<userData>/logs/streamline.log` (emptied at start-up when above 2 MB) and pushes `log:entry` to all windows |
| `getLogs()`, `clearLogs()`, `openLogFile()` | `log:get-all`, `log:clear`, `log:open-file` | log viewer support |
| `onLog(cb)` | `log:entry` (main to renderer) | live log lines |
| `toggleDevTools()` | `win:devtools` | also bound to F12 and Ctrl+Shift+I; F11 toggles fullscreen |

Window: 1360x840 (minimum 900x600), single-instance lock, no menu, `loadFile('index.html')`. Redaction (`redact` in `main.js`, `redactClient` in the page) masks `password=`/`pass=`/`pwd=` values, the `<user>/<pass>` pair in `/live|movie|series/` URLs and every registered secret.

## 10. Capacitor and the Android native layer

`capacitor.config.json`: `appId com.streamline.iptv`, `webDir www`, `server.androidScheme http`, `server.cleartext true`, `android.allowMixedContent true`, `CapacitorHttp.enabled true`, `StatusBar.overlaysWebView false`. The manifest sets `usesCleartextTraffic`, `windowSoftInputMode=adjustResize`, `supportsPictureInPicture`, `launchMode=singleTask`, and `configChanges` for orientation, screen size, density and more (the activity is not recreated on rotation). SDK: `minSdk 24`, `compileSdk`/`targetSdk 36`, Java 21.

### Capacitor plugins the page uses (all through `NativeBridge`)

| Plugin | From | Used for |
|---|---|---|
| `App` | `@capacitor/app` | `backButton` listener, `exitApp()`, `getInfo()` (version for Settings) |
| `ScreenOrientation` | `@capacitor/screen-orientation` | `lock({orientation:'landscape'})` / `unlock()` for fullscreen |
| `StatusBar` | `@capacitor/status-bar` | `hide()`/`show()` (immersive fullscreen), `setStyle`, `setBackgroundColor` |
| `SystemBars` | Capacitor core | `setStyle({style, bar:'StatusBar'})` |
| `CapacitorHttp` | Capacitor core | patches `fetch`/XHR to native HTTP: no CORS, cleartext works |
| `Playback` | this repo (`PlaybackPlugin`) | native media session and picture-in-picture |

`CapacitorCookies` and `WebView` exist in Capacitor core but are not used by the page.

### Status bar rule

`NativeBridge.setStatusBarBackdrop(color)` is given the colour painted behind the bar (`StatusBarTone`: black on the watch page, the theme `--bg` elsewhere, including while the mini player is shown). It derives light or dark icons and sets **both** `SystemBars` and `StatusBar` to the same style (and `StatusBar` background colour below Android 15): each re-applies the last style it received on configuration changes such as rotation, so setting only one lets a stale value win (icons stayed white on a white page).

### Java classes (`android/app/src/main/java/com/streamline/iptv/`)

| Class | Job |
|---|---|
| `MainActivity` | `BridgeActivity`; registers `PlaybackPlugin` before `super.onCreate` |
| `PlaybackPlugin` | Capacitor plugin `Playback`. JS to native: `isPipSupported()`, `update({title, subtitle, playing, live, position, duration, ratio, rect})`, `stop()`, `enterPip()`. Native to JS events: `action` and `pip`. Asks `POST_NOTIFICATIONS` once (Android 13+) with the first `update`; converts the CSS `rect` into window pixels as the PiP source-rect hint |
| `PlaybackService` | foreground service (`mediaPlayback`): `MediaSession`, notification with transport buttons (live has no seek), headset and Bluetooth buttons, "becoming noisy" pause; keeps the process alive. Does **not** request audio focus |
| `PictureInPicture` | PiP params (aspect ratio clamped to 2.38, actions rewind / play-pause / forward, source rect, `setAutoEnterEnabled` on Android 12+, `onUserLeaveHint` before) |
| `MediaActions` | one broadcast (`com.streamline.iptv.MEDIA_ACTION`) with `name` and optional `positionMs`; `PendingIntent` factory for system-drawn buttons |
| `NowPlaying` | value object for the service intent |

```text
<video> events, player:*  -> PlaybackSession.push() -> NativeBridge.playback.update -> Playback.update -> PlaybackPlugin.publish
                                                                                       |-> PictureInPicture.update (params, auto-enter)
                                                                                       '-> PlaybackService (MediaSession + notification; startForegroundService)
notification / lock screen / headset / PiP buttons -> MediaActions broadcast -> PlaybackPlugin receiver -> notifyListeners('action') -> PlaybackSession.ACTIONS -> app buttons
Activity PiP mode change -> notifyListeners('pip') -> body.pip + Events 'player:pip'
```

Constraints that shaped it: a freshly started app rejected a scripted `video.play()` until the first real touch (observed on the emulator; Capacitor's `Bridge` already sets `setMediaPlaybackRequiresUserGesture(false)`); Capacitor's `BridgeWebChromeClient.onShowCustomView` immediately hides the custom view, so the HTML5 Fullscreen API cannot work and fullscreen is CSS (`body.stage-fs` + `ScreenOrientation` + `StatusBar.hide`); Android does not allow `startForegroundService` while the app is in the background (swallowed, playback continues).

> **Planned / in-flight:** a native-hardening pass changes the Java classes and possibly the manifest; refresh the tables above after merging.

## 11. Build pipeline

```text
index.html + js/ + styles/ + node_modules/{hls.js,mpegts.js}/dist + icon.ico
        |  scripts/stage-web.js  stageWeb(outDir): copies, rewrites the two node_modules script paths to vendor/
        |-- build-lg-tv.js  -> dist/lg-webos/ (+ appinfo.json, icon.png 80x80, largeIcon.png 130x130)
        |                      -> ares-package (else the built-in Node packager) -> dist/com.streamline.iptv_<version>_all.ipk
        |-- build-android.js -> www/ -> npx cap sync android -> android/app/src/main/assets/public
        |                      -> android\gradlew.bat assembleDebug -> android/app/build/outputs/apk/debug/app-debug.apk
        '-- electron-builder (package.json "build": main.js, preload.js, index.html, styles/**, js/**, icon.ico, package.json + production deps)
                               -> dist/Streamline Setup <version>.exe, dist/Streamline <version>.exe (portable)
```

`stageWeb` recreates `<out>/vendor`, copies `hls.min.js` and `mpegts.js` there, copies `icon.ico`, `styles/` and `js/` recursively and writes `index.html` with the two script paths rewritten. New files under `js/` or `styles/` ship automatically (the copy is recursive) but still need their tag in `index.html`. `build-lg-tv.js` also regenerates `icon.png` and `largeIcon.png` in the repo root from `icon.ico`. The Electron app loads `index.html` straight from the repo layout, so its libraries come from `node_modules`. `server.js` maps `/vendor/hls.min.js` and `/vendor/mpegts.js` to `node_modules` as well. Full commands and troubleshooting: [BUILD-RELEASE.md](BUILD-RELEASE.md).

> **Planned / in-flight:** the player work edits `scripts/stage-web.js`, `index.html` and `server.js` (PORT=0, gzip/ETag/cache headers, proxy timeouts and caps). Refresh this section and the `server.js` row of the module map after merging.

## 12. Persistence inventory

All `localStorage` values are JSON (`store.get/set` in `app.js`).

| Key | Holds | Notes |
|---|---|---|
| `xtMeta` | `{s, u, p}`: server, user, **password** of the Xtream login form | read at boot; saved on every keystroke in the form; a secret, never export it |
| `fastBootV1`, `cacheV2`, `cache` | catalog snapshots (section 6) | `fastBootV1` and `cacheV2` contain the Xtream session with the password |
| `watchHistory`, `watchProg`, `seriesLast`, `fav` | history (max 250), progress, last episode per series, favourite ids | |
| `theme`, `tvMode`, `hideFooter`, `vol` | appearance and volume | `tvMode` is not written on mobile |
| `proxyUrl`, `uaChoice`, `workingUA` | proxy URL, User-Agent choice, the UA that last worked | |
| `subSize`, `subColor`, `subBgColor`, `subBgAlpha`, `subLang`, `subLangPref` | subtitle look and language | |
| `lastSec`, `last`, `src` | written but never read today | |

IndexedDB `streamline_cache_db` (version 1), object store `kv`: `catalogV3`, `seriesEps:*`, `subSearch:*`, `subCm:*`, `subCues:*`. Electron `userData`: `catalog-cache.json`, `logs/streamline.log`. Android `SharedPreferences` `playback`: `askedForNotifications`.

## 13. Secrets and privacy

- The password lives in `xtMeta`, in the `xtSession` inside `fastBootV1`/`catalogV3`/`cacheV2`, in memory (`xtSession.pass`) and in stream URLs built at runtime. In Electron the on-disk catalog copy stores it encrypted (DPAPI when available). The other stores are plain JSON in the app's private storage. Never dump these stores into logs, reports, screenshots or fixtures.
- `recordHistory` stores no URL for Xtream items (ids only; URLs are rebuilt from the session), so history never contains credentials.
- Logs redact passwords and `/live|movie|series/<user>/<pass>/` URLs (`redactClient`, `redact`), but a hand-written `console.log` of a URL would not be redacted. Never log raw stream URLs.
- The repo pre-fills a provider URL and user name as defaults (`DEFAULT_XT_SERVER`, `DEFAULT_XT_USER` in `js/app.js`, and in the Add playlist markup in `index.html`). Do not add more such data and never a password.
- `server.js` listens on `0.0.0.0`, answers CORS `*` and `/proxy` fetches any URL it is given: run it only on a trusted network.
- After a certificate error (self-signed provider certificates are common) `main.js` and `server.js` retry that host with relaxed TLS verification for the rest of the session (a WARN is logged in Electron). Streams from such hosts are not authenticated.
- Accessibility snapshots, `page.content()` and screenshots echo input values (the password once the Add playlist page is open): close it first, and use the mock provider in tests.

## 14. External services

| Service | Used for | Where |
|---|---|---|
| the IPTV provider (Xtream `player_api.php`, `/get.php`, `/live`, `/movie`, `/series`) | catalog and streams | `loadViaXtream`, `openSeries`, `play` |
| `opensubtitles-v3.strem.io`, `rest.opensubtitles.org`, `subs5.strem.io` | subtitle search and download | `fetchSubsForImdb` |
| `v3-cinemeta.strem.io` | title to IMDb id | `searchOnlineSubtitles` |
| `translate.googleapis.com` | subtitle auto-translation | `translateActiveSubtitles` |
| provider logo hosts (`stream_icon`, `cover`) | posters | `renderThumb` (`loading="lazy"`) |

Tests must stub all of them (see `.github/instructions/tests.instructions.md`).


