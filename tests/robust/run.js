'use strict';
/* Robustness and low-resource suite: node tests/robust/run.js [--profile tv] [--grep text] [--file part] [--root DIR] ...
 * Failure injection (broken API answers, offline, hangs), storage abuse, odd and huge catalogs, CPU throttling, capped
 * heaps, monkey input, zapping, open/close leaks, rotation/visibility spam, stale caches, credential leaks. Same flags
 * as the e2e runner; every tests/robust/**\/*.test.js is picked up.
 *
 * Environment knobs (all optional):
 *   SL_SLOW=1               also run the cases that wait out the app's 25 s timeouts (a provider that never answers)
 *   SL_SEED=n               seed of the monkey and the rotation fuzz (a failure prints it; the same seed replays it)
 *   SL_MONKEY_SECONDS=n     length of the monkey per profile (default 60)
 *   SL_LEAK_CYCLES=n        open/close cycles of the player leak test (default 60)
 *   SL_HEAP_LIMITS=a,b,c    JS heap caps in MB for the huge-catalog test (default 512,256,192,128; >= SL_HEAP_MUST_PASS must pass)
 *   SL_NO_TODO=1            run the known-bug (todo) tests of stale-cache, credentials and storage as ordinary tests, to see the failures
 *   SL_APP_ENV='{"A":"1"}'  extra environment for the app's server.js (the harness already sets PROXY_ALLOW_LOOPBACK=1) */

const { main } = require('../helpers/runner');

main({ name: 'robust', dir: __dirname, timeout: 300000 }).then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
