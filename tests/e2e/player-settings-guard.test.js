'use strict';
/* Settings that are read back from storage or typed in must be validated where the player code uses them: the "TV Companion Proxy"
 * address (type, URL parse, a missing http://, a pasted /proxy tail) and the subtitle look (size, colours, opacity). A damaged
 * value is ignored or corrected, never thrown on and never written into a style sheet. Desktop profile only: the code is shared. */

const assert = require('node:assert/strict');
const { suite } = require('../helpers/suite');

const GOOD = [
  ['', ''], ['   ', ''],
  ['192.168.1.100:8787', 'http://192.168.1.100:8787'],
  ['http://192.168.1.100:8787/', 'http://192.168.1.100:8787'],
  ['HTTP://PC:8787', 'http://pc:8787'],
  ['pc:8787/proxy', 'http://pc:8787'],
  ['http://pc:8787/proxy/', 'http://pc:8787'],
  ['https://nas.example.com/streamline/', 'https://nas.example.com/streamline'],
  ['https://nas.example.com/streamline/proxy', 'https://nas.example.com/streamline'],
  ['http://pc:8787?x=1#frag', 'http://pc:8787'],
  ['http://[::1]:8787', 'http://[::1]:8787'],
  ['localhost:8787', 'http://localhost:8787'],
  ['http://pc:80', 'http://pc'],
  ['  http://pc:8787  ', 'http://pc:8787']
];
const BAD = ['not a url', 'http://', 'ftp://pc:8787', 'file:///C:/x', 'javascript:alert(1)', 'http://user:pw@pc:8787', 'http://pc:99999', 'http://[::1', 'http://exa mple.com', 'http://pc:8787/a b', 'x'.repeat(3000)];
const NOT_TEXT = [42, null, true, ['http://pc:8787'], { a: 1 }]; // what damaged storage can hand over: ignored, not an error

const fillLogin = (app, creds, proxy) => app.evaluate(({ url, user, pass, proxyValue }) => {
  openDialogModal(document.getElementById('dlg'));
  switchDlgTab('xt');
  for (const [id, value] of [['xs', url], ['xu', user], ['xp', pass], ['proxyUrl', proxyValue]]) document.getElementById(id).value = value;
}, { url: creds.url, user: creds.user, pass: creds.pass, proxyValue: proxy });
const stored = (app, key) => app.evaluate((k) => localStorage.getItem(k), key);

suite('player-settings-guard', { profiles: ['desktop'] }, (ctx) => {
  const { t } = ctx;
  const creds = () => ({ url: ctx.stack.mockUrl, user: ctx.stack.creds.username, pass: ctx.stack.creds.password });
  const errorText = async (app) => {
    await app.page.waitForFunction(() => !document.getElementById('load').disabled && document.getElementById('err').textContent !== '', null, { timeout: 15000 });
    return app.evaluate(() => document.getElementById('err').textContent);
  };

  t('normalizeProxyAddress: what a viewer types becomes the address the proxy is called on, anything else is an error', async (app) => {
    const got = await app.evaluate((inputs) => inputs.map((v) => normalizeProxyAddress(v)), [...GOOD.map(([v]) => v), ...BAD, ...NOT_TEXT]);
    GOOD.forEach(([input, base], i) => assert.deepEqual(got[i], { base }, `${JSON.stringify(input)}`));
    BAD.forEach((input, i) => {
      const result = got[GOOD.length + i];
      assert.ok(result.error && result.base === undefined, `${JSON.stringify(String(input).slice(0, 30))} is refused, got ${JSON.stringify(result)}`);
    });
    NOT_TEXT.forEach((input, i) => assert.deepEqual(got[GOOD.length + BAD.length + i], { base: '' }, `${JSON.stringify(input)} is ignored`));
  });

  t('an address typed without http:// is saved in full and shown again; a proxy that cannot be reached is named in the error', async (app) => {
    await fillLogin(app, creds(), '127.0.0.1:1'); // nothing listens on port 1: the connection is refused at once
    await app.evaluate(() => document.getElementById('load').click());
    const text = await errorText(app);
    assert.match(text, /Could not reach the proxy at http:\/\/127\.0\.0\.1:1\b/);
    assert.match(text, /--allow-cross-site/);
    assert.equal(await stored(app, 'proxyUrl'), JSON.stringify('http://127.0.0.1:1'));
    assert.equal(await app.evaluate(() => document.getElementById('proxyUrl').value), 'http://127.0.0.1:1');
  });

  t('an address that is not an address stops the load before any request and is not saved', async (app) => {
    const before = ctx.stack.stats().total;
    await fillLogin(app, creds(), 'http://exa mple.com');
    await app.evaluate(() => document.getElementById('load').click());
    const text = await errorText(app);
    assert.match(text, /must look like http:\/\/192\.168\.1\.100:8787/);
    assert.equal(await stored(app, 'proxyUrl'), null, 'the bad address was not saved');
    assert.equal(ctx.stack.stats().total, before, 'nothing was asked of the provider');
  });

  for (const [label, value] of [['not an address', 'http://:8787'], ['another scheme', 'ftp://pc:8787'], ['a number', 42], ['a list', ['http://pc:8787']], ['an object', { a: 1 }]]) {
    t(`a saved proxy address that is ${label} is ignored: the app starts and loads through its own server`, { open: { storage: { proxyUrl: value } } }, async (app) => {
      const state = await app.evaluate(() => ({ base: customProxyBase(), url: buildProxyUrl('http://provider.example/x', 'UA') }));
      assert.equal(state.base, '');
      assert.ok(state.url.startsWith('/proxy?url='), `the same-origin proxy is used, not the damaged value: ${state.url}`);
      assert.ok((await app.cardCount()) > 0, 'the catalog is on screen');
    });
  }

  t('damaged subtitle settings in storage give the default look and a style sheet without their text', {
    open: { storage: { subColor: ['red;}body{display:none}'], subSize: 'huge', subBgAlpha: 9, subBgColor: { x: 1 } } }
  }, async (app) => {
    const look = await app.evaluate(() => ({
      fg: document.documentElement.style.getPropertyValue('--sub-fg'),
      size: document.documentElement.style.getPropertyValue('--sub-sz'),
      bg: document.documentElement.style.getPropertyValue('--sub-bg'),
      css: document.getElementById('subCueStyle').textContent,
      saved: ['subColor', 'subSize', 'subBgColor', 'subBgAlpha'].map((k) => localStorage.getItem(k))
    }));
    assert.deepEqual([look.fg, look.size, look.bg], ['#ffffff', '24px', 'rgba(0,0,0,0.75)']);
    assert.ok(!/display:none|body\{/.test(look.css), look.css);
    assert.deepEqual(look.saved, ['"#ffffff"', '24', '"#000000"', '0.75'], 'the corrected values are what is saved');
  });

  t('applySubAppearance forces whatever is in memory into range and cannot be used to inject CSS', async (app) => {
    const result = await app.evaluate(() => {
      const run = (patch) => { Object.assign(subState, { size: 24, color: '#ffffff', bgColor: '#000000', bgAlpha: 0.75 }, patch); applySubAppearance(); return { ...subState, css: document.getElementById('subCueStyle').textContent }; };
      return {
        hostile: run({ color: 'red;}body{display:none}', bgColor: 'url(x)', size: 500, bgAlpha: -3 }),
        nan: run({ size: NaN, bgAlpha: NaN }),
        string: run({ size: '32', bgAlpha: '0.5' }),
        short: run({ color: '#abc', bgColor: '#123456', size: 40, bgAlpha: 0 })
      };
    });
    assert.deepEqual([result.hostile.size, result.hostile.color, result.hostile.bgColor, result.hostile.bgAlpha], [24, '#ffffff', '#000000', 0.75]);
    assert.ok(!/display:none|body\{|url\(/.test(result.hostile.css), result.hostile.css);
    assert.deepEqual([result.nan.size, result.nan.bgAlpha], [24, 0.75]);
    assert.deepEqual([result.string.size, result.string.bgAlpha], [32, 0.75], 'a numeric string is a size, an opacity must be a number');
    assert.deepEqual([result.short.color, result.short.bgColor, result.short.size, result.short.bgAlpha], ['#abc', '#123456', 40, 0], 'good values pass untouched');
    assert.match(result.short.css, /background-color:transparent/);
  });
});
