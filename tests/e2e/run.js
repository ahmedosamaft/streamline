'use strict';
/* End-to-end suite: node tests/e2e/run.js [--profile tv] [--grep text] [--root DIR] ... (see tests/helpers/runner.js).
 * Every tests/e2e/**\/*.test.js runs; add a file and it is picked up. */

const { main } = require('../helpers/runner');

main({ name: 'e2e', dir: __dirname }).then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
