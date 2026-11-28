# Streamline Desktop

Streamline Desktop is a modern IPTV player for Windows, macOS, and Linux. It organizes live television, movies, and series, supports Xtream Codes and M3U playlists, saves viewing progress, and includes online subtitle search.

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
- Use the search field to search all library sections at once.
- Filter channels, movies, and series by category or favorites.
- Use **Continue** filters to find partially watched movies and series.
- Jump directly to matching Channels, Movies, Series, or History results.
- Limit large category lists to manageable first-page results while search remains active.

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

- Node.js 18 or newer.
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

The app first uses `player_api.php`. If the server only provides M3U export, it falls back to `/get.php`.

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

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Left Arrow` | Rewind the current VOD item 10 seconds |
| `Right Arrow` | Forward the current VOD item 10 seconds |
| `Up Arrow` | Increase volume by 5 percent |
| `Down Arrow` | Decrease volume by 5 percent |
| `M` | Mute or unmute |
| `Space` | Play or pause |
| `/` | Focus search |
| `F` | Enter or exit fullscreen |
| `F11` | Enter or exit fullscreen |
| `C` | Open subtitle settings or toggle loaded subtitles |
| `[` | Move subtitles earlier by 0.5 seconds |
| `]` | Move subtitles later by 0.5 seconds |
| `Backspace` | Return from the open series episode list |
| `PageUp` | Switch to the previous item in the current list |
| `PageDown` | Switch to the next item in the current list |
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

## Local Data and Cache

The app stores library and preference data locally:

- Favorites.
- Selected theme.
- Search and playlist connection metadata.
- Active volume level.
- Watch history.
- Per-movie and per-episode playback progress.
- Last viewed series episode.
- Subtitle style and language preferences.
- Cached catalog data.

Xtream session passwords in the catalog cache are protected using Electron safe storage/Windows DPAPI when available. Password and stream credential values are masked in logs.

## Build for Distribution

Build for the operating system on which the command is running:

```powershell
npm run dist
```

Electron Builder outputs installers and packaged files in `dist/`.

### Windows

Creates:

- NSIS installer: `dist/Streamline Setup 1.0.0.exe`
- Portable executable: `dist/Streamline 1.0.0.exe`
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

## Project Structure

```text
streamline-desktop/
|-- README.md                Project documentation
|-- index.html               UI, player, catalog, history, and subtitle logic
|-- main.js                  Electron window, IPC, HTTP, logs, cache, and headers
|-- preload.js               Secure renderer-to-main API bridge
|-- package.json             npm scripts and Electron Builder configuration
|-- package-lock.json        Locked Node.js dependencies
|-- icon.ico                 Windows app, taskbar, and header icon
|-- node_modules/            Local dependencies; excluded from Git
`-- dist/                    Generated installers; excluded from Git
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
