---
description: Fix a Streamline bug with a reproduce-first workflow (failing check, root cause, minimal fix, regression test).
agent: agent
argument-hint: symptom, platform/profile, and steps if known
---
# Fix a bug (reproduce first)

**Goal.** Fix `${input:bug:Describe the symptom, the platform (TV / mobile / desktop / Electron / Android) and what you expected}` by proving the bug with a failing check **before** changing code, fixing the cause (not the symptom), and leaving a regression test behind.

## Read first

- [AGENTS.md](../../AGENTS.md) golden rules and the "Where new code goes" table.
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) for the layer involved (data flow, playback pipeline, Back chain, TV navigation, Android layer).
- [docs/VIBE-CODING.md](../../docs/VIBE-CODING.md): "Debugging on each platform" and "Pitfalls that burned us". Many bugs here are known traps (autoplay, fullscreen API, WebView pausing, status-bar tone, id-selector specificity, focus-ring clipping, hls.js on movie files).
- The `.github/instructions/*.instructions.md` file for the paths involved.

## Steps

1. **Reproduce.** Pin down platform, profile, viewport, theme, data and the exact steps. Reproduce in the cheapest environment that shows it: unit test for pure logic; browser profile (`?mobile=1`, `?tv=1`, `?desktop=1` + `localStorage.tvMode='false'`) with the mock provider for UI/flow; emulator or TV only if it is device-specific. Capture the console, Settings > Logs (`logApp` entries, secrets are redacted) and a screenshot. Never reproduce against a real account.
2. **Write the failing check first**: a `node --test` case in `tests/unit/`, or an e2e/robust case with the mock provider (use its fault injection for 403/503, HTML instead of JSON, stalls, slow start). Run it and confirm it **fails for the right reason**. If you cannot automate it, write the manual script (numbered steps and the expected vs actual result) in your report.
3. **Find the root cause.** Read the code path end to end; use `git log -S"<symbol>" -- js/app.js` and `git blame` to see why it is the way it is; add temporary `logApp('INFO', ...)` lines and remove them afterwards. State the cause in one sentence before you edit. Check whether the same flaw exists in a sibling path (other engine, other profile, other dialog).
4. **Fix minimally, in the right layer** (shared code only when the bug is shared; mobile code only in the mobile files). Do not fix unrelated things; note them instead. Keep the patterns: events for signalling, `NativeBridge` for native, `BackNavigator` for Back.
5. **Prove it.** The failing check now passes; run the neighbouring tests and the three-profile browser check; for TV bugs also the D-pad path; for Android bugs the emulator (android-device-check prompt).
6. **Regression test stays** in the commit. If the bug was a non-obvious trap, add a bullet to "Pitfalls that burned us" in `docs/VIBE-CODING.md`.
7. **Commit**: `Area: what was fixed`, body with symptom, cause, fix and test; trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.

## Verify

```powershell
npm.cmd test
npm.cmd run test:e2e
npm.cmd run test:robust     # playback / network bugs
git diff --stat
```

## Expected output

- Symptom, root cause (one sentence), fix (what and why there).
- Proof: the failing run before, the passing run after (test names, not screenshots of real data).
- Profiles/platforms checked, anything not verifiable here (say so plainly), follow-ups.
