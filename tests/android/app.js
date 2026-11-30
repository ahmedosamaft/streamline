'use strict';
/* App-level actions for the scenarios: wait for the catalog, play a title with a real tap, look at the native media
 * surfaces (notification, foreground service) and at the activity (on top, lifecycle state). Built on device.js (adb, CDP)
 * and mock.js (the catalog). */
const dev = require('./device');
const mock = require('./mock');

const isPlaying = (page) => page.eval("(() => { const v = document.getElementById('v'); return Boolean(v && v.currentTime > 0.5 && !v.paused && !v.ended); })()");

/** Starts the app (if needed), connects and waits until the catalog is on screen. Refuses to go on unless the app holds
 *  the mock's playlist: a scenario plays titles and must never do that against a real account. */
async function open({ min = 3000 } = {}) {
  dev.start();
  const page = await dev.page({ timeoutMs: 30000 });
  await mock.assertMock(page);
  await mock.waitForCatalog(page, { min, timeoutMs: 90000 });
  await dev.sleep(1200);
  return page;
}

/** Real tap on the first card of the grid; resolves once the picture is playing. A tap that lands while the screen is
 *  still settling (rotation, resize) or on a busy machine can be lost, so it is repeated twice before giving up. The saved
 *  resume positions are dropped first: the mock's title is 20 s long and would otherwise start where an earlier run left it,
 *  near its end, and a check that it "still plays" a few seconds later would fail by itself. */
async function playFirst(page, { timeoutMs = 14000, attempts = 3 } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await page.eval("typeof watchProg === 'object' && Object.keys(watchProg).forEach((id) => delete watchProg[id]); document.querySelector('#list') && (document.querySelector('#list').scrollTop = 0); true");
    await dev.sleep(500);
    last = await dev.tapElement(page, '#list .ch');
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await dev.sleep(400);
      if (await isPlaying(page)) return last;
    }
    if (await page.eval("!document.body.classList.contains('no-media')")) dev.back(); // a half-opened player: close it and try again
    await dev.sleep(800);
  }
  throw new Error('nothing played after the tap');
}

/** The media notification of the app (id 1, channel "playback") as the system lists it. */
const playbackNotification = () => /pkg=com\.streamline\.iptv[^\n]*channel=playback/.test(dev.shell('dumpsys notification --noredact', { check: false }));

/** Whether PlaybackService is a running service of the app. */
const playbackServiceRunning = () => /ServiceRecord\{[^}]*com\.streamline\.iptv\/\.PlaybackService/.test(dev.shell('dumpsys activity services com.streamline.iptv', { check: false }));

/** Resumed activity of the app, or '' when another one (or none) is on top. */
const topActivity = () => (dev.shell('dumpsys activity activities', { check: false }).match(/topResumedActivity=ActivityRecord\{[^}]*(com\.streamline\.iptv\/\.\w+)/) || [])[1] || '';

/** Lifecycle state of MainActivity as the system lists it (RESUMED, PAUSED, STOPPED...), '' when it does not exist (finished). */
function activityState() {
  const lines = dev.shell('dumpsys activity activities', { check: false }).split('\n');
  const start = lines.findIndex((line) => /\* Hist\s+#\d+: ActivityRecord\{[^}]*com\.streamline\.iptv\/\.MainActivity/.test(line));
  if (start < 0) return '';
  for (const line of lines.slice(start + 1, start + 80)) {
    if (/\* Hist\s+#/.test(line)) break;
    const state = /^\s+state=(\w+)/.exec(line);
    if (state) return state[1];
  }
  return '';
}

async function waitFor(check, { timeoutMs = 15000, intervalMs = 300 } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return true;
    await dev.sleep(intervalMs);
  }
  return false;
}

module.exports = { isPlaying, open, playFirst, playbackNotification, playbackServiceRunning, topActivity, activityState, waitFor };
