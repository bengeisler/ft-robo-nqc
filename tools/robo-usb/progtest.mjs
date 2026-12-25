#!/usr/bin/env node
/*
 * progtest.mjs - one run that shows what the Prog button does while a
 * program runs. It starts robo/diag_ports.c (which samples the button and
 * IR pins) and at the same time reads the firmware's own variables over
 * USB (request 0x30), then says what it saw.
 *
 *   tools/m32c-make.sh build/robo/diag_ports_ram.bin
 *   node progtest.mjs ../../build/robo/diag_ports_ram.bin [--no-press]
 *
 * It asks for two presses: first a quick tap, 8 s later a press that is
 * held for a second. (--no-press: a control run, don't touch anything.)
 *
 * What it watches (firmware 1.75.00.04, from its disassembly):
 *   0x040F          transfer area: bit 0 Prog, bit 1 Port, debounced
 *                   (5 equal samples, one every 10 ms)
 *   0x233F-0x2349   the debouncer: state, raw, edge/long/click flags, counters
 *   0x14A0-0x14A6   IR receiver: ms since the last edge (250 = none), the
 *                   timer values of the last two edges
 *   0x20CD          1 while a program runs. The firmware's 100 ms tick ends
 *                   a running program when it has seen a Prog click or a
 *                   Prog press of 0.8 s (code at 0xE3602).
 *   0x61000...      what diag_ports.c saw at the pins P9.3, P4.5, P8.2
 *
 * SPDX-License-Identifier: MIT
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const noPress = args.includes('--no-press');
const bin = args.find((a) => !a.startsWith('--'));
if (!bin) { console.error('usage: progtest.mjs <diag_ports_ram.bin> [--no-press]'); process.exit(2); }
const HOLD_AT = 8000;                   // ms after the first prompt

const { WebUSB } = await import('usb');
Object.defineProperty(globalThis.navigator, 'usb', {
  value: new WebUSB({ allowAllDevices: true }), configurable: true,
});
const { RoboUSB } = await import('../../web/robousb.js');
const r = await RoboUSB.reconnect();
if (!r) { console.error('no Robo Interface found on USB'); process.exit(1); }
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const hx = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const read = async (a, n = 64) => {
  const o = new Uint8Array(n);
  for (let i = 0; i < n; i += 64) o.set((await r.control(0x30, (a + i) & 0xffff, 64, (a + i) >>> 16)).subarray(0, Math.min(64, n - i)), i);
  return o;
};

try {
  await r.stopProgram().catch(() => {});
  await r.downloadProgram(2, new Uint8Array(readFileSync(bin)), 'ports');
  if (!(await r.startProgram(2))) throw new Error('program did not start');
  await sleep(400);
  console.log(noPress ? 'control run: do not touch the interface (20 s)'
    : '\n>>> 1. TAP the Prog button now: once, quickly <<<\n');
  const t0 = performance.now();
  const ph = ['tap', 'hold'].map((name) => ({ name, ev: [], ir: 0, prog: false, port: false, hold: 0 }));
  let cur = ph[0], last = null, polls = 0, fails = 0, endedAt = null, running = true;
  const note = (what) => cur.ev.push(`${Math.round(performance.now() - t0).toString().padStart(6)} ms  ${what}`);
  while (running && performance.now() - t0 < 60000) {
    if (cur === ph[0] && performance.now() - t0 >= HOLD_AT) {
      cur = ph[1];
      if (!noPress) console.log('>>> 2. Now PRESS Prog and HOLD it for one second <<<\n');
    }
    let ta, db, ir, run;
    try {
      ta = await read(0x400); db = await read(0x2330); ir = await read(0x1490); run = await read(0x20c0);
    } catch (e) {
      // no answer to request 0x30 right now: go on by the status request
      if (!fails++) note(`memory read failed (${e.message})`);
      await sleep(20);
      try { if (!(await r.status()).running) { running = false; endedAt = performance.now() - t0; } } catch { /* next round */ }
      continue;
    }
    polls++;
    const now = {
      'TA 0x40F (bit 0 Prog, bit 1 Port)': hx([ta[0x0f]]),
      'debouncer 0x233F-45 (state raw pressed released long click -)': hx(db.subarray(0x0f, 0x16)),
      'Prog hold counter 0x2349': db[0x19] ? 'counting' : '0',
      'IR 0x14A0 (ms since an edge)': ir[0x10] === 0xfa ? 'none' : 'edge',
      'IR edge times 0x14A3-A6': hx(ir.subarray(0x13, 0x17)),
      'running 0x20CD': hx([run[0x0d]]),
    };
    if (last) for (const k of Object.keys(now)) if (now[k] !== last[k]) note(`${k}: ${last[k]} -> ${now[k]}`);
    if (last && now['IR edge times 0x14A3-A6'] !== last['IR edge times 0x14A3-A6']) cur.ir++;
    cur.prog ||= !!(ta[0x0f] & 1);
    cur.port ||= !!(ta[0x0f] & 2);
    cur.hold = Math.max(cur.hold, db[0x19]);
    last = now;
    if (run[0x0d] !== 1) { running = false; endedAt = performance.now() - t0; }
  }
  if (running) throw new Error('the program still runs after 60 s');

  // what the program saw at the pins
  const s = await read(0x61000, 64);
  if (String.fromCharCode(...s.subarray(0, 4)) !== 'PORT') throw new Error('no result of diag_ports.c in the RAM slot');
  const n = s[5], log = await read(0x61100, 5 * Math.max(n, 1));
  const tStart = s[0x18] | s[0x19] << 8, done = s[4] === 1;
  // the first prompt came ~230 ms after the sampling began
  const split = HOLD_AT + 230;
  const pins = [], low = [[], []];
  let prev = null, lowSince = null;
  for (let i = 0; i < n; i++) {
    const e = log.subarray(5 * i, 5 * i + 5), t = ((e[0] | e[1] << 8) - tStart) & 0xffff;
    const b = { t, prog: e[2] >> 3 & 1, port: e[3] >> 5 & 1, ir: e[4] >> 2 & 1 };
    pins.push(`    ${String(t).padStart(6)} ms${prev ? ` (+${t - prev.t})` : ''}: ${b.prog} ${b.port} ${b.ir}`);
    if (!b.prog && lowSince === null) lowSince = t;
    if (b.prog && lowSince !== null) { low[lowSince < split ? 0 : 1].push(t - lowSince); lowSince = null; }
    prev = b;
  }
  if (lowSince !== null) low[lowSince < split ? 0 : 1].push('until the end');

  console.log(`${polls} memory polls in ${Math.round((endedAt ?? 0) / 1000)} s${fails ? `, ${fails} failed` : ''}`);
  for (const p of ph) {
    console.log(`\n${noPress ? (p === ph[0] ? 'first 8 s' : 'rest') : p.name}: changes of the firmware's variables (read over USB):`);
    for (const e of p.ev) console.log('  ', e);
    if (!p.ev.length) console.log('   none');
  }
  console.log(`\npins, sampled by the program ${(s[6] | s[7] << 8) * 256} times: P9 P4 P8 at the end ${hx(s.subarray(8, 11))}, AND of all ${hx(s.subarray(12, 15))}, OR ${hx(s.subarray(16, 19))}`);
  console.log(`  ports and directions 0x3E0-0x3F7 at the start: ${hx(s.subarray(0x20, 0x38))}; pull-ups 0x3FC-0x3FF: ${hx(s.subarray(0x38, 0x3c))}`);
  console.log(`  ${n} changes of P9.3 (Prog) P4.5 (Port) P8.2 (IR)${n === 200 ? ' (log full)' : ''}:`);
  for (const l of pins.slice(0, 60)) console.log(l);
  if (pins.length > 60) console.log(`    ... ${pins.length - 60} more`);

  console.log('\nresult:');
  ph.forEach((p, i) => {
    console.log(`  ${noPress ? (i ? 'rest' : 'first 8 s') : p.name}:`);
    console.log(`    Prog pin P9.3 low:                 ${low[i].length ? `YES, ${low[i].map((d) => (typeof d === 'number' ? `${d} ms` : d)).join(', ')}` : 'no'}`);
    console.log(`    firmware saw Prog (0x40F bit 0):   ${p.prog ? `YES, for at least ${p.hold * 10} ms` : 'no'}${p.port ? '   (and Port, bit 1!)' : ''}`);
    console.log(`    IR receiver saw edges:             ${p.ir ? `YES (in ${p.ir} polls)` : 'no'}`);
  });
  console.log(`  the program ${done ? 'ran to its end (the firmware did not stop it)' : `was STOPPED by the firmware ${Math.round(endedAt)} ms after the first prompt`}`);
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  await r.stopProgram().catch(() => {});
  process.exit(process.exitCode ?? 0);
}
