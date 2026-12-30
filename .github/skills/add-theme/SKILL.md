---
name: add-theme
description: "Add a colour theme to Streamline (registry entry, tokens block, WCAG contrast, screenshots on every profile)."
disable-model-invocation: true
argument-hint: theme name, mood, and base colours (dark or light)
---
# Add a theme

**Goal.** Add the theme `${input:theme:Name, dark or light, and the base and accent colours}` so it appears in Settings, passes the contrast tests, and looks right on mobile, TV and desktop.

## Read first

- [docs/DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md): "Tokens", "Themes" and "Adding a theme". `styles/tokens.css` (the theme blocks) and `js/theme.js` (the registry).
- [.github/instructions/styles.instructions.md](../instructions/styles.instructions.md).

## Rules

- The name is the product's own: it must not borrow another product's name or palette (a test bans `youtube`, `netflix`, `twitch`, `spotify`, `ocean`, `yt`). Display names start with a capital letter; keys are lower-case letters.
- Exactly one theme is light (`daylight`); a second light theme means changing that assertion in `tests/unit/design-system.test.js` on purpose and saying why.
- Colours are hex literals in the theme block (the contrast test parses them); everything else comes from the shared tokens.

## Steps

1. **Pick the colours.** Dark theme: `--bg` very dark, `--surf` / `--surf-2` / `--hover` stepping lighter, `--text` near white, `--mute` and `--faint` progressively quieter, `--acc` a saturated accent with a lighter `--acc-text`, `--acct` the label colour on the accent and the gradient (usually near black), `--line` a translucent tint.
2. **Registry** (`js/theme.js`): add `{ key, name, g: [stop1, stop2, stop3], bg, surf }` to `LIST` (gradient stops are the three brand gradient colours; `bg` feeds `<meta name="theme-color">`, `surf` the swatch).
3. **Tokens** (`styles/tokens.css`): add a `[data-theme="key"],[data-theme="key"] ::backdrop{...}` block after the existing ones (the selector list must also name `::backdrop`: on webOS 25 a `::backdrop` does not inherit `:root` variables, and a unit test fails otherwise), closing with `}` on its own line, with `--bg --surf --surf-2 --hover --line --text --mute --faint --acc --acc-rgb --acc-text --acct --shadow-rgb --glass-rgb color-scheme`, plus `--g1/--g2/--g3` and any of `--live --ok --danger` the base values would fail on.
4. **Contrast**: `npm.cmd test` (the `design-system` tests). Fix every failing pair by adjusting the colour, not the threshold. Pairs: text 7:1 on page and panels, muted text 4.5:1, placeholder 3:1, accent text 4.5:1, label on gradient stops and accent 4.5:1, white on `--live` 4.5:1, focus ring 3:1 on the page.
5. **Look at it**: screenshots on all three profiles, full and lite, for home, a category grid, the player page, Settings (the swatch and its selected tick), an empty state, the login dialog, the TV keyboard. Use the harness (`openApp({ profile, query: 'theme=<key>&lite=0' })` then `app.screenshot(name)`; see the design-review prompt for a script).
6. **Persistence and migration**: choosing the swatch stores the key (`theme`); `?theme=<key>` applies it; nothing else needs code (the status-bar tone reads the computed `--bg`).
7. **Docs**: add the theme to the table in `docs/DESIGN-SYSTEM.md`; mention it in the README only if the maintainer wants user-facing lists updated.
8. **Commit**: `design: <Name> theme`, trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.

## Verify

```powershell
npm.cmd test
node tests\e2e\run.js --file settings          # themes: switching, persistence, contrast
```

## Expected output

The registry and tokens diff, the contrast test result, before/after screenshots (paths under `tests\reports\shots\`, not committed) for each profile in full and lite, and any pair you had to tune.
