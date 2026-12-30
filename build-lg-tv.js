const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execSync } = require('child_process');
const { stageWeb } = require('./scripts/stage-web');

const ROOT = __dirname;
// STREAMLINE_DIST_DIR moves the output (staged app dir + .ipk) away from ./dist, e.g. into a temp folder for tests.
const DIST_DIR = process.env.STREAMLINE_DIST_DIR ? path.resolve(process.env.STREAMLINE_DIST_DIR) : path.join(ROOT, 'dist');
const OUT_DIR = path.join(DIST_DIR, 'lg-webos');
// STREAMLINE_PACKAGER: auto (default: ares-package when it is installed, else the built-in packager), ares (fail instead
// of falling back) or builtin (never call ares-package).
const PACKAGER = String(process.env.STREAMLINE_PACKAGER || 'auto').toLowerCase();

// --- CRC32 & PNG Encoder/Decoder for 80x80 and 130x130 LG webOS Icons ---
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeLargestPngFromIco(icoPath) {
  const ico = fs.readFileSync(icoPath);
  const count = ico.readUInt16LE(4);
  let bestPos = 0, bestSz = 0, bestW = 0;
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const w = ico[off] || 256;
    const sz = ico.readUInt32LE(off + 8);
    const pos = ico.readUInt32LE(off + 12);
    if (w >= bestW) { bestW = w; bestPos = pos; bestSz = sz; }
  }
  const png = ico.subarray(bestPos, bestPos + bestSz);
  let p = 8, width = 0, height = 0;
  const idatChunks = [];
  while (p < png.length) {
    const len = png.readUInt32BE(p);
    const type = png.subarray(p + 4, p + 8).toString('ascii');
    const data = png.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    }
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  const pixels = Buffer.alloc(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    const prevOut = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowIn + x];
      const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
      const b = y > 0 ? pixels[prevOut + x] : 0;
      const c = (x >= bpp && y > 0) ? pixels[prevOut + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      pixels[rowOut + x] = val;
    }
  }
  return { width, height, pixels };
}

function resizeRgba(src, dstW, dstH) {
  const dst = Buffer.alloc(dstW * dstH * 4);
  const scaleX = src.width / dstW;
  const scaleY = src.height / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy0 = y * scaleY;
    const sy1 = Math.min(src.height, (y + 1) * scaleY);
    const yStart = Math.floor(sy0);
    const yEnd = Math.min(src.height - 1, Math.ceil(sy1 - 1e-6));
    for (let x = 0; x < dstW; x++) {
      const sx0 = x * scaleX;
      const sx1 = Math.min(src.width, (x + 1) * scaleX);
      const xStart = Math.floor(sx0);
      const xEnd = Math.min(src.width - 1, Math.ceil(sx1 - 1e-6));
      let r = 0, g = 0, b = 0, a = 0, wSum = 0;
      for (let sy = yStart; sy <= yEnd; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = xStart; sx <= xEnd; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = wx * wy;
          const idx = (sy * src.width + sx) * 4;
          const sa = src.pixels[idx + 3] / 255;
          r += src.pixels[idx] * sa * w;
          g += src.pixels[idx + 1] * sa * w;
          b += src.pixels[idx + 2] * sa * w;
          a += sa * w;
          wSum += w;
        }
      }
      const outIdx = (y * dstW + x) * 4;
      if (a > 1e-6 && wSum > 0) {
        dst[outIdx] = Math.round(Math.min(255, Math.max(0, r / a)));
        dst[outIdx + 1] = Math.round(Math.min(255, Math.max(0, g / a)));
        dst[outIdx + 2] = Math.round(Math.min(255, Math.max(0, b / a)));
        dst[outIdx + 3] = Math.round(Math.min(255, Math.max(0, (a / wSum) * 255)));
      }
    }
  }
  return dst;
}

function makePngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaToPng(width, height, pixels) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

// --- TAR.GZ & AR (.ipk) Packager for LG webOS ---
function makeTarHeader({ name, size = 0, mode = 0o644, typeflag = '0', mtime = Math.floor(Date.now() / 1000) }) {
  const buf = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(buf, 0, 0, Math.min(100, Buffer.byteLength(name)));
  Buffer.from(mode.toString(8).padStart(7, '0') + '\0', 'ascii').copy(buf, 100);
  Buffer.from('0000000\0', 'ascii').copy(buf, 108); // uid
  Buffer.from('0000000\0', 'ascii').copy(buf, 116); // gid
  Buffer.from(size.toString(8).padStart(11, '0') + '\0', 'ascii').copy(buf, 124);
  Buffer.from(mtime.toString(8).padStart(11, '0') + '\0', 'ascii').copy(buf, 136);
  buf.fill(0x20, 148, 156); // checksum placeholder spaces
  buf[156] = typeflag.charCodeAt(0);
  Buffer.from('ustar\0', 'ascii').copy(buf, 257);
  Buffer.from('00', 'ascii').copy(buf, 263);
  Buffer.from('root', 'ascii').copy(buf, 265);
  Buffer.from('root', 'ascii').copy(buf, 297);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(buf, 148);
  return buf;
}

function createTarGz(entries) {
  const blocks = [];
  const mtime = Math.floor(Date.now() / 1000);
  for (const e of entries) {
    if (e.isDir) {
      const dirName = e.name.endsWith('/') ? e.name : e.name + '/';
      blocks.push(makeTarHeader({ name: dirName, size: 0, mode: 0o755, typeflag: '5', mtime }));
    } else {
      const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || '', 'utf8');
      blocks.push(makeTarHeader({ name: e.name, size: data.length, mode: e.mode || 0o644, typeflag: '0', mtime }));
      blocks.push(data);
      const rem = data.length % 512;
      if (rem > 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0)); // end-of-archive marker
  return zlib.gzipSync(Buffer.concat(blocks), { level: 9 });
}

function createArArchive(members) {
  const parts = [Buffer.from('!<arch>\n', 'ascii')];
  const mtime = Math.floor(Date.now() / 1000);
  for (const m of members) {
    const hdr = Buffer.alloc(60, 0x20);
    Buffer.from(m.name.slice(0, 16), 'ascii').copy(hdr, 0);
    Buffer.from(String(mtime).slice(0, 12), 'ascii').copy(hdr, 16);
    Buffer.from('0', 'ascii').copy(hdr, 28); // uid
    Buffer.from('0', 'ascii').copy(hdr, 34); // gid
    Buffer.from('100644', 'ascii').copy(hdr, 40); // mode
    Buffer.from(String(m.data.length), 'ascii').copy(hdr, 48);
    hdr[58] = 0x60;
    hdr[59] = 0x0a;
    parts.push(hdr, m.data);
    if (m.data.length % 2 === 1) parts.push(Buffer.from('\n', 'ascii'));
  }
  return Buffer.concat(parts);
}

function collectFilesRecursive(baseDir, relPrefix = '') {
  const results = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      results.push({ isDir: true, rel, full });
      results.push(...collectFilesRecursive(full, rel));
    } else {
      results.push({ isDir: false, rel, full, data: fs.readFileSync(full) });
    }
  }
  return results;
}

function runAresPackage(appDir, outIpkPath) {
  const aresBin = process.platform === 'win32' ? 'ares-package.cmd' : 'ares-package';
  try {
    execSync(`${aresBin} "${appDir}" -o "${path.dirname(outIpkPath)}"`, { stdio: 'pipe' });
  } catch (err) {
    const text = String(err.stderr || err.stdout || err.message || '').trim();
    return { error: text.split(/\r?\n/).find(Boolean) || 'unknown error' };
  }
  return fs.existsSync(outIpkPath) ? { path: outIpkPath } : { error: `it did not write ${path.basename(outIpkPath)}` };
}

function buildIpkFromDir(appDir, appInfo, outIpkPath) {
  if (PACKAGER !== 'builtin') {
    const ares = runAresPackage(appDir, outIpkPath);
    if (ares.path) return { method: 'ares-package', path: ares.path };
    if (PACKAGER === 'ares') throw new Error(`ares-package failed: ${ares.error}`);
    console.log(`(ares-package unavailable or failed: ${ares.error}; using the built-in packager)`);
  }

  const appId = appInfo.id;
  const appPrefix = `usr/palm/applications/${appId}`;
  const files = collectFilesRecursive(appDir);
  let totalBytes = 0;
  const dataEntries = [
    { isDir: true, name: 'usr/' },
    { isDir: true, name: 'usr/palm/' },
    { isDir: true, name: 'usr/palm/applications/' },
    { isDir: true, name: `${appPrefix}/` }
  ];
  for (const f of files) {
    if (f.isDir) {
      dataEntries.push({ isDir: true, name: `${appPrefix}/${f.rel}/` });
    } else {
      totalBytes += f.data.length;
      dataEntries.push({ isDir: false, name: `${appPrefix}/${f.rel}`, data: f.data });
    }
  }
  const dataTarGz = createTarGz(dataEntries);

  const installedSizeKb = Math.max(1, Math.ceil(totalBytes / 1024));
  const controlText = [
    `Package: ${appId}`,
    `Version: ${appInfo.version || '1.0.0'}`,
    `Section: misc`,
    `Priority: optional`,
    `Architecture: all`,
    `Installed-Size: ${installedSizeKb}`,
    `Maintainer: ${appInfo.vendor || 'Streamline'} <dev@streamline.iptv>`,
    `Description: ${appInfo.appDescription || appInfo.title || 'Streamline IPTV'}`,
    `webOS-Package-Format-Version: 2`,
    `webOS-Packager-Version: 1.12.0`,
    ''
  ].join('\n');
  const controlTarGz = createTarGz([
    { isDir: false, name: './control', data: Buffer.from(controlText, 'utf8') }
  ]);
  const debianBinary = Buffer.from('2.0\n', 'ascii');

  const ipkBuf = createArArchive([
    { name: 'debian-binary', data: debianBinary },
    { name: 'control.tar.gz', data: controlTarGz },
    { name: 'data.tar.gz', data: dataTarGz }
  ]);
  fs.writeFileSync(outIpkPath, ipkBuf);
  return { method: 'built-in', path: outIpkPath, size: ipkBuf.length };
}

function main() {
  console.log('Building Streamline for LG Smart TV (webOS)...');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.join(OUT_DIR, 'vendor'), { recursive: true });

  // 1. LG icons: the committed brand renders (scripts/build-brand.js); rebuilt from icon.ico only when one is missing.
  let fallbackImg;
  for (const [file, size] of [['icon.png', 80], ['largeIcon.png', 130]]) {
    const source = path.join(ROOT, file);
    if (!fs.existsSync(source)) {
      fallbackImg = fallbackImg || decodeLargestPngFromIco(path.join(ROOT, 'icon.ico'));
      fs.writeFileSync(source, encodeRgbaToPng(size, size, resizeRgba(fallbackImg, size, size)));
    }
    fs.copyFileSync(source, path.join(OUT_DIR, file));
  }
  fs.copyFileSync(path.join(ROOT, 'icon.ico'), path.join(OUT_DIR, 'icon.ico'));

  // 2. Copy appinfo.json
  const appInfoPath = path.join(ROOT, 'appinfo.json');
  const appInfo = JSON.parse(fs.readFileSync(appInfoPath, 'utf8'));
  fs.copyFileSync(appInfoPath, path.join(OUT_DIR, 'appinfo.json'));

  // 3. Stage the web bundle (index.html, styles/, js/, vendor libraries)
  stageWeb(OUT_DIR, { glass: false });
  // 5. Build .ipk package
  const ipkName = `${appInfo.id}_${appInfo.version}_all.ipk`;
  const ipkPath = path.join(DIST_DIR, ipkName);
  const res = buildIpkFromDir(OUT_DIR, appInfo, ipkPath);

  console.log(`✓ LG webOS icons: icon.png (80x80), largeIcon.png (130x130)`);
  console.log(`✓ Staged webOS app directory: ${OUT_DIR}`);
  console.log(`✓ Packaged LG webOS installer (${res.method}): ${res.path}`);
}

main();
