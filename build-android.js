// Stages the web app into www/ and syncs it into the Capacitor Android project.
// Usage: node build-android.js [--no-sync]
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { stageWeb } = require('./scripts/stage-web');

const ROOT = __dirname;
const WWW = path.join(ROOT, 'www');

fs.rmSync(WWW, { recursive: true, force: true });
stageWeb(WWW);
console.log('✓ Staged web app into', WWW);

if (!process.argv.includes('--no-sync')) {
  const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
  if (!fs.existsSync(path.join(ROOT, 'android'))) run('npx cap add android');
  run('npx cap sync android');
  console.log('✓ Synced into android/. Open with: npx cap open android');
}
