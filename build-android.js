// Stages the web app into www/ and syncs it into the Capacitor Android project.
// Usage: node build-android.js [--no-sync]
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = __dirname;
const WWW = path.join(ROOT, 'www');

fs.rmSync(WWW, { recursive: true, force: true });
fs.mkdirSync(path.join(WWW, 'vendor'), { recursive: true });

fs.copyFileSync(path.join(ROOT, 'node_modules/hls.js/dist/hls.min.js'), path.join(WWW, 'vendor', 'hls.min.js'));
fs.copyFileSync(path.join(ROOT, 'node_modules/mpegts.js/dist/mpegts.js'), path.join(WWW, 'vendor', 'mpegts.js'));
fs.copyFileSync(path.join(ROOT, 'icon.ico'), path.join(WWW, 'icon.ico'));

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  .replace('node_modules/hls.js/dist/hls.min.js', 'vendor/hls.min.js')
  .replace('node_modules/mpegts.js/dist/mpegts.js', 'vendor/mpegts.js');
fs.writeFileSync(path.join(WWW, 'index.html'), html);
console.log('✓ Staged web app into', WWW);

if (!process.argv.includes('--no-sync')) {
  const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
  if (!fs.existsSync(path.join(ROOT, 'android'))) run('npx cap add android');
  run('npx cap sync android');
  console.log('✓ Synced into android/. Open with: npx cap open android');
}
