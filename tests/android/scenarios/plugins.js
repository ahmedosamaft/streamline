'use strict';
/* Every native surface the web layer calls, once, on the build under test. Run it on the shrunk release build
 * (node tests/android/release.js --inspectable --install): that is where a missing keep rule for a plugin or a framework
 * callback would show up as a method that is gone or a call that rejects. Needs the mock provider for the HTTP call
 * (default port 9333). */
const mock = require('../mock');

const plugin = (call) => `(async () => { try { const result = await (${call}); return { ok: true, result: result === undefined ? null : result }; } catch (error) { return { ok: false, error: String(error && error.message || error) }; } })()`;

module.exports = {
  description: 'each Capacitor plugin and our own (Playback, Shell) answers: App, ScreenOrientation, StatusBar, SystemBars, CapacitorHttp',
  async run({ dev, args, log, check, result }) {
    const port = Number(args['mock-port']) || mock.MOCK.port;
    mock.expose(port);
    dev.start();
    const page = await dev.page({ timeoutMs: 30000 });
    await page.eval('Boolean(window.Capacitor && Capacitor.isNativePlatform())');
    const call = (source) => page.eval(plugin(source));
    const seen = {};
    const expectOk = async (name, source, verify = () => true) => {
      const outcome = await call(source);
      seen[name] = outcome;
      check(name, outcome.ok && verify(outcome.result), outcome.ok ? JSON.stringify(outcome.result).slice(0, 110) : outcome.error);
      return outcome;
    };

    check('the app runs as an Android native platform', (await page.eval("Capacitor.getPlatform() + ':' + Capacitor.isNativePlatform()")) === 'android:true');
    for (const name of ['App', 'StatusBar', 'ScreenOrientation', 'SystemBars', 'CapacitorHttp', 'Playback', 'Shell']) {
      check(`plugin ${name} is registered`, await page.eval(`Capacitor.isPluginAvailable(${JSON.stringify(name)})`));
    }

    await expectOk('App.getInfo names this app', 'Capacitor.Plugins.App.getInfo()', (info) => info.id === 'com.streamline.iptv' && /^\d+\.\d+/.test(info.version));
    await expectOk('Shell.setBackdrop', "Capacitor.Plugins.Shell.setBackdrop({ color: '#0B0C14', remember: false })");
    await expectOk('Shell.ready', 'Capacitor.Plugins.Shell.ready()');
    await expectOk('Shell.addListener(memory) returns a handle', "Promise.resolve(Capacitor.Plugins.Shell.addListener('memory', () => {})).then((handle) => typeof handle.remove)", (type) => type === 'function');
    await expectOk('Playback.isPipSupported', 'Capacitor.Plugins.Playback.isPipSupported()', (value) => typeof value.supported === 'boolean');
    await expectOk('StatusBar.setStyle', "Capacitor.Plugins.StatusBar.setStyle({ style: 'DARK' })");
    await expectOk('StatusBar.setBackgroundColor', "Capacitor.Plugins.StatusBar.setBackgroundColor({ color: '#0B0C14' })");
    await expectOk('StatusBar.hide', 'Capacitor.Plugins.StatusBar.hide()');
    await expectOk('StatusBar.show', 'Capacitor.Plugins.StatusBar.show()');
    await expectOk('SystemBars.setStyle', "Capacitor.Plugins.SystemBars.setStyle({ style: 'DARK', bar: 'StatusBar' })");

    await expectOk('ScreenOrientation.lock(landscape)', "Capacitor.Plugins.ScreenOrientation.lock({ orientation: 'landscape' })");
    await dev.sleep(2500);
    const landscape = await page.eval('innerWidth > innerHeight');
    check('...and the page is in landscape', landscape);
    await expectOk('ScreenOrientation.orientation', 'Capacitor.Plugins.ScreenOrientation.orientation()', (value) => /landscape/.test(value.type));
    await expectOk('ScreenOrientation.unlock', 'Capacitor.Plugins.ScreenOrientation.unlock()');
    dev.rotate(0);
    await dev.sleep(1500);

    await expectOk('CapacitorHttp.get reaches the provider', `Capacitor.Plugins.CapacitorHttp.get({ url: 'http://localhost:${port}/player_api.php?username=demo&password=demo' })`, (response) => response.status === 200 && Boolean(response.data));
    await expectOk('fetch() goes through the native HTTP layer to a server without CORS', `fetch('http://localhost:${port}/player_api.php?username=demo&password=demo').then((r) => r.status)`, (status) => status === 200);

    check('no crash or ANR of the app in logcat', dev.problems().length === 0, dev.problems().slice(0, 2).join(' | '));
    result('calls', seen);
    page.close();
  }
};
