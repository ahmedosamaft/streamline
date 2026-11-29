// Shared staging step for targets that need a self-contained web bundle (LG webOS, Android/Capacitor).
// Copies index.html, styles/, js/ and the playback libraries into <outDir>, rewriting node_modules paths.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function stageWeb(outDir) {
  fs.mkdirSync(path.join(outDir, 'vendor'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'node_modules/hls.js/dist/hls.min.js'), path.join(outDir, 'vendor', 'hls.min.js'));
  fs.copyFileSync(path.join(ROOT, 'node_modules/mpegts.js/dist/mpegts.js'), path.join(outDir, 'vendor', 'mpegts.js'));
  fs.copyFileSync(path.join(ROOT, 'icon.ico'), path.join(outDir, 'icon.ico'));
  copyDir(path.join(ROOT, 'styles'), path.join(outDir, 'styles'));
  copyDir(path.join(ROOT, 'js'), path.join(outDir, 'js'));

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace('node_modules/hls.js/dist/hls.min.js', 'vendor/hls.min.js')
    .replace('node_modules/mpegts.js/dist/mpegts.js', 'vendor/mpegts.js');
  fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');
}

module.exports = { stageWeb };
