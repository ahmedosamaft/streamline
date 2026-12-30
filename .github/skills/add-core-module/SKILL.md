---
name: add-core-module
description: "Add a new pure data-layer module to js/core with a UMD wrapper, unit tests, script tag, load-order check and staging check."
disable-model-invocation: true
argument-hint: what the module does, what it depends on, and what app.js will use it for
---
# Add a core module (UMD + unit test)

**Goal.** Create `${input:module:Module name and purpose, e.g. "recents: bounded recently-searched terms list"}` in `js/core/` as a pure, unit-tested module, wire it into the app, and keep every platform bundle loading it in the right order.

## Read first

- [AGENTS.md](../../AGENTS.md) rules 3, 8, 9, 10; [.github/instructions/app-core.instructions.md](../instructions/app-core.instructions.md).
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) section 2 (script order) and section 3 ("The data layer"), and an existing small module as a template: `js/core/lru.js` (no dependencies) or `js/core/m3u.js`; one with a dependency: `js/core/catalog.js`.
- [docs/TESTING.md](../../docs/TESTING.md) (unit tests) and `tests/unit/core-umd.test.js`.

## Contract of a core module

- Classic script, UMD wrapper, `'use strict'`, no DOM, no network, no storage, no globals beyond its namespace; time, storage and logging come in by injection (`create({ now, log })`) so tests run it with fakes.
- It may only use core modules that load **before** it.
- Rebuildable caches register with `Core.Memory`; persisted keys are registered in `Core.Storage.KEYS`; anything logged is redacted.

## Steps

1. **Design the API** in a short comment block at the top of the file: what goes in, what comes out, failure behaviour (never throw on damaged input), complexity for 60,000 items.
2. **Write the module** `js/core/<name>.js`:

```js
/* <One line: what it does>. UMD: window.StreamlineCore.<Name> / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./text'));
  else (root.StreamlineCore = root.StreamlineCore || {}).<Name> = factory(root.StreamlineCore.Text);
})(typeof self !== 'undefined' ? self : this, function (Text) {
  'use strict';
  /* ... */
  return { /* public API */ };
});
```

3. **Write the unit test first or alongside**: `tests/unit/core-<name>.test.js` with `node:test` and `node:assert/strict`, `require('../../js/core/<name>')`. Cover the normal case, edge cases (empty, huge, damaged input, Arabic text if it handles titles), and a budget if it is on a hot path. Use `tests/unit/core-fixtures.js` for catalog-sized data.
4. **Register it**: add `<script src="js/core/<name>.js"></script>` to `index.html` after the modules it needs and before `js/app.js`; add the name to `ORDER` in `tests/unit/core-umd.test.js` (same position) and its namespace to the expected key list in that test.
5. **Wire it in `app.js`** in the right region (state and DOM stay there); pass what it needs; keep call sites small. If it holds memory, register a drop with `memoryGovernor`; if it persists, add the key to `Core.Storage.KEYS` and read with a guard.
6. **Prove staging**: `node build-android.js --no-sync` and `node build-lg-tv.js` (they copy `js/` as a folder; a missing tag is caught by `core-umd.test.js`, not by staging).
7. **Run** `npm.cmd test`, then the e2e files for the screens that use it (`node tests\e2e\run.js --file <part>`), then the three-profile check.
8. **Docs**: add a row to the data-layer table in ARCHITECTURE section 3 (and the script order table in section 2).
9. **Commit**: `core: <what>`, trailer `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.

## Verify

```powershell
npm.cmd test
node tests\e2e\run.js --profile mobile,tv,desktop --file core-data
node build-android.js --no-sync; node build-lg-tv.js
```

## Expected output

The module file, its test file, the `index.html` and `core-umd` edits, the `app.js` wiring, test results (including any budget numbers), and the docs rows added.
