#!/usr/bin/env node
/*
 * mem.mjs - read the interface's memory over USB (vendor request 0x30,
 * libroboint's GetFtMemoryData; found in the firmware 1.35 update file).
 * The firmware answers with 64 bytes from a 20 bit address; it allows
 * 0x00400-0xBFFFF (internal RAM, external RAM, the program slots) and
 * gives zeros for everything else (SFRs, its own code at 0xE0000).
 * Works while a program runs.
 *
 *   node mem.mjs <addr> [length] [--raw file]     hex dump (addresses in hex)
 *   node mem.mjs watch <addr> [length] [--ms 20] [--s 10]
 *                              print every change of these bytes for --s seconds
 *
 * SPDX-License-Identifier: MIT
 */
import { writeFileSync } from 'node:fs';
import { WebUSB } from 'usb';

Object.defineProperty(globalThis.navigator, 'usb', {
  value: new WebUSB({ allowAllDevices: true }), configurable: true,
});
const { RoboUSB } = await import('../../web/robousb.js');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  if (i < 0) return dflt;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const raw = opt('--raw', null);
const ms = Number(opt('--ms', 20));
const secs = Number(opt('--s', 10));
const watch = args[0] === 'watch';
if (watch) args.shift();
const addr = parseInt(args[0], 16);
const len = args[1] ? parseInt(args[1], 16) : 64;
if (!(addr >= 0)) { console.error('usage: mem.mjs [watch] <addr> [length]   (hex)'); process.exit(2); }

const r = await RoboUSB.reconnect();
if (!r) { console.error('no Robo Interface found on USB'); process.exit(1); }
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const sleep = (t) => new Promise((res) => setTimeout(res, t));

async function readMem(robo, a, n) {
  const out = new Uint8Array(n);
  for (let o = 0; o < n; o += 64) {
    const b = await robo.control(0x30, (a + o) & 0xffff, 64, (a + o) >>> 16);
    if (b.length !== 64) throw new Error(`request 0x30: ${b.length} bytes`);
    out.set(b.subarray(0, Math.min(64, n - o)), o);
  }
  return out;
}

try {
  if (!watch) {
    const d = await readMem(r, addr, len);
    if (raw) writeFileSync(raw, d);
    else for (let o = 0; o < len; o += 16) console.log(`${(addr + o).toString(16).padStart(5, '0')}: ${hex(d.subarray(o, o + 16))}`);
  } else {
    let last = await readMem(r, addr, len);
    const t0 = performance.now();
    console.log(`     0 ms  ${hex(last)}`);
    while (performance.now() - t0 < secs * 1000) {
      await sleep(ms);
      const d = await readMem(r, addr, len);
      if (d.some((x, i) => x !== last[i])) {
        console.log(`${Math.round(performance.now() - t0).toString().padStart(6)} ms  ${hex(d)}`);
        last = d;
      }
    }
  }
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  process.exit(process.exitCode ?? 0);
}
