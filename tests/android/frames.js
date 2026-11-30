'use strict';
/* Screen frames for launch and transition checks: PNG screencaps decoded in Node, colour sampling, contact sheets,
 * and a PNG writer so a frame can be looked at. Used by the "launch" scenario to catch white flashes. */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const dev = require('./device');

/** Decodes an 8-bit RGB/RGBA non-interlaced PNG (what screencap writes) into { width, height, data: RGBA }. */
function decodePng(buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const parts = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9];
    } else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * bpp;
  const data = Buffer.alloc(width * height * 4, 255);
  let previous = Buffer.alloc(stride);
  let line = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? line[i - bpp] : 0;
      const up = previous[i];
      const upLeft = i >= bpp ? previous[i - bpp] : 0;
      let value = raw[base + 1 + i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      line[i] = value & 255;
    }
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      data[target] = line[x * bpp];
      data[target + 1] = line[x * bpp + 1];
      data[target + 2] = line[x * bpp + 2];
      if (bpp === 4) data[target + 3] = line[x * bpp + 3];
    }
    [previous, line] = [line, previous];
  }
  return { width, height, data };
}

/** One screencap (PNG over adb), decoded. `deviceAt` is the device's own clock (epoch ms) just before the capture, so
 *  frames line up with each other and with other device-side events however busy the host is. */
function capture() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const child = spawn(dev.ADB, ['exec-out', 'date +%s%3N; screencap -p'], { windowsHide: true });
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', () => {
      try {
        const all = Buffer.concat(chunks);
        const newline = all.indexOf(10);
        resolve({ ...decodePng(all.subarray(newline + 1)), deviceAt: Number(all.subarray(0, newline).toString()) + 30 });
      } catch (error) {
        reject(error);
      }
    });
  });
}

/** Screencaps taken back to back for `ms` milliseconds; each carries the device clock reading `deviceAt` of its capture.
 *  `parallel` captures may be in flight at once (more frames per second, but every capture loads the device: use 1 when the
 *  timing of the app itself matters). `keepFull` also returns the full-size frames (10 MB each: for a handful only). */
async function timeline({ ms = 3500, spacingMs = 100, parallel = 8, shrink = 6, keepFull = false } = {}) {
  const jobs = [];
  const hostStart = Date.now();
  const inFlight = new Set();
  while (Date.now() - hostStart < ms) {
    if (inFlight.size >= parallel) {
      await Promise.race(inFlight);
      continue;
    }
    const job = capture()
      .then((frame) => ({
        deviceAt: frame.deviceAt,
        mean: meanColor(frame),
        center: meanColor(frame, { x0: 0.3, x1: 0.7, y0: 0.4, y1: 0.6, grid: 6 }),
        top: meanColor(frame, { y0: 0, y1: 0.03, grid: 6 }),
        small: shrunk(frame, shrink),
        full: keepFull ? frame : undefined
      }))
      .finally(() => inFlight.delete(job));
    inFlight.add(job);
    jobs.push(job);
    await dev.sleep(spacingMs);
  }
  return (await Promise.all(jobs)).sort((a, b) => a.deviceAt - b.deviceAt);
}

/** The device clock in epoch milliseconds. */
const deviceNow = () => Number(dev.shell('date +%s%3N').trim());

const pixel = (frame, x, y) => {
  const offset = (y * frame.width + x) * 4;
  return [frame.data[offset], frame.data[offset + 1], frame.data[offset + 2]];
};

/** Average colour of a grid of points inside a rectangle (fractions of the frame, default: the whole screen). */
function meanColor(frame, { x0 = 0, y0 = 0, x1 = 1, y1 = 1, grid = 12 } = {}) {
  const sum = [0, 0, 0];
  for (let i = 0; i < grid; i++) {
    for (let j = 0; j < grid; j++) {
      const x = Math.min(frame.width - 1, Math.floor((x0 + ((x1 - x0) * (i + 0.5)) / grid) * frame.width));
      const y = Math.min(frame.height - 1, Math.floor((y0 + ((y1 - y0) * (j + 0.5)) / grid) * frame.height));
      const color = pixel(frame, x, y);
      for (let c = 0; c < 3; c++) sum[c] += color[c];
    }
  }
  return sum.map((value) => Math.round(value / (grid * grid)));
}

const hex = ([r, g, b]) => '#' + [r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('');
const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

let crcTable;
function crc32(buffer) {
  if (zlib.crc32) return zlib.crc32(buffer);
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** PNG of a frame, shrunk by an integer factor (sampling) so a whole launch timeline stays small. */
function png(frame, shrink = 3) {
  const width = Math.floor(frame.width / shrink);
  const height = Math.floor(frame.height / shrink);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(frame, x * shrink, y * shrink);
      rows[row + 1 + x * 3] = r;
      rows[row + 2 + x * 3] = g;
      rows[row + 3 + x * 3] = b;
    }
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

function save(frame, file, shrink) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png(frame, shrink));
  return file;
}

/** A smaller copy of a frame (every nth pixel), cheap to keep many of. */
function shrunk(frame, factor = 3) {
  const width = Math.floor(frame.width / factor);
  const height = Math.floor(frame.height / factor);
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = ((y * factor) * frame.width + x * factor) * 4;
      data.set(frame.data.subarray(source, source + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data, at: frame.at };
}

/** Frames side by side in one image (a timeline you can look at in a single view). */
function sheet(frames, columns = frames.length) {
  const cell = frames[0];
  const gap = 6;
  const rows = Math.ceil(frames.length / columns);
  const width = columns * (cell.width + gap) - gap;
  const height = rows * (cell.height + gap) - gap;
  const data = Buffer.alloc(width * height * 4, 0x80);
  frames.forEach((frame, index) => {
    const left = (index % columns) * (cell.width + gap);
    const top = Math.floor(index / columns) * (cell.height + gap);
    for (let y = 0; y < frame.height; y++) data.set(frame.data.subarray(y * frame.width * 4, (y + 1) * frame.width * 4), ((top + y) * width + left) * 4);
  });
  return { width, height, data };
}

/** A frame scaled to a given height (box average, aspect kept). */
function scaledToHeight(frame, height) {
  const factor = frame.height / height;
  const width = Math.max(1, Math.round(frame.width / factor));
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * factor);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * factor));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * factor);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * factor));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < Math.min(y1, frame.height); yy++) {
        for (let xx = x0; xx < Math.min(x1, frame.width); xx++) {
          const o = (yy * frame.width + xx) * 4;
          r += frame.data[o];
          g += frame.data[o + 1];
          b += frame.data[o + 2];
          n++;
        }
      }
      const o = (y * width + x) * 4;
      data[o] = r / n;
      data[o + 1] = g / n;
      data[o + 2] = b / n;
    }
  }
  return { width, height, data };
}

/** Frames of any size laid out in rows of one height, wrapping at `maxWidth`: a contact sheet for screens of different shapes. */
function flowSheet(frames, { height = 420, maxWidth = 2000, gap = 8 } = {}) {
  const items = frames.map((frame) => scaledToHeight(frame, height));
  const rows = [[]];
  let used = 0;
  for (const item of items) {
    if (used && used + item.width > maxWidth) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1].push(item);
    used += item.width + gap;
  }
  const width = Math.max(...rows.map((row) => row.reduce((sum, item) => sum + item.width + gap, -gap)));
  const total = rows.length * (height + gap) - gap;
  const data = Buffer.alloc(width * total * 4, 0x30);
  rows.forEach((row, rowIndex) => {
    let left = 0;
    for (const item of row) {
      for (let y = 0; y < height; y++) data.set(item.data.subarray(y * item.width * 4, (y + 1) * item.width * 4), ((rowIndex * (height + gap) + y) * width + left) * 4);
      left += item.width + gap;
    }
  });
  return { width, height: total, data };
}

module.exports = { decodePng, capture, timeline, deviceNow, pixel, meanColor, hex, luma, png, save, shrunk, sheet, scaledToHeight, flowSheet };
