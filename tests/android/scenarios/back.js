'use strict';
/* Back on the device, with real key events:
 *   - the layers peel in order: the expanded player shrinks to the mini bar (the title keeps playing), the next Back closes
 *     it (the notification and the foreground service go with it);
 *   - Back at the root parks the task (moveTaskToBack) instead of finishing the activity: the process, the activity and the
 *     WebView stay, the next launch is a hot start and shows the very same page (no splash, no reload, no catalog boot).
 * Needs the default mock catalog: node tests/mock/xtream-server.js --port 9333 --size default
 * Options: --mock-port=9333 */
const path = require('path');
const app = require('../app');
const mock = require('../mock');

module.exports = {
  description: 'Back peels the player (expanded, mini bar, closed) and at the root parks the task: activity kept, hot relaunch, same page',
  async run({ dev, args, log, outDir, check }) {
    mock.expose(Number(args['mock-port']) || mock.MOCK.port);
    dev.logcatClear();
    let page = await app.open();
    const bodyHas = (name) => page.eval(`document.body.classList.contains(${JSON.stringify(name)})`);
    const nothingNative = () => !app.playbackNotification() && !app.playbackServiceRunning();

    log('\n== the layers of the player');
    await app.playFirst(page);
    await dev.sleep(1200);
    check('a title plays', await app.isPlaying(page));
    check('the foreground service runs while it plays', await app.waitFor(() => app.playbackServiceRunning(), { timeoutMs: 6000 }));
    dev.back();
    check('Back shrinks the expanded player into the mini bar', await app.waitFor(() => bodyHas('mini'), { timeoutMs: 4000 }));
    check('...and the title keeps playing', await app.isPlaying(page));
    await dev.sleep(900);
    dev.back();
    check('the next Back closes the player', await app.waitFor(() => bodyHas('no-media'), { timeoutMs: 4000 }));
    check('...and takes the notification and the service down', await app.waitFor(nothingNative, { timeoutMs: 6000 }));

    log('\n== Back at the root');
    await dev.sleep(900);
    const pid = dev.pid();
    const renderers = dev.rendererPids().join(',');
    const origin = await page.eval('performance.timeOrigin');
    dev.back();
    check('the task moves to the back (another app is on top)', await app.waitFor(() => app.topActivity() === '', { timeoutMs: 6000 }));
    check('...the activity is kept, not finished', await app.waitFor(() => app.activityState() === 'STOPPED', { timeoutMs: 6000 }), `state "${app.activityState()}"`);
    check('...with the same process', dev.pid() === pid);
    check('...and the same WebView renderer', dev.rendererPids().join(',') === renderers, `renderers ${renderers} -> ${dev.rendererPids().join(',')}`);
    check('...nothing is left running in the background', nothingNative());

    const launch = dev.shell(`am start -W -n ${dev.ACTIVITY}`);
    const state = (launch.match(/LaunchState:\s*(\w+)/) || [])[1];
    check('the next launch is a hot start', state === 'HOT', `LaunchState ${state}`);
    check('...and shows the activity again', await app.waitFor(() => app.activityState() === 'RESUMED', { timeoutMs: 6000 }));
    page.close();
    await dev.sleep(900);
    page = await dev.page({ timeoutMs: 20000 });
    check('...with the very same page (not reloaded)', (await page.eval('performance.timeOrigin')) === origin);
    check('...and its catalog', (await mock.catalogSize(page)) >= 3000);
    dev.screencap(path.join(outDir, 'back-relaunch.png'));
    page.close();

    check('no crash or ANR of the app in logcat', dev.problems().length === 0, dev.problems().slice(0, 2).join(' | '));
  }
};
