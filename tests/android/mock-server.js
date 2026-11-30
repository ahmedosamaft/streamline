#!/usr/bin/env node
'use strict';
/* Starts the mock Xtream provider with its big lists generated up front (steady timings), for the device checks:
 *   node tests/android/mock-server.js --port 9334 --size huge [--gzip]
 * Prints MOCK_READY {url,port,size} once it listens. Stop it with Ctrl+C (or kill its PID). */
const { createMockServer } = require('../mock/xtream-server');

const args = Object.fromEntries(process.argv.slice(2).map((item, index, all) => (item.startsWith('--') ? [item.slice(2), all[index + 1] && !all[index + 1].startsWith('--') ? all[index + 1] : true] : null)).filter(Boolean));

(async () => {
  const size = args.size || 'default';
  const mock = createMockServer({ size, cacheLists: true, gzip: Boolean(args.gzip) });
  const { url, port } = await mock.listen(Number(args.port) || 9333, args.host || '127.0.0.1');
  await mock.prewarm();
  console.log(`MOCK_READY ${JSON.stringify({ url, port, size })}`);
  const stop = () => mock.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
