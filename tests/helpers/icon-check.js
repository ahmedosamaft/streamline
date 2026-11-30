'use strict';
/* Looks at the pixels of an .ico file (its frames are PNGs): does every frame show the brand mark, and not a crop of it?
 * The Windows icon once shipped with 16 to 128 px frames that were dark corners of the artwork, because
 * scripts/build-brand.js shot the frames concurrently on one page. The pieces: the .ico directory, a small PNG decoder
 * (8-bit, not interlaced: greyscale, RGB or RGBA, which is what the brand renderer and Chrome produce) and the check. */
const zlib = require('node:zlib');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** The frames of an .ico file: [{ size, png }] (a directory size of 0 means 256). */
function readIco(buf) {
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) throw new Error('not an .ico file');
  return Array.from({ length: buf.readUInt16LE(4) }, (_, i) => {
    const at = 6 + 16 * i;
    const length = buf.readUInt32LE(at + 8);
    const offset = buf.readUInt32LE(at + 12);
    return { size: buf[at] || 256, png: buf.subarray(offset, offset + length) };
  });
}

/** @returns {{ width: number, height: number, rgba: Uint8Array }} */
function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let header = null;
  const data = [];
  for (let at = 8; at < buf.length;) {
    const length = buf.readUInt32BE(at);
    const kind = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + length);
    if (kind === 'IHDR') header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], type: body[9], interlace: body[12] };
    else if (kind === 'IDAT') data.push(body);
    else if (kind === 'IEND') break;
    at += 12 + length;
  }
  if (!header || header.depth !== 8 || header.interlace !== 0 || !CHANNELS[header.type]) throw new Error(`unsupported PNG ${JSON.stringify(header)}`);
  const { width, height, type } = header;
  const bpp = CHANNELS[type];
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? pixels[y * stride + x - bpp] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y && x >= bpp ? pixels[(y - 1) * stride + x - bpp] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const [dl, du, dul] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        predicted = dl <= du && dl <= dul ? left : du <= dul ? up : upLeft;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predicted) & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * bpp;
    const rgb = bpp >= 3 ? [pixels[s], pixels[s + 1], pixels[s + 2]] : [pixels[s], pixels[s], pixels[s]];
    rgba.set([...rgb, type === 6 ? pixels[s + 3] : type === 4 ? pixels[s + 1] : 255], i * 4);
  }
  return { width, height, rgba };
}

/**
 * What is wrong with the frames of an icon whose artwork is a rounded dark square with warm (pink to amber) bars: [] when every
 * frame looks right. A frame must be its stated size, have transparent corners, an opaque middle, and bars that are visible and
 * spread over the middle of the tile (a corner cropped out of the artwork has none of that).
 */
function iconProblems(buf, wanted = [16, 24, 32, 48, 64, 128, 256]) {
  const frames = readIco(buf);
  const problems = wanted.filter((size) => !frames.some((f) => f.size === size)).map((size) => `no ${size} px frame`);
  for (const { size, png } of frames) {
    const at = `the ${size} px frame`;
    let image;
    try { image = decodePng(png); } catch (err) { problems.push(`${at} cannot be read: ${err.message}`); continue; }
    const { width, height, rgba } = image;
    if (width !== size || height !== size) { problems.push(`${at} is ${width}x${height}`); continue; }
    const px = (x, y) => rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
    const corners = [px(0, 0), px(width - 1, 0), px(0, height - 1), px(width - 1, height - 1)];
    if (corners.some((c) => c[3] >= 128)) problems.push(`${at} has a corner that is not transparent: the rounded tile is cut off`);
    if (px(width >> 1, height >> 1)[3] < 200 && px(width >> 2, height >> 1)[3] < 200) problems.push(`${at} is see-through in the middle`);
    let bars = 0;
    let opaque = 0;
    const box = { x0: width, y0: height, x1: -1, y1: -1 };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [r, , b, a] = px(x, y);
        if (a >= 200) opaque++;
        if (a >= 200 && r >= 120 && r - b >= 30) {
          bars++;
          box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
        }
      }
    }
    const share = opaque ? bars / opaque : 0;
    if (share < 0.03 || share > 0.45) problems.push(`${at} shows the bars on ${(share * 100).toFixed(1)}% of the tile (expected 3% to 45%)`);
    else if ((box.x1 - box.x0 + 1) < 0.35 * width || (box.y1 - box.y0 + 1) < 0.35 * height || box.x0 <= 0 || box.y0 <= 0 || box.x1 >= width - 1 || box.y1 >= height - 1) {
      problems.push(`${at} has its bars in ${box.x0},${box.y0} to ${box.x1},${box.y1}: they are cropped or not centred`);
    }
  }
  return problems;
}

module.exports = { readIco, decodePng, iconProblems };
