---
description: Add a feature to Streamline in small verified steps, respecting platform isolation (mobile, TV, desktop).
agent: agent
argument-hint: what the feature does and which platforms it touches
---
# Add a feature

**Goal.** Implement `${input:feature:Describe the feature, the platforms (mobile / TV / desktop / all) and what "done" looks like}` as a series of small steps, each verified in a browser profile, without regressing any other platform.

## Read first

1. [AGENTS.md](../../AGENTS.md): golden rules, "Where new code goes", definition of done.
2. [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md): the sections for the area you touch (platform profiles, event catalogue, Back chain, data flow, playback pipeline).
3. [docs/VIBE-CODING.md](../../docs/VIBE-CODING.md): the **recipe** that matches (tab/section, setting row, theme, event, `NativeBridge` method, remote key, mobile gesture, dialog).
4. The `.github/instructions/*.instructions.md` file for every path you will edit.

## Steps

1. **Restate** the feature as acceptance criteria per profile. For each of mobile, TV and desktop write one line: "unchanged" or the new behaviour. If a profile must stay unchanged, say how you will prove it.
2. **Decide where the code goes** with the table in AGENTS.md. Mobile-only means `js/mobile*.js` + `styles/mobile.css` under `body.mobile`. A platform difference becomes a `Platform.profile` flag.
3. **Find the nearest existing example** (grep for the recipe's anchor: `openDialogHandler`, `THEMES`, `Events.emit`, `COMMANDS`, `.set-row`) and copy its shape, naming and terse style.
4. **Plan at most five small steps**; each ends with something you can run and look at. Pure logic first, with a unit test in `tests/unit/` (it should fail before the code exists).
5. **Implement one step**, then verify it before starting the next:
   - serve: `npm.cmd run tv-server`, open `http://localhost:8787/?mobile=1&r=1`, `?tv=1`, `?desktop=1` (+ `localStorage.tvMode='false'`) in real Google Chrome;
   - use the mock provider or a seeded catalog, never a real account;
   - save a screenshot per profile for UI changes.
6. **TV:** drive it with the D-pad and colour keys (see the tv-remote-check prompt); the new control needs a visible, unclipped `.tv-focus` and Back must peel layers in order.
7. **Android-affecting** (native, status bar, player overlay, gestures): run the android-device-check prompt.
8. **Docs:** add new events, back handlers, flags, persisted keys or commands to the ARCHITECTURE tables; add a README line only for user-visible features.
9. **Commit** per step: `Area: summary`, bullet body, trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. Do not push or tag.

## Verify

```powershell
npm.cmd test
npm.cmd run test:e2e        # when present in this checkout
node build-android.js --no-sync   # still stages when index.html, js/ or styles/ changed
node build-lg-tv.js               # same, for the TV bundle
git diff --stat                   # mobile code only in js/mobile*.js and styles/mobile.css
```

## Expected output

A short report: the acceptance criteria per profile; files touched and why there; test results; paths of the screenshots (`tests/reports/...`, not committed); docs updated; known limits or follow-ups. No secrets anywhere in the diff or the report.
