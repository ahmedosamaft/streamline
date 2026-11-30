'use strict';
/* PlaybackService, the media notification and the media session, from the system's side:
 *   P  permission: with the notification permission denied playback and the media session still work
 *   M  media session: pause / play / stop dispatched like a headset or the lock screen would
 *   E  the end of a title takes the notification down
 *   T  the task removed (swiped from recents) stops the service and removes the notification
 *   B  a foreground-service start refused while the app is in the background never crashes the app
 * Needs the default mock catalog: node tests/mock/xtream-server.js --port 9333 --size default
 * Options: --only=P,M  --mock-port=9333 */
const app = require('../app');
const mock = require('../mock');

const NOTIFICATIONS = 'android.permission.POST_NOTIFICATIONS';

module.exports = {
  description: 'media notification, foreground service and media session: permission denied, media keys, end of title, task removal, refused start',
  async run({ dev, args, log, check }) {
    mock.expose(Number(args['mock-port']) || mock.MOCK.port);
    dev.logcatClear();
    const only = args.only ? String(args.only).split(',') : null;
    const granted = () => /POST_NOTIFICATIONS: granted=true/.test(dev.shell(`dumpsys package ${dev.PACKAGE}`, { check: false }));
    const originalGrant = granted();

    const section = async (id, title, body) => {
      if (only && !only.includes(id)) return;
      log(`\n== ${id}. ${title}`);
      try {
        await body();
      } catch (error) {
        check(`${id}. ${title}: ran to the end`, false, error.message);
      }
    };
    const sessionActive = () => /Streamline com\.streamline\.iptv[\s\S]{0,400}?active=true/.test(dev.shell('dumpsys media_session', { check: false }));

    try {
      await section('P', 'notification permission denied', async () => {
        dev.shell(`pm revoke ${dev.PACKAGE} ${NOTIFICATIONS}`, { check: false }); // also restarts the app process
        await dev.sleep(1500);
        const page = await app.open();
        await app.playFirst(page);
        await dev.sleep(1500);
        check('the title plays without the permission', await app.isPlaying(page));
        check('the media session is active', sessionActive());
        check('the foreground service runs', app.playbackServiceRunning(), `notification listed: ${app.playbackNotification()}`);
        page.close();
      });

      await section('M', 'media session commands', async () => {
        dev.shell(`pm grant ${dev.PACKAGE} ${NOTIFICATIONS}`, { check: false });
        await dev.sleep(1500);
        const page = await app.open();
        await app.playFirst(page);
        await dev.sleep(1500);
        check('the notification has its buttons (back, pause, forward, stop)', /pkg=com\.streamline\.iptv[^\n]*channel=playback[^\n]*actions=4/.test(dev.shell('dumpsys notification --noredact', { check: false })));
        dev.shell('cmd media_session dispatch pause', { check: false });
        check('pause from the media session pauses the video', await app.waitFor(() => page.eval("document.getElementById('v').paused"), { timeoutMs: 4000 }));
        dev.shell('cmd media_session dispatch play', { check: false });
        check('play resumes it', await app.waitFor(() => app.isPlaying(page), { timeoutMs: 5000 }));
        dev.shell('cmd media_session dispatch stop', { check: false });
        check('stop closes the player', await app.waitFor(() => page.eval("document.body.classList.contains('no-media')"), { timeoutMs: 5000 }));
        check('...and takes the notification and service down', await app.waitFor(() => !app.playbackNotification() && !app.playbackServiceRunning(), { timeoutMs: 6000 }));
        page.close();
      });

      await section('E', 'end of the title', async () => {
        const page = await app.open();
        await app.playFirst(page);
        const length = await page.eval("document.getElementById('v').duration");
        await page.eval("document.getElementById('v').currentTime = Math.max(0, document.getElementById('v').duration - 2); true");
        check('the notification goes when the title ends', await app.waitFor(() => !app.playbackNotification() && !app.playbackServiceRunning(), { timeoutMs: 15000 }), `fixture ${Math.round(length)} s`);
        page.close();
      });

      await section('T', 'task removed', async () => {
        const page = await app.open();
        await app.playFirst(page);
        await dev.sleep(1200);
        const taskId = (dev.shell('dumpsys activity activities', { check: false }).match(/Task\{[0-9a-f]+ #(\d+) type=standard A=\d+:com\.streamline\.iptv/) || [])[1];
        check('the app has a task to remove', Boolean(taskId), `task ${taskId}`);
        page.close();
        dev.shell(`cmd activity stack remove ${taskId}`, { check: false });
        check('removing the task takes the notification and service down', await app.waitFor(() => !app.playbackNotification() && !app.playbackServiceRunning(), { timeoutMs: 8000 }));
        check('the app is not on screen any more', app.topActivity() === '');
      });

      await section('B', 'foreground service start refused in the background', async () => {
        const page = await app.open();
        await app.playFirst(page);
        await page.eval("document.getElementById('v').pause(); true"); // paused: Home must not float it
        await dev.sleep(1200);
        dev.home();
        await dev.sleep(16000); // long enough for the app to lose its foreground exemptions
        await page.eval('Capacitor.Plugins.Playback.stop().then(() => true, () => false)'); // the shell cannot stop a non-exported service
        await dev.sleep(1500);
        const stopped = !app.playbackServiceRunning();
        dev.logcatClear();
        // The page asks for the native session again while the app is in the background and the service is gone.
        await page.eval("Capacitor.Plugins.Playback.update({ title: 'refused', subtitle: 'test', playing: true, live: false, position: 1, duration: 20, ratio: [16, 9] }).then(() => true, () => false)");
        await dev.sleep(2500);
        const started = app.playbackServiceRunning();
        check('the service was stopped for the test', stopped);
        check('the app survives whether Android allowed the start or refused it', dev.pid() > 0 && dev.problems().length === 0, `service ${started ? 'started (allowed)' : 'not started (refused or skipped)'}`);
        check('the page still answers', (await page.eval('1 + 1')) === 2);
        page.close();
        dev.start();
      });
    } finally {
      dev.shell(`pm ${originalGrant ? 'grant' : 'revoke'} ${dev.PACKAGE} ${NOTIFICATIONS}`, { check: false });
    }

    check('no crash or ANR of the app in logcat', dev.problems().length === 0, dev.problems().slice(0, 2).join(' | '));
  }
};
