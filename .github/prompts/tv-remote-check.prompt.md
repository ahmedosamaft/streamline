---
description: Verify TV remote behaviour (D-pad focus map, Back chain, colour keys, on-screen keyboard, fullscreen controls) in a ?tv=1 browser and on the real LG TV.
agent: agent
argument-hint: what changed (or "full pass") and whether the TV is reachable
---
# TV remote check

**Goal.** Prove `${input:change:What changed, or "full pass"}` is fully usable with an LG remote: 5-way D-pad, OK, Back, colour keys, media keys, CH+/-, and the Magic Remote pointer. Focus must always be visible and never get stuck; Back must peel layers in order.

## Read first

- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): "TV navigation and the on-screen keyboard" and the Back chain table. `js/app.js`: `setTvFocus`, `getFocusableCandidates`, `moveTvFocus` (zones 1 to 7), `moveInCards`, `activateTvFocused`, the global `keydown` handler.
- [README.md](../../README.md) "LG Smart TV Remote" table, [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md) (focus ring rules).

## Keys (as the app reads them)

| Button | `key` / `keyCode` | Does |
|---|---|---|
| D-pad | `ArrowUp/Down/Left/Right` 38/40/37/39 | `moveTvFocus`; in fullscreen: seek / control bar |
| OK | `Enter` 13 | `activateTvFocused` (keyboard on inputs, picker on selects, fullscreen on the stage) |
| Back | `GoBack` 461 (also `Escape`, `XF86Back`, `BrowserBack`, `popstate`) | `BackNavigator.dispatch()` then root back (exit dialog) |
| Red / Green / Yellow / Blue | `ColorF0Red` 403, `ColorF1Green` 404, `ColorF2Yellow` 405, `ColorF3Blue` 406 | favourite / search + keyboard / subtitles / next section |
| Play / Pause / Stop | `MediaPlay` 415, `MediaPause` 19, `MediaStop` 413 | direct playback control (Stop closes the player) |
| Rewind / Fast-forward | `MediaRewind` 412, `MediaFastForward` 417 | seek -/+10 s with burst acceleration |
| CH up / down | `ChannelUp` 427, `ChannelDown` 428 (also `PageUp`/`PageDown`) | previous / next item |

Inside the on-screen keyboard: Red delete, Green done, Yellow space, Blue EN/Arabic, CH up shift, CH down symbols, Rewind clear.

## Steps

1. **Browser pass first** (real Chrome, `http://localhost:8787/?tv=1&r=1`, 1920x1080, mock provider, no real account). Send keys with `page.keyboard.press('ArrowRight')` etc.; colour/media keys have no Playwright names, so dispatch them:

```js
const press = (key, keyCode) => page.evaluate(([key, keyCode]) => {
  for (const type of ['keydown', 'keyup'])
    window.dispatchEvent(new KeyboardEvent(type, { key, keyCode, which: keyCode, bubbles: true, cancelable: true }));
}, [key, keyCode]);                                   // press('ColorF0Red', 403), press('GoBack', 461)
const focused = () => page.evaluate(() => { const e = document.querySelector('.tv-focus'); return e && ((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) + ' "' + (e.textContent || '').trim().slice(0, 24) + '"'); });
```

2. **Walk the focus map** and log `focused()` after every key; there must always be exactly one `.tv-focus`. Zones: rail (`#rail .sec`, search, settings) to stage/series bar/hero (`[data-hero]` play, favourite, swapper) to group chips to poster cards (`#list .ch.card`) or list rows (with `.star` / `.del-h`), and every dialog. Expected moves: Left from the first poster goes to the rail; Right from the rail enters the content; Up from the first row goes to the hero or chips; hero swapper Left/Right switches the pick and hands over at the edges; list row Right reaches its star, Left reaches the stage.
3. **Player:** OK on a title opens fullscreen; OK pauses and shows the control bar; Left/Right scrub the timeline (10 s, then 20 / 30 / 60 s bursts); Down moves to the buttons, Up back to the timeline; Back minimises. CH +/- changes item. Stop closes.
4. **Back chain** in order: keyboard, option picker, exit dialog, logs, subtitles, add playlist, settings, fullscreen, series page, player, then the exit dialog (Cancel keeps watching). Check each layer both with `GoBack` and `Escape`; a second Back within 250 ms is ignored by design.
5. **Keyboard:** open from search (Green) and from an Add-playlist field (OK on the input); type, shift, symbols, Arabic, Done submits search; the TV IME button hands over to native input.
6. **Visuals:** screenshot each zone focused: ring visible, **not clipped**, readable at sofa distance, no missing-glyph boxes (no emoji), nothing outside the safe margin.
7. **Real TV (when reachable):** `Test-NetConnection 192.168.1.113 -Port 9922`. If it answers: `node build-lg-tv.js`, then (versions come from `appinfo.json`)

```powershell
$v = (Get-Content appinfo.json -Raw | ConvertFrom-Json).version
ares-install.cmd --device tv "dist\com.streamline.iptv_${v}_all.ipk"
ares-launch.cmd --device tv com.streamline.iptv
ares-inspect.cmd --device tv --app com.streamline.iptv --open     # Web Inspector; package with ares-package --no-minify for readable code
```

   An agent cannot press the remote. Either give the human the table above as a checklist, or drive the app from the Inspector console with the same synthetic `KeyboardEvent`s. The Magic Remote pointer (hover, click, wheel scroll) and real colour buttons need a human. If the install times out, the TV is asleep, off the network, or its Developer Mode session expired: see BUILD-RELEASE "Deploy to an LG TV".

## Expected output

A matrix (zone or key x result), the list of focus dead-ends or invisible-focus spots with the key sequence that reproduces each, screenshots (`tests/reports/tv/`, not committed), what was verified in the browser versus on the real TV, and any change you made (with its test).
