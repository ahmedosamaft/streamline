'use strict';
/* One cold start measured the same way everywhere (startup and ab scenarios): the system's numbers from `am start -W`,
 * the page's paint timing relative to the moment the process was forked, long main-thread tasks while it boots, and the
 * memory of the app process and of the WebView renderer once the page has settled. */
const dev = require('./device');

/** The app's own Startup marks of the last launch ({step: ms since the process was forked}), see Startup.java. */
function startupMarks() {
  const marks = {};
  for (const line of dev.shell('logcat -d -s Startup:I', { check: false }).split('\n')) {
    const match = /Startup\s*:\s*\+(\d+) ms\s+(.*)$/.exec(line);
    if (match && marks[match[2].trim()] === undefined) marks[match[2].trim()] = Number(match[1]);
  }
  return marks;
}

async function coldStartRun({ settleMs = 5000 } = {}) {
  dev.forceStop();
  await dev.sleep(600);
  dev.shell('logcat -c', { check: false });
  const system = dev.coldStart({ settleMs: 100 });
  const page = await dev.page({ timeoutMs: 30000 });
  await dev.sleep(settleMs);
  const marks = startupMarks();
  const processStart = dev.processStartEpochMs();
  const web = await dev.webTimings(page);
  const items = await page.eval('typeof catalog === "undefined" ? 0 : catalog.live.length + catalog.vod.length + catalog.series.length').catch(() => -1);
  const memory = dev.memory();
  page.close();

  const sincePid = (offset) => web.origin + offset - processStart;
  const longTasks = web.tasks.filter((task) => task.start < settleMs);
  const lastLongTaskEnd = longTasks.reduce((end, task) => Math.max(end, task.start + task.duration), 0);
  return {
    totalMs: system.totalMs,
    waitMs: system.waitMs,
    nativeMs: web.origin - processStart,
    fpMs: sincePid(web.paint['first-paint']),
    fcpMs: sincePid(web.paint['first-contentful-paint']),
    lcpMs: web.lcp ? sincePid(web.lcp.t) : NaN,
    dclMs: sincePid(web.dcl),
    settledMs: lastLongTaskEnd ? sincePid(lastLongTaskEnd) : NaN,
    busyMs: longTasks.reduce((sum, task) => sum + task.duration, 0),
    cls: Number(web.shifts.reduce((sum, shift) => sum + shift.value, 0).toFixed(3)),
    items,
    // Native segments of the launch from the Startup marks (ms): process fork -> Application, -> Activity, WebView and
    // bridge creation, load start -> page started, page started -> painted.
    applicationMs: marks['application onCreate'],
    activityGapMs: marks['activity onCreate'] - marks['application onCreate'],
    bridgeMs: marks['bridge up (WebView created, plugins loaded)'] - marks['activity onCreate'],
    pageStartMs: marks['page started'] - marks['bridge up (WebView created, plugins loaded)'],
    paintGapMs: marks['page painted: splash goes'] - marks['page started'],
    appPssMb: memory.app ? memory.app.pssKb / 1024 : NaN,
    webPssMb: memory.renderer ? memory.renderer.pssKb / 1024 : NaN
  };
}

module.exports = { coldStartRun };
