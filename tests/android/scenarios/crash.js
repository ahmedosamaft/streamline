'use strict';
/* Crash resistance, as independent sections (--only=A,C runs just those). Every section opens the app itself and ends
 * with the same questions: is the app process alive, did the page come back with the cached catalog, did the media
 * notification go away, and did logcat see a crash of the app itself?
 *   A renderer crash while browsing        B ... while playing (notification and service must go)
 *   C ... while the app is hidden          D the loop guard (the 4th crash in a minute ends the app quietly)
 *   E process death while backgrounded     F "don't keep activities" with a paused title
 *   G rotation spam                        H font / theme / density / size changes
 *   I renderer crash with the mini player docked     J picture-in-picture over Home (the picture keeps playing)
 *   K split-screen: half-height window, the divider dragged while a title plays (no reload, no recreate)
 *   L picture-in-picture switched off for the app (appops): requests and Home are harmless, the sound carries on
 * The WebView renderer is crashed through the DevTools command Page.crash (a shell cannot signal an isolated process).
 * Needs the default mock catalog: node tests/mock/xtream-server.js --port 9333 --size default */
const app = require('../app');
const mock = require('../mock');

module.exports = {
  description: 'renderer crash (idle, playing, hidden, loop, docked), process death, finish-activities, rotation spam, config changes, PiP',
  async run({ dev, args, log, check }) {
    mock.expose(Number(args['mock-port']) || mock.MOCK.port);
    dev.logcatClear();
    const only = args.only ? String(args.only).split(',') : null;

    const crash = (page) => page.send('Page.crash').catch(() => {});
    const catalogReady = async (page) => (await mock.catalogSize(page)) >= 3000;
    const originOf = (page) => page.eval('performance.timeOrigin');

    /** Waits until a new page (another timeOrigin than `origin`) shows the catalog again. */
    async function recovered(origin, timeoutMs = 45000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        try {
          const page = await dev.page({ timeoutMs: 2500 });
          const state = await page.eval('({ origin: performance.timeOrigin, items: typeof catalog === "undefined" ? 0 : catalog.live.length + catalog.vod.length + catalog.series.length })', { timeoutMs: 4000 });
          if (state.origin !== origin && state.items >= 3000) return { page, ms: Date.now() - started };
          page.close();
        } catch {
          // still restarting
        }
        await dev.sleep(500);
      }
      return null;
    }

    const section = async (id, title, body) => {
      if (only && !only.includes(id)) return;
      log(`\n== ${id}. ${title}`);
      try {
        await body();
      } catch (error) {
        check(`${id}. ${title}: ran to the end`, false, error.message);
      }
    };

    await section('A', 'renderer crash while browsing', async () => {
      const page = await app.open();
      const pid = dev.pid();
      const origin = await originOf(page);
      const renderersBefore = dev.rendererPids();
      crash(page);
      const back = await recovered(origin);
      check('the page comes back with the cached catalog', Boolean(back), back ? `${back.ms} ms` : 'no recovery');
      check('same app process, a new renderer', dev.pid() === pid && dev.rendererPids().some((id) => !renderersBefore.includes(id)));
      check('the app is on top', app.topActivity() !== '');
      if (back) back.page.close();
    });

    await section('B', 'renderer crash while playing', async () => {
      const page = await app.open();
      await app.playFirst(page);
      await dev.sleep(1500);
      check('media notification and service are up while playing', app.playbackNotification() && app.playbackServiceRunning());
      const origin = await originOf(page);
      crash(page);
      const back = await recovered(origin);
      check('the page comes back', Boolean(back), back ? `${back.ms} ms` : 'no recovery');
      check('notification and service are gone', !app.playbackNotification() && !app.playbackServiceRunning());
      if (back) back.page.close();
    });

    await section('C', 'renderer crash while the app is hidden', async () => {
      const page = await app.open();
      const origin = await originOf(page);
      dev.home();
      await dev.sleep(1500);
      crash(page);
      await dev.sleep(3500);
      check('the app process survives', dev.pid() > 0);
      page.close();
      dev.start();
      const back = await recovered(origin);
      check('the page is rebuilt when the app returns', Boolean(back), back ? `${back.ms} ms` : 'no recovery');
      if (back) back.page.close();
    });

    await section('D', 'crash loop guard', async () => {
      let page = await app.open();
      const pid = dev.pid();
      for (let round = 1; round <= 4; round++) {
        const origin = await originOf(page);
        crash(page);
        if (round === 4) break;
        const back = await recovered(origin);
        if (!back) break;
        page = back.page;
      }
      await dev.sleep(4000);
      check('the app stops reloading and leaves the screen', app.topActivity() === '');
      check('the process is not killed and no crash is reported', dev.pid() === pid && dev.problems().length === 0);
      dev.start();
      page = await app.open();
      check('a fresh launch works again', await catalogReady(page));
      page.close();
    });

    await section('E', 'process death while backgrounded', async () => {
      const page = await app.open();
      page.close();
      dev.home();
      await dev.sleep(2500);
      dev.shell(`am kill ${dev.PACKAGE}`);
      if (!(await app.waitFor(() => dev.pid() === 0, { timeoutMs: 4000 }))) dev.shell(`run-as ${dev.PACKAGE} kill -9 ${dev.pid()}`, { check: false });
      await app.waitFor(() => dev.pid() === 0, { timeoutMs: 4000 });
      check('the backgrounded app process is gone', dev.pid() === 0);
      const back = await app.open();
      check('reopening restores the app with its catalog', await catalogReady(back));
      back.close();
    });

    await section('F', "the activity destroyed while a title is open (\"don't keep activities\" and a task relaunch)", async () => {
      dev.putSetting('global', 'always_finish_activities', 1);
      try {
        // Android destroys the stopped activity at once, so every Home is a recreation: nothing may pile up.
        let page = await app.open();
        page.close();
        for (let i = 0; i < 5; i++) {
          dev.home();
          await dev.sleep(1500);
          dev.start();
          await dev.sleep(2500);
        }
        page = await app.open();
        check("five leave-and-return cycles with the activity destroyed each time", await catalogReady(page));
        const m = dev.memory().app;
        check('no activity or WebView piles up', m.activities <= 2 && m.webViews <= 2, `${m.activities} activities, ${m.webViews} WebViews`);

        // A title is open (paused, so Home does not float it) and the activity is destroyed under it: its notification
        // and service must go with it. A relaunch of the task (CLEAR_TASK) destroys the activity and keeps the process.
        await app.playFirst(page);
        await page.eval("document.getElementById('v').pause(); true");
        await app.waitFor(() => app.playbackNotification(), { timeoutMs: 4000 });
        check('the paused title keeps its notification while the app is up', app.playbackNotification(), `service ${app.playbackServiceRunning()}`);
        const pid = dev.pid();
        page.close();
        dev.shell(`am start -n ${dev.ACTIVITY} -f 0x10008000`); // NEW_TASK | CLEAR_TASK
        await app.waitFor(() => !app.playbackNotification() && !app.playbackServiceRunning(), { timeoutMs: 8000 });
        check('no notification or service outlives the destroyed activity', !app.playbackNotification() && !app.playbackServiceRunning());
        check('the process survived the relaunch', dev.pid() === pid);
        page = await app.open();
        check('the relaunched app shows the catalog', await catalogReady(page));
        page.close();
      } finally {
        dev.putSetting('global', 'always_finish_activities', 'null');
      }
    });

    await section('G', 'rotation spam', async () => {
      const page = await app.open();
      const origin = await originOf(page);
      for (let i = 0; i < 24; i++) {
        dev.rotate(i % 2 === 0 ? 1 : 0);
        await dev.sleep(220);
      }
      dev.rotate(0);
      await dev.sleep(1500);
      check('the page was never reloaded', (await originOf(page)) === origin);
      const [width, height] = await page.eval('[innerWidth, innerHeight]');
      check('the layout follows the final rotation', height > width, `${width}x${height}`);
      dev.rotate('auto');
      page.close();
    });

    await section('H', 'configuration changes handled in place', async () => {
      const page = await app.open();
      const origin = await originOf(page);
      const pid = dev.pid();
      for (const [name, apply, undo] of [
        ['font scale 1.5', () => dev.setFontScale(1.5), () => dev.setFontScale(1.0)],
        ['dark mode', () => dev.setNight('yes'), () => dev.setNight('no')],
        ['display density 560', () => dev.setDensity(560), () => dev.setDensity('reset')],
        ['display size 720x1280', () => dev.setSize('720x1280'), () => dev.setSize('reset')]
      ]) {
        apply();
        await dev.sleep(1800);
        const same = (await originOf(page)) === origin;
        undo();
        await dev.sleep(1500);
        check(`${name}: handled in place`, same && dev.pid() === pid);
      }
      check('the page still answers', (await page.eval('1 + 1')) === 2);
      page.close();
    });

    await section('I', 'renderer crash with the mini player docked', async () => {
      const page = await app.open();
      await app.playFirst(page);
      dev.back();
      await dev.sleep(1500);
      const docked = await page.eval("document.body.classList.contains('mini')");
      const origin = await originOf(page);
      crash(page);
      const back = await recovered(origin);
      check(`the page comes back (mini player ${docked ? 'docked' : 'not docked'})`, Boolean(back), back ? `${back.ms} ms` : 'no recovery');
      if (back) {
        check('the player is not stuck on screen', !(await back.page.eval("document.body.classList.contains('mini') || document.body.classList.contains('pip')")));
        back.page.close();
      }
    });

    await section('J', 'picture-in-picture over Home', async () => {
      const page = await app.open();
      await app.playFirst(page);
      const before = await page.eval("document.getElementById('v').currentTime");
      dev.home();
      await dev.sleep(3500);
      const pip = /mInPictureInPictureMode=true|isInPictureInPictureMode=true|PIP|PictureInPicture/i.test(dev.shell('dumpsys activity activities | grep -iE "pip|pinned"', { check: false }));
      const after = await page.eval("document.getElementById('v').currentTime");
      check('Home floats the player and it keeps playing', after > before + 1, `${before.toFixed(1)}s -> ${after.toFixed(1)}s, pip=${pip}`);
      check('the media notification is still there', app.playbackNotification());
      dev.start();
      await dev.sleep(2000);
      check('returning from the floating window shows the app again', app.topActivity() !== '');
      page.close();
    });

    await section('K', 'split-screen: the app in half of the screen, the divider dragged while a title plays', async () => {
      const taskOf = (pkg) => (dev.shell('dumpsys activity activities', { check: false }).match(new RegExp(`Task\\{[0-9a-f]+ #(\\d+) type=standard A=\\d+:${pkg.replace(/\./g, '\\.')}`)) || [])[1];
      const [width, height] = dev.displaySize().physical;
      const page = await app.open();
      await app.playFirst(page);
      const origin = await originOf(page);
      const fullHeight = await page.eval('innerHeight');
      try {
        // A task in multi-window mode can be given any bounds: the same thing the system divider does.
        dev.shell(`am start -n ${dev.ACTIVITY} --windowingMode 6`, { check: false });
        await dev.sleep(1500);
        const mine = taskOf(dev.PACKAGE);
        dev.shell(`am task resize ${mine} 0 0 ${width} ${Math.round(height / 2)}`, { check: false });
        dev.shell('am start -n com.android.settings/.Settings --windowingMode 6', { check: false });
        await dev.sleep(1500);
        dev.shell(`am task resize ${taskOf('com.android.settings')} 0 ${Math.round(height / 2)} ${width} ${height}`, { check: false });
        await dev.sleep(2000);
        const half = await page.eval('innerHeight');
        check('the page takes the half-height window', half < fullHeight * 0.65, `${fullHeight} -> ${half} px`);
        check('the title keeps playing', await app.isPlaying(page));
        for (const bottom of [0.33, 0.7, 0.5]) {
          dev.shell(`am task resize ${mine} 0 0 ${width} ${Math.round(height * bottom)}`, { check: false });
          await dev.sleep(1300);
        }
        check('dragging the divider never reloads the page', (await originOf(page)) === origin);
        check('...and the title still plays', await app.isPlaying(page));
        check('the app is not recreated: one activity, one WebView', dev.memory().app?.activities === 1 && dev.memory().app?.webViews === 1);
      } finally {
        dev.shell('am force-stop com.android.settings', { check: false });
        page.close();
        dev.forceStop();
        dev.home();
        dev.start();
      }
    });

    await section('L', 'picture-in-picture switched off for the app in the system settings', async () => {
      const pinned = () => /Task\{[^}]*com\.streamline\.iptv[^}]*mode=pinned/.test(dev.shell('dumpsys activity activities', { check: false }));
      dev.shell(`cmd appops set ${dev.PACKAGE} PICTURE_IN_PICTURE deny`, { check: false });
      try {
        const page = await app.open();
        await app.playFirst(page);
        const before = await page.eval("document.getElementById('v').currentTime");
        const requested = await page.eval('Capacitor.Plugins.Playback.enterPip().then(() => "resolved", (error) => "rejected: " + error)');
        await dev.sleep(1500);
        check('an explicit picture-in-picture request is refused without harm', !pinned() && dev.pid() > 0 && (await page.eval('1 + 1')) === 2, String(requested));
        dev.home();
        await dev.sleep(3500);
        check('Home does not float the app', !pinned());
        const after = await page.eval("document.getElementById('v').currentTime");
        check('the sound carries on through the media service', after > before + 1 && app.playbackNotification(), `${before.toFixed(1)}s -> ${after.toFixed(1)}s`);
        dev.start();
        await dev.sleep(2000);
        check('the app comes back with the player intact', app.topActivity() !== '' && (await app.isPlaying(page)));
        page.close();
      } finally {
        dev.shell(`cmd appops set ${dev.PACKAGE} PICTURE_IN_PICTURE default`, { check: false });
      }
    });

    check('no crash or ANR of the app in logcat', dev.problems().length === 0, dev.problems().slice(0, 2).join(' | '));
    log(`renderer crashes injected: ${dev.rendererCrashes()}`);
  }
};
