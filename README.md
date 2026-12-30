# Streamline Desktop & LG Smart TV (webOS)

Streamline is a modern IPTV player for Windows, macOS, Linux, **Android**, and **LG Smart TVs (webOS)**. It organizes live television, movies, and series, supports Xtream Codes and M3U playlists, saves viewing progress, includes online subtitle search, and features full **Smart TV remote controller (5-way D-Pad + Magic Remote) navigation** with a built-in **On-Screen Virtual Keyboard**, a touch-first **mobile layout** with an in-app mini player, and a LAN-browser build.

![Streamline icon](icon.ico)

## Features

### IPTV and Playlist Sources

- Add an Xtream Codes server using server URL, username, and password.
- Load a remote M3U/M3U8 playlist URL.
- Import a local `.m3u`, `.m3u8`, or `.txt` playlist file.
- Automatically separate supported entries into:
  - **Channels** - live TV streams.
  - **Movies** - VOD content and movie files.
  - **Series** - season and episode catalogs.
- Detect Xtream categories and use the available VOD, live, and series APIs.
- Load series seasons and episodes and support next-episode playback.
- Fall back between HLS, MPEG-TS, and native video playback modes.
- Retry blocked or failed playlist requests with compatible player User-Agent values.
- Reduce browser fingerprint headers and support TLS or Cloudflare fallback behavior.

### Search and Library Navigation

- Search by channel, movie, series, episode, category, year, genre, extension, or filename.
- **Indexed, Ranked Search**: Every title is folded once into a search index (case, accents, Arabic letter variants, diacritics and Arabic-Indic digits are ignored), so a query on a catalog of tens of thousands of titles answers in a few milliseconds. Results are ranked exact title first, then prefix, whole-word, word-start, substring and all-words matches, then matches in file names, series, years, genres and episode titles.
- **Arabic-Aware Matching**: `ا`, `أ`, `إ` and `آ`, `ى`/`ي`, `ة`/`ه`, tashkeel and tatweel match each other in both directions, at any position in a word.
- **Typo Tolerance**: A query with no match is retried with its long, unknown words replaced by the closest word (one edit away) that exists in your catalog; the list is then shown for the corrected text.
- **Paced Typing**: Results update 140 ms after a single key, a little later (up to 450 ms) while you type fast, so a typed word is one or two redraws instead of one per letter (or immediately when pressing **Green / ✓ Done** on the virtual keyboard).
- **Streaming-App Home Layout**: A slim left navigation rail (Search, History, Movies, Series, Channels, Settings) sits beside a full-width home screen with a **hero banner** (soft artwork backdrop, rating/year/category chips, a **Play** button and an icon-only **♥** favorite button, auto-rotating through 5 random picks) followed by horizontal **poster carousels** (Continue Watching, My Favorites, then one row per category). Focused posters zoom with an accent ring; choosing a category chip switches to a poster grid.
- **Heart for Favorites**: Favorites are marked with a ♥ heart (outline = not saved, filled = saved) everywhere; the ★ star is only used for ratings.
- **Clean Titles**: The release year is dropped from movie and series names (`Hatred (2016)`, `The Last Giant 2026` → `Hatred`, `The Last Giant`). The year is still shown as metadata (hero chip, card subtitle) and stays searchable. Dates (`28.11.2026`), out-of-range numbers (`Blade Runner 2049`) and names that are only a year (`1917`) are left untouched.
- **Full-Screen Playback**: Selecting a title on a TV opens the full-screen player; **BACK** minimizes it into the inline player with the list beside it.
- **Full-Screen Catalog Before Playback (`no-media` Mode)**: Hides the video player placeholder until a channel, movie, or episode is selected so the library uses the full screen width.
- **Smart Default Home View**: Opens directly to **History** if watch history exists, or defaults to **Movies (`2026 Arabic | عربي`)** when history is empty. **Series** opens on **`EG | مسلسلات مصرية`**.
- Filter channels, movies, and series by category or favorites, with **`2026 Arabic | عربي`** and **`Top 100 IMDB | افضل 100 فيلم`** pinned first for Movies, and **`EG | مسلسلات مصرية`** and **`مسلسلات عربية تعرض الأن`** pinned first for Series.
- Use **Continue** filters to find partially watched movies and series.
- Jump directly to matching Channels, Movies, Series, or History results.

### Watch History and Resume

- Automatically record played channels, movies, and episodes.
- Show recent items in the dedicated **History** tab.
- Save the exact playback position for movies and episodes.
- Resume partially watched content from the saved timestamp.
- Mark completed content as watched.
- Add `Start Over` support for restarting a VOD item.
- Continue the most recently watched series episode.
- Auto-advance to the next episode after a series episode finishes.
- A **Next episode** button on the player controls (the now-playing actions, the fullscreen bar and the phone's overlay) while a series episode with a following one is playing, also across seasons; `N` or the keyboard's Next-track key does the same.
- Remove individual history entries or clear the complete history.
- Persist favorites, viewing history, and playback progress locally.

### Subtitles

- Open the subtitle panel with `C` or **CC Subtitles**.
- Search online subtitles by movie/series title or IMDb ID.
- Load subtitles in more than 60 languages.
- Support `.srt`, `.vtt`, `.ass`, `.ssa`, `.sub`, and plain text subtitle files.
- Support embedded HLS subtitles when provided by a stream.
- Use server-provided Xtream VOD subtitle information when available.
- Parse and render Arabic, Persian, Urdu, Hebrew, and other RTL subtitle languages.
- Translate the active subtitle track to another supported language.
- Adjust subtitle text size, text color, background color, background opacity, and timing delay.
- Preview subtitle styling before playback.
- Use a crisp outline-only background for subtitles or fully colored subtitle boxes.
- Avoid commonly returned trailer/clip/featurette subtitle releases where full releases are available.

### Interface and Playback

- Six visual themes with their own identity: **Ember** (default dark), **Daylight** (light), **Noir**, **Orchid**, **Jade** and **Tide**. A second app style, **Glass** (Settings > Appearance > App Style; phones and desktop windows, not TV), draws the same themes as translucent glass. Themes saved by earlier versions (YouTube Dark/Light, Netflix, Twitch, Spotify, Ocean) are migrated to the closest new one.
- **Visual effects** setting (Settings): **Auto** (flat, lightweight rendering on TVs and low-memory devices), **Full**, or **Lite** (no blur, glow or looping animation).
- Generated poster placeholders (a colour and monogram per title) instead of grey boxes when a picture is missing, slow or broken.
- A connection banner when you go offline, automatic retries when the connection returns, and a recovery card (**Reload** / **Clear cached catalog** / **Reset settings**) if the app ever fails to start.
- Responsive layouts for small and large windows.
- Fullscreen playback with custom subtitle positioning.
- Native playback controls plus keyboard controls.
- Player buttons for seek, subtitle settings, favorites, fullscreen, and restart.
- Runtime connection and playback logging.
- Optional custom subtitle and app volume preferences.

## Requirements

- Node.js 22 or newer (the Capacitor CLI requires it).
- npm.
- Internet access for remote playlists and online subtitle services.
- A valid Xtream or M3U source.
- Windows, macOS, or Linux.
- Google Chrome (only for running the browser tests).

## Installation and Development

Install dependencies:

```powershell
npm install
```

Run the app in development mode:

```powershell
npm start
```

The app uses Electron and loads [index.html](index.html) through [main.js](main.js).

Every npm script in [package.json](package.json):

| Command | What it does |
|---|---|
| `npm start` | Runs the Electron desktop app in development mode. |
| `npm run dist` | Builds the desktop installers into `dist/` for the current operating system. |
| `npm run build:lg` | Stages the web bundle and packages the LG webOS `.ipk` (`dist/com.streamline.iptv_1.2.0_all.ipk`). |
| `npm run android:sync` | Stages `www/` and runs `cap sync android` (creates `android/` on first run). |
| `npm run android:open` | Opens the Android project in Android Studio. |
| `npm run tv-server` | LAN web server: the app in any browser on your network, same-origin `/proxy` (`node server.js`). |
| `npm run tv-server:companion` | The same server, started with `--allow-cross-site` so the **TV Companion Proxy** setting of the webOS or Android app can use it. |
| `npm test` | Unit tests (`node --test "tests/unit/**/*.test.js"`), no browser needed. |
| `npm run test:e2e` | Browser flows on the mobile, TV and desktop profiles against the built-in mock provider. |
| `npm run test:robust` | Fault-injection suites: broken providers, offline, full storage, hostile and huge catalogs, random input. |
| `npm run test:perf` | Boot, search, tab-switch, scroll and D-pad measurements. |

Run the unit tests (no browser needed) with `npm test`; the browser, robustness and performance suites are described under [Testing](#testing).

## Testing

All tests run against a built-in synthetic Xtream provider (account `demo`/`demo`): no real playlist or credentials are ever needed.

```powershell
npm test                    # unit tests (seconds): data layer, themes, navigation, platform, mock provider
npm run test:e2e            # real Chrome, mobile + TV + desktop profiles: flows, TV remote, Back chain, subtitles, packaging
npm run test:robust         # broken providers, offline, full/blocked storage, hostile and huge catalogs, CPU and heap limits, random input, leaks
npm run test:perf           # boot, search, tab switch, scroll and D-pad numbers; compare runs with tests/perf/compare.js
```

Options such as `node tests/e2e/run.js --profile tv --grep "back" --headed` and the full harness (profiles, mock provider and fault injection, writing a test) are in [docs/TESTING.md](docs/TESTING.md); performance budgets, the measuring tools and the open performance work are in [docs/PERFORMANCE.md](docs/PERFORMANCE.md). On an emulator or phone, `node tests/android/run.js list` shows the on-device scenarios ([docs/ANDROID.md](docs/ANDROID.md)). The GitHub Actions workflow (`.github/workflows/ci.yml`) runs the unit tests, stages the Android and LG bundles and runs the e2e suite on pushes to `master`/`main` and on pull requests. For contributors and AI agents: [AGENTS.md](AGENTS.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md), [docs/VIBE-CODING.md](docs/VIBE-CODING.md), [docs/BUILD-RELEASE.md](docs/BUILD-RELEASE.md) and the living handoff page [docs/STATUS.md](docs/STATUS.md).

## Add a Playlist

### Xtream Codes Login

1. Open **+ Playlist**.
2. Select **Xtream login**.
3. Enter:
   - Server URL, for example `http://server.example:8080`
   - Username
   - Password
4. Select a Player User-Agent or leave **Auto** enabled.
5. Click **Load**.

The app first uses `player_api.php`. If the server only provides M3U export and nothing is saved yet, it falls back to `/get.php`. Once a catalog is saved, background refreshes use `player_api.php` only and never replace it with a playlist; press **Load** to switch on purpose.

### M3U/M3U8 URL

1. Open **+ Playlist**.
2. Select **M3U link**.
3. Paste the playlist URL.
4. Click **Load**.

An Xtream `/get.php` URL can be detected and converted to Player API loading when credentials are included in the URL.

### Local M3U File

1. Open **+ Playlist**.
2. Select **File**.
3. Choose an `.m3u`, `.m3u8`, or `.txt` file.
4. Click **Load**.

## Remote Controller & Keyboard Shortcuts

### LG Smart TV Remote (Magic Remote & Conventional Remote)

When **TV Mode** is active (enabled by default on LG webOS / Smart TVs and toggleable anytime in **Settings**):

| Remote Button | Action |
|---|---|
| `D-Pad Up / Down / Left / Right` | Navigate 5-way focus across the left rail, hero banner, category chips, poster carousels/grid, player frame, dialogs, and virtual keyboard (`Left` from the first poster returns to the rail) |
| `Left / Right` (in Fullscreen) | Continuously scrub backward / forward along the **Fullscreen Timeline Bar** (with burst acceleration: `10s` → `20s` → `30s` → `60s`) without jumping onto the control buttons |
| `Down / Up` (in Fullscreen) | Move between the **Fullscreen Timeline Bar** and the **Fullscreen Control Buttons** (`Play` / `Pause`, `-10s`, `+10s`, `Next episode` while a series episode with a following one plays, `Subtitles`, `Start over`, `Minimize`) |
| `OK / Enter (Wheel Click)` | Activate focused item, open **On-Screen Virtual Keyboard** on inputs, open **TV Option Picker** on dropdowns, enter Fullscreen on the video frame, or pause/resume & show the **Fullscreen Control Bar** in Fullscreen |
| `BACK` (`Keycode 461` / `Escape`) | Close Virtual Keyboard / Option Picker / Dialogs, exit Fullscreen, return from Series episode view, close the active player to return to the full-screen catalog, or prompt to exit to webOS Home |
| `🔴 Red Button` (`403`) | Add / remove the focused or currently playing item to **♥ Favorites** (or **Delete** when inside the Virtual Keyboard) |
| `🟢 Green Button` (`404`) | Focus **Search** and open the **On-Screen Virtual Keyboard** (or **Done / Submit** when inside the Virtual Keyboard) |
| `🟡 Yellow Button` (`405`) | Open **CC Subtitles** dialog (or **Insert Space** when inside the Virtual Keyboard) |
| `🔵 Blue Button` (`406`) | Cycle library sections (**History** → **Movies** → **Series** → **Channels**) (or **Switch EN / العربية** when inside the Virtual Keyboard) |
| `Channel Up / Down` (`427` / `428`, `PageUp` / `PageDown`) | Switch to the previous / next channel or item (or toggle **Shift / Symbols** inside the Virtual Keyboard) |
| `Play` (`415`) / `Pause` (`19`) / `Stop` (`413`) | Control stream playback directly |
| `Rewind` (`412`) / `Fast-Forward` (`417`) | Seek backward / forward 10 seconds (or **Clear All** inside the Virtual Keyboard on `Rewind`) |
| `Magic Remote Pointer & Wheel` | Point, hover, click, scrub the timeline bar, and scroll lists |

### On-Screen Virtual Keyboard & TV Option Picker

- Selecting any text, search, URL, password, or number field with `OK / Enter` (or clicking the keyboard icon button next to an input) opens the **On-Screen Virtual Keyboard**.
- Includes **IPTV Quick-Insert chips** (`http://hydratv.pro:2095`, `http://`, `https://`, `:2095`, `:8080`, `:80`, `.m3u8`, `.m3u`, `.com`, `/`, `:`, etc.) for fast playlist and Xtream server entry with a remote controller.
- Supports **English (`abc` / `ABC`)**, **Symbols (`#+=`)**, **Arabic (`العربية`)**, and **Numeric Keypad** layouts, plus password visibility toggle (`Show/Hide`), remote color button shortcuts (`Red` Delete, `Green` Done, `Yellow` Space, `Blue` Language), and native **TV IME** handoff.
- All icons use crisp inline vector SVGs so no missing-glyph boxes appear on webOS TV fonts.
- Selecting any dropdown (`<select>`) in TV Mode opens a remote-navigable **TV Option Picker** modal.

### Desktop Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Left Arrow` | Rewind the current VOD item 10 seconds (in Fullscreen or when TV Mode is off) |
| `Right Arrow` | Forward the current VOD item 10 seconds (in Fullscreen or when TV Mode is off) |
| `Up Arrow` | Increase volume by 5 percent (in Fullscreen or when TV Mode is off) |
| `Down Arrow` | Decrease volume by 5 percent (in Fullscreen or when TV Mode is off) |
| `M` | Mute or unmute |
| `N` | Play the next episode of the series being watched (also the keyboard's Next-track key) |
| `Space` | Play or pause |
| `/` | Focus search (opens On-Screen Keyboard when TV Mode is on) |
| `F` or `F11` | Enter or exit fullscreen |
| `C` | Open subtitle settings or toggle loaded subtitles |
| `[` | Move subtitles earlier by 0.5 seconds |
| `]` | Move subtitles later by 0.5 seconds |
| `Backspace` / `Escape` | Close active dialog/keyboard, exit fullscreen, or return from open series episode list |
| `PageUp` / `PageDown` | Switch to the previous / next item in the current list |
| `F12` or `Ctrl+Shift+I` | Open Electron DevTools |

## Subtitle Controls

Open the subtitle panel by clicking **CC Subtitles** or pressing `C`.

1. Enter a title or IMDb ID.
2. Select **Movie** or **Series**.
3. Enter a season and episode for series content.
4. Select a language or use **All Languages**.
5. Search and select an available subtitle.

Within the subtitle panel you can:

- Load local subtitle files.
- Change subtitle font size.
- Change text and background colors.
- Choose a colored box, dim box, solid box, or outline-only style.
- Shift subtitle timing earlier or later.
- Translate the active track to another supported language.
- Toggle the active subtitle track off and on.

Subtitle search and translation use external online services. Network restrictions or a provider's availability can affect results.

## Logging and Diagnostics

Click **Logs** to open the in-app log viewer.

The log viewer includes:

- Playlist and API request results.
- HTTP status codes and redirects.
- Xtream authentication status.
- User-Agent selection.
- Cloudflare and server response headers.
- Subtitle search and loading results.
- Playback and VOD errors.
- Request details with credentials masked: passwords, user names in URLs (`?username=&password=`, `/live/<user>/<pass>/...`, `user:pass@host`), tokens, `Authorization` and `Cookie` headers.

The desktop app also writes a log file to:

- **Windows:** `%APPDATA%\Streamline\logs\streamline.log`
- **macOS:** `~/Library/Application Support/Streamline/logs/streamline.log`
- **Linux:** `~/.config/Streamline/logs/streamline.log`

Use **Show Log File**, **Copy**, or **Clear** in the log dialog to export or reset log entries.

## Local Data and Multi-Layer Cache

The app uses a **Stale-While-Revalidate** multi-layer cache (`localStorage` + `IndexedDB` + Electron disk cache) for instant startup:

- **0ms Synchronous Fast-Boot (`localStorage` `fastBootV1`)**: Renders the default movies (`2026 Arabic | عربي` & `Top 100 IMDB`) on the very first frame before async storage or network requests finish.
- **Full-Capacity `IndexedDB` Cache (`catalogV3`)**: Stores the complete Live Channels, Movies, and Series catalog plus session metadata on LG webOS TV and browsers without hitting the 5 MB `localStorage` quota.
- **Persistent Series & Subtitle Cache (`idbCache`)**: Caches series episodes (`seriesEps:*`), IMDb title lookups (`subCm:*`), OpenSubtitles search results (`subSearch:*`), and parsed subtitle cues (`subCues:*`).
- **User Preferences & Watch State**: Favorites, selected theme, visual-effects mode, watch history, per-movie/episode resume timestamps, and saved login metadata.

How the cache is refreshed (the policy lives in `js/core/refresh.js`):

- A background refresh runs at start-up (and when the connection returns) only if the saved catalog is older than 4 hours, is just a snapshot, or has lists the last refresh could not deliver; then it asks only for the lists that are due. Pressing **Load** always refreshes everything.
- A refresh that cannot load one list (a provider error, an HTML page, broken JSON) keeps what was cached for that list instead of emptying it, and does not ask the provider for that list again for 10 minutes, even across restarts.
- A saved catalog is never replaced in the background by a playlist from another source or login, and a background refresh never falls back to `/get.php` while something is saved. A saved M3U playlist is not refreshed in the background at all: press **Load** to refresh it.
- Movies and series keep the provider's *added* time, so the **NEW** badge can appear on recent titles.
- Damaged or wrongly typed saved settings are ignored and logged instead of stopping the app. When the browser storage is full the rebuildable caches are dropped first. When Android asks for memory back, the app releases only what it can rebuild (search index, remembered results, cached episode lists), never your catalog, favorites, history or progress.

Xtream session passwords in the desktop catalog cache are protected using Electron safe storage/Windows DPAPI when available. Password and stream credential values are masked in logs.

## Build for Distribution

Build for the operating system on which the command is running:

```powershell
npm run dist
```

Electron Builder outputs installers and packaged files in `dist/`.

### Windows

Creates:

- NSIS installer: `dist/Streamline Setup <version>.exe`
- Portable executable: `dist/Streamline <version>.exe`
- Unpacked application: `dist/win-unpacked/Streamline.exe`

Windows builds use [icon.ico](icon.ico) for the executable and installer icon.

### macOS

The package configuration creates a `.dmg` app package:

```bash
npm run dist
```

### Linux

The package configuration creates AppImage and Debian package targets:

```bash
npm run dist
```

Build native application packages on the target operating system. Do not reuse Windows build output for macOS or Linux.

### LG Smart TV (webOS `.ipk` Package & LAN TV Server)

Build the LG webOS TV app bundle and `.ipk` package:

```powershell
npm run build:lg
```

This generates:

- **Staged webOS app directory:** `dist/lg-webos/` (contains `appinfo.json`, `icon.png` 80x80, `largeIcon.png` 130x130, `index.html`, and bundled `vendor/hls.min.js` + `vendor/mpegts.js`).
- **Installable LG webOS package:** `dist/com.streamline.iptv_1.2.0_all.ipk` (uses `ares-package` when `@webos-tools/cli` is installed, or falls back to the built-in Node `.ipk` packager).

#### Running & Installing on LG Smart TV (webOS Developer Workflow)

1. **webOS TV Simulator / webOS Studio (VS Code Extension):**
   - Open `dist/lg-webos` in the **LG webOS TV Simulator** or **webOS Studio** VS Code extension.
2. **Real LG Smart TV (via Developer Mode App):**
   - Install **Developer Mode** from the LG Content Store on your TV, enable Developer Mode, and turn on **Key Server**.
   - Using **webOS Dev Manager** (desktop GUI) or **webOS CLI** (`@webos-tools/cli`), connect to your TV and install `dist/com.streamline.iptv_1.2.0_all.ipk`:
     ```powershell
     ares-install --device tv dist/com.streamline.iptv_1.2.0_all.ipk
     ares-launch --device tv com.streamline.iptv
     ```
3. **Optional LAN Smart TV Server & IPTV Proxy (`npm run tv-server` / `npm run tv-server:companion`):**
   - Start the LAN server on your PC:
     ```powershell
     npm run tv-server
     ```
   - Open the printed LAN URL (`http://<your-pc-ip>:8787`) directly in the LG TV Web Browser. That page and the server share an origin, so no extra setting is needed.
   - To use it from inside the webOS (or Android) app instead, enter the URL in **+ Playlist → TV Companion Proxy** (useful if your IPTV provider requires custom `User-Agent` spoofing (`IPTVSmartersPlayer`) or blocks cross-origin requests). The app calls the server from another origin, which the hardened proxy refuses by default, so start the companion variant:
     ```powershell
     npm run tv-server:companion
     ```
     It is the same server started with `--allow-cross-site`. Every option is a command-line flag and an environment variable (a flag wins), and `node server.js --help` lists them; the start-up banner prints which security mode is in force.
   - The proxy only forwards GET/HEAD requests, always refuses link-local and cloud-metadata addresses and itself, refuses loopback targets unless `--allow-loopback` (`PROXY_ALLOW_LOOPBACK=1`), and accepts only Host names of this PC (`--allowed-hosts=name,...` / `PROXY_ALLOWED_HOSTS` adds more). Use it on a network you trust.

### Code architecture

The UI is split into small files with explicit patterns so new platforms and features are additive:

- **Strategy**: `Platform.profile` (`js/platform.js`) describes what each platform does (which meta chips the hero shows, whether the browser's own `<video>` controls / the TV fullscreen bar / the HTML5 Fullscreen API are used, whether dialogs are modals or full-screen pages, whether the orientation is locked in fullscreen, how many cards a grid and a search may draw). `Platform.fx` chooses the rendering profile (`fx-lite`: no blur, flat shadows, short transitions) from the platform, the device memory and the Settings choice. Dialogs are shown by `DialogManager` as centered modals on desktop/TV and as **full-screen pages with a back bar on mobile**.
- **Chain of Responsibility**: every closable layer (keyboard, dialogs, fullscreen, series view, player, and on mobile the expanded-player-to-mini-bar step) registers a handler with `BackNavigator`; the first that applies consumes Back. On a phone the order is: dialogs, fullscreen, expanded player to mini bar, series page, then the docked bar closes; on TV and desktop: dialogs, fullscreen, series page, player.
- **Adapter**: `NativeBridge` hides Capacitor/native APIs (orientation lock, status bar, hardware back, app version, and a `playback` surface for the native media session and picture-in-picture) behind one interface.
- **Observer**: `Events` is a tiny pub/sub bus for decoupled features (e.g. `dialog:open`, `catalog:change`, `catalog:refresh-failed`, `theme:change`, `fx:change`, `net:online` / `net:offline`, and `memory:low` when Android asks for memory back). Late subscribers can pass `{replay:true}` to receive the latest payload immediately. The player announces itself with `player:open`, `player:status` (`loading` / `ready` / `error`), `player:pip` (the floating window opened or closed), `player:mini` (the in-app mini player docked or expanded) and `player:close`, and accepts the intents `player:retry`, `player:seek-to`, `player:set-fullscreen` and `player:enter-pip`, so UI layers never reach into playback code. The full catalogue is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#4-event-catalogue).
- **Data layer** (`js/core/*`, plain classic scripts that also load in Node): text and search folding, an LRU, never-throwing storage with a key registry, the M3U parser, catalog building and merging, the refresh policy, favorites/history/progress, the indexed search engine, subtitle parsing, memory-pressure policy and a credential redactor. They hold no DOM and are covered by unit tests; `js/app.js` keeps the state and the DOM.
- **Design system** (`styles/tokens.css`, `js/theme.js`, `js/ui-kit.js`): colours, sizes, radii and timings live in one token file with the TV and phone scales, the six themes are a registry plus token blocks (WCAG contrast is unit-tested), and shared markup (empty states, skeletons, badges, icons, poster placeholders) comes from `UI`. See [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md).
- **Safety net** (`js/safety-net.js`): uncaught errors become a log entry plus a small toast instead of a dead screen, a start-up failure shows a recovery card (Reload / Clear cached catalog / Reset settings), and going offline shows a banner and retries by itself when the connection is back.
- **Mobile UI** is YouTube-style (top bar with search, chip row, thumbnail feed, watch page, bottom navigation). The hero is a compact card (small poster, two-line title, one rating/year line, Play and ♥). Every bar shares one side gutter (`--m-pad` in `styles/mobile.css`). Held sideways, the catalog grid fills the width (about six poster columns on a phone instead of two). The status-bar icons follow the colour painted behind them (`NativeBridge.setStatusBarBackdrop`: black on the watch page, the theme background elsewhere, so they stay legible in every theme), and the top bar leaves a solid band behind the status bar when it slides away on scroll. **Settings** is a full-screen page of grouped cards: a playlist summary (connected server plus movie/series/channel counts, fed by the `catalog:change` event), an app-theme picker with a miniature preview per theme, a support row for the logs, and the installed app version (read through `NativeBridge.appVersion()`). All of its styles are scoped to `body.mobile` in `styles/mobile.css` and its behaviour lives in `js/mobile.js`, which exits immediately on desktop/TV.
- **Mobile player** (`js/mobile-player.js`): the watch page is just the video with its title underneath (the app header is hidden there). The controls are drawn **inside the video frame**: minimize chevron (✕ on a failed stream), episodes, start over, subtitles, picture-in-picture (Android) and ♥ along the top; rewind 10 s, play/pause and forward 10 s in the middle (a spinner replaces them while loading); time, fullscreen and a draggable progress bar (or a LIVE badge) along the bottom. Tap the picture to show or hide the controls (they fade out 3.5 s after playback starts), double-tap the left/right third to skip ∓10 s (keep tapping to keep skipping), and turn the phone sideways to enter fullscreen (turning it back leaves it; the check needs a rotated *screen*, so the landscape-shaped picture-in-picture window does not trigger it). A failed stream shows a card with **Try again** and **Close** (only **Close** when the device cannot open the file format at all, e.g. `.mkv` in a browser built without Matroska). Movie files (`.mp4`/`.mkv`/`.avi`...) are played natively and never sent through hls.js, so a failure is reported within a second or two. The overlay only mirrors and presses the app's own action buttons and `player:*` events, so playback logic stays in `js/app.js`; the TV and desktop players are untouched.
- **In-app mini player** (`MiniPlayer` in `js/mobile-player.js`, styles in the `body.mini` block of `styles/mobile.css`): drag the picture down (or tap the chevron) and it shrinks into a 60 px bar docked right above the bottom navigation, showing the title, play/pause and ✕ while the catalog stays usable behind it. The same `<video>` element is re-laid out with `body.mini` (it is never moved or re-created, so playback never glitches) and the move is a FLIP animation (Web Animations API) that follows the finger: a drag past ~30 % of the picture height, or a quick flick, docks it; anything shorter springs back. Swiping the picture **up** goes fullscreen, and swiping it **down** in fullscreen comes back to the page. Tap the bar or swipe it up to expand, ✕ to stop. **Back** peels one layer at a time (expanded player → mini bar, then the series page behind it if one is open, then the docked bar closes, then exit; a failed stream closes at once); picking another title or a playback error expands it again (turning the phone sideways leaves it docked), and Home still floats it as the system picture-in-picture window (the mini bar is hidden there and returns afterwards). The status bar treats it like browsing (`StatusBarTone` listens to `player:mini`). Every mini rule is scoped to `body.mobile:not(.pip)`, so the TV and desktop players are untouched.
- **Background playback and picture-in-picture** (Android; `PlaybackSession` in `js/mobile.js`, native side in `android/app/src/main/java/com/streamline/iptv/`): once a title actually plays, the web app mirrors it through the `Playback` Capacitor plugin into a native **media session**: a foreground service (`PlaybackService`) with a media notification and the lock-screen, headset and Bluetooth controls (play/pause, ±10 s, seek and stop; live channels cannot seek). It also arms **picture-in-picture** (`PictureInPicture`): pressing Home while a title plays floats the whole app as a small window (by itself on Android 12+, through `onUserLeaveHint` on older versions) and the page shows only the picture (`body.pip`). The window carries rewind / play-pause / forward buttons, and the player's PiP button enters it on demand. All native buttons come back as one `action` event (`MediaActions`) and are turned into presses of the app's own buttons. The Android WebView pauses a playing `<video>` as soon as the page is hidden (app left, PiP window closed, screen off) and may do so again a moment after the first resume, so `PlaybackSession.carryOnInBackground` resumes a title that was playing, a few tries inside 10 s; a pause the user asked for (notification, lock screen, headset) is respected, and the session ends with the player, a failure or the end of the title. The WebView already manages audio focus itself (a call or another media app pauses it), so none is requested natively: a second request makes the WebView lose focus and pause itself. The notification permission (Android 13+) is asked once, with the first playback; without it everything works except the notification.
- **Playback supervisor** (`js/app.js`, `SUPERVISOR`): every stream must end up playing or in an error card, never an endless spinner. A start timeout (45 s) and a stall timeout (30 s of unbroken buffering) end hung streams, hls.js gets two `recoverMediaError()` attempts before the engine is abandoned, and every `<video>` error goes through one listener that either hands over to the next engine (still starting) or shows the error card (already playing). Before the card appears a failed stream is **asked for again** (`RECONNECT`): 5 attempts, 3 s apart, each resuming at the position where it stopped ("Connection lost. Reconnecting (attempt 2 of 5)..."); a stream that then plays for 10 s earns a fresh set, a stream that is gone (HTTP 404), a server asking for patience (429), an unsupported format and being offline are not retried this way, and closing the player, zapping or choosing another title cancels the attempt that is waiting. Movie files (`.mp4`/`.mkv`/...) try only native playback and mpegts.js, never hls.js. Every `play()` starts a new generation, so engine events, timers and library loads that belong to an older title drop out (zapping A → B → C always ends with exactly C playing). hls.js and mpegts.js (about 630 KB) are loaded the first time an engine needs them, so a movie never loads them.
- Force a platform for previews with `?mobile=1`, `?tv=1` or `?desktop=1`; `?lite=1` / `?lite=0` forces the rendering profile and `?theme=<key>` a theme.

### Android (Capacitor)

The Android app wraps the same `index.html` in a native WebView using [Capacitor](https://capacitorjs.com/). On a phone the UI switches to a **mobile layout** (`body.mobile`): search bar on top, bottom navigation bar, touch-scrollable poster rows, swipeable hero banner, native soft keyboard, and landscape lock in fullscreen. The Android **Back** gesture closes dialogs/fullscreen/player first and, at the root, moves the app to the background (the next launch is instant and shows the page as you left it). You can preview the layout in any browser with `index.html?mobile=1`. Fullscreen inside the app is the CSS one (Capacitor's WebView rejects the HTML5 Fullscreen API): the status bar is hidden and the screen is locked to landscape while it is on.

**Browsing while something plays:** drag the picture down (or tap the chevron) and it docks as a mini bar above the bottom navigation; tap it or swipe it up to bring the picture back. Swipe the picture up for fullscreen, and down to leave it.

**Leaving the app while something plays:** press Home and it keeps going as a small floating window (picture-in-picture), with rewind / play-pause / forward on the window. Close the window with its ✕ (or turn the screen off) and the sound carries on in the background, controlled from the notification, the media panel or a headset; stop it with the ✕ in the media panel or by closing the player in the app. The first playback asks once for the notification permission (Android 13+).

**Start-up and recovery:** the app opens with the brand splash and the page's own background colour, so there is no white flash. If the WebView's renderer process crashes or is killed for memory, the app rebuilds it from the cached catalog (and ends quietly instead of looping if it keeps failing: the fourth loss within a minute); when Android asks for memory back the app releases its rebuildable caches. App data is excluded from Android backups and device transfers because the WebView storage holds the playlist login.

Requirements: Node.js 22+, JDK 21 and the Android SDK (Platform 36). Android Studio installs the JDK and SDK for you.

```powershell
npm install
npm run android:sync      # stages www/ and runs "cap sync android" (creates android/ on first run)
npm run android:open      # opens the project in Android Studio -> Run, or Build > Build APK(s)
```

Command-line debug APK (JDK 21 on `JAVA_HOME`, `ANDROID_HOME` pointing at the SDK with Platform 36 + build-tools 36.0.0; the first run downloads Gradle and the dependencies and takes about 5 minutes): `node build-android.js; cd android; .\gradlew assembleDebug` → `android\app\build\outputs\apk\debug\app-debug.apk` (about 4 MB, versionName 1.2.0, signed with the debug key). A shrunk release build (R8, resource shrinking) for local checks: `node tests/android/release.js` (signed with the debug key; a published APK needs its own signing key). To install the debug APK, copy it to the phone and allow **Install unknown apps** for your file manager, or run `adb install -r app-debug.apk` with USB debugging on.

Notes: the app is configured for cleartext HTTP (most IPTV servers are plain HTTP) and uses Capacitor's native HTTP layer so Xtream requests are not blocked by CORS.

#### Testing the mobile app

Four levels, from quickest to most complete:

1. **Desktop browser preview (no install).** Open `index.html?mobile=1` in Chrome/Edge, or start `npm run tv-server` and open `http://localhost:8787/?mobile=1` (that URL only responds while the server is running, and it also routes requests through the CORS-free proxy). Press `F12`, toggle the device toolbar (`Ctrl+Shift+M`) and pick a phone. This checks layout, touch gestures (swipe the hero, scroll the feed) and the full-screen dialog pages. It does not exercise the native Back button, landscape lock or native HTTP. Use a real Chrome or Edge for playback: most IPTV movies are `.mkv` (H.264 + AAC), which Chrome, Edge, Electron and the Android WebView open natively, while embedded preview browsers (such as the VS Code Simple Browser), Firefox and Safari cannot and answer "This device can't play MKV files".
2. **Real phone over Wi-Fi (no Android Studio).** On the PC run `npm run tv-server`, then open the printed `http://<pc-ip>:8787` in the phone's browser (same Wi-Fi). A phone user agent selects the mobile UI automatically, and the server's `/proxy` is used automatically, so CORS and `User-Agent` restrictions do not get in the way. Add your login with the profile button (top right) → **+ Playlist / Server**.
3. **Android emulator or device (the real app).**
   - `npm run android:sync`, then `npm run android:open` and press **Run** in Android Studio (pick an emulator from Device Manager, or a phone with USB debugging enabled). Or, with a device/emulator attached: `npx cap run android`.
   - Inspect the running WebView from desktop Chrome at `chrome://inspect/#devices`; read native logs with `adb logcat`.
   - Re-run `npm run android:sync` after every change to `index.html`, `js/` or `styles/`, and rebuild the APK after any change under `android/`.
   - A freshly started app rejects a scripted `video.play()` until the first real touch (the browser autoplay policy); when driving the emulator from a script, start playback with `adb shell input tap` rather than a script click. Rotate an emulator that has auto-rotate on with `adb emu rotate`.
4. **Automated.** `node tests/e2e/run.js --profile mobile` drives the mobile layout in Chrome against the built-in mock provider (bottom navigation, hero swipe, mini player, Back chain, landscape). On an emulator or phone, `node tests/android/run.js list` shows the on-device scenarios (cold start and launch frames, memory, huge catalogs, renderer crashes, media notification and service, native HTTP). See [docs/ANDROID.md](docs/ANDROID.md) and [docs/TESTING.md](docs/TESTING.md).

What to check on a real device: Xtream login over plain HTTP; inline playback with the controls inside the video (tap to show/hide, double-tap to skip ±10 s, drag the progress bar, ♥ and CC); fullscreen via the button and by turning the phone sideways (status bar hidden, back to portrait on rotate-back, six poster columns in the landscape catalog); dragging the picture down into the mini bar (short drag springs back, long drag docks, tap or swipe up expands, ✕ stops) and Android Back stepping expanded → mini → (series page) → closed; Android Back closing the settings page, fullscreen, series and player in turn before exiting; the soft keyboard not covering the search box; the notch/status-bar safe areas (clock and icons readable on every theme and after a rotation, never drawn over the chips); swiping the hero; the top bar hiding while scrolling; Home while playing (floating window with working rewind / pause / forward, tap to expand), closing that window and turning the screen off (sound continues, notification and media panel control it, ✕ stops it). If the catalog loads but streams do not play inside the app, try `"CapacitorHttp": { "enabled": false }` in `capacitor.config.json` and sync again (the Xtream API then needs CORS or the proxy).

## Project Structure

```text
streamline-desktop/
|-- README.md                Project documentation
|-- AGENTS.md                Entry point for AI coding agents and contributors
|-- docs/                    ARCHITECTURE, DESIGN-SYSTEM, TESTING, ANDROID, PERFORMANCE, STATUS, VIBE-CODING, BUILD-RELEASE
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
|-- js/core/                 Data layer (text, lru, storage, m3u, catalog, refresh, library, search, subtitles, memory, redact)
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

## Troubleshooting

### The playlist login shows `403 Forbidden`

- Check whether the server URL includes an incorrect protocol or extra path.
- Try the `Auto` Player User-Agent setting.
- Confirm the account is Active.
- Confirm that the account has remaining maximum connections.
- Check the **Logs** view for Cloudflare/WAF or server response details.
- Try both HTTP and HTTPS if the IPTV provider supports it.

### No movies or series are shown

- Confirm that the Xtream account exposes `get_vod_streams`, `get_series`, or category APIs.
- Reconnect with **Sync Channels, Movies & Series**.
- Confirm that the server is returning valid JSON or valid M3U playlists.
- Check **Logs** for request failures or non-JSON responses.

### A stream has no video or hangs while loading

- Use another playback format or try an alternate stream URL.
- Check whether the source is offline or has reached its connection limit.
- Test an M3U URL directly from its provider.
- Use the **Logs** dialog to inspect HLS, MPEG-TS, redirect, or HTTP errors.
- Loading status clears once the stream emits loaded/playing events or shows a playback error.

### Subtitles do not appear

- Confirm a subtitle was selected and that the **CC** button shows the subtitle name.
- Press `C` to toggle subtitles on or off.
- Try another language or subtitle release.
- Check that the movie/episode title or IMDb ID resolves correctly.
- Use `[` and `]` to adjust subtitle timing.
- Try the subtitle outline-only or a brighter text color if the subtitle is difficult to see.
- Load a local `.srt`, `.vtt`, or `.ass` file using **Load .srt/.vtt/.ass File**.
- Use **Logs** if an online subtitle request or download fails.

### The app shows "Streamline hit a problem while starting"

The start-up guard caught a failure (or the app did not finish starting within 25 seconds). Your logins, favorites and history are safe. Press **Reload**; if it keeps happening press **Clear cached catalog** (it removes only the cached playlist snapshots and the cache database, then the playlist is downloaded again) or **Reset settings** (it removes only preferences such as theme, effects mode, subtitle look and volume). Details are in **Logs**.

### A list is missing after a refresh, or "Could not load Live TV." appears

The provider did not deliver that list (an error, an HTML page or broken JSON). The app keeps what it had saved for that list and asks again at a later start, no sooner than 10 minutes after the failure. If the provider is down altogether, the saved catalog stays on screen ("Could not refresh, showing saved list" in **Logs**); a background refresh never replaces it with a `/get.php` playlist, and a saved M3U playlist is not refreshed in the background at all. Check **Logs** for the HTTP status and press **Load** (or **Sync Channels, Movies & Series**) to ask at once.

### TV Companion Proxy answers 403 `Proxy refused`

The companion server refuses callers from another origin by default. Start it with `npm run tv-server:companion` (the same server with `--allow-cross-site`; see "Optional LAN Smart TV Server & IPTV Proxy"). `--allow-loopback` allows a provider on the same PC and `--allowed-hosts=<name>` an unusual host name; the **TV Companion Proxy** field accepts `http://192.168.1.100:8787` (a missing `http://` is added, a pasted `/proxy` tail is removed).

### Installer or application uses the old icon or build

Run the newly built installer or replace the shortcut target with the newest executable.
The source icon is [icon.ico](icon.ico).

## Security and Privacy

- Credentials are masked in every log line by one shared redactor (passwords and user names in URLs, tokens, `Authorization`/`Cookie` headers) and are encoded/DPAPI-protected in the desktop catalog cache when safe storage is available.
- The app does not upload your catalog or credentials to a remote service.
- The LAN proxy (`npm run tv-server`) only serves an allow-list of app files, forwards GET/HEAD requests, refuses link-local, cloud-metadata, loopback and its own address as targets (loopback only with `--allow-loopback`) and refuses cross-site callers unless you opt in with `--allow-cross-site` (`npm run tv-server:companion`). Run it only on a network you trust.
- Android: the WebView storage keeps the playlist login, so app data is excluded from cloud backup, `adb backup` and device-to-device transfer.
- Subtitle title searches are sent to the public subtitle/metadata providers used to identify matches.
- Only locally cached favorites, history, progress, preferences, and catalog/session metadata are stored.
- The app should only be used with content and IPTV services you are authorized to access.

## License

No license is currently specified in this repository. Add a license before publishing or distributing third-party builds.
