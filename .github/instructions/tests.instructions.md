---
applyTo: "tests/**"
---
# Test harness conventions

Scripts (defined in `package.json`; run them with `npm.cmd`, because `npm.ps1` is blocked by the PowerShell execution policy):

| Command | Runs |
|---|---|
| `npm.cmd test` | `node --test tests/unit/` (pure logic, no browser, no network) |
| `npm.cmd run test:e2e` | `node tests/e2e/run.js` (Playwright, three profiles, mock provider) |
| `npm.cmd run test:robust` | `node tests/robust/run.js` (faults, low resources, hostile input) |
| `npm.cmd run test:perf` | `node tests/perf/run.js` (budgets and baselines) |

`tests/reports/` and `tests/.cache/` are git-ignored: screenshots, traces and perf numbers go there and are never committed.

## Non-negotiable rules

1. **Never use real credentials, real providers or real playlists.** Tests run against the **mock provider** (a local Xtream-compatible server on loopback with synthetic users, titles and streams). Do not copy a real server URL, user name, password, stream id or title list into a test, fixture, snapshot or report. The repo pre-fills a real provider URL and user in the login form (`DEFAULT_XT_SERVER`, `DEFAULT_XT_USER`): tests must overwrite them (seed `localStorage.xtMeta` with `{s,u,p}` of the mock, or fill the form).
2. **No parallel playback against a real account** (it usually allows one stream). The mock provider should model the same limit (`user_info.max_connections`), so that "second stream refused" stays a testable behaviour.
3. **Accessibility snapshots, `page.content()`, HAR files and screenshots echo input values.** Even with the mock, never paste them anywhere that could later hold real data.
4. **Stub every external service.** The app calls Stremio's OpenSubtitles v3 and Cinemeta, `rest.opensubtitles.org`, `subs5.strem.io` and Google Translate (`js/app.js`, subtitles region), and provider logo hosts. Route them to local fixtures; a test must pass with the network cable pulled.
5. **Local images only** in mock catalogs: external image hosts time out and make `page.goto` take minutes.

## Profiles (the same three everywhere)

| Profile | URL query | Viewport | Notes |
|---|---|---|---|
| mobile | `?mobile=1` | 412x915 @2.625, touch | Pixel-like Android user agent |
| tv | `?tv=1` | 1920x1080 | webOS 25 user agent (`Web0S`, Chromium 120); keys via CDP `Input.dispatchKeyEvent` (colour keys have no Playwright names) |
| desktop | `?desktop=1` | 1366x768 | **also set `localStorage.tvMode='false'`**: `js/app.js` starts in TV mode (`store.get('tvMode',true)`) on every non-mobile profile |

Pick the browser carefully: use system **Google Chrome** (`chromium.launch({channel:'chrome'})`). Headless Edge crashed on video here; the VS Code Simple Browser, Firefox and Safari cannot play Matroska or MSE.

## Writing reliable tests

- Wait for state, not time: `page.waitForFunction(() => cur && !document.querySelector('#v').paused)`. Globals of `js/app.js` (`cur`, `sec`, `catalog`, `shownItems`) are reachable from `page.evaluate`.
- Touch gestures need real time between moves (zero-time `page.mouse` moves read as an infinite fling). Add `waitForTimeout` between steps or use CDP touch events.
- On Android, a fresh app rejects scripted `video.play()` until a real touch: start playback with a real tap.
- Playback media: generate a tiny local WebM/WAV, serve it from the mock with Range support, and use `proxy=false` URLs or the `/proxy` path consistently.
- Faults to cover: 401/403, 503, HTML instead of JSON, empty list, slow start (> `SUPERVISOR.startMs`), mid-stream stall (> `SUPERVISOR.stallMs`), connection reset, huge catalog (32k movies / 11k channels / 16k series), malformed M3U, Arabic and very long titles, missing images.
- Keep unit tests free of DOM and network. Shared-with-Node modules under `js/core/` are UMD: `require('../../js/core/x.js')`.
- Every bug fix lands with a test that fails without the fix.

## Output

Print a short summary table (profile, test, result, ms) and write details/screenshots to `tests/reports/`. Exit non-zero on any failure.

> **Planned / in-flight:** the harness (`tests/helpers`, `tests/mock`, e2e/robust/perf runners, size presets, `SL_PROFILE`/`SL_SIZE` environment switches) is being written on another branch. It is not in this checkout; verify the file names above after merging.
