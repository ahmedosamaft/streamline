# Vibe coding Streamline

How to build features in this repo together with an AI agent (Copilot CLI, Copilot Chat, Claude, anything that reads `AGENTS.md`): set up, the loop, prompts that work, step-by-step recipes with the exact files to touch, debugging on every platform, screenshots and the test harness, a review checklist, and the traps that already cost us time.

Read [AGENTS.md](../AGENTS.md) first (rules, commands, definition of done). Reference for how things work: [ARCHITECTURE.md](ARCHITECTURE.md). Look and feel: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md). Tests and the harness: [TESTING.md](TESTING.md). Native layer: [ANDROID.md](ANDROID.md). Speed: [PERFORMANCE.md](PERFORMANCE.md). Shipping: [BUILD-RELEASE.md](BUILD-RELEASE.md). Ready-made prompts: `.github/prompts/`.

**Contents:** [Setup](#setup-in-5-minutes) · [The loop](#the-loop) · [Prompts](#prompt-templates-that-work-here) · [Recipes](#recipes) · [Debugging](#debugging-on-each-platform) · [Screenshots and harness](#screenshots-and-the-test-harness) · [Review checklist](#review-checklist) · [Pitfalls](#pitfalls-that-burned-us)

## Setup in 5 minutes

Windows PowerShell. Use the `.cmd` shims: `npm.ps1` is blocked by the execution policy.

```powershell
node --version                 # 22 or newer (Capacitor CLI needs it)
npm.cmd install                # one time: Electron, Capacitor, hls.js, mpegts.js, playwright-core
npm.cmd run tv-server          # leave running: http://localhost:8787  (also on your LAN)
```

Open real **Google Chrome** (not the VS Code Simple Browser: it cannot play Matroska or MSE) on:

| What | URL | Window |
|---|---|---|
| phone UI | `http://localhost:8787/?mobile=1` | DevTools device toolbar (`Ctrl+Shift+M`), a Pixel 7 preset (412x915) |
| TV UI | `http://localhost:8787/?tv=1` | 1920x1080 |
| desktop UI | `http://localhost:8787/?desktop=1` after `localStorage.setItem('tvMode','false')` and a reload | about 1366x768 |

Add `&r=<number>` to defeat caches, `&lite=1` for the flat rendering profile, `&theme=daylight` for a light theme. The app starts empty: **never log in with a real account while an agent drives the browser.** The test harness starts the **mock provider** (account `demo`/`demo`, deterministic catalogs) and the app server for you and logs the app in: `node tests\e2e\run.js --list` shows what exists, and a few lines of Node give you screenshots of every profile ([TESTING.md](TESTING.md), [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#screenshot-review)). To poke at it by hand start the mock yourself (`node tests\mock\xtream-server.js --port 9333 --size small`) and add the playlist `http://localhost:9333` with `demo`/`demo`.

Other entry points: `npm.cmd start` (Electron), the Android emulator and the LG TV (BUILD-RELEASE).

## The loop

1. **Describe** the outcome in one sentence and name the profiles (mobile, TV, desktop) it touches. Anything not touched is "unchanged".
2. **Small step.** Ask for one step that can be looked at (a function with a unit test, one screen, one handler). Never "build the whole feature".
3. **Verify in a browser profile.** Run it at the profiles you named; run `npm.cmd test`, and the e2e file for the area (`node tests\e2e\run.js --file search --profile tv`). Fix before moving on.
4. **Screenshot.** For anything visual save a PNG per profile (the harness `app.screenshot(name)`) and look at it (agents can open images). Compare with "before".
5. **Commit.** One logical step per commit: `area: summary` in lower case, bullet body, trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. Do not push or tag unless you mean to.

Repeat. If a step needs more than about 100 changed lines or touches more than three files outside one feature, split it.

## Prompt templates that work here

What makes a prompt work in this repo: name the **files and the nearest example**, state the **platform constraints**, ask for **small steps with verification**, demand **screenshots and tests**, say what **not to touch**, and say "mock provider only, no credentials".

**New feature**

```text
Read AGENTS.md and docs/ARCHITECTURE.md (platform profiles, event catalogue).
Goal: <one sentence, user-visible>.
Profiles: mobile = <behaviour | unchanged>; tv = <...>; desktop = <...>.
Follow the recipe "<name>" in docs/VIBE-CODING.md. Nearest existing example: <file / function>.
Constraints: mobile code only in js/mobile*.js + styles/mobile.css; classic scripts; no new dependencies;
no secrets; mock provider only; do not touch <files>.
Plan at most 5 small steps. After each: run npm.cmd test and the matching e2e file, save harness screenshots for
?mobile=1, ?tv=1, ?desktop=1 to tests/reports/, and show me the result before continuing.
Finish with the AGENTS.md definition of done.
```

**Bug (reproduce first)**

```text
Bug: <symptom> on <platform/profile>, steps: <1..n>, expected <x>, actual <y>.
Do NOT change code yet. 1) Reproduce with the cheapest check (unit test, or an e2e/robust test with a mock-provider fault) and show it failing.
2) Explain the root cause in one sentence with file and function. 3) Minimal fix in the right layer. 4) The failing check passes;
run the other profiles. 5) Leave the regression test. Check docs/VIBE-CODING.md "Pitfalls" first: it may be a known trap.
```

**Refactor with a safety net**

```text
Move <logic> into js/core/<name>.js (UMD: window.StreamlineCore.<Name> in the browser, module.exports in Node, no DOM at load) -
follow the recipe "Add a core module" in docs/VIBE-CODING.md.
First write tests/unit/core-<name>.test.js that pins today's behaviour (include Arabic, empty, damaged and huge inputs). Then move the code,
add the <script> tag before app.js in index.html and the name in ORDER of tests/unit/core-umd.test.js, keep every call site working,
run npm.cmd test, node tests\e2e\run.js and the three-profile check. No behaviour change. Update docs/ARCHITECTURE.md (module map, script order).
```

**Design polish**

```text
Here is a screenshot of <screen> on <profile>: <path>. Problems I see: <list>.
Fix them with tokens (styles/tokens.css) or scoped CSS only (body.mobile in styles/mobile.css, body.tv-mode in styles/app.css). Re-shoot ALL profiles
(mobile 412x915 + 844x390, tv 1920x1080, desktop 1366x768) in a light and a dark theme, full and lite, and show before/after.
TV: focus ring visible and unclipped. Any new blur or loop needs a flat body.fx-lite variant.
```

**Investigate (read only)**

```text
Explain how <behaviour> works end to end: files, functions, events, persisted keys. Do not edit anything.
Finish with the 3 riskiest places to change and the tests I would need.
```

**Review my diff**

```text
Review `git diff master...HEAD` against AGENTS.md rules 1 to 20 and the review checklist in docs/VIBE-CODING.md.
List only real problems (bugs, platform regressions, secrets, unredacted logs, missing tests), each with file, line and a fix.
```

## Recipes

Each recipe lists the exact places to touch. `grep` for the named anchor to find the line. Verify every recipe on all profiles it can affect.

### Add a rail section (a new catalog tab)

Sections are `history`, `vod`, `series`, `live`; the code is hard-wired to them, so this touches many places. Do it as its own commit.

1. `index.html`, `#sections`: add `<button class="sec" data-sec="radio" role="tab"><svg ...></svg><b class="rl">Radio</b><span id="cnt-radio">0</span></button>` (inline SVG, no emoji). The rail click handler, D-pad (`#rail .sec`) and the mobile bottom bar pick it up automatically.
2. `js/app.js`:
   - catalog shape: `let catalog={live,vod,series}`, `catalogGroupIndex`, `groupBySec`, `setCatalog` (assignment, `catalog:change` counts, default `sec`, `Core.Search.warm` pools); the pure side in `js/core/catalog.js` (`SECTIONS`, `hydrate`, `serialize`, `persistPayload`, `buildGroupIndex`, `mergeSections`, `xtreamSection`), `js/core/refresh.js` (`SECTIONS`: the sections a refresh asks for and remembers failures of; `loadViaXtream` has one `want('<section>')` block per section) and `js/core/library.js` (`sectionView`) with their unit tests, and the memory drops in `Core.Memory.registerDataLayer`;
   - `render()`: the `#cnt-*` lines, the `...Matches` filters for search, `poolAll=catalog[sec]`, `secMatched`, badges (`buildCard`: `'TV'`/`'MOV'`/`'SER'`), hero rules (`useHero` excludes `live`);
   - `cycleSectionTab`: the `order` array (Blue key);
   - then `grep "sec==="` and `grep "'series'"` for the rest.
3. If it must show in the mobile Settings summary, extend `SettingsPage` (`js/mobile.js`) and `#setStats` in `index.html`.
4. Test: counts, switching, search jump buttons (`data-jump`), cache round trip (`persistCatalog` then reload).

### Add a tab to the Add-playlist dialog

1. `index.html`, `#tabs`: `<button data-t="x">Label</button>`; add `<div id="p-x" hidden>...</div>` next to `#p-url`, `#p-xt`, `#p-file`. Inputs get an `.input-with-kbd` wrapper with a `data-kbd-for` button so the TV keyboard works.
2. `js/app.js`: `switchDlgTab` (the `['url','xt','file']` list), `loadPlaylist` (a `tab==='x'` branch that produces `{live,vod,series}` and an optional `xtSession`), `getDefaultFocusInDialog` (initial TV focus for `d.id==='dlg'`), `getQuickChipsForInput` for keyboard chips.
3. Nothing for mobile: dialogs are full-screen pages there (`dialog.page`).

### Add a setting row

1. `index.html`, `#settingsDlg .set-grid`: copy an existing row (for example the `#footerBtn` one): `.set-row` with `.set-txt` (`.set-ic` svg, `.set-lbl`, `.set-sub`) and a `button.pill#quietBtn`. Group under an `h4.set-section`.
2. `js/app.js`, next to `applyFooterState`; **read with a guard and register the key** or `tests/unit/core-keys.test.js` fails. In `js/core/storage.js` add `quiet: { where: LS, owner: 'app.js', guard: 'boolean', setting: true, what: 'quiet mode (boolean)' }` to `KEYS`, and (because it is a preference) add `'quiet'` to `SETTING_KEYS` in `js/safety-net.js` so "Reset settings" on the boot-failure card removes it (a test keeps both lists equal):

```js
function applyQuiet(on){document.body.classList.toggle('quiet',on);$('#quietBtn').textContent=on?'Quiet: On':'Quiet: Off';store.set('quiet',on)}
$('#quietBtn').onclick=()=>applyQuiet(!document.body.classList.contains('quiet'));
applyQuiet(Boolean(store.get('quiet',false,'boolean')));
```

3. Styles for the effect in `styles/app.css` under `body.quiet ...` (colours and sizes from tokens). TV size comes free (`body.tv-mode .set-row .pill` has `min-height:68px`). The row is reachable by D-pad automatically (dialog buttons are focus candidates).
   A setting that is *typed or parsed* (an address, a colour, a size) is also validated where it is used, because a damaged stored value must never throw or reach a style sheet: see `normalizeProxyAddress` / `customProxyBase` (the "TV Companion Proxy" address) and `normalizeSubLook` (the subtitle look: size 8 to 200 px, `#rgb`/`#rrggbb`, opacity 0 to 1) in `js/app.js`, and `tests/e2e/player-settings-guard.test.js` as the template.
4. Mobile: a TV-only row is hidden by adding `body.mobile .set-row:has(#quietBtn)` to the `display:none!important` list at the top of `styles/mobile.css`; a mobile-relevant row is styled under `body.mobile #settingsDlg` and fed by `SettingsPage` in `js/mobile.js`.
5. Test: add a case to `tests/e2e/settings.test.js` (click, reload, state persisted); D-pad reaches it; mobile page looks right. A three-way choice (like "Visual effects") copies `#fxSeg` (`.seg` with `data-*` buttons) and its hook in `js/ui-kit.js`.

### Add a theme

Registry plus tokens, no JavaScript elsewhere. Full recipe, contrast table and review: [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#adding-a-theme) and the `add-theme` prompt.

1. `js/theme.js`, `LIST`: `{key:'sunset',name:'Sunset',g:['#FF7A45','#FFB347','#FFE08A'],bg:'#1A0F14',surf:'#2A1820'}` (a capital-letter name that is not another product's; `light:true` only for a light theme: the registry test allows exactly one).
2. `styles/tokens.css`, after the other theme blocks (closing `}` on its own line, hex literals). The selector list **must also name `::backdrop`**: on webOS 25 (Chromium 120) a `::backdrop` does not inherit `:root` variables, so every variable the dialog scrim uses is declared on it too (a unit test fails otherwise):

```css
[data-theme="sunset"],[data-theme="sunset"] ::backdrop{
  --bg:#1A0F14;--surf:#2A1820;--surf-2:#38212B;--hover:#472B38;--line:rgba(255,200,210,.14);
  --g1:#FF7A45;--g2:#FFB347;--g3:#FFE08A;
  --text:#FBEFF2;--mute:#C79AA7;--faint:#8D6573;
  --acc:#FF7A45;--acc-rgb:255,122,69;--acc-text:#FF9A6E;--acct:#1A0F14;
  --shadow-rgb:0,0,0;--glass-rgb:42,24,32;color-scheme:dark;
}
```

3. `npm.cmd test`: the design-system tests check registry and CSS list the same keys, every pair meets its WCAG ratio (the focus ring is checked against the page on the base scale and again on the TV block; adjust colours until they pass) and every `::backdrop` rule only uses variables declared on `::backdrop`. The Settings picker, `<meta name="theme-color">` and the phone status-bar tone follow automatically (`theme:change`, computed `--bg`).
4. Screenshot all three profiles, full and lite ([DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#screenshot-review)).

### Add a ui-kit component (shared markup helper)

For markup that more than one screen needs (a badge, an empty state, a skeleton). Pure string builders live in `js/ui-kit.js` and are unit-tested; DOM wiring stays in `app.js`.

1. `js/ui-kit.js`: add the builder next to `state` / `skeleton` and export it in the `UI` object at the bottom:

```js
/** A small pill such as "HD". Escapes its text. */
const pill=(text,tone='')=>`<i class="pill-tag${tone?' '+tone:''}">${esc(text)}</i>`;
// ... const UI={esc,hash,hue,hueClass,dir,initials,flags,badgesHtml,ratingValue,ico,streams,state,hint,correctedHint,chip,skeleton,watchImages,pill};
```

2. `styles/app.css` (or `player.css`): the classes, from tokens only (`var(--r-pill)`, `var(--sp-1)`, `var(--surf-2)`); if the component blurs, glows or loops, add the `body.fx-lite` variant; if TV needs another size, override the token under `body.tv-mode`, not the rule. Icons are `UI.ico('name')` from the SVG sprite in `index.html` (add a `<symbol id="i-name">` there for a new one; no emoji).
3. Text that may be Arabic: `dir="${UI.dir(text)}"` and `unicode-bidi:plaintext`.
4. `tests/unit/design-system.test.js`: one test that escapes hostile input and shows the markup contract (`UI` loads under Node because it is UMD).
5. Use it in `app.js` (`UI.pill('4K')`), check TV focus if it is interactive, and screenshot light, dark and lite on all profiles.

### Add a core module (UMD + unit test + script tag + stage check)

For pure logic. The `add-core-module` prompt automates this recipe.

1. `js/core/<name>.js`: UMD wrapper, `'use strict'`, no DOM, injected dependencies; it may only use core modules that load before it.

```js
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./text'));
  else (root.StreamlineCore = root.StreamlineCore || {}).Recents = factory(root.StreamlineCore.Text);
})(typeof self !== 'undefined' ? self : this, function (Text) {
  'use strict';
  function push(list, term, limit = 12) { const t = Text.norm(term); return t ? [term, ...list.filter(x => Text.norm(x) !== t)].slice(0, limit) : list; }
  return { push };
});
```

2. `tests/unit/core-recents.test.js` (`node:test`, `require('../../js/core/recents')`): normal, empty, duplicates differing in case or Arabic variants, a size check.
3. `index.html`: `<script src="js/core/recents.js"></script>` after the modules it needs, before `js/app.js`. `tests/unit/core-umd.test.js`: add `'recents'` to `ORDER` in the same position and `Recents` to the expected key list.
4. `app.js`: use `Core.Recents.push(...)`. A persisted result needs a `Core.Storage.KEYS` entry and a guarded read; a rebuildable cache registers with `memoryGovernor`; anything logged goes through `logApp`.
5. Stage check: `node build-android.js --no-sync; node build-lg-tv.js` (CI runs both). Docs: a row in ARCHITECTURE section 3.

### Add a robust fault test (the app must survive a broken world)

1. Pick the failure and the call it hits: a provider call (`stack.setFaults({ target: 'get_vod_streams', kind: 'status', status: 503, times: 1 })`; targets and kinds in [TESTING.md](TESTING.md#fault-injection-testsmockfaultsjs)), storage (`initScripts: [{ fn: R.INIT.lsFull }]` and friends), connectivity (`app.setOffline(true)`, `R.INIT.onlineControl`), a broken stream (`target: 'stream'`).
2. `tests/robust/<area>.test.js`:

```js
'use strict';
const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');
const R = require('../helpers/robust');

suite('recents-faults', { size: 'small' }, ({ t }) => {
  t('series list answers HTML once: movies still load and the failure is logged', {
    open: { ready: 'none' },
    faults: [{ target: 'get_series', kind: 'body', body: '<html>maintenance</html>', contentType: 'text/html', times: 1 }]
  }, async (app) => {
    const view = await R.outcome(app, { timeout: 30000 });
    await R.assertRecoverable(app, view);        // alive, no spinner, a way forward
    await R.assertExplained(app, view);          // with nothing on screen: a WARN/ERROR line in the log and an explanation shown
    assert.ok(R.count(view, 'vod') > 0, 'movies still load');
  });
});
```

3. Run `node tests\robust\run.js --file recents-faults --profile mobile`; a known app bug is `{ test: { todo: 'reason' } }` in the options, never a weakened assertion. Expected console noise from the playback libraries: `allow: R.PLAYER_NOISE`.

### Add a perf cell

1. A new interaction metric: record it in `interactions()` (or `collectBoot()`) of `tests/perf/scenarios.js` with the in-page probes (`tests/perf/probes.js`: serialised into the page, no module scope), expose it in `flatten()` (for example `one('recents.open.p50', ...)`), and add it to `COLUMNS` in `tests/perf/report.js` if it is a headline number.
2. A new cell (profile x size x CPU x network): add it to `STANDARD` in `tests/perf/run.js` or ask for it with `--profile tv --size huge --cpu 6`.
3. Measure the baseline first (`git archive` export + `--root`, see [TESTING.md](TESTING.md#oracles-and-baselines)), then `node tests\perf\run.js --label after ...` and `node tests\perf\compare.js baseline.json after.json --brief`. Record notable results in [PERFORMANCE.md](PERFORMANCE.md).

### Add an event

1. Pick a name `domain:verb` and a small plain payload. Decide **who owns it**; only the owner emits.
2. Emit where the fact happens: `Events.emit('player:mini',{active})`. Subscribe elsewhere: `Events.on('player:mini',({active})=>this.set({mini:active}))`. State-like events that a late module needs get `{replay:true}` (modules loaded after `app.js` miss earlier emits).
3. If a module asks another to do something, make it an **intent** (`player:seek-to`) handled by the owner in the block `// Intents sent by UI modules...` in `js/app.js`.
4. Add a row to the catalogue in `docs/ARCHITECTURE.md` section 4 (name, payload, emitter, listeners).
5. Listeners run synchronously in order and a throwing one does not stop the rest; never emit from `timeupdate` or per-frame code.

### Add a NativeBridge method (with the Capacitor / Java side)

Example: keep the screen on while playing.

1. `js/native-bridge.js`: add to **both** adapters, same signature, wrapped in `attempt()` on the native side:

```js
// webAdapter
keepScreenOn(){},
// capacitorAdapter
keepScreenOn(on){attempt(()=>plugins.Playback.keepScreenOn({on:Boolean(on)}))},
```

2. Java (`android/app/src/main/java/com/streamline/iptv/PlaybackPlugin.java`, or a new `@CapacitorPlugin` class registered in `MainActivity.onCreate` **before** `super.onCreate`). Plugin calls arrive off the UI thread: use `getBridge().executeOnMainThread`.

```java
// imports: android.view.Window, android.view.WindowManager
@PluginMethod
public void keepScreenOn(PluginCall call) {
    boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
    getBridge().executeOnMainThread(() -> {
        Window window = getActivity().getWindow();
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        call.resolve();
    });
}
```

3. Native to JS: `notifyListeners("name", new JSObject().put(...))` in Java; in the bridge `onThing(listener){attempt(()=>plugins.Playback.addListener('name',listener))}` (see `onAction`, `onPipChange`).
4. Permissions go in `AndroidManifest.xml`; runtime permissions use `@CapacitorPlugin(permissions=...)` and `requestPermissionForAlias`.
5. Call it from a mobile module (`js/mobile.js`), never `Capacitor.Plugins` directly.
6. A Java change needs a rebuilt APK: `node build-android.js`, `gradlew.bat assembleDebug`, `adb install -r`. A **new plugin class** also needs a `-keep` rule in `android/app/proguard-rules.pro` for the shrunk release build (`PlaybackPlugin` and `ShellPlugin` have them) and a check with `node tests\android\run.js plugins` on the R8 build (`node tests\android\release.js --install --inspectable`). Verify on the emulator (android-device-check prompt) and add the method to the plugin tables in `docs/ARCHITECTURE.md` section 10 and `docs/ANDROID.md`.

### Add a TV remote key

1. `js/app.js`, global `keydown` handler (`window.addEventListener('keydown', ..., true)`). Colour and media keys live in block "4. LG Remote Color Buttons & Dedicated Media Keys":

```js
if(kc===XXX||key==='MediaTrackNext'){e.preventDefault();doThing();return}
```

   Keys with a different meaning inside the on-screen keyboard go in block "2" (it returns early, so remote shortcuts do not leak into typing). Fullscreen-only behaviour goes in block "5". LG key codes: Back 461, Red 403, Green 404, Yellow 405, Blue 406, Play 415, Pause 19, Stop 413, Rewind 412, Fast-forward 417, CH up/down 427/428.
2. Surface it: the colour-key legend `#tvRemoteBar` and the keyboard legend `.vk-rm-bar` in `index.html`, and the README remote table.
3. Test in the harness: `app.press('Red')` (colour and media keys are sent through CDP with the right `key`/`keyCode`; the key table is in `tests/helpers/profiles.js`), assert the effect in a TV-profile test (`tests/e2e/tv-navigation.test.js` is the template), then on the real TV.

### Add a mobile gesture

1. In `js/mobile-player.js` (player gestures) or `js/mobile.js` (page gestures): a small object with `init()` added to the list at the bottom of the file. Pointer events only (`pointerdown/move/up/cancel`), with CSS `touch-action` set (`none` on the overlay) or the browser will steal the gesture.
2. Respect the existing machinery: `DRAG_SLOP` before a drag starts, `holdClick()` to swallow the click that ends a drag, `Controls.show()/schedule()` for the overlay, `MiniPlayer.active/animating` guards.
3. Talk to the player through its buttons and `player:*` intents, not through `app.js` globals.
4. Styles in `styles/mobile.css` under `body.mobile` (watch-page rules `:not(.no-media):not(.mini)`, mini rules `:not(.pip)`).
5. Test with **real touch**: on the emulator `adb shell input swipe X1 Y1 X2 Y2 <ms>` (device px = CSS px x 2.625; read rects via CDP). In the harness use `app.swipe({from, to, ms})`, `app.hold(target)` and `app.fling(...)`, which spread the moves over real time; with raw Playwright, zero-time `mouse.move` calls read as an infinite fling. `tests/e2e/mobile.test.js` is the template.

### Add a dialog

1. `index.html`: `<dialog id="myDlg" aria-label="My dialog"><h3>My dialog</h3> ... <div class="row"><button class="pill pri" id="myClose">Close</button></div></dialog>`. The `h3` (or `aria-label`) becomes the title of the mobile full-screen page bar.
2. `js/app.js`:

```js
// DialogManager.configure({order:[ ... 'dlg','myDlg','settingsDlg'], ...}): the order decides which dialog the D-pad serves
openDialogHandler('myDlg',65);                         // Back priority between dlg (60) and settingsDlg (70)
$('#myClose').onclick=()=>closeDialogModal($('#myDlg'));
// open it with: openDialogModal($('#myDlg'),$('#myClose'));
// getDefaultFocusInDialog(d): if(d.id==='myDlg')return $('#myClose');
```

   A dialog missing from `order` is invisible to the D-pad (`DialogManager.active()` returns null) even though Back still closes it. The same `getDefaultFocusInDialog` entry is where `settleTvFocus` puts the ring when the dialog opens or the focused element disappears; closing hands the focus back to what had it before (`{el, desc}` entries of `DialogManager`'s `beforeOpen` / `afterClose`). While any dialog is open the remote's colour, transport and channel keys do nothing to the page behind it (`getActiveModalDialog()` in the global `keydown`), so a dialog needs no key handling of its own to be safe.
3. Styles: desktop/TV size in `styles/app.css` (and a `body.tv-mode #myDlg` size); mobile needs an equally specific reset because app.css sizes dialogs by id: `body.mobile #myDlg.page{width:100%;max-height:none}`. A dialog that should stay a small overlay on mobile goes in `ALWAYS_MODAL` in `js/dialogs.js`. Anything a `::backdrop` rule uses must be a variable declared on `::backdrop` (see the theme recipe).
4. Test: open/close with mouse, D-pad (focus lands, Back closes, the ring returns to a visible element), mobile page with its back bar; add the dialog to the `OPEN` and `DIALOG_ID` maps in `tests/e2e/player-tvdialogs.test.js` (focus hand-back and key gating are then checked for it like for every other dialog).

## Debugging on each platform

| Platform | DevTools | Logs | Notes |
|---|---|---|---|
| Browser profiles | `F12`; `Ctrl+Shift+M` for phone emulation | Settings > View Logs (in-app ring buffer of 600, secrets redacted); console | `?mobile=1`, `?tv=1`, `?desktop=1`, `&lite=1`, `&theme=<key>` |
| Test harness | `await app.evaluate(...)`, `app.cdp`, `app.consoleLog`, `app.errors`, `app.snapshot()`, `app.view()`, `--headed` | `app.evaluate(() => uiLogs.map(e => e.message))`; `stack.stats().log` (what the provider saw) | [TESTING.md](TESTING.md#debugging-a-failure) |
| Electron | `F12` or `Ctrl+Shift+I`; or Settings > View Logs > DevTools | `%APPDATA%\Streamline\logs\streamline.log` (also "Show Log File") | `npm.cmd start` |
| Android WebView | Chrome `chrome://inspect/#devices`, or raw CDP through an `adb forward` (`dev.page()` in `tests/android`) | `adb logcat` (`-s Startup` for the startup timeline, `Capacitor`, `chromium`, `PlaybackService`) | debug builds only (`webContentsDebuggingEnabled` defaults to the debuggable flag; `release.js --inspectable` for the shrunk build) |
| LG TV | `ares-inspect.cmd --device tv --app com.streamline.iptv --open` | Web Inspector console | package with `--no-minify` for readable code; webOS 25 = Chromium 120 |

```powershell
# Android: attach DevTools to the running app (SDK paths: BUILD-RELEASE)
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
$appPid = (& $adb shell pidof com.streamline.iptv).Trim()
& $adb forward tcp:9222 localabstract:webview_devtools_remote_$appPid
curl.exe -s http://localhost:9222/json          # lists the page and its webSocketDebuggerUrl; or open chrome://inspect/#devices
& $adb logcat -d | Select-String 'Capacitor|chromium|AndroidRuntime|FATAL'

# LG TV: readable (non-minified) package, install, launch, inspect
node build-lg-tv.js; ares-package.cmd --no-minify dist\lg-webos -o dist
ares-install.cmd --device tv dist\com.streamline.iptv_1.2.0_all.ipk
ares-launch.cmd --device tv com.streamline.iptv
ares-inspect.cmd --device tv --app com.streamline.iptv --open
```

The in-app logs are the fastest way to see a playback failure: every engine step is logged (`Playback step hls failed ...`) with the reason, passwords and stream credentials are masked. The process id changes on every app restart: redo `pidof` and `adb forward`.

## Screenshots and the test harness

- **Why:** most regressions here are visual or per-platform. A change is not done until you have looked at a screenshot of each profile it can affect, in a light and a dark theme, full and lite.
- **Where:** `tests\reports\shots\<label>\<profile>-<name>.png` (git-ignored, never commit shots of real data). Agents: open the PNG and describe what you see; do not just save it.
- **How:** the harness (`tests/helpers/harness.js`) drives real Chrome with faithful mobile, TV and desktop profiles against the mock provider, seeds the login and waits for images before a shot:

```js
const h = require('../helpers/harness');           // scratch file in tests\.cache\, run with node
const app = await h.openApp({ profile: 'tv', query: 'theme=daylight&lite=1' });
await app.press('Down'); await app.screenshot('after-down');   // tests\reports\shots\<SL_LABEL or adhoc>\tv-after-down.png
await app.close();
```

  A ready script for the whole matrix (profiles x themes x lite) is in [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md#screenshot-review) and the design-review prompt. Use real Chrome (headless Edge crashed on video here). Wait for images and the hero crossfade before judging a shot (`screenshot` already waits for images in view).
- **Real devices:** emulator screenshots with `adb shell screencap -p /sdcard/s.png` then `adb pull` (the android scenarios and `dev.screencap` do it); do not use PowerShell `>` redirection for binary output.
- **Suites:** `npm.cmd test` (unit), `test:e2e` (flows on three profiles), `test:robust` (faults, storage, monkey, leaks), `test:perf` (numbers). All of them run against the **mock provider**, never a real account. Write the failing test first for bug fixes. Everything about them: [TESTING.md](TESTING.md).

## Review checklist

- [ ] Rules 1 to 20 of AGENTS.md hold; mobile code only in `js/mobile*.js` / `styles/mobile.css` under `body.mobile`.
- [ ] The diff is small, in the right region, and follows the file's terse style; no commented-out code.
- [ ] Platform differences use `Platform.profile` flags; no new `navigator.userAgent` checks.
- [ ] Cross-module signalling uses `Events` (documented in ARCHITECTURE); new closable layers register with `BackNavigator`; native goes through `NativeBridge`.
- [ ] Pure logic is in `js/core/` with a unit test; persisted keys are registered in `Core.Storage.KEYS` and read with a guard; rebuildable caches obey `memory:low`.
- [ ] Anything logged passes through `logApp` / `Core.Redact`; no raw URL or `xtSession` in `console.log`.
- [ ] Every new interactive element is reachable by D-pad with a visible, unclipped, **static** `.tv-focus` (no transform or transition); Back peels layers in order; a new dialog has its `DialogManager` order entry, `BackNavigator` handler, `getDefaultFocusInDialog` case and a line in `player-tvdialogs.test.js`.
- [ ] Catalog refresh rules are only changed in `js/core/refresh.js` (with `core-refresh-plan.test.js`): a saved catalog is never swapped by a background refresh.
- [ ] No hidden player button (`#playPauseBtn`, `#seekBackBtn`, `#seekFwdBtn`, `#subBtn`, `#favCur`, `#restartBtn`, `#openSeriesCurBtn`, `#nextEpBtn`, `#fs`, `#closePlayerBtn`) renamed or removed.
- [ ] Colours, sizes and timings come from `styles/tokens.css`; a light and a dark theme checked; no new `backdrop-filter`, large blur, animated shadow or loop without a `body.fx-lite` variant; animations use `transform`/`opacity`; lists stay capped.
- [ ] No emoji icons; no features newer than Chromium 120.
- [ ] Failures end in `failStep` / `failPlayback`; async play-path work checks `playGen`; movie files never reach hls.js; libraries load through `LibraryLoader`.
- [ ] No secrets, no real hosts or users, no credentialed URLs in code, logs, fixtures or screenshots.
- [ ] Tests added or updated (bug fix = test that fails without it); `npm.cmd test` green; the e2e files for the area green; all three profiles checked; Android/TV checked when affected.
- [ ] `index.html` has a `<script>` tag for every new script (and `ORDER` in `core-umd.test.js` for a core module); staging still works (`node build-android.js --no-sync`, `node build-lg-tv.js`).
- [ ] Docs updated (events, back handlers, flags, commands, persisted keys, themes); commit message `area: summary` with the trailer.

## Pitfalls that burned us

Each item was checked against the code or the dependencies in this repo; items marked *(field lesson)* come from the maintainers' experience on devices and cannot be enforced by code.

**Android**

- **A freshly started app rejected a scripted `video.play()` until the first real touch** *(field lesson, recorded in the README: observed on the emulator)*. Electron avoids autoplay limits with `autoplayPolicy:'no-user-gesture-required'` in `main.js`; Capacitor's `Bridge` already calls `setMediaPlaybackRequiresUserGesture(false)` for the WebView, so do not rely on a script click anyway. Drive playback on a device with `adb shell input tap`.
- **Capacitor's WebView rejects the HTML5 Fullscreen API.** `BridgeWebChromeClient.onShowCustomView` hides the custom view at once, so `fullscreenApi` is false for the native app and fullscreen is CSS (`body.stage-fs`) plus `ScreenOrientation` and `StatusBar.hide()`.
- **Xtream calls go through `CapacitorHttp`** (patched `fetch`/XHR, native HTTP) to avoid CORS, and **cleartext HTTP is enabled** (`usesCleartextTraffic`, `server.cleartext`, `allowMixedContent`, `androidScheme: http`) because most IPTV servers are plain HTTP. If streams fail but the catalog loads, try `"CapacitorHttp": { "enabled": false }` and sync again (then the API needs CORS or the proxy).
- **The WebView pauses a playing `<video>` when the page is hidden** (app left, PiP closed, screen off), sometimes again right after the first resume: `PlaybackSession.carryOnInBackground` resumes it (up to 5 times inside 10 s) and the foreground service keeps the process alive. **Do not request audio focus natively**: the WebView already manages it and a second request makes it lose focus and pause itself.
- **The status-bar icon tone follows the colour painted behind it** (`StatusBarTone` -> `NativeBridge.setStatusBarBackdrop`), and **`StatusBar` and `SystemBars` must agree**: each re-applies its last style after a rotation, so setting only one left white icons on a white page. Capacitor names a style after the *background*: `LIGHT` means dark icons.
- **Rotation vs picture-in-picture:** the floating window is landscape-shaped but the screen is not rotated; auto-fullscreen therefore requires a rotated screen too (`Orientation.sideways`). The mini player stays a bar when the phone is turned.
- **Emulator geometry:** `Medium_Phone_API_37.0` is 1080x2400 at 420 dpi, so device px = CSS px x 2.625 *(read rects through CDP and convert; never hard-code coordinates)*. `adb shell input swipe` produces real touch drags; `adb emu rotate` rotates the emulator. The AVD must be started by its exact name (`emulator -list-avds`).
- **A Java or `android/` change does nothing until the APK is rebuilt and reinstalled**; `cap sync` only copies web files (and the installed app keeps its old copy until `adb install -r`).
- **The WebView renderer is its own process**: a shell cannot kill it (the scenarios use the DevTools command `Page.crash`), and a crash recreates the activity (up to 3 losses in a minute; the 4th ends the app quietly). Leak checks must count Activities and WebViews, not only the Java heap.
- **Start the mock provider on the PC and `adb reverse` it** (`tests/android/mock.js`); never put a real playlist on a device that automation drives.

**Media and providers**

- **Movie files (`.mkv`, `.mp4`, `.avi`, ...) are played natively and never sent through hls.js** (`modesForUrl`): hls.js downloaded the whole movie as a "playlist" and stalled for minutes. Most catalog movies are `.mkv` (H.264 + AAC): Chrome, Edge, Electron and the Android WebView open them, **embedded browsers (VS Code Simple Browser), Firefox and Safari cannot play Matroska**; the app then says "This device can't play MKV files" within about a second.
- **The IPTV account usually allows ONE simultaneous stream** *(field lesson: the auth log line shows `connections=active/max`)*. Never run parallel playback against a real account (a harness plus a browser plus a phone made the provider answer HTML pages or 503).
- *(field lesson)* The `.mp4` alias of an `.mkv` answered an empty 200 on the maintainers' provider, so `altUrl` is a guess, not a fallback to rely on. Live providers are flaky: HTML or 503 instead of a stream happens, hence the 45 s start and 30 s stall timeouts.
- The password is stored by the page in `localStorage.xtMeta` and inside cached sessions; Playwright accessibility snapshots, `page.content()` and screenshots echo input values. Close the Add playlist page before snapshotting, and use the mock provider.

**Web, TV and CSS**

- **Scripts stay classic** *(field lesson)*: ES modules over `file://` are unsafe in the LG and Electron bundles (and the Android bundle shares the code), so everything is plain `<script>`; modules shared with Node tests are UMD.
- **Desktop tests need `tvMode=false`**: `store.get('tvMode', true)` makes every non-mobile profile start in TV mode (the harness seeds it for its desktop profile). Seed values as JSON (`localStorage.setItem('tvMode','false')`, `localStorage.setItem('theme','"daylight"')`): `store` JSON-decodes them. Old theme keys (`yt-dark`, `netflix`...) still work: `Theme` migrates them.
- **Author `display:flex` beats the `hidden` attribute**, hence the global `[hidden]{display:none!important}` in `styles/app.css`. Keep it.
- **`content-visibility:auto` and `overflow:hidden` clip focus rings**; scroll containers use padding plus a matching negative margin (`.groups`, `.list`).
- **webOS TV fonts lack emoji and many symbols**: icons are inline SVG (`.ic`, `heartIcon`, `SVG_IC`). Triangle and arrow characters (`◀ ▶ ←`) are emoji squares in Chrome on Windows and tofu on the TV: the player bars use CSS-masked SVG (`--glyph`) and plain-text labels.
- **The real TV draws text wider than desktop Chrome**, so a row that fits in the harness can leave its box there (the first TV run: the now-playing actions were `flex-wrap:nowrap` with `flex:none` groups and ran 25 to 139 px out of the panel). Bars wrap (`flex-wrap`, `min-width:0`, `max-width:100%`), their sizes are the `--bar-*` tokens, and `tests/e2e/design-fit.test.js` measures every control under `stress()` from `tests/helpers/fit.js` (wide fonts, tracking, text factor up to 1.3) at 1920x1080 and 1280x720. Use the same helper when you touch a bar, a row or a dialog.
- **A trailing button must not be `align-self:flex-start` just to stay near the title**: it left the heart and X of the phone's History rows 34 px above the row centre. Rows centre their buttons (`align-self:center`); `design-fit.test.js` pins it on every profile.
- **id selectors beat classes**: `#settingsDlg`, `#subDlg`, `#logDlg` are sized by id in `app.css`, so on mobile they were 94 to 95vw wide until `mobile.css` added equally specific resets (`body.mobile #settingsDlg.page`).
- **Late modules miss early events**: `js/app.js` emits `catalog:change` during its synchronous boot, before `mobile.js` subscribes. Use `{replay:true}`.
- **A dialog missing from `DialogManager`'s `order` is invisible to the D-pad.** Keep `order` and the `BackNavigator` priorities (10 to 70) in the same sequence.
- **DOM order and event bubbling matter for the mobile overlay.** `.mp` is inserted before `#subOv` inside `#stage` so `.mp.show ~ .subov` can lift the subtitles above the controls; and its click handler calls `stopPropagation()` because `#stage.onclick` in `js/app.js` toggles play/pause (fullscreen) or fullscreen (TV mode) and must not see overlay touches.
- **A hidden page does not tick animations**: Web Animations `onfinish` never fires there, so every animation-driven state change needs a fallback timer (see `MiniPlayer.run`: `setTimeout(finish, MINI_MOVE_MS + 200)`).
- **Big data does not belong in `store`**: localStorage has a quota of about 5 MB. `store.set` returns `false` instead of throwing, drops the regenerable caches (`cache`, `cacheV2`, `fastBootV1`) first and reports the problem to the app log, but the catalog, episodes and subtitle caches still live in IndexedDB through `idbCache`. Persisted keys must be registered in `Core.Storage.KEYS` or `core-keys.test.js` fails.
- **Read storage with a guard** (`store.get('fav', [], 'array')`): a damaged or wrongly typed value must give the fallback, not an exception that stops start-up. The registry entry names the guard and `core-keys.test.js` checks every `store.get()` against it; preferences also belong in `SETTING_KEYS` of `js/safety-net.js` ("Reset settings" on the boot-failure card).
- **Playback work is generation-checked.** `play()` and `closePlayer()` bump `playGen`; a library load, an engine event or a timer that outlives its generation must drop out (`if(gen!==playGen)return`), or zapping A, B, C ends with the wrong stream.
- **hls.js and mpegts.js load on first use** (`LibraryLoader`, paths from the `playback-libs` JSON block in `index.html`; staging rewrites them to `vendor/`). Never add them back as `<script>` tags, and keep the `playback-libs` paths in sync with `scripts/stage-web.js` `LIBRARIES` (staging fails loudly if they drift).
- **Every log line is redacted by `Core.Redact`**, but only if it goes through `logApp` (or `Core.Redact`): a hand-written `console.log(url)` is not. A new place that learns a password calls `Core.Redact.register(pw)`.
- **A new core module is easy to forget in three places**: the `<script>` tag in `index.html`, `ORDER` in `tests/unit/core-umd.test.js`, and the namespace key list in that test. Staging does not catch a missing tag; the unit test does.
- **Themes are guarded by contrast tests.** A new colour that looks fine can fail WCAG (text 7:1 on the page, 4.5:1 muted and accent text, 3:1 focus ring); `tokens.css` must declare exactly the keys of `Theme.list`, and `mobile.css` selectors must all start with `body.mobile`.
- **Effects need a lite twin.** The TV profile runs `body.fx-lite`: a `backdrop-filter`, blur, glow or loop without a flat variant either costs the TV frames or is invisible there. JavaScript animations ask `Platform.fx.lite` / `motionOk()`.
- **The mobile Back order is a contract**: dialogs, fullscreen, minimize the expanded player, series page, then the docked bar closes (`miniplayer` at priority 85). TV and desktop keep dialogs, fullscreen, series, player.
- **The LAN proxy is not an open relay any more**: `/proxy` refuses loopback targets (`--allow-loopback`), cross-site browsers and unknown Host names (`--allow-cross-site`, `--allowed-hosts=a,b`; each flag has a `PROXY_*` variable that it overrides). The TV Companion Proxy flow (webOS or Android app calling the server) needs `npm.cmd run tv-server:companion` (`node server.js --allow-cross-site`); tests with a mock provider on loopback need `PROXY_ALLOW_LOOPBACK=1` (the harness sets it). A Companion address typed without `http://` or with a pasted `/proxy` tail is normalised by `normalizeProxyAddress`; an unreachable proxy is reported as "Could not reach the proxy at ...".
- **A saved catalog is refreshed, never swapped.** A background refresh (start, stale, connection back) asks `Core.Refresh.plan` what it may do: never `/get.php` while something is saved, never replace a catalog with another source or login, never ask again for a section that failed less than 10 minutes ago, and a saved M3U catalog is not refreshed in the background at all. Only the viewer's **Load** ignores that. Changing the rules means changing `js/core/refresh.js` and `tests/unit/core-refresh-plan.test.js` together.
- **`::backdrop` does not inherit `:root` custom properties before Chromium 122** (webOS 25 is 120): a scrim rule that uses `var(--x)` is invalid there and the dialog opens over a fully lit page. Declare every variable a `::backdrop` rule uses on `::backdrop` too (`tokens.css` does for `--ink-rgb` and in each theme block); a unit test checks it.
- **The TV focus ring is static.** No `transform`, no `transition` on `.tv-focus` or on card thumbs under `body.tv-mode`: an animated ring costs a compositor layer and a compositing pass per key press (34 ms against 24 ms at 6x CPU). Do not raise a whole card with `z-index` either: the ring belongs to the poster.
- **An identical write is skipped.** `setHtml(el, html)` and `paintList(...)` remember what a container last received; if you change those nodes by hand between two renders the next identical render will not repair them. Change state, then `render()`.
- **Perf numbers need raster posters.** The mock's default SVG posters are documents of their own and distort main-thread timings (+25 % on a tab switch); measure with `--images raster`, interleaved against a baseline ([PERFORMANCE.md](PERFORMANCE.md)).
- **An open dialog owns the remote.** Colour, transport and channel keys do nothing to the page behind it; the remote's Play/Pause therefore cannot pause a title playing under a dialog (a pending decision, [STATUS.md](STATUS.md)).
- **Playwright `page.mouse` moves take zero time** and the mini player measures velocity from `performance.now()` samples, so a scripted drag reads as an infinite fling. Add real delays or use `adb shell input swipe`. Also: a stray click can land on a list row and start playing a stale item; `page.goto` can take minutes with external images (use local ones).

**Tooling and builds**

- **PowerShell:** `npm.ps1` is blocked, so call `npm.cmd` / `npx.cmd`; the `ares-*` tools are `.cmd` shims too (`build-lg-tv.js` itself calls `ares-package.cmd`). Windows PowerShell 5.1 has no `&&`. `$pid` is read-only: name it `$appPid`. `java -version` writes to stderr.
- **A fresh shell has no `JAVA_HOME` or `ANDROID_HOME`** on this machine; set them in the same command line as the Gradle build (BUILD-RELEASE).
- **`build-lg-tv.js` silently falls back** to its built-in packager if `ares-package` fails (read the final line: `(ares-package)` or `(built-in)`; `STREAMLINE_PACKAGER=ares` makes it fail instead), and `ares-package` **minifies by default** (use `--no-minify` to debug; `tests/e2e/package-tv.test.js` boots the unpacked package from `file://`). The committed brand `icon.png` / `largeIcon.png` are kept; they are rebuilt from `icon.ico` only when missing.
- **A PowerShell pipe corrupts binary data in Windows PowerShell 5.1** (`git archive ... | tar -x` for a perf baseline): write the archive to a file, then extract it ([TESTING.md](TESTING.md#oracles-and-baselines)).
- **The LG TV install times out** when the TV is asleep or off the network, or its Developer Mode session expired (BUILD-RELEASE). The real TV is registered in ares as device `tv` (192.168.1.113), target webOS 25.
- Every change to `index.html`, `js/` or `styles/` must be re-staged (`node build-android.js`, `node build-lg-tv.js`) before it reaches a device; Electron reads the files directly.
- `electron` and `electron-builder` are pinned to `latest` in `package.json`: a fresh `npm.cmd install` can move them.
