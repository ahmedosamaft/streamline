---
name: add-feature
description: "Add a feature to Streamline in small verified steps, respecting platform isolation (mobile, TV, desktop), with tests and docs."
disable-model-invocation: true
argument-hint: what the feature does and which platforms it touches
---
# Add a feature

**Goal.** Implement `${input:feature:Describe the feature, the platforms (mobile / TV / desktop / all) and what "done" looks like}` as a series of small steps, each verified in a browser profile, without regressing any other platform.

## Read first

1. [AGENTS.md](../../AGENTS.md): golden rules, "Where new code goes", definition of done.
2. [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): the sections for the area you touch (platform profiles, event catalogue, Back chain, data flow, playback pipeline).
3. [docs/VIBE-CODING.md](../../docs/VIBE-CODING.md): the **recipe** that matches (tab/section, setting row, theme, ui-kit component, core module, event, `NativeBridge` method, remote key, mobile gesture, dialog, robust fault test, perf cell).
4. [docs/DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md) for anything visual and [docs/TESTING.md](../../docs/TESTING.md) for how to test it.
5. The `.github/instructions/*.instructions.md` file for every path you will edit.

## Steps

1. **Restate** the feature as acceptance criteria per profile. For each of mobile, TV and desktop write one line: "unchanged" or the new behaviour. If a profile must stay unchanged, say how you will prove it.
2. **Decide where the code goes** with the table in AGENTS.md. Pure logic goes to `js/core/` (use the add-core-module prompt); mobile-only means `js/mobile*.js` + `styles/mobile.css` under `body.mobile`; a platform difference becomes a `Platform.profile` flag; colours and sizes come from `styles/tokens.css`.
3. **Find the nearest existing example** (grep for the recipe's anchor: `openDialogHandler`, `Theme.list`, `Events.emit`, `COMMANDS`, `.set-row`, `UI.state`) and copy its shape, naming and terse style.
4. **Plan at most five small steps**; each ends with something you can run and look at. Pure logic first, with a unit test in `tests/unit/` (it should fail before the code exists).
5. **Implement one step**, then verify it before starting the next:
   - run the matching tests (`npm.cmd test`, then `node tests\e2e\run.js --profile <p> --file <part>`);
   - look at it: the harness `app.screenshot('name')` per profile (see the design-review prompt for a script), or serve with `npm.cmd run tv-server` and open `/?mobile=1`, `/?tv=1`, `/?desktop=1` (+ `localStorage.tvMode='false'`) in real Google Chrome;
   - the data comes from the mock provider, never a real account.
6. **Add the tests that the change deserves**: unit for pure logic; an e2e test per affected profile (`suite(...)` in `tests/e2e/`); a robust test when a failure path is part of the feature.
7. **TV:** drive it with the D-pad and colour keys (tv-remote-check prompt); the new control needs a visible, unclipped `.tv-focus` and Back must peel layers in order.
8. **Android-affecting** (native, status bar, player overlay, gestures): run the android-device-check prompt.
9. **Docs:** add new events, back handlers, flags, persisted keys (`Core.Storage.KEYS`), themes or commands to the ARCHITECTURE / DESIGN-SYSTEM tables; add a README line only for user-visible features; update `docs/STATUS.md` when the change closes or moves an open item.
10. **Commit** per step: `area: summary` (lower case), bullet body, trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. Do not push or tag.

## Verify

```powershell
npm.cmd test
npm.cmd run test:e2e              # or: node tests\e2e\run.js --profile tv --file <part>
node build-android.js --no-sync   # still stages when index.html, js/ or styles/ changed
node build-lg-tv.js               # same, for the TV bundle
git diff --stat                   # mobile code only in js/mobile*.js and styles/mobile.css
```

## Expected output

A short report: the acceptance criteria per profile; files touched and why there; test results; paths of the screenshots (`tests/reports/shots/...`, not committed); docs updated; known limits or follow-ups. No secrets anywhere in the diff or the report.
