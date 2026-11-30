'use strict';
/* Minimal EBML / WebM tools. MediaRecorder writes a "live" WebM: unknown segment and cluster sizes, no Duration and
 * no Cues, so a <video> cannot report a length or seek in it. fixWebm() rewrites such a file with known sizes, the
 * Duration and a Cues index (one entry per video keyframe). Only what the test fixture needs, not a general muxer. */

const ID = {
  EBML: 0x1a45dfa3, SEGMENT: 0x18538067, SEEKHEAD: 0x114d9b74, INFO: 0x1549a966, TRACKS: 0x1654ae6b, CLUSTER: 0x1f43b675,
  CUES: 0x1c53bb6b, TAGS: 0x1254c367, ATTACHMENTS: 0x1941a469, CHAPTERS: 0x1043a770, VOID: 0xec,
  TIMECODE: 0xe7, SIMPLEBLOCK: 0xa3, BLOCKGROUP: 0xa0, BLOCK: 0xa1, REFERENCEBLOCK: 0xfb,
  TIMECODESCALE: 0x2ad7b1, DURATION: 0x4489, TRACKENTRY: 0xae, TRACKNUMBER: 0xd7, TRACKTYPE: 0x83,
  CUEPOINT: 0xbb, CUETIME: 0xb3, CUETRACKPOSITIONS: 0xb7, CUETRACK: 0xf7, CUECLUSTERPOSITION: 0xf1, CUERELATIVEPOSITION: 0xf0
};
const LEVEL_ONE = new Set([ID.SEEKHEAD, ID.INFO, ID.TRACKS, ID.CLUSTER, ID.CUES, ID.TAGS, ID.ATTACHMENTS, ID.CHAPTERS]);

function readElement(buf, pos) {
  const first = buf[pos];
  let idLen = 1;
  while (idLen <= 4 && !(first & (0x80 >> (idLen - 1)))) idLen++;
  if (idLen > 4) throw new Error(`Bad EBML id at ${pos}`);
  const id = buf.readUIntBE(pos, idLen);
  const sizeFirst = buf[pos + idLen];
  let sizeLen = 1;
  let mask = 0x80;
  while (sizeLen <= 8 && !(sizeFirst & mask)) { sizeLen++; mask >>= 1; }
  if (sizeLen > 8) throw new Error(`Bad EBML size at ${pos + idLen}`);
  let value = BigInt(sizeFirst & (mask - 1));
  for (let i = 1; i < sizeLen; i++) value = (value << 8n) | BigInt(buf[pos + idLen + i]);
  const unknown = value === (1n << BigInt(7 * sizeLen)) - 1n;
  return { id, start: pos, dataStart: pos + idLen + sizeLen, size: unknown ? -1 : Number(value) };
}

const idBytes = (id) => { const len = id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1; const b = Buffer.alloc(len); b.writeUIntBE(id, 0, len); return b; };
function sizeBytes(n, width) {
  let len = width || 1;
  while (!width && n >= 2 ** (7 * len) - 1) len++;
  const b = Buffer.alloc(len);
  let v = BigInt(n);
  for (let i = len - 1; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; }
  b[0] |= 0x80 >> (len - 1);
  return b;
}
const element = (id, payload, sizeWidth) => Buffer.concat([idBytes(id), sizeBytes(payload.length, sizeWidth), payload]);
const uint = (id, value, width) => {
  let len = width || 1;
  while (!width && value >= 2 ** (8 * len)) len++;
  const b = Buffer.alloc(len);
  b.writeUIntBE(value, 0, Math.min(len, 6));
  return element(id, b);
};
const float64 = (id, value) => { const b = Buffer.alloc(8); b.writeDoubleBE(value); return element(id, b); };

function children(buf, start, end) {
  const list = [];
  for (let p = start; p < end;) {
    const el = readElement(buf, p);
    const stop = el.size < 0 ? end : Math.min(end, el.dataStart + el.size);
    list.push({ ...el, end: stop });
    p = stop;
  }
  return list;
}

function readUint(buf, from, to) {
  let v = 0;
  for (let i = from; i < to; i++) v = v * 256 + buf[i];
  return v;
}

function blockInfo(buf, el) {
  // track number (vint), int16 relative timecode, flags
  let p = el.dataStart;
  let len = 1;
  while (len <= 8 && !(buf[p] & (0x80 >> (len - 1)))) len++;
  const track = readUint(buf, p, p + len) & ((1 << (7 * len)) - 1);
  p += len;
  return { track, rel: buf.readInt16BE(p), flags: buf[p + 2] };
}

/** Parses a MediaRecorder WebM into { header, info, tracks, clusters[] } with every block's time and keyframe flag. */
function parseWebm(buf) {
  const ebml = readElement(buf, 0);
  const headerEnd = ebml.dataStart + ebml.size;
  const seg = readElement(buf, headerEnd);
  if (seg.id !== ID.SEGMENT) throw new Error('No Segment element');
  const segEnd = seg.size < 0 ? buf.length : Math.min(buf.length, seg.dataStart + seg.size);
  const out = { header: buf.subarray(0, headerEnd), info: null, tracks: null, clusters: [], videoTrack: 1 };
  for (let p = seg.dataStart; p < segEnd;) {
    const el = readElement(buf, p);
    if (el.id === ID.CLUSTER) {
      const limit = el.size < 0 ? segEnd : Math.min(segEnd, el.dataStart + el.size);
      const kids = [];
      let q = el.dataStart;
      while (q < limit) {
        const k = readElement(buf, q);
        if (el.size < 0 && LEVEL_ONE.has(k.id)) break;
        const kEnd = k.dataStart + k.size;
        if (kEnd > limit) break;
        kids.push({ ...k, end: kEnd });
        q = kEnd;
      }
      const tc = kids.find((k) => k.id === ID.TIMECODE);
      const blocks = [];
      for (const k of kids) {
        if (k.id === ID.SIMPLEBLOCK) blocks.push({ ...blockInfo(buf, k), key: Boolean(blockInfo(buf, k).flags & 0x80), offset: k.start - el.dataStart });
        else if (k.id === ID.BLOCKGROUP) {
          const inner = children(buf, k.dataStart, k.end);
          const blk = inner.find((x) => x.id === ID.BLOCK);
          if (blk) blocks.push({ ...blockInfo(buf, blk), key: !inner.some((x) => x.id === ID.REFERENCEBLOCK), offset: k.start - el.dataStart });
        }
      }
      out.clusters.push({ time: tc ? readUint(buf, tc.dataStart, tc.end) : 0, payload: buf.subarray(el.dataStart, q), blocks });
      p = q;
      continue;
    }
    if (el.size < 0) throw new Error(`Unknown-size element 0x${el.id.toString(16)}`);
    const end = el.dataStart + el.size;
    if (el.id === ID.INFO) out.info = { el, raw: buf.subarray(el.dataStart, end) };
    if (el.id === ID.TRACKS) {
      out.tracks = buf.subarray(p, end);
      for (const entry of children(buf, el.dataStart, end).filter((c) => c.id === ID.TRACKENTRY)) {
        const parts = children(buf, entry.dataStart, entry.end);
        const type = parts.find((c) => c.id === ID.TRACKTYPE);
        const num = parts.find((c) => c.id === ID.TRACKNUMBER);
        if (type && num && readUint(buf, type.dataStart, type.end) === 1) out.videoTrack = readUint(buf, num.dataStart, num.end);
      }
    }
    p = end;
  }
  return out;
}

/** The recording's length in milliseconds: last block time plus one frame interval. */
function durationMs(parsed) {
  const times = [];
  for (const c of parsed.clusters) for (const b of c.blocks) if (b.track === parsed.videoTrack) times.push(c.time + b.rel);
  times.sort((a, b) => a - b);
  const deltas = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  const frame = deltas.length ? deltas[Math.floor(deltas.length / 2)] : 33;
  return (times[times.length - 1] || 0) + frame;
}

function fixWebm(buf) {
  const parsed = parseWebm(buf);
  if (!parsed.info || !parsed.tracks || !parsed.clusters.length) throw new Error('Not a usable MediaRecorder WebM');
  const kept = [];
  for (const k of children(parsed.info.raw, 0, parsed.info.raw.length)) {
    if (k.id !== ID.DURATION && k.id !== ID.VOID) kept.push(parsed.info.raw.subarray(k.start, k.end));
  }
  const duration = durationMs(parsed);
  const info = element(ID.INFO, Buffer.concat([...kept, float64(ID.DURATION, duration)]));

  const clusters = parsed.clusters.map((c) => element(ID.CLUSTER, c.payload, 8));
  const cuesFor = (basePositions) => {
    const points = [];
    parsed.clusters.forEach((c, ci) => {
      for (const b of c.blocks) {
        if (b.track !== parsed.videoTrack || !b.key) continue;
        const pos = Buffer.concat([uint(ID.CUETRACK, parsed.videoTrack), uint(ID.CUECLUSTERPOSITION, basePositions[ci], 4), uint(ID.CUERELATIVEPOSITION, b.offset, 4)]);
        points.push(element(ID.CUEPOINT, Buffer.concat([uint(ID.CUETIME, c.time + b.rel, 4), element(ID.CUETRACKPOSITIONS, pos)])));
      }
    });
    return element(ID.CUES, Buffer.concat(points));
  };
  const cuesLen = cuesFor(parsed.clusters.map(() => 0)).length;
  const positions = [];
  let at = info.length + parsed.tracks.length + cuesLen;
  for (const c of clusters) { positions.push(at); at += c.length; }
  const segment = Buffer.concat([info, parsed.tracks, cuesFor(positions), ...clusters]);
  return Buffer.concat([parsed.header, idBytes(ID.SEGMENT), sizeBytes(segment.length, 8), segment]);
}

function describe(buf) {
  const p = parseWebm(buf);
  const keys = p.clusters.reduce((n, c) => n + c.blocks.filter((b) => b.track === p.videoTrack && b.key).length, 0);
  const frames = p.clusters.reduce((n, c) => n + c.blocks.filter((b) => b.track === p.videoTrack).length, 0);
  return { bytes: buf.length, clusters: p.clusters.length, videoFrames: frames, keyframes: keys, durationMs: durationMs(p), videoTrack: p.videoTrack };
}

module.exports = { fixWebm, describe, parseWebm };
