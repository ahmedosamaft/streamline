# Streamline Desktop & LG Smart TV (webOS)

Streamline is a modern IPTV player for Windows, macOS, Linux, and **LG Smart TVs (webOS)**. It organizes live television, movies, and series, supports Xtream Codes and M3U playlists, saves viewing progress, includes online subtitle search, and features full **Smart TV remote controller (5-way D-Pad + Magic Remote) navigation** with a built-in **On-Screen Virtual Keyboard**.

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
- **Exact-Match-First Search Ranking**: Exact title matches are ranked first, followed by prefix matches, whole-word phrase matches, and remaining matches.
- **Arabic Smart Alef Expansion**: Searching for an Arabic word containing `"ا"` at a non-initial position (`index > 0`) automatically searches for `"ا"`, `"أ"`, and `"إ"` variants and deduplicates results by item ID.
- **1-Second Search Debounce**: Waits 1 second after typing before filtering so you can comfortably enter multi-word queries on a TV remote (or filters immediately when pressing **Green / ✓ Done** on the virtual keyboard).
- **Streaming-App Home Layout**: A slim left navigation rail (Search, History, Movies, Series, Channels, Settings) sits beside a full-width home screen with a **hero banner** (blurred artwork, rating/year/category chips, a **Play** button and an icon-only **♥** favorite button, auto-rotating through 5 random picks) followed by horizontal **poster carousels** (Continue Watching, My Favorites, then one row per category). Focused posters zoom with an accent ring; choosing a category chip switches to a poster grid.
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

- Six visual themes:
  - YouTube Dark
  - YouTube Light
  - Netflix
  - Twitch
  - Spotify
  - Ocean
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
| `Down / Up` (in Fullscreen) | Move between the **Fullscreen Timeline Bar** and the **Fullscreen Control Buttons** (`Play/Pause`, `10s`, `CC Subtitles`, `Start Over`, `Minimize`) |
| `OK / Enter (Wheel Click)` | Activate focused item, open **On-Screen Virtual Keyboard** on inputs, open **TV Option Picker** on dropdowns, enter Fullscreen on the video frame, or pause/resume & show the **Fullscreen Control Bar** in Fullscreen |
| `BACK` (`Keycode 461` / `Escape`) | Close Virtual Keyboard / Option Picker / Dialogs, exit Fullscreen, return from Series episode view, close the active player to return to the full-screen catalog, or prompt to exit to webOS Home |
| `🔴 Red Button` (`403`) | Add / remove the focused or currently playing item to **♥ Favorites** (or **Delete** when inside the Virtual Keyboard) |
| `🟢 Green Button` (`404`) | Focus **Search** and open the **On-Screen Virtual Keyboard** (or **✓ Done / Submit** when inside the Virtual Keyboard) |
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
- Password-redacted request details.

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
- **User Preferences & Watch State**: Favorites, selected theme, watch history, per-movie/episode resume timestamps, and saved login metadata.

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
3. **Optional LAN Smart TV Server & IPTV Proxy (`npm run tv-server`):**
   - Start the companion server on your PC:
     ```powershell
     npm run tv-server
     ```
   - Open the printed LAN URL (`http://<your-pc-ip>:8787`) directly in the LG TV Web Browser, or enter it in **+ Playlist → TV Companion Proxy** inside the webOS app if your IPTV provider requires custom `User-Agent` spoofing (`IPTVSmartersPlayer`) or blocks cross-origin requests.

### Code architecture

The UI is split into small files with explicit patterns so new platforms and features are additive:

- **Strategy**: `Platform.profile` (`js/platform.js`) describes what each platform does (D-pad navigation, on-screen keyboard, dialog presentation, which meta chips the hero shows, whether the browser's own `<video>` controls / the TV fullscreen bar / the HTML5 Fullscreen API are used). Dialogs are shown by `DialogManager` as centered modals on desktop/TV and as **full-screen pages with a back bar on mobile**.
- **Chain of Responsibility**: every closable layer (keyboard, dialogs, fullscreen, series view, player) registers a handler with `BackNavigator`; the first that applies consumes Back.
- **Adapter**: `NativeBridge` hides Capacitor/native APIs (orientation lock, status bar, hardware back, app version, and a `playback` surface for the native media session and picture-in-picture) behind one interface.
- **Observer**: `Events` is a tiny pub/sub bus for decoupled features (e.g. `dialog:open`, `catalog:change`, `theme:change`). Late subscribers can pass `{replay:true}` to receive the latest payload immediately. The player announces itself with `player:open`, `player:status` (`loading` / `ready` / `error`), `player:pip` (the floating window opened or closed), `player:mini` (the in-app mini player docked or expanded) and `player:close`, and accepts the intents `player:retry`, `player:seek-to`, `player:set-fullscreen` and `player:enter-pip`, so UI layers never reach into playback code.
- **Mobile UI** is YouTube-style (top bar with search, chip row, thumbnail feed, watch page, bottom navigation). The hero is a compact card (small poster, two-line title, one rating/year line, Play and ♥). Every bar shares one side gutter (`--m-pad` in `styles/mobile.css`). Held sideways, the catalog grid fills the width (about six poster columns on a phone instead of two). The status-bar icons follow the colour painted behind them (`NativeBridge.setStatusBarBackdrop`: black on the watch page, the theme background elsewhere, so they stay legible in every theme), and the top bar leaves a solid band behind the status bar when it slides away on scroll. **Settings** is a full-screen page of grouped cards: a playlist summary (connected server plus movie/series/channel counts, fed by the `catalog:change` event), an app-theme picker with a miniature preview per theme, a support row for the logs, and the installed app version (read through `NativeBridge.appVersion()`). All of its styles are scoped to `body.mobile` in `styles/mobile.css` and its behaviour lives in `js/mobile.js`, which exits immediately on desktop/TV.
- **Mobile player** (`js/mobile-player.js`): the watch page is just the video with its title underneath (the app header is hidden there). The controls are drawn **inside the video frame**: minimize chevron (✕ on a failed stream), episodes, start over, subtitles, picture-in-picture (Android) and ♥ along the top; rewind 10 s, play/pause and forward 10 s in the middle (a spinner replaces them while loading); time, fullscreen and a draggable progress bar (or a LIVE badge) along the bottom. Tap the picture to show or hide the controls (they fade out 3.5 s after playback starts), double-tap the left/right third to skip ∓10 s (keep tapping to keep skipping), and turn the phone sideways to enter fullscreen (turning it back leaves it; the check needs a rotated *screen*, so the landscape-shaped picture-in-picture window does not trigger it). A failed stream shows a card with **Try again** and **Close** (only **Close** when the device cannot open the file format at all, e.g. `.mkv` in a browser built without Matroska). Movie files (`.mp4`/`.mkv`/`.avi`...) are played natively and never sent through hls.js, so a failure is reported within a second or two. The overlay only mirrors and presses the app's own action buttons and `player:*` events, so playback logic stays in `js/app.js`; the TV and desktop players are untouched.
- **In-app mini player** (`MiniPlayer` in `js/mobile-player.js`, styles in the `body.mini` block of `styles/mobile.css`): drag the picture down (or tap the chevron) and it shrinks into a 60 px bar docked right above the bottom navigation, showing the title, play/pause and ✕ while the catalog stays usable behind it. The same `<video>` element is re-laid out with `body.mini` (it is never moved or re-created, so playback never glitches) and the move is a FLIP animation (Web Animations API) that follows the finger: a drag past ~30 % of the picture height, or a quick flick, docks it; anything shorter springs back. Tap the bar or swipe it up to expand, ✕ to stop. **Back** peels one layer at a time (expanded → mini → closed → exit); picking another title or a playback error expands it again (turning the phone sideways leaves it docked), and Home still floats it as the system picture-in-picture window (the mini bar is hidden there and returns afterwards). The status bar treats it like browsing (`StatusBarTone` listens to `player:mini`). Every mini rule is scoped to `body.mobile:not(.pip)`, so the TV and desktop players are untouched.
- **Background playback and picture-in-picture** (Android; `PlaybackSession` in `js/mobile.js`, native side in `android/app/src/main/java/com/streamline/iptv/`): once a title actually plays, the web app mirrors it through the `Playback` Capacitor plugin into a native **media session**: a foreground service (`PlaybackService`) with a media notification and the lock-screen, headset and Bluetooth controls (play/pause, ±10 s, seek and stop; live channels cannot seek). It also arms **picture-in-picture** (`PictureInPicture`): pressing Home while a title plays floats the whole app as a small window (by itself on Android 12+, through `onUserLeaveHint` on older versions) and the page shows only the picture (`body.pip`). The window carries rewind / play-pause / forward buttons, and the player's PiP button enters it on demand. All native buttons come back as one `action` event (`MediaActions`) and are turned into presses of the app's own buttons. The Android WebView pauses a playing `<video>` as soon as the page is hidden (app left, PiP window closed, screen off) and may do so again a moment after the first resume, so `PlaybackSession.carryOnInBackground` resumes a title that was playing, a few tries inside 10 s; a pause the user asked for (notification, lock screen, headset) is respected, and the session ends with the player, a failure or the end of the title. The WebView already manages audio focus itself (a call or another media app pauses it), so none is requested natively: a second request makes the WebView lose focus and pause itself. The notification permission (Android 13+) is asked once, with the first playback; without it everything works except the notification.
- **Playback supervisor** (`js/app.js`, `SUPERVISOR`): every stream must end up playing or in an error card, never an endless spinner. A start timeout (45 s) and a stall timeout (30 s of unbroken buffering) end hung streams, hls.js gets two `recoverMediaError()` attempts before the engine is abandoned, and every `<video>` error goes through one listener that either hands over to the next engine (still starting) or shows the error card (already playing). Movie files (`.mp4`/`.mkv`/...) try only native playback and mpegts.js, never hls.js.
- Force a platform for previews with `?mobile=1`, `?tv=1` or `?desktop=1`.

### Android (Capacitor)

The Android app wraps the same `index.html` in a native WebView using [Capacitor](https://capacitorjs.com/). On a phone the UI switches to a **mobile layout** (`body.mobile`): search bar on top, bottom navigation bar, touch-scrollable poster rows, swipeable hero banner, native soft keyboard, and landscape lock in fullscreen. The Android **Back** gesture closes dialogs/fullscreen/player first and exits at the root. You can preview the layout in any browser with `index.html?mobile=1`. Fullscreen inside the app is the CSS one (Capacitor's WebView rejects the HTML5 Fullscreen API): the status bar is hidden and the screen is locked to landscape while it is on.

**Browsing while something plays:** drag the picture down (or tap the chevron) and it docks as a mini bar above the bottom navigation; tap it or swipe it up to bring the picture back.

**Leaving the app while something plays:** press Home and it keeps going as a small floating window (picture-in-picture), with rewind / play-pause / forward on the window. Close the window with its ✕ (or turn the screen off) and the sound carries on in the background, controlled from the notification, the media panel or a headset; stop it with the ✕ in the media panel or by closing the player in the app. The first playback asks once for the notification permission (Android 13+).

Requirements: Node.js 22+, JDK 21 and the Android SDK (Platform 36). Android Studio installs the JDK and SDK for you.

```powershell
npm install
npm run android:sync      # stages www/ and runs "cap sync android" (creates android/ on first run)
npm run android:open      # opens the project in Android Studio -> Run, or Build > Build APK(s)
```

Command-line debug APK (JDK 21 on `JAVA_HOME`, `ANDROID_HOME` pointing at the SDK with Platform 36 + build-tools 36.0.0; the first run downloads Gradle and the dependencies and takes about 5 minutes): `node build-android.js; cd android; .\gradlew assembleDebug` → `android\app\build\outputs\apk\debug\app-debug.apk` (about 4 MB, versionName 1.2.0, signed with the debug key). To install it, copy it to the phone and allow **Install unknown apps** for your file manager, or run `adb install -r app-debug.apk` with USB debugging on.

Notes: the app is configured for cleartext HTTP (most IPTV servers are plain HTTP) and uses Capacitor's native HTTP layer so Xtream requests are not blocked by CORS.

#### Testing the mobile app

Three levels, from quickest to most complete:

1. **Desktop browser preview (no install).** Open `index.html?mobile=1` in Chrome/Edge, or start `npm run tv-server` and open `http://localhost:8787/?mobile=1` (that URL only responds while the server is running, and it also routes requests through the CORS-free proxy). Press `F12`, toggle the device toolbar (`Ctrl+Shift+M`) and pick a phone. This checks layout, touch gestures (swipe the hero, scroll the feed) and the full-screen dialog pages. It does not exercise the native Back button, landscape lock or native HTTP. Use a real Chrome or Edge for playback: most IPTV movies are `.mkv` (H.264 + AAC), which Chrome, Edge, Electron and the Android WebView open natively, while embedded preview browsers (such as the VS Code Simple Browser), Firefox and Safari cannot and answer "This device can't play MKV files".
2. **Real phone over Wi-Fi (no Android Studio).** On the PC run `npm run tv-server`, then open the printed `http://<pc-ip>:8787` in the phone's browser (same Wi-Fi). A phone user agent selects the mobile UI automatically, and the server's `/proxy` is used automatically, so CORS and `User-Agent` restrictions do not get in the way. Add your login with the profile button (top right) → **+ Playlist / Server**.
3. **Android emulator or device (the real app).**
   - `npm run android:sync`, then `npm run android:open` and press **Run** in Android Studio (pick an emulator from Device Manager, or a phone with USB debugging enabled). Or, with a device/emulator attached: `npx cap run android`.
   - Inspect the running WebView from desktop Chrome at `chrome://inspect/#devices`; read native logs with `adb logcat`.
   - Re-run `npm run android:sync` after every change to `index.html`, `js/` or `styles/`, and rebuild the APK after any change under `android/`.
   - A freshly started app rejects a scripted `video.play()` until the first real touch (the browser autoplay policy); when driving the emulator from a script, start playback with `adb shell input tap` rather than a script click. Rotate an emulator that has auto-rotate on with `adb emu rotate`.

What to check on a real device: Xtream login over plain HTTP; inline playback with the controls inside the video (tap to show/hide, double-tap to skip ±10 s, drag the progress bar, ♥ and CC); fullscreen via the button and by turning the phone sideways (status bar hidden, back to portrait on rotate-back, six poster columns in the landscape catalog); dragging the picture down into the mini bar (short drag springs back, long drag docks, tap or swipe up expands, ✕ stops) and Android Back stepping expanded → mini → closed; Android Back closing the settings page, fullscreen, series and player in turn before exiting; the soft keyboard not covering the search box; the notch/status-bar safe areas (clock and icons readable on every theme and after a rotation, never drawn over the chips); swiping the hero; the top bar hiding while scrolling; Home while playing (floating window with working rewind / pause / forward, tap to expand), closing that window and turning the screen off (sound continues, notification and media panel control it, ✕ stops it). If the catalog loads but streams do not play inside the app, try `"CapacitorHttp": { "enabled": false }` in `capacitor.config.json` and sync again (the Xtream API then needs CORS or the proxy).

## Project Structure

```text
streamline-desktop/
|-- README.md                Project documentation
|-- appinfo.json             LG webOS TV application manifest
|-- build-lg-tv.js           LG webOS bundle and .ipk package builder
|-- build-android.js         Stages www/ and syncs it into the Capacitor Android project
|-- capacitor.config.json    Capacitor (Android) configuration
|-- android/                 Android Studio project (Capacitor). Hand-written code: java/com/streamline/iptv/ (Playback plugin, media service, picture-in-picture)

|-- server.js                LAN Smart TV web server and IPTV User-Agent/CORS proxy
|-- index.html               HTML markup only (loads the styles and scripts below)
|-- styles/app.css           Shared + desktop + TV styles (design tokens, components)
|-- styles/mobile.css        Mobile layout and full-screen dialog pages
|-- js/platform.js           Platform detection and capability profiles (desktop / tv / mobile)
|-- js/events.js             Publish/subscribe event bus
|-- js/native-bridge.js      Adapter over native shell features (Capacitor on Android, web fallback)
|-- js/dialogs.js            DialogManager: modal vs full-screen-page presentation strategies
|-- js/navigation.js         BackNavigator: prioritized chain of back handlers
|-- js/mobile.js             Mobile-only features: top bar, settings page, status-bar tone, background playback and picture-in-picture (exits early on desktop/TV)
|-- js/mobile-player.js      Mobile player controls drawn inside the video frame, plus the draggable in-app mini player (exits early on desktop/TV)
|-- js/app.js                Catalog, player, history, subtitles, TV navigation and virtual keyboard
|-- scripts/stage-web.js     Shared web-bundle staging for the LG webOS and Android builds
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

### Installer or application uses the old icon or build

Run the newly built installer or replace the shortcut target with the newest executable.
The source icon is [icon.ico](icon.ico).

## Security and Privacy

- Xtream passwords are masked in logs and encoded/DPAPI-protected in the catalog cache when safe storage is available.
- The app does not upload your catalog or credentials to a remote service.
- Subtitle title searches are sent to the public subtitle/metadata providers used to identify matches.
- Only locally cached favorites, history, progress, preferences, and catalog/session metadata are stored.
- The app should only be used with content and IPTV services you are authorized to access.

## License

No license is currently specified in this repository. Add a license before publishing or distributing third-party builds.
