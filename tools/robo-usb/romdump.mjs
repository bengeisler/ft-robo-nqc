#!/usr/bin/env node
/*
 * romdump.mjs - read the interface's firmware (0xE0000-0xFFFFF) with
 * robo/diag_romdump.c: the program copies it in three parts to the RAM
 * slot, and USB request 0x30 reads each part from there.
 *
 *   tools/m32c-make.sh build/robo/diag_romdump_ram.bin
 *   node romdump.mjs ../../build/robo/diag_romdump_ram.bin firmware.bin
 *
 * SPDX-License-Identifier: MIT
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { WebUSB } from 'usb';

Object.defineProperty(globalThis.navigator, 'usb', {
  value: new WebUSB({ allowAllDevices: true }), configurable: true,
});
const { RoboUSB } = await import('../../web/robousb.js');
const [bin, out] = process.argv.slice(2);
if (!bin || !out) { console.error('usage: romdump.mjs <diag_romdump_ram.bin> <out.bin>'); process.exit(2); }
const r = await RoboUSB.reconnect();
if (!r) { console.error('no Robo Interface found on USB'); process.exit(1); }
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const read = async (a, n) => {
  const o = new Uint8Array(n);
  for (let i = 0; i < n; i += 64) o.set((await r.control(0x30, (a + i) & 0xffff, 64, (a + i) >>> 16)).subarray(0, Math.min(64, n - i)), i);
  return o;
};

try {
  await r.stopProgram().catch(() => {});
  await r.downloadProgram(2, new Uint8Array(readFileSync(bin)), 'romdump');
  const image = new Uint8Array(0x20000);
  for (let part = 0; part < 3; part++) {
    if (!(await r.startProgram(2))) throw new Error('program did not start');
    const t0 = Date.now();
    for (;;) {
      await sleep(200);
      let st;
      try { st = await r.status(); } catch { continue; }
      if (!st.running) break;
      if (Date.now() - t0 > 30000) throw new Error('the program does not end');
    }
    const info = await read(0x60ff0, 16);
    if (String.fromCharCode(...info.subarray(0, 3)) !== 'ROM' || info[3] !== part + 1) throw new Error(`part ${part + 1}: no mark (${info})`);
    const len = part === 2 ? 0x2000 : 0xf000;
    const data = await read(0x61000, len);
    const sum = data.reduce((a, b) => (a + b) & 0xffff, 0);
    if (sum !== (info[4] | info[5] << 8)) throw new Error(`part ${part + 1}: sum ${sum} != ${info[4] | info[5] << 8}`);
    image.set(data, part * 0xf000);
    console.error(`part ${part + 1}: ${len} bytes, sum ok (${Date.now() - t0} ms)`);
  }
  writeFileSync(out, image);
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  await r.stopProgram().catch(() => {});
  process.exit(process.exitCode ?? 0);
}
