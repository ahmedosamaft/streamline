'use strict';
/* Robustness and low-resource suite: node tests/robust/run.js [--profile tv] [--grep text] [--file part] [--root DIR] ...
 * Failure injection (broken API answers, offline, hangs), storage abuse, odd and huge catalogs, CPU throttling,
 * monkey input, zapping, open/close leaks, rotation/visibility spam. Same flags as the e2e runner; every
 * tests/robust/**\/*.test.js is picked up. SL_SLOW=1 adds the slow cases (a server that never answers for minutes). */

const { main } = require('../helpers/runner');

main({ name: 'robust', dir: __dirname, timeout: 300000 }).then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
