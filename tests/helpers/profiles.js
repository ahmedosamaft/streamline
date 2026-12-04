'use strict';
/* Faithful device profiles and the remote-control key table. */

const PROFILE_NAMES = ['mobile', 'tv', 'desktop'];

// Chrome reduces its user agent to "<major>.0.0.0"; the browser under test supplies the real major.
const chromeMajor = (version) => String(version || '120').split('.')[0];

const PROFILES = {
  mobile: {
    id: 'mobile',
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    query: '',
    userAgent: (version) => `Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor(version)}.0.0.0 Mobile Safari/537.36`,
    seed: {}
  },
  tv: {
    id: 'tv',
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    query: '?tv=1',
    // webOS 25 ships Chromium 120 and identifies as Web0S.
    userAgent: () => 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.129 Safari/537.36 WebAppManager',
    seed: {}
  },
  desktop: {
    id: 'desktop',
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    query: '?desktop=1',
    userAgent: (version) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor(version)}.0.0.0 Safari/537.36`,
    // js/app.js starts in TV mode unless "tvMode" is stored as false.
    seed: { tvMode: false }
  }
};

/**
 * Remote-control keys. `pw` is a Playwright key name; otherwise the key is sent through CDP with the given
 * key/keyCode (webOS colour buttons and media keys have no Playwright name).
 */
const KEYS = {
  Up: { pw: 'ArrowUp' },
  Down: { pw: 'ArrowDown' },
  Left: { pw: 'ArrowLeft' },
  Right: { pw: 'ArrowRight' },
  Enter: { pw: 'Enter' },
  OK: { pw: 'Enter' },
  Escape: { pw: 'Escape' },
  Space: { pw: ' ' },
  Tab: { pw: 'Tab' },
  Backspace: { pw: 'Backspace' },
  Back: { key: 'GoBack', keyCode: 461 },
  Red: { key: 'ColorF0Red', keyCode: 403 },
  Green: { key: 'ColorF1Green', keyCode: 404 },
  Yellow: { key: 'ColorF2Yellow', keyCode: 405 },
  Blue: { key: 'ColorF3Blue', keyCode: 406 },
  Play: { key: 'MediaPlay', keyCode: 415 },
  Pause: { key: 'MediaPause', keyCode: 19 },
  Stop: { key: 'MediaStop', keyCode: 413 },
  Rewind: { key: 'MediaRewind', keyCode: 412 },
  FastForward: { key: 'MediaFastForward', keyCode: 417 },
  NextTrack: { key: 'MediaTrackNext', keyCode: 176 },
  ChUp: { key: 'ChannelUp', keyCode: 427 },
  ChDown: { key: 'ChannelDown', keyCode: 428 }
};

/** The profiles a test file should run for, honouring the runner's --profile filter. */
function profiles(list = PROFILE_NAMES) {
  const wanted = process.env.SL_PROFILE ? process.env.SL_PROFILE.split(',').map((s) => s.trim()) : null;
  return wanted ? list.filter((p) => wanted.includes(p)) : list;
}

module.exports = { PROFILES, PROFILE_NAMES, KEYS, profiles };
