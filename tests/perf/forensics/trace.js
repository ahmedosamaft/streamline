'use strict';
/* Recording helpers for the performance forensics (tests/perf/forensics): Chrome traces through the browser's CDP
 * session (streamed to a gzip file, never held in memory) and V8 CPU profiles through the page's CDP session. */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CATEGORIES = {
  // What the DevTools Performance panel records: scripting, compile, style/layout/paint, GC, image decode, tasks.
  timeline: ['-*', 'devtools.timeline', 'v8.execute', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'blink.user_timing', 'v8'].join(','),
  // Plus why styles and layouts were invalidated (heavier: used for the interaction phases only) and call stacks of layouts.
  invalidation: ['-*', 'devtools.timeline', 'v8.execute', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'disabled-by-default-devtools.timeline.invalidationTracking', 'disabled-by-default-devtools.timeline.stack', 'toplevel', 'blink.user_timing', 'v8'].join(','),
  // Plus Blink and compositor internals, to name the main-thread time the timeline leaves unlabelled ("task overhead").
  deep: ['-*', 'devtools.timeline', 'v8.execute', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'blink.user_timing', 'v8', 'blink', 'cc'].join(','),
  // Per-selector match statistics of every style recalculation (which CSS selectors cost the most).
  selectors: ['-*', 'devtools.timeline', 'v8.execute', 'disabled-by-default-devtools.timeline', 'toplevel', 'blink.user_timing', 'disabled-by-default-blink.debug'].join(',')
};

/** Starts a trace on the browser; stop() resolves with { file, bytes } (the trace is gzip-compressed JSON). */
async function startTrace(browser, file, categories = CATEGORIES.timeline) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Tracing.start', { categories, transferMode: 'ReturnAsStream', streamFormat: 'json', bufferUsageReportingInterval: 0 });
  return {
    async stop() {
      const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end');
      const { stream } = await done;
      const gz = zlib.createGzip({ level: 6 });
      const out = fs.createWriteStream(file);
      gz.pipe(out);
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream, size: 1 << 20 });
        if (chunk.data) gz.write(chunk.base64Encoded ? Buffer.from(chunk.data, 'base64') : chunk.data);
        if (chunk.eof) break;
      }
      await cdp.send('IO.close', { handle: stream }).catch(() => {});
      await new Promise((resolve) => { out.on('finish', resolve); gz.end(); });
      await cdp.detach().catch(() => {});
      return { file, bytes: fs.statSync(file).size };
    }
  };
}

/** Starts the V8 sampling profiler on a page session; stop() resolves with the profile object. */
async function startProfile(cdp, intervalUs = 500) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: intervalUs });
  await cdp.send('Profiler.start');
  return {
    async stop() {
      const { profile } = await cdp.send('Profiler.stop');
      return profile;
    }
  };
}

const writeGzJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(value), { level: 6 }));
};
const readGzJson = (file) => JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));

module.exports = { CATEGORIES, startTrace, startProfile, writeGzJson, readGzJson };
