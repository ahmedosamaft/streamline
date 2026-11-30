'use strict';
/* Records the sample video served by the mock provider: a moving test pattern with a running clock and a tone,
 * captured from a canvas + WebAudio with MediaRecorder in headless Chrome, then given a Duration and Cues index so
 * players can seek. No ffmpeg needed.   node tests/tools/make-fixture.js [--seconds 20] [--out path]
 * The result is committed as tests/fixtures/sample.webm; run this only to regenerate it. */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { fixWebm, describe } = require('./webm');

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const seconds = Number(flag('seconds', 20));
const out = path.resolve(flag('out', path.join(__dirname, '..', 'fixtures', 'sample.webm')));

async function record(page) {
  return page.evaluate(async ({ seconds, w, h, fps }) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const bars = ['#c8c8c8', '#c8c800', '#00c8c8', '#00c800', '#c800c8', '#c80000', '#0000c8'];
    const started = performance.now();
    const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const draw = () => {
      const t = (performance.now() - started) / 1000;
      const bw = w / bars.length;
      bars.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(Math.floor(i * bw), 0, Math.ceil(bw), Math.floor(h * 0.6)); });
      ctx.fillStyle = '#10141c';
      ctx.fillRect(0, Math.floor(h * 0.6), w, h);
      const x = 24 + (Math.sin(t * 1.9) * 0.5 + 0.5) * (w - 48);
      ctx.fillStyle = '#ff5a36';
      ctx.beginPath();
      ctx.arc(x, h * 0.6 + 26, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 30px monospace';
      ctx.fillText(`${clock(t)} / ${clock(seconds)}`, 12, h * 0.6 + 70);
      ctx.font = '12px sans-serif';
      ctx.fillStyle = '#9aa4b2';
      ctx.fillText('STREAMLINE MOCK FIXTURE', 12, h - 10);
    };
    draw();
    const stream = canvas.captureStream(fps);
    const ac = new AudioContext();
    await ac.resume();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    gain.gain.value = 0.12;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    const scale = [261.63, 293.66, 329.63, 392, 440, 392, 329.63, 293.66];
    let step = 0;
    const tones = setInterval(() => { osc.frequency.value = scale[step++ % scale.length]; }, 500);
    stream.addTrack(dest.stream.getAudioTracks()[0]);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 90000, audioBitsPerSecond: 20000 });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    const timer = setInterval(draw, 1000 / fps);
    recorder.start(1000);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    clearInterval(timer);
    clearInterval(tones);
    recorder.stop();
    await stopped;
    osc.stop();
    const blob = new Blob(chunks, { type: 'video/webm' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, { seconds, w: 320, h: 180, fps: 15 });
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    const raw = Buffer.from(await record(page), 'base64');
    console.log('recorded', describe(raw));
    const fixed = fixWebm(raw);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, fixed);
    console.log('wrote', out, describe(fixed));
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
