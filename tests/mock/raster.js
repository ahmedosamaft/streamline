'use strict';
/* Raster (PNG) posters for the mock provider. Real panels serve JPEG/PNG images, which Chrome decodes off the main thread,
 * while an SVG poster is a separate document that lays out and paints on it, so performance runs use these
 * (config.images = 'raster') to keep the main-thread numbers close to a real catalog. Smooth gradients keep every file small
 * (a few kB); the pixel count, which is what the decoder pays for, matches TMDB-style sizes. Pure functions of (kind, id). */

const zlib = require('zlib');
const { hash32 } = require('./catalog');

const DIMENSIONS = { poster: [342, 513], wide: [480, 270], logo: [160, 160], huge: [1500, 2250] };
const sizeOf = (kind, huge = false) => DIMENSIONS[huge ? 'huge' : kind === 'live' ? 'logo' : kind === 'backdrop' || kind === 'episode' ? 'wide' : 'poster'];

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** Truecolour PNG, Sub-filtered: a diagonal gradient, a soft highlight and a darker lower band, like a poster. */
function encode(w, h, hue, cx, cy) {
  const [r0, g0, b0] = hsl(hue, 0.62, 0.4);
  const [r1, g1, b1] = hsl((hue + 55) % 360, 0.66, 0.17);
  const stride = 1 + w * 3;
  const raw = Buffer.alloc(stride * h);
  const row = new Uint8Array(w * 3);
  for (let y = 0; y < h; y++) {
    const shade = y > h * 0.72 ? 0.78 : 1;
    for (let x = 0; x < w; x++) {
      const t = (x / w) * 0.4 + (y / h) * 0.6;
      const dx = (x - cx * w) / w;
      const dy = (y - cy * h) / h;
      const glow = Math.max(0, 1 - Math.hypot(dx, dy) * 2.4) * 38;
      row[x * 3] = Math.min(255, (r0 + (r1 - r0) * t + glow) * shade);
      row[x * 3 + 1] = Math.min(255, (g0 + (g1 - g0) * t + glow) * shade);
      row[x * 3 + 2] = Math.min(255, (b0 + (b1 - b0) * t + glow) * shade);
    }
    const o = y * stride;
    raw[o] = 1;
    for (let i = 0; i < row.length; i++) raw[o + 1 + i] = (row[i] - (i >= 3 ? row[i - 3] : 0)) & 255;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8; // bit depth
  head[9] = 2; // truecolour
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

const memo = new Map();
/** The PNG for an image; 36 hues x 4 highlight positions per size, built on first use. `huge` is the oversized original some panels
 * hand out (1500x2250: cheap on the wire, expensive to decode); the SVG "huge" poster, a 3 MB document, is only served in SVG mode. */
function png({ kind, id, huge = false }) {
  const h = hash32(7, Number(id) || 0, kind.length);
  const [w, hgt] = sizeOf(kind, huge);
  const hue = (h % 36) * 10;
  const spot = (h >>> 8) % 4;
  const key = `${w}x${hgt}:${hue}:${spot}`;
  let buf = memo.get(key);
  if (!buf) memo.set(key, buf = encode(w, hgt, hue, [0.3, 0.7, 0.4, 0.6][spot], [0.3, 0.35, 0.55, 0.5][spot]));
  return buf;
}

module.exports = { png, sizeOf, crc32 };
