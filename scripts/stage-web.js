// Shared staging step for targets that need a self-contained web bundle (LG webOS, Android/Capacitor).
// Copies index.html, styles/, js/ and the playback libraries into <outDir>, rewriting node_modules paths.
// The libraries are loaded on demand (js/lib-loader.js) from the paths listed in index.html's #playback-libs block.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// [path used in index.html (Electron / LAN server), path inside the staged bundle]
const LIBRARIES = [
  ['node_modules/hls.js/dist/hls.min.js', 'vendor/hls.min.js'],
  ['node_modules/mpegts.js/dist/mpegts.js', 'vendor/mpegts.js']
];

// The Glass style is for phones and desktop windows: a TV package is staged without it ({ glass: false }).
const GLASS_FILES = ['js/glass.js', 'styles/glass.css', 'styles/glass-mobile.css', 'styles/glass-desktop.css'];
const GLASS_BLOCK = /[ \t]*<!-- glass:start -->[\s\S]*?<!-- glass:end -->\r?\n/g;

/** index.html without its glass blocks; fails loudly when a reference to one of the files would be left behind. */
function withoutGlass(html) {
  const out = html.replace(GLASS_BLOCK, '');
  const left = GLASS_FILES.find((file) => out.includes(file));
  if (left) throw new Error(`stage-web: index.html references ${left} outside a glass:start / glass:end block`);
  return out;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

/** Points index.html at the staged vendor/ copies; fails loudly if a library reference was lost or one is left behind. */
function rewriteLibraryPaths(html) {
  let out = html;
  for (const [from, to] of LIBRARIES) {
    if (!out.includes(from)) throw new Error(`stage-web: index.html no longer references ${from}`);
    out = out.split(from).join(to);
  }
  if (out.includes('node_modules/')) throw new Error('stage-web: index.html still references node_modules/ after staging');
  return out;
}

function stageWeb(outDir, { glass = true } = {}) {
  fs.mkdirSync(path.join(outDir, 'vendor'), { recursive: true });
  for (const [from, to] of LIBRARIES) fs.copyFileSync(path.join(ROOT, from), path.join(outDir, to));
  fs.copyFileSync(path.join(ROOT, 'icon.ico'), path.join(outDir, 'icon.ico'));
  copyDir(path.join(ROOT, 'styles'), path.join(outDir, 'styles'));
  copyDir(path.join(ROOT, 'js'), path.join(outDir, 'js'));

  let html = rewriteLibraryPaths(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
  if (!glass) {
    html = withoutGlass(html);
    for (const file of GLASS_FILES) fs.rmSync(path.join(outDir, file));
  }
  fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');
}

module.exports = { stageWeb, rewriteLibraryPaths, withoutGlass, LIBRARIES, GLASS_FILES };
