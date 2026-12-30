'use strict';
/* Compositing / paint-property inventory of the booted TV (or other profile) page: how many composited layers, why they exist, how many
 * elements carry the properties that split paint chunks or create effect/transform nodes (opacity, filter, backdrop-filter,
 * transform, will-change, masks, clips, blend modes, fixed/sticky positioning, scroll containers), which animations run on a
 * D-pad press, and what the focus style does. This is what PaintArtifactCompositor::Update pays for after every key press.
 *
 *   node tests/perf/forensics/probe-layers.js --root DIR [--profile tv] [--size default] [--images raster] [--presses 4]
 */

const path = require('path');
const h = require('../../helpers/harness');
const { sleep } = require('../../helpers/util');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  return out;
}

/** Runs in the page: counts the properties that create paint property nodes / layers across all rendered elements. */
function inventory() {
  const counts = {};
  const samples = {};
  const bump = (k, el) => {
    counts[k] = (counts[k] || 0) + 1;
    if (!samples[k]) samples[k] = [];
    if (samples[k].length < 3) samples[k].push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).slice(0, 3).join('.')}` : ''}`);
  };
  let total = 0;
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') continue;
    total++;
    if (cs.opacity !== '1') bump('opacity<1', el);
    if (cs.filter !== 'none') bump('filter', el);
    if (cs.backdropFilter && cs.backdropFilter !== 'none') bump('backdrop-filter', el);
    if (cs.transform !== 'none') bump('transform', el);
    if (cs.willChange !== 'auto') bump(`will-change:${cs.willChange}`, el);
    if (cs.mixBlendMode !== 'normal') bump('mix-blend-mode', el);
    if (cs.maskImage && cs.maskImage !== 'none') bump('mask', el);
    if (cs.clipPath !== 'none') bump('clip-path', el);
    if (cs.position === 'fixed') bump('position:fixed', el);
    if (cs.position === 'sticky') bump('position:sticky', el);
    if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX)) bump('scroll container', el);
    if (cs.overflow === 'hidden' && parseFloat(cs.borderTopLeftRadius) > 0) bump('overflow:hidden + radius (rounded clip)', el);
    if (cs.isolation === 'isolate') bump('isolation', el);
    if (cs.contain && cs.contain !== 'none') bump(`contain:${cs.contain}`, el);
    if (cs.contentVisibility && cs.contentVisibility !== 'visible') bump(`content-visibility:${cs.contentVisibility}`, el);
    if (cs.boxShadow !== 'none') bump('box-shadow', el);
    if (cs.transitionDuration && cs.transitionDuration.split(',').some((d) => parseFloat(d) > 0)) bump('has transition', el);
    if (cs.animationName !== 'none') bump('has animation', el);
    if (el.tagName === 'CANVAS' || el.tagName === 'VIDEO') bump(el.tagName.toLowerCase(), el);
    if (el.tagName === 'IMG') bump('img', el);
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      if (ps.content && ps.content !== 'none' && ps.content !== 'normal') bump(`pseudo ${pseudo}`, el);
    }
  }
  return { elements: total, counts, samples, animations: document.getAnimations().length };
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || h.config().root);
  const profile = args.profile || 'tv';
  const stack = await h.startStack({ size: args.size || 'default', root, mock: { cacheLists: true, images: args.images || 'raster' } });
  const browser = await h.launchBrowser();
  try {
    const app = await h.openApp({ profile, stack, browser, login: 'seed', throttle: { cpu: 1 } });
    await app.section('vod');
    await sleep(1500);
    const { cdp, page } = app;
    await cdp.send('Animation.enable');
    const started = [];
    cdp.on('Animation.animationStarted', (e) => started.push({ type: e.animation.type, name: e.animation.name, duration: e.animation.source && e.animation.source.duration, node: e.animation.source && e.animation.source.backendNodeId }));
    const presses = Number(args.presses) || 4;
    await app.press('Down', { times: presses, delay: 400 });
    await sleep(800);
    const inv = await page.evaluate(inventory);
    const focus = await page.evaluate(() => {
      const f = document.querySelector('.tv-focus');
      if (!f) return null;
      const cs = getComputedStyle(f);
      return { el: `${f.tagName.toLowerCase()}.${String(f.className).trim().split(/\s+/).join('.')}`, transform: cs.transform, transition: cs.transition.slice(0, 160), boxShadow: cs.boxShadow.slice(0, 120), outline: cs.outline, willChange: cs.willChange, zIndex: cs.zIndex, filter: cs.filter };
    });
    // Composited layers and why they exist.
    await cdp.send('LayerTree.enable');
    const layers = await new Promise((resolve) => {
      cdp.once('LayerTree.layerTreeDidChange', (e) => resolve(e.layers || []));
      page.evaluate(() => { document.body.style.setProperty('--probe', String(Math.random())); }).catch(() => {});
      setTimeout(() => resolve([]), 4000);
    });
    const reasons = {};
    for (const layer of layers.slice().sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 25)) {
      try {
        const r = await cdp.send('LayerTree.compositingReasons', { layerId: layer.layerId });
        for (const reason of r.compositingReasonIds || r.compositingReasons || []) reasons[reason] = (reasons[reason] || 0) + 1;
      } catch { /* layer vanished */ }
    }
    console.log(JSON.stringify({
      root, profile, elements: inv.elements, animationsNow: inv.animations,
      animationsStartedByPresses: started.length, animationsStarted: started.slice(0, 8),
      layers: layers.length, layerArea: layers.reduce((n, l) => n + l.width * l.height, 0),
      drawing: layers.filter((l) => l.drawsContent).length, reasons,
      focusStyle: focus, inventory: inv.counts, samples: inv.samples
    }, null, 1));
    await app.close();
  } finally {
    await browser.close().catch(() => {});
    await stack.stop();
  }
})().catch((err) => { console.error(err); process.exit(1); });
