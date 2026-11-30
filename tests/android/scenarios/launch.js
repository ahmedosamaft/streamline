'use strict';
/* Launch frames: starts the app cold and takes screencaps back to back (several in flight at once, about 8 per second),
 * so a white flash, a blank window or a jump between the splash and the page shows up. Writes one contact sheet (the
 * timeline) and prints the mean colour of every frame.
 * Options: --ms=3500 (how long to watch)  --label=name (output file name)  --keep (do not go Home first) */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const frames = require('../frames');

const INK = [0x0b, 0x0c, 0x14];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

module.exports = {
  description: 'cold-start frame timeline: catches white flashes and blank frames between the splash and the page',
  async run({ dev, args, log, outDir, check, result }) {
    const watchMs = Number(args.ms) || 3500;
    const label = args.label || 'launch';

    dev.forceStop();
    if (!args.keep) dev.home();
    await dev.sleep(1500);

    // The device clock reading at the moment the launch command runs, printed by that same command.
    const launcher = spawn(dev.ADB, ['shell', `date +%s%3N; am start -n ${dev.ACTIVITY}`], { windowsHide: true });
    let launched = '';
    launcher.stdout.on('data', (chunk) => (launched += chunk));
    const captured = await frames.timeline({ ms: watchMs });
    const since = Number(launched.split('\n')[0]);
    const shots = captured.map((shot) => ({ ...shot, t: shot.deviceAt - since }));

    const rows = shots.map((shot, index) => {
      const ink = distance(shot.mean, INK) < 24;
      const white = frames.luma(shot.mean) > 235;
      return { frame: index, atMs: shot.t, mean: frames.hex(shot.mean), center: frames.hex(shot.center), top: frames.hex(shot.top), kind: white ? 'WHITE' : ink ? 'ink' : 'other' };
    });
    log(rows.map((row) => `${String(row.frame).padStart(2)}  +${String(row.atMs).padStart(5)} ms  mean ${row.mean}  center ${row.center}  top ${row.top}  ${row.kind}`).join('\n'));

    const sheetFile = path.join(outDir, `${label}-timeline.png`);
    fs.writeFileSync(sheetFile, frames.png(frames.sheet(shots.map((shot) => shot.small), Math.min(10, shots.length)), 1));
    log(`timeline: ${sheetFile}`);

    // A white frame only counts as a flash when a dark one follows it: the page itself may legitimately be light.
    const flashes = rows.filter((row, index) => row.kind === 'WHITE' && rows.slice(index).some((later) => later.kind === 'ink'));
    result('frames', rows);
    check('no white frame before a dark frame (white flash)', flashes.length === 0, flashes.map((row) => `#${row.frame}@${row.atMs}ms`).join(' '));
  }
};
