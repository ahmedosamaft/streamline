// Stages the web app into www/ and syncs it into the Capacitor Android project.
// Usage: node build-android.js [--no-sync]
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { stageWeb } = require('./scripts/stage-web');

const ROOT = __dirname;
const WWW = path.join(ROOT, 'www');

// `cap sync` resolves a linked node_modules (a junction in a git worktree) to its real location and writes that
// machine-specific path into the tracked Gradle settings; keep the paths relative to the project.
function keepGradlePathsPortable() {
  const file = path.join(ROOT, 'android', 'capacitor.settings.gradle');
  const text = fs.readFileSync(file, 'utf8');
  const portable = text.replace(/new File\('[^']*?node_modules\//g, "new File('../node_modules/");
  if (portable !== text) fs.writeFileSync(file, portable);
}

fs.rmSync(WWW, { recursive: true, force: true });
stageWeb(WWW);
console.log('✓ Staged web app into', WWW);

if (!process.argv.includes('--no-sync')) {
  const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
  if (!fs.existsSync(path.join(ROOT, 'android'))) run('npx cap add android');
  run('npx cap sync android');
  keepGradlePathsPortable();
  console.log('✓ Synced into android/. Open with: npx cap open android');
}
