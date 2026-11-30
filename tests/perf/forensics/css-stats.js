'use strict';
/* Static cost profile of the app's stylesheets: bytes, rules, selectors by kind (the kinds that make style recalculation
 * slower: :has(), :is()/:where(), :not(), attribute selectors, long descendant chains, universal selectors) and the
 * declarations that make painting slower on a weak GPU (blur filters, large shadows, blend modes, masks...).
 *
 *   node tests/perf/forensics/css-stats.js [--root DIR] [--compare DIR] [--platform tv|mobile|desktop]
 *
 * With --platform the rules scoped to another platform (body.mobile, body.tv-mode, ...) are counted as "inert": they are
 * still downloaded, parsed and indexed but can never match there. */

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Flat list of style rules { selector, body, context } with the @media/@supports/... context they sit in. */
function parseRules(css) {
  const text = stripComments(css);
  const rules = [];
  const stack = [];
  let buf = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '{') {
      const head = buf.trim();
      buf = '';
      if (head.startsWith('@')) {
        const name = head.slice(1).split(/[\s({]/)[0];
        if (/^(font-face|keyframes|-webkit-keyframes|property|page|counter-style)$/.test(name)) {
          let depth = 1;
          let j = i + 1;
          while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
          rules.push({ at: name, head, body: text.slice(i + 1, j - 1) });
          i = j;
          continue;
        }
        stack.push(head);
      } else {
        let depth = 1;
        let j = i + 1;
        while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
        rules.push({ selector: head, body: text.slice(i + 1, j - 1), context: stack.slice() });
        i = j;
        continue;
      }
    } else if (c === '}') {
      stack.pop();
      buf = '';
    } else if (c === ';' && !buf.includes('{')) {
      buf = '';
    } else buf += c;
    i++;
  }
  return rules;
}

const splitSelectors = (sel) => {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of sel) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};

const PLATFORM_SCOPES = { tv: /body\.tv-mode|\.tv-focus/, mobile: /body\.mobile/, desktop: /body\.desktop/ };
const compoundCount = (sel) => sel.replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').split(/\s*[>+~]\s*|\s+/).filter(Boolean).length;

function analyse(file, platform) {
  const css = fs.readFileSync(file, 'utf8');
  const rules = parseRules(css);
  const stats = {
    bytes: Buffer.byteLength(css), rules: 0, selectors: 0, has: 0, isWhere: 0, not: 0, attr: 0, universal: 0, deep4: 0, deep6: 0, inert: 0,
    customPropsDeclared: 0, varUses: 0, keyframes: 0, mediaBlocks: new Set(), expensive: {}
  };
  const bump = (k, n = 1) => { stats.expensive[k] = (stats.expensive[k] || 0) + n; };
  const others = Object.entries(PLATFORM_SCOPES).filter(([k]) => k !== platform).map(([, re]) => re);
  for (const r of rules) {
    if (r.at) { if (/keyframes/.test(r.at)) stats.keyframes++; continue; }
    stats.rules++;
    for (const m of r.context) if (/^@media|^@supports|^@container/.test(m)) stats.mediaBlocks.add(m);
    const body = r.body;
    stats.customPropsDeclared += (body.match(/(^|;)\s*--[\w-]+\s*:/g) || []).length;
    stats.varUses += (body.match(/var\(/g) || []).length;
    if (/backdrop-filter/.test(body)) bump('backdrop-filter');
    if (/(^|[;{\s])filter\s*:\s*[^;]*(blur|drop-shadow)/.test(body)) bump('filter blur/drop-shadow');
    if (/mix-blend-mode/.test(body)) bump('mix-blend-mode');
    if (/(^|[;{\s])(-webkit-)?mask(-image)?\s*:/.test(body)) bump('mask');
    if (/clip-path/.test(body)) bump('clip-path');
    for (const m of body.matchAll(/box-shadow\s*:\s*([^;]+)/g)) { const blur = [...m[1].matchAll(/(?:^|\s|,)-?[\d.]+(?:px)?\s+-?[\d.]+(?:px)?\s+([\d.]+)(?:px)?/g)].map((x) => Number(x[1])); bump('box-shadow'); if (blur.some((b) => b >= 20)) bump('box-shadow blur>=20px'); }
    if (/text-shadow/.test(body)) bump('text-shadow');
    if (/will-change/.test(body)) bump('will-change');
    if (/transition\s*:\s*all/.test(body)) bump('transition: all');
    if (/animation\s*:|animation-name/.test(body)) bump('animation');
    if (/(^|[;{\s])(background(-image)?)\s*:[^;]*(linear|radial|conic)-gradient/.test(body)) bump('gradient background');
    if (/content-visibility|contain\s*:/.test(body)) bump('content-visibility/contain');
    if (/position\s*:\s*sticky/.test(body)) bump('position: sticky');
    if (/(^|[;{\s])(width|height|top|left|margin[\w-]*|padding[\w-]*)\s*:[^;]*calc\(/.test(body)) bump('calc() in layout props');
    for (const sel of splitSelectors(r.selector)) {
      stats.selectors++;
      if (/:has\(/.test(sel)) stats.has++;
      if (/:(is|where|matches|-webkit-any)\(/.test(sel)) stats.isWhere++;
      if (/:not\(/.test(sel)) stats.not++;
      if (/\[[^\]]+\]/.test(sel)) stats.attr++;
      if (/(^|[\s>+~(])\*($|[\s>+~.:#[])/.test(sel)) stats.universal++;
      const depth = compoundCount(sel);
      if (depth >= 4) stats.deep4++;
      if (depth >= 6) stats.deep6++;
      if (platform && others.some((re) => re.test(sel))) stats.inert++;
    }
  }
  stats.mediaBlocks = stats.mediaBlocks.size;
  return stats;
}

function report(root, platform) {
  const dir = path.join(root, 'styles');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort() : [];
  return Object.fromEntries(files.map((f) => [f, analyse(path.join(dir, f), platform)]));
}

function printTable(title, a, b) {
  const files = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])];
  const cols = ['bytes', 'rules', 'selectors', 'has', 'isWhere', 'not', 'attr', 'universal', 'deep4', 'deep6', 'inert', 'customPropsDeclared', 'varUses', 'keyframes', 'mediaBlocks'];
  console.log(`\n${title}`);
  console.log('file'.padEnd(22) + 'tree'.padEnd(6) + cols.map((c) => c.slice(0, 9).padStart(10)).join(''));
  const total = {};
  for (const f of files) {
    for (const [tag, set] of [['base', a], ['head', b]]) {
      if (!set || !set[f]) continue;
      console.log(f.padEnd(22) + tag.padEnd(6) + cols.map((c) => String(set[f][c]).padStart(10)).join(''));
      for (const c of cols) total[tag] = { ...(total[tag] || {}), [c]: ((total[tag] || {})[c] || 0) + set[f][c] };
    }
  }
  for (const tag of ['base', 'head']) if (total[tag]) console.log('TOTAL'.padEnd(22) + tag.padEnd(6) + cols.map((c) => String(total[tag][c]).padStart(10)).join(''));
  const exp = (set) => { const m = {}; for (const s of Object.values(set || {})) for (const [k, v] of Object.entries(s.expensive)) m[k] = (m[k] || 0) + v; return m; };
  const ea = exp(a);
  const eb = exp(b);
  console.log('\npaint-heavy declarations (rule count)'.padEnd(40) + 'base'.padStart(8) + 'head'.padStart(8));
  for (const k of [...new Set([...Object.keys(ea), ...Object.keys(eb)])].sort()) console.log(k.padEnd(40) + String(ea[k] || 0).padStart(8) + String(eb[k] || 0).padStart(8));
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || '.');
  const platform = args.platform || '';
  const head = report(root, platform);
  if (args.compare) printTable(`styles: ${args.compare} (base) vs ${root} (head)${platform ? `, platform ${platform}` : ''}`, report(path.resolve(args.compare), platform), head);
  else printTable(`styles in ${root}${platform ? `, platform ${platform}` : ''}`, null, head);
}

module.exports = { parseRules, analyse, report };
