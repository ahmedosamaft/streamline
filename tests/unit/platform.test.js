'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('../helpers/load-script');

const UA = {
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  webos: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.129 Safari/537.36 WebAppManager',
  tizen: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36',
  bravia: 'Mozilla/5.0 (Linux; Android 11; BRAVIA 4K UR3 Build/RTT4.220128.001) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.88 Safari/537.36',
  fireTv: 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) AppleWebKit/537.36 (KHTML, like Gecko) Silk/101.3.1 like Chrome/101.0.4951.61 Safari/537.36',
  androidTv: 'Mozilla/5.0 (Linux; Android 12; Android TV Build/STT1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36'
};

function platform({ ua = UA.desktop, search = '', extra = {} } = {}) {
  const win = loadScripts(['js/platform.js'], { navigator: { userAgent: ua }, location: { search }, ...extra });
  return win.Platform;
}
const ids = (p) => [p.profile.id, p.isMobile, p.isSmartTv, p.isNativeApp];

describe('Platform detection', () => {
  test('a desktop browser gets the desktop profile', () => {
    assert.deepEqual(ids(platform()), ['desktop', false, false, false]);
  });

  test('phones and tablets are mobile', () => {
    for (const ua of [UA.android, UA.iphone, UA.ipad]) assert.deepEqual(ids(platform({ ua })).slice(0, 2), ['mobile', true], ua);
  });

  test('LG webOS, Tizen and Sony Bravia identify as smart TVs', () => {
    for (const ua of [UA.webos, UA.tizen, UA.bravia]) assert.deepEqual(ids(platform({ ua })).slice(0, 3), ['tv', false, true], ua);
  });

  test('other smart-TV user agent markers are recognised', () => {
    for (const marker of ['NetCast', 'HbbTV/1.5', 'VIDAA', 'Viera', 'SmartTV', 'LGTV']) {
      assert.equal(platform({ ua: `Mozilla/5.0 (X11; Linux) ${marker}` }).isSmartTv, true, marker);
    }
  });

  test('Android devices that say TV or are Fire TV sticks are not treated as phones', () => {
    assert.equal(platform({ ua: UA.androidTv }).isMobile, false);
    assert.equal(platform({ ua: UA.fireTv }).isMobile, false);
  });

  test('the PalmSystem / webOS globals mark a smart TV whatever the user agent says', () => {
    assert.equal(platform({ extra: { PalmSystem: {} } }).profile.id, 'tv');
    assert.equal(platform({ extra: { webOS: {} } }).profile.id, 'tv');
    assert.equal(platform({ ua: UA.android, extra: { PalmSystem: {} } }).isMobile, false);
  });

  test('the Capacitor shell makes any user agent mobile, but a smart TV stays a TV', () => {
    const native = { Capacitor: { isNativePlatform: () => true } };
    const p = platform({ extra: native });
    assert.deepEqual(ids(p), ['mobile', true, false, true]);
    assert.equal(platform({ ua: UA.webos, extra: native }).isMobile, false);
  });

  test('Capacitor running in a plain browser (isNativePlatform false) is not a native app', () => {
    assert.equal(platform({ extra: { Capacitor: { isNativePlatform: () => false } } }).isNativeApp, false);
  });

  test('query strings force a platform in any browser', () => {
    assert.equal(platform({ search: '?mobile=1' }).profile.id, 'mobile');
    assert.equal(platform({ ua: UA.android, search: '?desktop=1' }).profile.id, 'desktop');
    assert.equal(platform({ ua: UA.android, search: '?tv=1' }).profile.id, 'tv');
    assert.equal(platform({ ua: UA.webos, search: '?mobile=1' }).profile.id, 'mobile');
  });

  test('?tv=1 sets forceTvQuery and the other queries do not', () => {
    assert.equal(platform({ search: '?tv=1' }).forceTvQuery, true);
    assert.equal(platform({ search: '?mobile=1' }).forceTvQuery, false);
    assert.equal(platform().forceTvQuery, false);
  });

  test('only the value 1 counts, and mobile wins over tv wins over desktop when several are given', () => {
    assert.equal(platform({ search: '?mobile=0' }).profile.id, 'desktop');
    assert.equal(platform({ search: '?mobile=true' }).profile.id, 'desktop');
    assert.equal(platform({ search: '?tv=1&desktop=1' }).profile.id, 'tv');
    assert.equal(platform({ search: '?mobile=1&tv=1' }).profile.id, 'mobile');
  });

  test('query parameters unrelated to the platform are ignored', () => {
    assert.equal(platform({ search: '?foo=1&bar=2' }).profile.id, 'desktop');
  });
});

describe('Platform profiles', () => {
  test('the exported object is frozen and exposes the three profiles keyed by id', () => {
    const p = platform();
    assert.equal(Object.isFrozen(p), true);
    assert.deepEqual(Object.keys(p.PROFILES).sort(), ['desktop', 'mobile', 'tv']);
    for (const [key, profile] of Object.entries(p.PROFILES)) assert.equal(profile.id, key);
  });

  test('capabilities differ per platform the way the UI relies on', () => {
    const { desktop, tv, mobile } = platform().PROFILES;
    assert.deepEqual([desktop.dpadNavigation, tv.dpadNavigation, mobile.dpadNavigation], [false, true, false]);
    assert.deepEqual([desktop.onScreenKeyboard, tv.onScreenKeyboard, mobile.onScreenKeyboard], [false, true, false]);
    assert.deepEqual([desktop.dialogPresentation, tv.dialogPresentation, mobile.dialogPresentation], ['modal', 'modal', 'page']);
    assert.deepEqual([desktop.lockLandscapeInFullscreen, tv.lockLandscapeInFullscreen, mobile.lockLandscapeInFullscreen], [false, false, true]);
    assert.equal(mobile.nativeVideoControls, false);
    assert.equal(tv.nativeFullscreen, false);
  });

  test('mobile keeps the hero meta line short', () => {
    const { desktop, mobile } = platform().PROFILES;
    assert.ok(mobile.heroMeta.length < desktop.heroMeta.length);
    assert.equal(mobile.heroMeta.includes('genre'), false);
  });

  test('inside the native app the browser fullscreen API is off, in a browser it is on', () => {
    assert.equal(platform({ extra: { Capacitor: { isNativePlatform: () => true } } }).profile.fullscreenApi, false);
    assert.equal(platform({ ua: UA.android }).profile.fullscreenApi, true);
  });
});
