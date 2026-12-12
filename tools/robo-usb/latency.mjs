#!/usr/bin/env node
/*
 * latency.mjs - how long does the interface take from the start request
 * until a program that ends at once is reported as ended?
 *
 *   node latency.mjs [prog.bin] [--n 30] [--jitter ms] [--poll ms] [--stop ms]
 *
 * prog.bin: a program that ends at once, downloaded first (e.g.
 * tools/m32c-make.sh RET=0,0 build/robo/diag_ret_ram.bin). Without it the
 * program in the RAM slot is used as it is.
 *
 *   default      start, then a status request every --poll ms (default 2)
 *                until "not running": prints the times
 *   --stop ms    start, wait ms, stop: was it still running (01) or had it
 *                ended (ec)? (what readback.mjs does per bit)
 *   --jitter ms  wait a random time up to ms before each start (default
 *                150), so the starts don't fall in step with the firmware
 *
 * Measured (firmware 1.75): no USB answer for ~170 ms after the start
 * request, then the program is called; "not running" 186-188 ms after the
 * request for an 83 byte image, 201-206 ms for 1.5 KB, 211-216 ms for
 * 2.5 KB (the same right after a 16 s test). A stop 20-160 ms
 * after the start found a program that ends at once "running" in 9 of 350
 * tries (it had not been called yet), from 170 ms on in 0 of 290.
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
const n = Number(opt('--n', 30));
const jitter = Number(opt('--jitter', 150));
const poll = Number(opt('--poll', 2));
const stopAt = opt('--stop', null);
const [bin] = args;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const r = await RoboUSB.reconnect();
if (!r) { console.error('no Robo Interface found on USB'); process.exit(1); }

try {
  await r.stopProgram().catch(() => {});
  if (bin) await r.downloadProgram(2, new Uint8Array(readFileSync(bin)), 'test');
  const ended = [], first = [], replies = {};
  for (let i = 0; i < n; i++) {
    await sleep(Math.random() * jitter);
    const t0 = now();
    if (!(await r.startProgram(2))) throw new Error('program did not start');
    const tStart = now() - t0;
    if (stopAt !== null) {
      await sleep(Number(stopAt));
      const a = (await r.control(0x13, 0, 1))[0].toString(16);
      replies[a] = (replies[a] ?? 0) + 1;
      continue;
    }
    let seen = null, t;
    for (;;) {
      let st = null;
      try { st = await r.status(); } catch { /* stalls while a program ends */ }
      t = now() - t0;
      if (st && seen === null) seen = `${st.running ? 'running' : 'not running'} at ${t.toFixed(0)} (start request ${tStart.toFixed(1)})`;
      if (st && !st.running) break;
      if (t > 1500) { await r.stopProgram().catch(() => {}); t = Infinity; break; }
      await sleep(poll);
    }
    ended.push(Math.round(t));
    first.push(seen);
  }
  if (stopAt !== null) {
    console.log(`stop ${stopAt} ms after the start, ${n} times:`, JSON.stringify(replies), '(ec: had ended, 1: was running)');
  } else {
    console.log('first status answer:', first.slice(0, 3).join('; '));
    console.log('ended after ms:', ended.join(' '));
    ended.sort((a, b) => a - b);
    console.log(`min ${ended[0]}, median ${ended[n >> 1]}, max ${ended[n - 1]}`);
  }
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  await r.stopProgram().catch(() => {});
  process.exit(process.exitCode ?? 0);
}
