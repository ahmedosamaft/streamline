---
applyTo: "tests/**"
---
# Test harness conventions

Everything here is documented in [docs/TESTING.md](../../docs/TESTING.md); this is the short version for agents editing `tests/**`.

Scripts (`package.json`; use `npm.cmd`, because `npm.ps1` is blocked by the PowerShell execution policy):

| Command | Runs |
|---|---|
| `npm.cmd test` | `node --test "tests/unit/**/*.test.js"` (pure logic, no browser, no network) |
| `npm.cmd run test:e2e` | `node tests/e2e/run.js` (Playwright on system Chrome, three profiles, mock provider) |
| `npm.cmd run test:robust` | `node tests/robust/run.js` (faults, storage abuse, hostile and huge catalogs, CPU/heap limits, monkey, leaks, credential leaks) |
| `npm.cmd run test:perf` | `node tests/perf/run.js --label <name> [--images raster]` (numbers; compare with `tests/perf/compare.js`; `tests/perf/forensics/` finds out why a number moved) |
| `node tests\android\run.js <scenario>` | on-device checks over adb ([docs/ANDROID.md](../../docs/ANDROID.md)) |

Runner flags (e2e, robust): `--profile mobile,tv,desktop --grep text --file part --root dir --size tiny|small|default|huge --headed --verbose --todo --json --list`. `tests/reports/` and `tests/.cache/` are git-ignored: screenshots, perf reports and temp builds go there and are never committed.

## Non-negotiable rules

1. **Never use real credentials, real providers or real playlists.** Tests run against the **mock provider** (`tests/mock/xtream-server.js`, in-process on loopback, account `demo`/`demo`, deterministic catalogs). Do not copy a real server URL, user name, password, stream id or title list into a test, fixture, snapshot or report. The repo pre-fills a real provider URL and user in the login form (`DEFAULT_XT_SERVER`, `DEFAULT_XT_USER`): the harness seeds `localStorage.xtMeta` with the mock's login, so never rely on the defaults. A test that watches for leaked secrets passes its own unmistakable credentials (`mock: { credentials }`).
2. **No parallel playback against a real account** (it usually allows one stream). The mock models limits (`maxConnections`) so that "second stream refused" stays testable.
3. **Accessibility snapshots, `page.content()`, HAR files and screenshots echo input values.** Even with the mock, never paste them anywhere that could later hold real data.
4. **Stub every external service.** The app calls Stremio's OpenSubtitles v3 and Cinemeta, `rest.opensubtitles.org`, `subs5.strem.io`, Google Translate and provider logo hosts. Route them to local fixtures (`context.route`), or open the app with `isolate: true` (aborts every non-local request); a test must pass with the network cable pulled.
5. **Local images only** in mock catalogs: the mock serves generated SVG posters, or with `images: 'raster'` (`--images raster`) PNG bodies on the same URLs. Performance gates use `raster`: an SVG poster is a document of its own that lays out and paints on the main thread and distorts main-thread numbers.
6. **Deterministic.** Wait for conditions, not time (`app.waitFor`, `waitPlaying`, `R.outcome`); `Math.random` is seeded by the harness (`seedRandom`); fuzzing uses a printed seed (`SL_SEED`); no test depends on the order of other tests.
7. **A known app bug is `{ todo: 'reason' }`**, never a weakened assertion; when it is fixed the runner lists it under FIXED and the flag goes.
8. **Every bug fix lands with a test that fails without the fix.** When a fix changes behaviour an old test pinned, change that test in the same commit and say why.

## Profiles (the same three everywhere; `tests/helpers/profiles.js`)

| Profile | Query | Viewport | Notes |
|---|---|---|---|
| mobile | none | 412x915 @2.625, touch | Pixel-like Android Chrome user agent |
| tv | `?tv=1` | 1920x1080 | webOS 25 user agent (`Web0S`, Chromium 120); keys via CDP `Input.dispatchKeyEvent` (colour keys have no Playwright names) |
| desktop | `?desktop=1` | 1366x768 | the harness also seeds `tvMode: false`: the app starts in TV mode on every non-mobile profile otherwise |

Use system **Google Chrome** (`chromium.launch({channel:'chrome'})`). The VS Code Simple Browser, Firefox and Safari cannot play Matroska or MSE.

## Writing tests

- e2e/robust files use `suite(name, { profiles, size, mock }, ({ t, profile }) => { t(title, { open, faults, test, allowErrors, allow, profiles }, async (app, ctx) => {...}) })` from `tests/helpers/suite.js`: one provider and one browser per file, a fresh logged-in app per test, a `FAIL-` screenshot, an automatic "no uncaught page error" check. Robust helpers: `tests/helpers/robust.js` (`outcome`, `assertRecoverable`, `assertExplained`, `stayResponsive`, `pickMovie`, `apiCalls`, `INIT` init-script breakers). Faults: `stack.setFaults({ target, kind, ... })` ([docs/TESTING.md](../../docs/TESTING.md#fault-injection-testsmockfaultsjs)).
- Touch gestures need real time between moves (zero-time `page.mouse` moves read as an infinite fling): use `app.swipe`, `fling`, `hold`, `scrollBy`, which spread moves over `ms`.
- Globals of `js/app.js` (`cur`, `sec`, `catalog`, `shownItems`, `uiLogs`) are reachable from `app.evaluate`.
- Playback media: the mock serves `tests/fixtures/sample.webm` for every movie, episode and channel URL; live HLS/TS behaviour is not covered by it.
- Faults to cover: 401/403, 503, HTML instead of JSON, empty list, truncated JSON, slow start (> `SUPERVISOR.startMs`), mid-stream stall (> `SUPERVISOR.stallMs`), connection reset, huge catalog, malformed M3U, Arabic and very long titles, missing images (`mock: { hostile: true }` has the odd titles).
- Unit tests stay free of DOM and network. UMD modules: `require('../../js/core/x.js')`; browser scripts: `loadScripts([...])` from `tests/helpers/load-script.js`. Shared data builders: `tests/unit/core-fixtures.js`.
- Put timing budgets in robust tests only as generous guards; precise numbers belong to `tests/perf` (measure interleaved against a baseline: the host is shared and noisy, boot times vary by about 200 ms).
- A TV test that opens a dialog belongs in `tests/e2e/player-tvdialogs.test.js` (focus hand-back, key gating); a settings-validation test in `player-settings-guard.test.js`; a server flag or proxy rule in `tests/robust/player-server.test.js`; the Companion flow in `player-companion.test.js`; a design invariant (overflow, clipped ring, placeholders) in `design.test.js`; a control bar or row that must fit its box under the wider text of a TV (stress, safe area, clipped ring, centred row buttons) in `design-fit.test.js`, with the probes of `tests/helpers/fit.js` (`stress`, `fit`, `fitRows`); a whole TV screen, dialog or state (nothing cut, covered, in the safe band or out of its box, the focus ring never clipped, at 1920x1080 and 1280x720) as a recipe in `tests/helpers/fit-screens.js` and a group of `design-fit-screens.test.js` (`scan`, `rings`, `inspect`).

## Output

Runners print a summary table (pass, fail, skip, todo, fixed, time per file), the failures with their first lines, and measurement NOTES; they write details and screenshots to `tests/reports/` and exit non-zero on any failure.
