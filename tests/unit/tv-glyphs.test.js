'use strict';
/* The strings the TV shows draw no symbol characters: a webOS font has no glyph for an arrow, a triangle, a check or a star (it is a
 * box there, and an emoji square in Chrome on Windows), so the app draws them as inline SVG (UI.ico). The screens test of the browser
 * suite (design-fit-screens) looks at what is drawn; this one is the quick static guard over the sources. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
const SYMBOLS = /[\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]|[\u{1F000}-\u{1FAFF}]/u;
const found = (text) => text.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => SYMBOLS.test(line));

test('index.html (markup, titles, placeholders and labels) has no symbol character', () => {
  const html = read('index.html').replace(/<script[\s\S]*?<\/script>/g, (m) => m.replace(/[^\n]/g, '')).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));
  assert.deepEqual(found(html).map(([n, line]) => `${n}: ${line.trim().slice(0, 90)}`), []);
});

test('the safety net (toasts, banner, boot-failure card) writes no symbol character', () => {
  const code = read('js/safety-net.js').split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  assert.deepEqual(found(code).map(([n, line]) => `${n}: ${line.trim().slice(0, 90)}`), []);
});

test('js/app.js: no new symbol character in a string; the old ones are the rating star and the check of a watched title', () => {
  const lines = found(read('js/app.js')).filter(([, line]) => !/^\s*\/\//.test(line));
  // buildCard (.card-rate), heroMetaHtml, renderProgBadge, the series header and the rows beside the player: each should become UI.ico('star') or
  // UI.ico('check'). Lower this number as they do; do not raise it.
  assert.ok(lines.length <= 7, `${lines.length} lines of js/app.js write a symbol character (7 are known):\n${lines.map(([n, line]) => `${n}: ${line.trim().slice(0, 100)}`).join('\n')}`);
});

test('the keyboard and the select picker draw their check marks with the SVG sprite', () => {
  const app = read('js/app.js');
  assert.equal((app.match(/data-vk-act="done">\$\{UI\.ico\('check'\)\}Done/g) || []).length, 2, 'the Done keys of the text and the number keyboards');
  assert.match(app, /o\.value===sel\.value\?UI\.ico\('check'\)/, 'the chosen option of the select picker');
  const html = read('index.html');
  for (const id of ['i-up', 'i-down', 'i-check']) assert.match(html, new RegExp(`<symbol id="${id}"`), `${id} is in the sprite`);
});
