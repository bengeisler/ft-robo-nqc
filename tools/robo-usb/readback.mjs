#!/usr/bin/env node
/*
 * readback.mjs - run a test program on the interface and read its report
 * (robo/report.h) back over USB.
 *
 *   node readback.mjs <test.bin> [--wait ms] [--bit ms]
 *   node readback.mjs --read-only    read the report of the test that ran
 *   --quiet ms   wait ms without any USB request instead of polling the
 *                status (the firmware writes into near RAM while it handles
 *                USB, which can corrupt a running test's data)
 *
 * (readback2.mjs with robo/report2.h is faster and can't get out of step;
 * prefer it.)
 *
 * 1. downloads the test to the RAM slot (which clears an old report),
 *    starts it and waits until it has ended (status) or --wait ms passed
 * 2. starts it again once per bit: the program now reports the next bit
 *    and either ends at once (1) or keeps running (0); the stop request
 *    tells which (0xEC: had ended, 0x01: was running)
 *
 * Prints the report bytes as hex on stdout.
 *
 * SPDX-License-Identifier: MIT
 */
import { readFileSync } from 'node:fs';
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
const waitMax = Number(opt('--wait', 60000));
// Not below ~200 ms: the firmware calls the program only ~170 ms after the
// start request (measured with latency.mjs), and a stop sent earlier now
// and then hits a program that has not run: the cursor then lags a bit
// behind for good. (150 ms failed that way; readback2.mjs can't lose step.)
const bitWait = Number(opt('--bit', 250));
const quiet = Number(opt('--quiet', 0));   // an ended program shows after < 50 ms
const readOnly = args.includes('--read-only');
const [testBin] = args.filter((a) => a !== '--read-only');
if (!testBin && !readOnly) { console.error('usage: readback.mjs <test.bin> [--wait ms] [--bit ms]'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r = await RoboUSB.reconnect();
if (!r) { console.error('no Robo Interface found on USB'); process.exit(1); }

async function readBit() {
  if (!(await r.startProgram(2))) throw new Error('program did not start');
  await sleep(bitWait);
  const b = (await r.control(0x13, 0, 1))[0];
  if (b === 0xec) return 1;
  if (b === 0x01) return 0;
  throw new Error(`unexpected stop reply 0x${b.toString(16)}`);
}

async function readBits(n) {
  let v = 0;
  for (let i = 0; i < n; i++) v |= (await readBit()) << i;
  return v >>> 0;
}

try {
  await r.stopProgram().catch(() => {});
  if (!readOnly) await runTest();
  await readReport();
} catch (e) {
  if (e.message !== 'timeout') { console.error(process.env.DEBUG ? e.stack : String(e)); process.exitCode = 1; }
} finally {
  await r.stopProgram().catch(() => {});
  process.exit(process.exitCode ?? 0);
}

async function runTest() {
  const image = new Uint8Array(readFileSync(testBin));
  await r.downloadProgram(2, image, 'test');
  if (!(await r.startProgram(2))) throw new Error('test did not start');
  const t0 = Date.now();
  if (quiet) {
    await sleep(quiet);
    if ((await r.control(0x13, 0, 1))[0] === 1) {
      console.error(`test still running after ${quiet} ms: stopped, no report`);
      process.exitCode = 3;
      throw new Error('timeout');
    }
    console.error(`test ended within ${quiet} ms`);
    return;
  }
  for (;;) {
    await sleep(200);
    // the status request may stall while the firmware finishes a program
    let st;
    try { st = await r.status(); } catch { continue; }
    if (!st.running) break;
    if (Date.now() - t0 > waitMax) {
      console.error(`test still running after ${waitMax} ms: stopped, no report`);
      process.exitCode = 3;
      throw new Error('timeout');
    }
  }
  console.error(`test ended after ~${Date.now() - t0} ms`);
}

async function readReport() {
  // the report is read in a loop (it starts over after the last bit), so
  // on a check mismatch read it again: the test itself doesn't run again
  for (let attempt = 1; ; attempt++) {
    const len = await readBits(16);
    if (len < 2 || len > Number(process.env.MAX_LEN ?? 2048)) throw new Error(`implausible report length ${len}`);
    const data = [];
    for (let i = 0; i < len; i++) {
      data.push(await readBits(8));
      if (len > 10) process.stderr.write(`\r${i + 1}/${len}`);
    }
    if (len > 10) process.stderr.write('\n');
    const body = data.slice(0, -2);
    const sum = body.reduce((a, b) => (a + b) & 0xff, 0), xor = body.reduce((a, b) => a ^ b, 0);
    if (sum === data[len - 2] && xor === data[len - 1]) {
      console.error(`report: ${body.length} bytes, check ok${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
      console.log(body.map((b) => b.toString(16).padStart(2, '0')).join(' '));
      break;
    }
    console.error(`check mismatch (attempt ${attempt}): ${data.map((b) => b.toString(16)).join(' ')}`);
    if (attempt === 3) throw new Error('report unreadable after 3 attempts');
  }
}
