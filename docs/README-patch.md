# README patch (apply, then delete this file)

For the coordinator. Every README section that is stale after the overnight sprint, with the corrected text ready to paste. Line numbers refer to `README.md` as of `58ec1a1` and drift; the headings are the anchors. The text is written in the README's own style (American spelling is not used there either: keep as is). Everything was checked against the integration tree; items that depend on `sprint/android` are marked **(sprint/android)**: paste them once that branch is merged.

Summary of what changed:

| # | README section | Why it is stale |
|---|---|---|
| 1 | Intro paragraph | Android is a shipped target and is not named |
| 2 | Features / Search and Library Navigation | new indexed search (symmetric Arabic folding, typo tolerance), debounce is 140 ms (not 1 s), hero backdrop is not a blur |
| 3 | Features / Interface and Playback | themes were renamed and a "Visual effects" setting exists; poster placeholders; connection banner |
| 4 | Requirements and Installation and Development | tests and Chrome are missing |
| 5 | New section "Testing" | the whole test harness is undocumented in the README |
| 6 | Logging and Diagnostics | one shared redactor now masks far more than passwords |
| 7 | Local Data and Multi-Layer Cache | partial refresh, quota handling, memory pressure, retired keys |
| 8 | Build / LG Smart TV, step 3 (LAN server) | the proxy is hardened; the TV Companion Proxy flow needs `PROXY_ALLOW_CROSS_SITE=1` |
| 9 | Code architecture (several bullets) | profile flags, Back order, new events, data layer, design system, safety net, generations and lazy libraries |
| 10 | Android (Capacitor) and Testing the mobile app | launch splash, crash recovery, memory pressure, backups, release build, device scenarios |
| 11 | Project Structure | the tree lists about half of the files |
| 12 | Troubleshooting | three new entries |
| 13 | Security and Privacy | redactor, guarded proxy, Android backups |

## 1. Intro paragraph (top of the README)

Replace the first paragraph with:

````markdown
Streamline is a modern IPTV player for Windows, macOS, Linux, **Android**, and **LG Smart TVs (webOS)**. It organizes live television, movies, and series, supports Xtream Codes and M3U playlists, saves viewing progress, includes online subtitle search, and features full **Smart TV remote controller (5-way D-Pad + Magic Remote) navigation** with a built-in **On-Screen Virtual Keyboard**, a touch-first **mobile layout** with an in-app mini player, and a LAN-browser build.
````

## 2. Features / Search and Library Navigation

Replace the three bullets **Exact-Match-First Search Ranking**, **Arabic Smart Alef Expansion** and **1-Second Search Debounce** with:

````markdown
- **Indexed, Ranked Search**: Every title is folded once into a search index (case, accents, Arabic letter variants, diacritics and Arabic-Indic digits are ignored), so a query on a catalog of tens of thousands of titles answers in a few milliseconds. Results are ranked exact title first, then prefix, whole-word, word-start, substring and all-words matches, then matches in file names, series, years, genres and episode titles.
- **Arabic-Aware Matching**: `ا`, `أ`, `إ` and `آ`, `ى`/`ي`, `ة`/`ه`, tashkeel and tatweel match each other in both directions, at any position in a word.
- **Typo Tolerance**: A query with no match is retried with its long, unknown words replaced by the closest word (one edit away) that exists in your catalog; the list is then shown for the corrected text.
- **Fast Debounce**: Results update 140 ms after you stop typing (or immediately when pressing **Green / ✓ Done** on the virtual keyboard).
````

In the **Streaming-App Home Layout** bullet replace "(blurred artwork," with "(soft artwork backdrop,".

## 3. Features / Interface and Playback

Replace the "Six visual themes" list with:

````markdown
- Six visual themes with their own identity: **Ember** (default dark), **Daylight** (light), **Noir**, **Orchid**, **Jade** and **Tide**. Themes saved by earlier versions (YouTube Dark/Light, Netflix, Twitch, Spotify, Ocean) are migrated to the closest new one.
- **Visual effects** setting (Settings): **Auto** (flat, lightweight rendering on TVs and low-memory devices), **Full**, or **Lite** (no blur, glow or looping animation).
- Generated poster placeholders (a colour and monogram per title) instead of grey boxes when a picture is missing, slow or broken.
- A connection banner when you go offline, automatic retries when the connection returns, and a recovery card (**Reload** / **Clear cached catalog** / **Reset settings**) if the app ever fails to start.
````

## 4. Requirements, Installation and Development

Append to **Requirements**:

````markdown
- Google Chrome (only for running the browser tests).
````

Append to **Installation and Development**:

````markdown
Run the unit tests (no browser needed) with `npm test`; the browser, robustness and performance suites are described under [Testing](#testing).
````

## 5. New section "Testing" (insert after "Installation and Development")

````markdown
## Testing

All tests run against a built-in synthetic Xtream provider (account `demo`/`demo`): no real playlist or credentials are ever needed.

```powershell
npm test                    # unit tests (seconds): data layer, themes, navigation, platform, mock provider
npm run test:e2e            # real Chrome, mobile + TV + desktop profiles: flows, TV remote, Back chain, subtitles, packaging
npm run test:robust         # broken providers, offline, full/blocked storage, hostile and huge catalogs, CPU and heap limits, random input, leaks
npm run test:perf           # boot, search, tab switch, scroll and D-pad numbers; compare runs with tests/perf/compare.js
```

Options such as `node tests/e2e/run.js --profile tv --grep "back" --headed` and the full harness (profiles, mock provider and fault injection, writing a test) are in [docs/TESTING.md](docs/TESTING.md). GitHub Actions (`.github/workflows/ci.yml`) runs the unit tests, stages the Android and LG bundles and runs the e2e suite on every push and pull request. For contributors and AI agents: [AGENTS.md](AGENTS.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md), [docs/VIBE-CODING.md](docs/VIBE-CODING.md).
````

## 6. Logging and Diagnostics

Replace the bullet "Password-redacted request details." with:

````markdown
- Request details with credentials masked: passwords, user names in URLs (`?username=&password=`, `/live/<user>/<pass>/...`, `user:pass@host`), tokens, `Authorization` and `Cookie` headers.
````

## 7. Local Data and Multi-Layer Cache

Replace the section body (keep the heading) with:

````markdown
The app uses a **Stale-While-Revalidate** multi-layer cache (`localStorage` + `IndexedDB` + Electron disk cache) for instant startup:

- **0ms Synchronous Fast-Boot (`localStorage` `fastBootV1`)**: Renders the default movies (`2026 Arabic | عربي` & `Top 100 IMDB`) on the very first frame before async storage or network requests finish.
- **Full-Capacity `IndexedDB` Cache (`catalogV3`)**: Stores the complete Live Channels, Movies, and Series catalog plus session metadata on LG webOS TV and browsers without hitting the 5 MB `localStorage` quota.
- **Persistent Series & Subtitle Cache (`idbCache`)**: Caches series episodes (`seriesEps:*`), IMDb title lookups (`subCm:*`), OpenSubtitles search results (`subSearch:*`), and parsed subtitle cues (`subCues:*`).
- **User Preferences & Watch State**: Favorites, selected theme, visual-effects mode, watch history, per-movie/episode resume timestamps, and saved login metadata.

A refresh that cannot load one list (a provider error, an HTML page, broken JSON) keeps what was cached for that list instead of emptying it, and asks the provider for that list again later (not within 10 minutes). A saved catalog is never replaced by a playlist from another source in the background: if the provider is down you keep seeing the saved list. Damaged or wrongly typed saved settings are ignored and logged instead of stopping the app. When the browser storage is full the rebuildable caches are dropped first. When Android asks for memory back, the app releases only what it can rebuild (search index, remembered results, cached episode lists), never your catalog, favorites, history or progress.

Xtream session passwords in the desktop catalog cache are protected using Electron safe storage/Windows DPAPI when available. Password and stream credential values are masked in logs.
````

## 8. Build / LG Smart TV, step 3 (Optional LAN Smart TV Server & IPTV Proxy)

Replace item 3 with:

````markdown
3. **Optional LAN Smart TV Server & IPTV Proxy (`npm run tv-server`):**
   - Start the companion server on your PC:
     ```powershell
     npm run tv-server
     ```
   - Open the printed LAN URL (`http://<your-pc-ip>:8787`) directly in the LG TV Web Browser. That page and the server share an origin, so no extra setting is needed.
   - To use it from inside the webOS (or Android) app instead, enter the URL in **+ Playlist → TV Companion Proxy** (useful if your IPTV provider requires custom `User-Agent` spoofing (`IPTVSmartersPlayer`) or blocks cross-origin requests). The app calls the server from another origin, which the hardened proxy refuses by default, so start the server like this:
     ```powershell
     $env:PROXY_ALLOW_CROSS_SITE = '1'; npm run tv-server
     ```
     (once `sprint/player` is merged the same thing is `npm run tv-server -- --allow-cross-site`, which reads the same in every shell)
   - The proxy only forwards GET/HEAD requests, always refuses link-local and cloud-metadata addresses and itself, refuses loopback targets unless `PROXY_ALLOW_LOOPBACK=1`, and accepts only Host names of this PC (`PROXY_ALLOWED_HOSTS=name,...` adds more). Use it on a network you trust.
````

(The `--allow-cross-site` / `--allow-loopback` / `--allowed-hosts=a,b` flags exist on `sprint/player`; a `tv-server:companion` script is still only planned.)

## 9. Code architecture

Replace these bullets (match them by their bold lead-in) and add the new ones. Bullets not listed here (**Mobile UI**, **Mobile player**, **Background playback and picture-in-picture**) stay as they are.

**Strategy** - replace with:

````markdown
- **Strategy**: `Platform.profile` (`js/platform.js`) describes what each platform does (which meta chips the hero shows, whether the browser's own `<video>` controls / the TV fullscreen bar / the HTML5 Fullscreen API are used, whether dialogs are modals or full-screen pages, whether the orientation is locked in fullscreen). `Platform.fx` chooses the rendering profile (`fx-lite`: no blur, flat shadows, short transitions) from the platform, the device memory and the Settings choice. Dialogs are shown by `DialogManager` as centered modals on desktop/TV and as **full-screen pages with a back bar on mobile**.
````

**Chain of Responsibility** - replace with:

````markdown
- **Chain of Responsibility**: every closable layer (keyboard, dialogs, fullscreen, series view, player, and on mobile the expanded-player-to-mini-bar step) registers a handler with `BackNavigator`; the first that applies consumes Back. On a phone the order is: dialogs, fullscreen, expanded player to mini bar, series page, then the docked bar closes; on TV and desktop: dialogs, fullscreen, series page, player.
````

**Observer** - replace with:

````markdown
- **Observer**: `Events` is a tiny pub/sub bus for decoupled features (e.g. `dialog:open`, `catalog:change`, `theme:change`, `fx:change`, `net:online` / `net:offline`, and `memory:low` when Android asks for memory back). Late subscribers can pass `{replay:true}` to receive the latest payload immediately. The player announces itself with `player:open`, `player:status` (`loading` / `ready` / `error`), `player:pip` (the floating window opened or closed), `player:mini` (the in-app mini player docked or expanded) and `player:close`, and accepts the intents `player:retry`, `player:seek-to`, `player:set-fullscreen` and `player:enter-pip`, so UI layers never reach into playback code. The full catalogue is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#4-event-catalogue).
````

**In-app mini player** - in the sentence starting "**Back** peels one layer at a time" replace it with:

````markdown
**Back** peels one layer at a time (expanded player → mini bar, then the series page behind it if one is open, then the docked bar closes, then exit; a failed stream closes at once);
````

**Playback supervisor** - append to the end of the bullet:

````markdown
 Every `play()` starts a new generation, so engine events, timers and library loads that belong to an older title drop out (zapping A → B → C always ends with exactly C playing). hls.js and mpegts.js (about 630 KB) are loaded the first time an engine needs them, so a movie never loads them.
````

**New bullets** - add after the **Observer** bullet:

````markdown
- **Data layer** (`js/core/*`, plain classic scripts that also load in Node): text and search folding, an LRU, never-throwing storage with a key registry, the M3U parser, catalog building and merging, favorites/history/progress, the indexed search engine, subtitle parsing, memory-pressure policy and a credential redactor. They hold no DOM and are covered by unit tests; `js/app.js` keeps the state and the DOM.
- **Design system** (`styles/tokens.css`, `js/theme.js`, `js/ui-kit.js`): colours, sizes, radii and timings live in one token file with the TV and phone scales, the six themes are a registry plus token blocks (WCAG contrast is unit-tested), and shared markup (empty states, skeletons, badges, icons, poster placeholders) comes from `UI`. See [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md).
- **Safety net** (`js/safety-net.js`): uncaught errors become a log entry plus a small toast instead of a dead screen, a start-up failure shows a recovery card (Reload / Clear cached catalog), and going offline shows a banner and retries by itself when the connection is back.
````

Also replace the last bullet of that list ("Force a platform for previews...") with:

````markdown
- Force a platform for previews with `?mobile=1`, `?tv=1` or `?desktop=1`; `?lite=1` / `?lite=0` forces the rendering profile and `?theme=<key>` a theme.
````

## 10. Android (Capacitor) and Testing the mobile app

In **Android (Capacitor)**, after the paragraph "**Leaving the app while something plays:** ...", add:

````markdown
**Start-up and recovery:** the app opens with the brand splash and the page's own background colour, so there is no white flash. If the WebView's renderer process crashes or is killed for memory, the app rebuilds it from the cached catalog (and ends quietly instead of looping if it keeps failing); when Android asks for memory back the app releases its rebuildable caches. App data is excluded from Android backups and device transfers because the WebView storage holds the playlist login **(sprint/android)**.
````

Replace the sentence "Command-line debug APK (...)" tail "(about 4 MB, versionName 1.2.0, signed with the debug key)" with: "(about 4 MB, versionName 1.2.0, signed with the debug key). A shrunk release build (R8, resource shrinking) for local checks: `node tests/android/release.js` **(sprint/android)**."

In **Testing the mobile app**, add a fourth level after item 3:

````markdown
4. **Automated.** `node tests/e2e/run.js --profile mobile` drives the mobile layout in Chrome against the built-in mock provider (bottom navigation, hero swipe, mini player, Back chain, landscape). On an emulator or phone, `node tests/android/run.js list` shows the on-device scenarios (cold start and launch frames, memory, huge catalogs, renderer crashes, media notification and service, native HTTP). See [docs/ANDROID.md](docs/ANDROID.md) and [docs/TESTING.md](docs/TESTING.md).
````

In the "What to check on a real device" paragraph, replace "and Android Back stepping expanded → mini → closed;" with "and Android Back stepping expanded → mini → (series page) → closed;".

## 11. Project Structure

Replace the code block with:

````markdown
```text
streamline-desktop/
|-- README.md                Project documentation
|-- AGENTS.md                Entry point for AI coding agents and contributors
|-- docs/                    ARCHITECTURE, DESIGN-SYSTEM, TESTING, ANDROID, PERFORMANCE, VIBE-CODING, BUILD-RELEASE
|-- .github/                 Copilot instructions, per-path instructions, prompts, CI workflow (workflows/ci.yml)
|-- appinfo.json             LG webOS TV application manifest
|-- build-lg-tv.js           LG webOS bundle and .ipk package builder
|-- build-android.js         Stages www/ and syncs it into the Capacitor Android project
|-- capacitor.config.json    Capacitor (Android) configuration
|-- android/                 Android Studio project (Capacitor). Hand-written code: java/com/streamline/iptv/ (Playback and Shell plugins, media service, picture-in-picture, launch splash, renderer recovery)
|-- server.js                LAN Smart TV web server and guarded IPTV User-Agent/CORS proxy
|-- index.html               HTML markup only (loads the styles and scripts below)
|-- assets/brand/            Brand SVG masters (icon, small icon, mark, monochrome mark) and a 1024 px preview
|-- styles/tokens.css        Design tokens: colours, sizes, radii, timings, themes, TV/phone scales, fx-lite
|-- styles/app.css           Shared + desktop + TV styles (components)
|-- styles/player.css        Video stage, status line, fullscreen bar, subtitles
|-- styles/mobile.css        Mobile layout and full-screen dialog pages (all under body.mobile)
|-- js/platform.js           Platform detection, capability profiles and the rendering profile (desktop / tv / mobile, fx-lite)
|-- js/events.js             Publish/subscribe event bus
|-- js/native-bridge.js      Adapter over native shell features (Capacitor on Android, web fallback)
|-- js/dialogs.js            DialogManager: modal vs full-screen-page presentation strategies
|-- js/navigation.js         BackNavigator: prioritized chain of back handlers
|-- js/safety-net.js         Global error handling, start-up recovery card, offline banner
|-- js/lib-loader.js         Loads hls.js / mpegts.js on first use
|-- js/theme.js              Theme registry and migration of old theme keys
|-- js/ui-kit.js             Shared markup helpers (empty states, skeletons, badges, icons, poster placeholders)
|-- js/core/                 Data layer (text, lru, storage, m3u, catalog, library, search, subtitles, memory, redact)
|-- js/mobile.js             Mobile-only features: top bar, settings page, status-bar tone, background playback and picture-in-picture (exits early on desktop/TV)
|-- js/mobile-player.js      Mobile player controls drawn inside the video frame, plus the draggable in-app mini player (exits early on desktop/TV)
|-- js/app.js                State and DOM: catalog, player, history, subtitles, TV navigation and virtual keyboard
|-- scripts/stage-web.js     Shared web-bundle staging for the LG webOS and Android builds
|-- scripts/build-brand.js   Renders the brand SVGs into every icon (needs playwright-core and Chrome)
|-- tests/                   unit/, e2e/, robust/, perf/ (Playwright), mock/ (synthetic Xtream provider), helpers/, android/ (adb scenarios)
|-- main.js                  Electron window, IPC, HTTP, logs, cache, and headers
|-- preload.js               Secure renderer-to-main API bridge
|-- package.json             npm scripts and Electron Builder configuration
|-- package-lock.json        Locked Node.js dependencies
|-- icon.ico                 Windows app, taskbar, and header icon
|-- icon.png                 LG webOS small app icon (80x80 PNG)
|-- largeIcon.png            LG webOS large app icon (130x130 PNG)
|-- node_modules/            Local dependencies; excluded from Git
`-- dist/                    Generated desktop installers and LG webOS .ipk; excluded from Git
```
````

All paths in the tree above exist on the integration tree (`styles/player.css`, `assets/brand/`, `scripts/build-brand.js` and `tests/` included).

## 12. Troubleshooting

Add these entries before "Installer or application uses the old icon or build":

````markdown
### The app shows "Streamline hit a problem while starting"

The start-up guard caught a failure (or the app did not finish starting within 25 seconds). Your logins, favorites and history are safe. Press **Reload**; if it keeps happening press **Clear cached catalog** (it removes only the cached playlist snapshots and the cache database, then the playlist is downloaded again) or **Reset settings** (it removes only preferences such as theme, effects mode, subtitle look and volume). Details are in **Logs**.

### A list is missing after a refresh, or "Could not refresh Live TV" appears

The provider did not deliver that list (an error, an HTML page or broken JSON). The app keeps what it had saved for that list and asks again at a later start, no sooner than 10 minutes after the failure. If the provider is down altogether, the saved catalog stays on screen ("Could not refresh, showing saved list" in **Logs**); a background refresh never replaces it with a `/get.php` playlist. Check **Logs** for the HTTP status and press **Load** (or **Sync Channels, Movies & Series**) to ask at once.

### TV Companion Proxy answers 403 `Proxy refused`

The companion server refuses callers from another origin by default. Start it with `$env:PROXY_ALLOW_CROSS_SITE = '1'; npm run tv-server` (see "Optional LAN Smart TV Server & IPTV Proxy"). `PROXY_ALLOW_LOOPBACK=1` allows a provider on the same PC and `PROXY_ALLOWED_HOSTS=<name>` an unusual host name.
````

## 13. Security and Privacy

Replace the section body with:

````markdown
- Credentials are masked in every log line by one shared redactor (passwords and user names in URLs, tokens, `Authorization`/`Cookie` headers) and are encoded/DPAPI-protected in the desktop catalog cache when safe storage is available.
- The app does not upload your catalog or credentials to a remote service.
- The LAN proxy (`npm run tv-server`) only serves an allow-list of app files, forwards GET/HEAD requests, refuses internal and loopback addresses by default and refuses cross-site callers unless you opt in with `PROXY_ALLOW_CROSS_SITE=1`. Run it only on a network you trust.
- Android: the WebView storage keeps the playlist login, so app data is excluded from cloud backup, `adb backup` and device-to-device transfer **(sprint/android)**.
- Subtitle title searches are sent to the public subtitle/metadata providers used to identify matches.
- Only locally cached favorites, history, progress, preferences, and catalog/session metadata are stored.
- The app should only be used with content and IPTV services you are authorized to access.
````

## After pasting

- Check the relative links (`docs/...`, `AGENTS.md`) from the README location.
- Replace the `$env:PROXY_ALLOW_CROSS_SITE` lines with the `--allow-cross-site` flag once `sprint/player` (`ea66142`) is merged, and mention the `tv-server:companion` script if it gets added to `package.json`.
- Delete `docs/README-patch.md`.
