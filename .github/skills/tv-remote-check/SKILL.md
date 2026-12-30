---
name: tv-remote-check
description: "Verify TV remote behaviour (D-pad focus map, Back chain, colour keys, on-screen keyboard, fullscreen controls) with the TV test profile and on the real LG TV."
disable-model-invocation: true
argument-hint: what changed (or "full pass") and whether the TV is reachable
---
# TV remote check

**Goal.** Prove `${input:change:What changed, or "full pass"}` is fully usable with an LG remote: 5-way D-pad, OK, Back, colour keys, media keys, CH+/-, and the Magic Remote pointer. Focus must always be visible and never get stuck; Back must peel layers in order.

## Read first

- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): section 8 (TV navigation, `settleTvFocus`, dialog key gating and the on-screen keyboard) and section 5 (Back chain). `js/app.js`: `setTvFocus`, `settleTvFocus`, `defaultTvFocus`, `collectFocusables`, `moveTvFocus` (zones 1 to 7), `moveInCards`, `activateTvFocused`, the global `keydown` handler (`REMOTE_SHORTCUT_CODES`).
- [docs/TESTING.md](../../docs/TESTING.md) (harness, `app.press`, profiles), [README.md](../../README.md) "LG Smart TV Remote" table, [docs/DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md) "TV focus rules".
- Existing coverage: `tests/e2e/tv-navigation.test.js` (D-pad, Back unwinding, colour keys, on-screen keyboard), `tests/e2e/player-tvnav.test.js` (the focus mover against the pre-optimisation implementation: it must stay green), `tests/e2e/player-tvdialogs.test.js` (a closed dialog hands the focus to something visible, an open dialog owns the remote, the ring follows a zap), `tests/e2e/design.test.js` (the ring and the text are never clipped), `tests/robust/monkey.test.js` (random keys, exactly one visible focus ring).

## Keys (as the app reads them; the harness names in parentheses)

| Button | `key` / `keyCode` | Does |
|---|---|---|
| D-pad (`Up Down Left Right`) | `ArrowUp/Down/Left/Right` 38/40/37/39 | `moveTvFocus`; in fullscreen: seek / control bar |
| OK (`Enter`) | `Enter` 13 | `activateTvFocused` (keyboard on inputs, picker on selects, fullscreen on the stage) |
| Back (`Back`) | `GoBack` 461 (also `Escape`, `XF86Back`, `BrowserBack`, `popstate`) | `BackNavigator.dispatch()` then root back (exit dialog) |
| `Red`, `Green`, `Yellow`, `Blue` | `ColorF0Red` 403, `ColorF1Green` 404, `ColorF2Yellow` 405, `ColorF3Blue` 406 | favourite / search + keyboard / subtitles / next section |
| `Play`, `Pause`, `Stop` | `MediaPlay` 415, `MediaPause` 19, `MediaStop` 413 | direct playback control (Stop closes the player) |
| `Rewind`, `FastForward` | `MediaRewind` 412, `MediaFastForward` 417 | seek -/+10 s with burst acceleration |
| `ChUp`, `ChDown` | `ChannelUp` 427, `ChannelDown` 428 (also `PageUp`/`PageDown`) | previous / next item |

Inside the on-screen keyboard: Red delete, Green done, Yellow space, Blue EN/Arabic, CH up shift, CH down symbols, Rewind clear. **While any dialog is open the colour, transport and channel keys do nothing to the page behind it** (they are swallowed; PageUp/PageDown may still scroll a long dialog): a Red press under the Settings dialog must not favourite the title behind it, and Play/Pause does not reach a title playing under a dialog (a pending decision, [docs/STATUS.md](../../docs/STATUS.md)).

## Steps

1. **Browser pass first** with the harness's TV profile (1920x1080, webOS 25 user agent, `?tv=1`, mock provider, no real account). Scratch script in git-ignored `tests\.cache\`:

```js
// tests\.cache\tv.js    run: $env:SL_LABEL='tv-check'; node tests\.cache\tv.js
const h = require('../helpers/harness');
const focused = (app) => app.evaluate(() => { const e = document.querySelector('.tv-focus'); return e && ((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ' "' + (e.textContent || '').trim().slice(0, 24) + '"'); });
(async () => {
  const app = await h.openApp({ profile: 'tv' });
  try {
    for (const key of ['Down', 'Right', 'Right', 'Down', 'Left', 'Up', 'Red', 'Green']) {
      await app.press(key);
      console.log(key.padEnd(6), await focused(app));
      await app.screenshot(`after-${key}`);
    }
    app.assertNoErrors();
  } finally { await app.close(); }
})();
```

   `app.press` sends colour and media keys through CDP with the right `key`/`keyCode`, so no hand-made events are needed.
2. **Walk the focus map** and log the focused element after every key; there must always be exactly one `.tv-focus`. Zones: rail (`#rail .sec`, search, settings) to stage/series bar/hero (`[data-hero]` play, favourite, swapper) to group chips to poster cards (`#list .ch.card`) or list rows (with `.star` / `.del-h`), and every dialog. Expected moves: Left from the first poster goes to the rail; Right from the rail enters the content; Up from the first row goes to the hero or chips; hero swapper Left/Right switches the pick and hands over at the edges; list row Right reaches its star, Left reaches the stage.
3. **Player:** OK on a title opens fullscreen; OK pauses and shows the control bar; Left/Right scrub the timeline (10 s, then 20 / 30 / 60 s bursts); Down moves to the buttons, Up back to the timeline; Back minimises. CH +/- changes item. Stop closes.
4. **Back chain** in order: keyboard, option picker, exit dialog, logs, subtitles, add playlist, settings, fullscreen, series page, player, then the exit dialog (Cancel keeps watching). Check each layer both with `Back` and `Escape`; a second Back within 250 ms is ignored by design (the harness's `closePlayerUi` waits for it).
5. **Keyboard:** open from search (Green) and from an Add-playlist field (OK on the input); type, shift, symbols, Arabic, Done submits search; the TV IME button hands over to native input.
   **Dialogs:** open each dialog (settings, logs, subtitles, add playlist, exit, the keyboard over add playlist), press the colour and transport keys (nothing behind it may react), close it with Back and with its button: the ring must land on the element that had it (or the first card or chip), never on the closed dialog, and a list redrawn behind the dialog (a background refresh does that) must not strand it.
6. **Visuals:** screenshot each zone focused: ring visible (static, 12 px shell: gap, ring, halo), **not clipped**, readable at sofa distance, no missing-glyph boxes (no emoji), nothing outside the safe margin; the dialog scrim must darken the page (it was transparent on Chromium 120 before the `::backdrop` fix); also with `query: 'lite=1'` (the TV's own profile is lite).
7. **Automated guard:** `node tests\e2e\run.js --profile tv` (all TV e2e files, `player-tvdialogs` and `design` included) and `node tests\robust\run.js --profile tv --file monkey`. A change to the focus mover that breaks `player-tvnav` is a behaviour change: fix the code, not the oracle.
8. **Real TV (when reachable; it has not been run on this build since the sprint, [docs/STATUS.md](../../docs/STATUS.md)):** `Test-NetConnection 192.168.1.113 -Port 9922`. If it answers: `node build-lg-tv.js`, then (versions come from `appinfo.json`)

```powershell
$v = (Get-Content appinfo.json -Raw | ConvertFrom-Json).version
ares-install.cmd --device tv "dist\com.streamline.iptv_${v}_all.ipk"
ares-launch.cmd --device tv com.streamline.iptv
ares-inspect.cmd --device tv --app com.streamline.iptv --open     # Web Inspector; package with ares-package --no-minify for readable code
```

   An agent cannot press the remote. Either give the human the table above as a checklist, or drive the app from the Inspector console with synthetic `KeyboardEvent`s (`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', keyCode: 461, which: 461, bubbles: true }))`). The Magic Remote pointer (hover, click, wheel scroll) and real colour buttons need a human. If the install times out, the TV is asleep, off the network, or its Developer Mode session expired: see BUILD-RELEASE "Deploy to an LG TV".

## Expected output

A matrix (zone or key x result), the list of focus dead-ends or invisible-focus spots with the key sequence that reproduces each, screenshots (`tests\reports\shots\tv-check\`, not committed), what was verified in the browser versus on the real TV, and any change you made (with its test).
