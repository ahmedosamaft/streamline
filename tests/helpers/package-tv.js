'use strict';
/* The LG webOS package the TV actually runs, made testable: builds the .ipk with `node build-lg-tv.js` (either
 * packager) into a scratch folder and unpacks it with pure Node (ar archive -> data.tar.gz -> files), no external tools.
 *
 *   const pkg = require('../helpers/package-tv');
 *   const built = pkg.buildPackage({ packager: 'builtin', outDir });      // 'builtin' | 'ares' (needs the ares-package CLI)
 *   const unpacked = pkg.extractIpk(built.ipk, path.join(outDir, 'app')); // { appRoot, files, control, members }
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { config } = require('./stack');

/** True when the LG `ares-package` CLI is installed (the real TV builds use it; CI does not have it). */
function aresAvailable() {
  const r = spawnSync('ares-package', ['--version'], { shell: true, encoding: 'utf8', timeout: 20000 });
  return r.status === 0 && /\d+\.\d+/.test(`${r.stdout}${r.stderr}`);
}

/** Runs build-lg-tv.js of the checkout under test, writing into outDir instead of ./dist. */
function buildPackage({ packager = 'builtin', outDir, timeoutMs = 180000 } = {}) {
  if (!outDir) throw new Error('buildPackage: outDir is required');
  const root = config().root;
  fs.mkdirSync(outDir, { recursive: true });
  const run = spawnSync(process.execPath, ['build-lg-tv.js'], {
    cwd: root,
    env: { ...process.env, STREAMLINE_DIST_DIR: outDir, STREAMLINE_PACKAGER: packager },
    encoding: 'utf8',
    timeout: timeoutMs
  });
  if (run.status !== 0) throw new Error(`build-lg-tv.js (${packager}) failed with ${run.status}:\n${String(run.stderr || run.stdout).slice(0, 1500)}`);
  const done = /Packaged LG webOS installer \(([^)]+)\): (.+)$/m.exec(run.stdout);
  if (!done) throw new Error(`build-lg-tv.js printed no package line:\n${run.stdout}`);
  return { method: done[1], ipk: done[2].trim(), staged: path.join(outDir, 'lg-webos'), stdout: run.stdout, root };
}

/** Members of an ar archive: [{ name, data }]. Handles padding and the BSD "#1/<n>" long-name form. */
function readAr(buf) {
  if (buf.subarray(0, 8).toString('latin1') !== '!<arch>\n') throw new Error('not an ar archive (bad magic)');
  const members = [];
  let pos = 8;
  while (pos + 60 <= buf.length) {
    const header = buf.subarray(pos, pos + 60);
    if (header.subarray(58, 60).toString('latin1') !== '`\n') throw new Error(`bad ar member header at byte ${pos}`);
    let name = header.subarray(0, 16).toString('latin1').trim();
    const size = parseInt(header.subarray(48, 58).toString('latin1').trim(), 10);
    pos += 60;
    if (!Number.isInteger(size) || size < 0 || pos + size > buf.length) throw new Error(`ar member "${name}" overruns the archive`);
    let data = buf.subarray(pos, pos + size);
    const bsd = /^#1\/(\d+)$/.exec(name);
    if (bsd) {
      const n = Number(bsd[1]);
      name = data.subarray(0, n).toString('utf8').replace(/\0+$/, '');
      data = data.subarray(n);
    }
    members.push({ name: name.replace(/\/$/, ''), data });
    pos += size + (size % 2);
  }
  return members;
}

const octal = (bytes) => {
  const text = bytes.toString('latin1').replace(/\0[\s\S]*$/, '').trim();
  return text ? parseInt(text, 8) : 0;
};

/** Entries of an (uncompressed) ustar/GNU/PAX tar: [{ name, type, mode, size, data }]. Verifies every header checksum. */
function readTar(buf) {
  const entries = [];
  let pos = 0;
  let longName = null;
  let pax = {};
  while (pos + 512 <= buf.length) {
    const header = buf.subarray(pos, pos + 512);
    if (header.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (sum !== octal(header.subarray(148, 156))) throw new Error(`tar header checksum mismatch at byte ${pos}`);
    const text = (from, len) => header.subarray(from, from + len).toString('utf8').replace(/\0[\s\S]*$/, '');
    let name = text(0, 100);
    const prefix = text(345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = octal(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 0x30);
    pos += 512;
    if (pos + size > buf.length) throw new Error(`tar entry "${name}" overruns the archive`);
    const data = buf.subarray(pos, pos + size);
    pos += Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'x') {
      pax = {};
      for (const m of data.toString('utf8').matchAll(/\d+ ([^=]+)=([^\n]*)\n/g)) pax[m[1]] = m[2];
      continue;
    }
    if (type === 'g') continue;
    entries.push({ name: pax.path || longName || name, type, mode: octal(header.subarray(100, 108)), size, data });
    longName = null;
    pax = {};
  }
  return entries;
}

const cleanName = (name) => name.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');

/** Unpacks an .ipk into destDir. Returns { members, control, files: Map(rel -> bytes), appRoot, appId }. */
function extractIpk(ipkPath, destDir) {
  const members = readAr(fs.readFileSync(ipkPath));
  const byName = Object.fromEntries(members.map((m) => [m.name, m.data]));
  for (const need of ['debian-binary', 'control.tar.gz', 'data.tar.gz']) if (!byName[need]) throw new Error(`the .ipk has no ${need} (members: ${members.map((m) => m.name).join(', ')})`);

  const control = {};
  const controlFile = readTar(zlib.gunzipSync(byName['control.tar.gz'])).find((e) => /(^|\/)control$/.test(e.name));
  if (!controlFile) throw new Error('control.tar.gz has no control file');
  for (const line of controlFile.data.toString('utf8').split(/\r?\n/)) {
    const m = /^([^:\s][^:]*):\s*(.*)$/.exec(line);
    if (m) control[m[1]] = m[2];
  }

  fs.mkdirSync(destDir, { recursive: true });
  const base = path.resolve(destDir);
  const files = new Map();
  for (const entry of readTar(zlib.gunzipSync(byName['data.tar.gz']))) {
    const rel = cleanName(entry.name);
    if (!rel) continue;
    const target = path.resolve(base, rel);
    if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`the .ipk tries to write outside its folder: ${entry.name}`);
    if (entry.type === '5') { fs.mkdirSync(target, { recursive: true }); continue; }
    if (entry.type !== '0') continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
    files.set(rel, entry.data.length);
  }
  const appId = control.Package;
  const appRoot = path.join(base, 'usr', 'palm', 'applications', appId || '');
  return { members: members.map((m) => m.name), debianBinary: byName['debian-binary'].toString('latin1'), control, files, appRoot, appId };
}

module.exports = { aresAvailable, buildPackage, extractIpk, readAr, readTar };
