#!/usr/bin/env node
/*
 * robo.mjs - the fischertechnik Robo Interface from the command line.
 * Uses the IDE's driver (web/robousb.js) through node-usb's WebUSB API, so
 * tests on the hardware can run without a browser and without a person.
 *
 *   npm install                     (once, in tools/robo-usb)
 *   node robo.mjs info              firmware, serial, status, program names
 *   node robo.mjs run <file.bin>    stop, download to the RAM slot, start
 *   node robo.mjs stop | start [slot] | status
 *   node robo.mjs poll [ms] [n]     raw input packets (hex), only lines that
 *                                   changed; sends "all outputs off" each time
 *                                   (no answer while a program runs)
 *   node readback.mjs <test.bin>    run a test and read its report (report.h)
 *   node ends.mjs <test.bin> [n]    run a test n times: did it end within 3 s?
 *
 * Close the IDE in the browser first: only one program can claim the device.
 *
 * SPDX-License-Identifier: MIT
 */
import { readFileSync } from 'node:fs';
import { WebUSB } from 'usb';

Object.defineProperty(globalThis.navigator, 'usb', {
  value: new WebUSB({ allowAllDevices: true }), configurable: true,
});
const { RoboUSB, packOutputs, ALL_OFF } = await import('../../web/robousb.js');

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rawExchange(robo) {
  const d = robo.device;
  const w = await d.transferOut(1, packOutputs(ALL_OFF));
  if (w.status !== 'ok') throw new Error(`USB write: ${w.status}`);
  const r = await d.transferIn(1, 64);
  if (r.status !== 'ok') throw new Error(`USB read: ${r.status}`);
  return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
}

const [cmd = 'info', ...args] = process.argv.slice(2);
const robo = await RoboUSB.reconnect();
if (!robo) {
  console.error('no Robo Interface found on USB');
  process.exit(1);
}

try {
  switch (cmd) {
    case 'info': {
      console.log('firmware', await robo.firmware(), 'serial', await robo.serialNumber());
      console.log('status', JSON.stringify(await robo.status()));
      for (const s of [0, 1, 2]) console.log(`slot ${s}:`, await robo.programName(s));
      break;
    }
    case 'status':
      console.log(JSON.stringify(await robo.status()));
      break;
    case 'stop':
      console.log('stop', await robo.stopProgram());
      break;
    case 'start':
      console.log('start', await robo.startProgram(Number(args[0] ?? 2)));
      break;
    case 'run': {
      const image = new Uint8Array(readFileSync(args[0]));
      await robo.stopProgram().catch(() => {});
      await robo.downloadProgram(2, image, args[1] ?? args[0].split('/').pop());
      console.log(`downloaded ${image.length} bytes, start`, await robo.startProgram(2));
      break;
    }
    case 'poll': {
      const ms = Number(args[0] ?? 50), n = Number(args[1] ?? 100);
      const t0 = Date.now();
      let last = '';
      for (let i = 0; i < n; i++) {
        const line = hex(await rawExchange(robo));
        if (line !== last) console.log(String(Date.now() - t0).padStart(6), line);
        last = line;
        await sleep(ms);
      }
      break;
    }
    default:
      console.error(`unknown command ${cmd}`);
      process.exitCode = 2;
  }
} finally {
  try { await robo.device.releaseInterface(0); } catch { /* ignore */ }
  try { await robo.device.close(); } catch { /* ignore */ }
}
