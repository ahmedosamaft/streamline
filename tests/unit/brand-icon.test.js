'use strict';
/* icon.ico is the icon of the Windows executable, installer, window and favicon. Every frame must show the brand mark: the
 * file once shipped with 16 to 128 px frames that were dark corners of the artwork, because scripts/build-brand.js shot the
 * frames concurrently on one page (the check in tests/helpers/icon-check.js reads the frames' pixels). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { iconProblems } = require('../helpers/icon-check');

test('icon.ico shows the brand mark at every size from 16 to 256 px', () => {
  assert.deepEqual(iconProblems(fs.readFileSync(path.join(__dirname, '..', '..', 'icon.ico'))), []);
});
