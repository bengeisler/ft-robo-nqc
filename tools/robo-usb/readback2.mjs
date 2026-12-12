#!/usr/bin/env node
/*
 * readback2.mjs - run a test program on the interface and read its report
 * (robo/report2.h) back over USB. Unlike readback.mjs it can't lose step:
 * the report comes as numbered frames with a CRC, sent over and over, and
 * every bit position is checked for a valid frame. A frame that arrives
 * damaged is read again in the next round.
 *
 *   node readback2.mjs <test.bin>     run the test, read the report
 *   node readback2.mjs --read-only    read the report again (no download: it
 *                                     would clear the report; --step, --bits
 *                                     and --k as in the run before)
 *
 *   --step ms    every start ends by itself, after value x step (default
 *   --bits n     30 ms) for the next n bits (default 3). The PC polls the
 *                status and never stops the program, so a slow start can't
 *                be taken for a bit. The firmware needs ~205 ms per start
 *                anyway; the time on top tells the value.
 *   --step 0     as readback.mjs: one bit per start, a 0 bit runs until
 *                stopped, the PC stops the program --bit ms (default 250)
 *                after the start. Not below ~200: the firmware calls the
 *                program ~170 ms after the start request, and a stop that
 *                comes earlier can hit a program that has not run.
 *   --poll ms    time between status requests while the program runs
 *                (default 10; see readSym)
 *   --rounds n   give up after as many bits as n rounds have (default 8)
 *   --soak n     after the report read n more rounds (to count errors)
 *   --drop n     (test) ignore frame n the first time it arrives
 *   --wait ms, --quiet ms   as readback.mjs: how to wait for the test
 *   --k n        data bytes per frame for --read-only (default 8)
 *
 * Prints the report bytes as hex on stdout; on stderr what went wrong on
 * the way (which bits, how) and how long the starts took. DEBUG=1 shows
 * every start.
 *
 * Without the interface:  --sim <file> [--sim-err late=0.05,ins=0,del=0,seed=1]
 * takes the bits from the output of a report2.h program in GDB's M16C
 * simulator (lines "K<n>" and "S<two rounds of 0/1>") and makes errors.
 *
 * SPDX-License-Identifier: MIT
 */
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { crc16 } from '../../web/robousb.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  if (i < 0) return dflt;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const flag = (name) => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const waitMax = Number(opt('--wait', 60000));
const quiet = Number(opt('--quiet', 0));
let bitWait = Number(opt('--bit', 250));
const poll = Number(opt('--poll', 10));
const maxRounds = Number(opt('--rounds', 8));
const soak = Number(opt('--soak', 0));
let drop = Number(opt('--drop', -1));
const simFile = opt('--sim', null);
const simErr = Object.fromEntries(opt('--sim-err', '').split(',').filter(Boolean).map((s) => s.split('=')));
let K = Number(opt('--k', 8));
const step = Math.round(Number(opt('--step', 30)) / 10) * 10;
const bits = step ? Number(opt('--bits', 3)) : 1;
const readOnly = flag('--read-only');
const [testBin] = args;
if (!testBin && !readOnly && !simFile) {
  console.error('usage: readback2.mjs <test.bin> | --read-only   (options: see the file)');
  process.exit(2);
}
if (step === 10 || step > 300 || !(bits >= 1 && bits <= 8)) {
  console.error('--step: 0 or 20..300 ms, --bits: 1..8');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const log = (s) => console.error(s);
const SYNC = 0x72;
const stats = { startRetries: 0, statusErrors: 0 };

// the image and what the PC sets in it (report2.h: report_cfg)
let image = null;
if (simFile) K = Number(/^K(\d+)$/m.exec(readFileSync(simFile, 'utf8'))[1]);
else if (testBin && !readOnly) {
  image = new Uint8Array(readFileSync(testBin));
  const at = Buffer.from(image).indexOf(Buffer.from('RBCONF2\0'));
  if (at < 0) throw new Error(`${testBin}: no RBCONF2 marker (built without report2.h?)`);
  image.set(randomBytes(4), at + 8);     // nonce
  image[at + 12] = step / 10;
  image[at + 13] = bits;
  K = image[at + 14];
}
const FB = 8 * (K + 4);                  // bits per frame

// ---- the interface: one start = one symbol ----
// readSym(): { t } ms from the start request until the program had ended
// (Infinity: it didn't), or with --step 0 { b } the bit
async function usbChannel() {
  const { WebUSB } = await import('usb');
  Object.defineProperty(globalThis.navigator, 'usb', {
    value: new WebUSB({ allowAllDevices: true }), configurable: true,
  });
  const { RoboUSB } = await import('../../web/robousb.js');
  const r = await RoboUSB.reconnect();
  if (!r) throw new Error('no Robo Interface found on USB');
  await r.stopProgram().catch(() => {});
  const start = async () => {
    for (let i = 0; !(await r.startProgram(2)); i++) {
      if (i === 4) throw new Error('program did not start');
      stats.startRetries++;
      await sleep(50);
    }
  };
  return {
    async runTest() {
      await r.downloadProgram(2, image, 'test');
      await start();
      const t0 = Date.now();
      if (quiet) {
        await sleep(quiet);
        if ((await r.control(0x13, 0, 1))[0] === 1) return false;
        log(`test ended within ${quiet} ms`);
        return true;
      }
      for (;;) {
        await sleep(200);
        // the status request may stall while the firmware finishes a program
        let st;
        try { st = await r.status(); } catch { continue; }
        if (!st.running) break;
        if (Date.now() - t0 > waitMax) { await r.stopProgram().catch(() => {}); return false; }
      }
      log(`test ended after ~${Date.now() - t0} ms`);
      return true;
    },
    async readSym() {
      const t0 = now();
      await start();
      if (!step) {                       // stop it: was it still running?
        await sleep(bitWait);
        const a = (await r.control(0x13, 0, 1))[0];
        return { b: a === 0xec ? 1 : a === 0x01 ? 0 : 2 };
      }
      // The firmware holds the first request until it calls the program
      // (~170 ms after the start request). After the program's end it
      // holds a request for ~30 ms and fails it (stall); the next one says
      // "not running". So one failed request per start is normal, and
      // the end is seen exactly as long as a request falls into those
      // 30 ms. Seen in 2 of ~4000 starts: "not running" 30 ms before even
      // value 0 ends (182 instead of 211 ms); such a start counts as
      // unknown bits (valueOf) and its frame is read again.
      for (let fails = 0; ;) {
        let st = null;
        try { st = await r.status(); } catch { if (++fails > 1) stats.statusErrors++; }
        const t = now() - t0;
        if (st && !st.running) return { t };
        if (t > 1500 + (step << bits)) { await r.stopProgram().catch(() => {}); return { t: Infinity }; }
        if (st) await sleep(poll);
      }
    },
    async close() { await r.stopProgram().catch(() => {}); },
  };
}

// The same without the interface: the bits come from a file. As on
// hardware a start takes ~200 ms; "late" starts take up to 80 ms more.
function simChannel() {
  const two = /^S([01]+)$/m.exec(readFileSync(simFile, 'utf8'))[1];
  const S = [...two.slice(0, two.length / 2)].map(Number), L = S.length;
  if (two.slice(L) !== two.slice(0, L)) throw new Error(`${simFile}: the second round differs`);
  let seed = Number(simErr.seed ?? 1);
  const rnd = () => {                    // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const p = (name) => Number(simErr[name] ?? 0);
  let c = readOnly ? Math.floor(rnd() * L) : 0;
  return {
    async runTest() { return true; },
    async readSym() {
      const lat = 200 + 3 * rnd() + (rnd() < p('late') ? 20 + 60 * rnd() : 0);
      const u = rnd();
      // stopped before the program ran / started twice
      if (u < p('ins') || (!step && lat - 45 > bitWait)) return step ? { t: lat } : { b: 0 };
      if (u < p('ins') + p('del')) c = (c + bits) % L;
      let v = 0;
      for (let i = 0; i < bits; i++) { v |= S[c] << i; c = (c + 1) % L; }
      return step ? { t: lat + (v ? v * step - 10 * rnd() : 0) } : { b: v };
    },
    async close() {},
  };
}

// ---- symbols -> bits -> frames ----
const syms = [];                         // every start: { t or b, v }
let base = null;                         // ms of a start with value 0
const R = [], symOf = [];                // the bits (2 = unknown), and their start
const marks = new Map();                 // index in R where a valid frame starts -> its number
const frames = new Map();
let nf = null, maxIdx = -1, lastEnd = -1, data = null;

// The time of value 0: the lowest time that at least two others are close
// to (a single one could be a glitch), else the lowest.
function findBase() {
  const ts = syms.map((s) => s.t).filter((t) => t !== undefined && t < Infinity).sort((a, b) => a - b);
  for (let i = 0; i + 2 < ts.length; i++) if (ts[i + 2] - ts[i] <= 6) return ts[i];
  return ts[0] ?? null;
}

// A value v > 0 ends 0..10 ms before v x step (report2.h: report_serve),
// and the PC may see it late, never early: so up to 12 ms early counts.
const EARLY = 12;
function valueOf(s) {
  if (s.b !== undefined) return s.b > 1 ? null : s.b;
  if (s.t === Infinity || base === null) return null;
  const v = Math.floor((s.t - base + EARLY) / step);
  return v < 0 ? null : Math.min(v, (1 << bits) - 1);
}

function frameAt(end) {                  // are the FB bits before `end` a frame?
  if (end < FB) return null;
  const bytes = [];
  for (let i = 0; i < K + 4; i++) {
    let v = 0;
    for (let j = 0; j < 8; j++) {
      const b = R[end - FB + 8 * i + j];
      if (b > 1) return null;
      v |= b << j;
    }
    if (i === 0 && v !== SYNC) return null;
    bytes.push(v);
  }
  const crc = crc16(bytes.slice(1, K + 2));
  if (bytes[K + 2] !== (crc & 0xff) || bytes[K + 3] !== crc >> 8) return null;
  return { idx: bytes[1], payload: bytes.slice(2, K + 2) };
}

function addBits(i) {                    // the bits of start i; any frame complete?
  const s = syms[i];
  for (let j = 0; j < bits; j++) {
    R.push(s.v === null ? 2 : s.v >> j & 1); symOf.push(i);
    const f = frameAt(R.length);
    if (!f || (nf !== null && f.idx >= nf)) continue;
    if (f.idx === drop) { drop = -1; continue; }
    marks.set(R.length - FB, f.idx);
    lastEnd = R.length;
    maxIdx = Math.max(maxIdx, f.idx);
    if (data) continue;
    const old = frames.get(f.idx);
    if (old && old.join() !== f.payload.join()) frames.delete(f.idx);   // one of them is wrong
    else frames.set(f.idx, f.payload);
    if (f.idx === 0 && frames.has(0)) {
      const n = Math.ceil(((f.payload[0] | f.payload[1] << 8) + 2) / K);
      if (n > 255) frames.delete(0);
      else if (n !== nf) { nf = n; for (const k of [...frames.keys()]) if (k >= nf) frames.delete(k); }
    }
    if (nf !== null && frames.size === nf) {
      const st = [];
      for (let k = 0; k < nf; k++) st.push(...frames.get(k));
      const len = st[0] | st[1] << 8, body = st.slice(2, len), crc = crc16(body);
      if (len >= 2 && st[len] === (crc & 0xff) && st[len + 1] === crc >> 8) data = { body, nf, stream: st, at: R.length };
      else { frames.clear(); nf = null; }
    }
  }
}

function addSym(s) {
  syms.push(s);
  const b = findBase();
  let redo = false;
  if (b !== base) {                      // does the new base change earlier values?
    base = b;
    for (const o of syms) { const v = valueOf(o); if (o !== s && v !== o.v) redo = true; o.v = v; }
  } else s.v = valueOf(s);
  if (!redo) return addBits(syms.length - 1);
  R.length = 0; symOf.length = 0; marks.clear(); frames.clear();
  nf = null; maxIdx = -1; lastEnd = -1; data = null;
  for (let i = 0; i < syms.length; i++) addBits(i);
}

async function readReport(chan) {
  let run = 0, hangs = 0, soakEnd = null, slowAt = 0;
  for (;;) {
    const s = await chan.readSym();
    const before = R.length;
    addSym(s);
    if (process.env.DEBUG) process.stderr.write(`${s.v ?? '?'}:${s.t === undefined ? '' : Math.round(s.t)} `);
    hangs = s.t === Infinity ? hangs + 1 : 0;
    if (hangs >= 3) throw new Error('the program does not end: hangs, or is the one in the slot built for --step 0?');
    for (let i = Math.max(before, 1); i < R.length; i++) run = R[i] === R[i - 1] ? run + 1 : 1;
    if (run > FB + 16 && !data) {        // every frame has 0 and 1 bits (sync)
      const ends = step ? !R[R.length - 1] : R[R.length - 1];
      throw new Error(`only ${R[R.length - 1]} bits: ` + (ends ? 'the program ends at once every time (no report?)'
        : step ? 'every start takes the longest time' : 'the program keeps running (no report: is it running the test again?)'));
    }
    if (data) {
      soakEnd ??= data.at + soak * data.nf * FB;
      if (R.length >= soakEnd) return data;
      continue;
    }
    const round = (nf ?? Math.max(4, maxIdx + 2)) * FB;
    if (R.length > maxRounds * round) {
      throw new Error(`report unreadable after ${R.length} bits (${frames.size} of ${nf ?? '?'} frames)`
        + (step ? ': try a larger --step' : ''));
    }
    // --step 0: two rounds without a new frame: the stop may come too early
    if (!step && R.length - Math.max(lastEnd, slowAt) > 2 * round && bitWait < 1500) {
      slowAt = R.length;
      bitWait = Math.min(1500, Math.round(bitWait * 1.5));
      log(`no valid frame for two rounds: --bit now ${bitWait} ms`);
    }
  }
}

// ---- what went wrong: compare all bits read with what was sent ----
function channelStats({ nf, stream }) {
  const S = [], L = nf * FB;
  for (let f = 0; f < nf; f++) {
    const p = stream.slice(f * K, (f + 1) * K);
    while (p.length < K) p.push(0);
    const crc = crc16([f, ...p]);
    for (const v of [SYNC, f, ...p, crc & 0xff, crc >> 8]) for (let j = 0; j < 8; j++) S.push(v >> j & 1);
  }
  const ms = (r) => (syms[symOf[r]].t === undefined ? '' : ` (start ${symOf[r]}: ${Math.round(syms[symOf[r]].t)} ms)`);
  const ev = [], bad = new Set();
  let same = 0;
  // the cursor is 0 after the test; else begin at the first valid frame
  let r = 0, t = 0;
  if (readOnly) {
    r = Math.min(...marks.keys());
    t = marks.get(r) * FB;
    for (let i = 0; i < r; i++) bad.add(symOf[i]);
  }
  const skipped = r;
  while (r < R.length) {
    if (marks.has(r) && marks.get(r) < nf && marks.get(r) * FB !== t % L) {
      ev.push({ r, t: t % L, type: 'out of step, cause not found' });
      t = marks.get(r) * FB;
    }
    const want = S[t % L];
    if (R[r] === want) { same++; r++; t++; continue; }
    bad.add(symOf[r]);
    // wrong bit, or a start too many (cursor did not move) or too few (moved twice)?
    const score = (dr, dt) => {
      let n = 0;
      for (let i = 0; i < 32 && r + dr + i < R.length; i++) n += R[r + dr + i] === S[(t + dt + i) % L];
      return n;
    };
    const wrong = score(1, 1), extra = score(bits, 0), lost = score(0, bits);
    if (wrong >= extra && wrong >= lost) {
      ev.push({ r, t: t % L, type: R[r] === 2 ? 'no answer' : `${want} read as ${R[r]}`, ms: ms(r) });
      r++; t++;
    } else if (extra >= lost) { ev.push({ r, t: t % L, type: 'extra start (cursor not moved)', ms: ms(r) }); r += bits; }
    else { ev.push({ r, t: t % L, type: 'lost start (cursor moved twice)' }); t += bits; }
  }
  const kinds = {};
  for (const e of ev) kinds[e.type] = (kinds[e.type] ?? 0) + 1;
  log(`channel: ${syms.length} starts, ${R.length} bits, ${same} as sent${skipped ? `, ${skipped} before the first frame` : ''}, ${ev.length} errors`
    + (ev.length ? `: ${Object.entries(kinds).map(([k, n]) => `${n} x ${k}`).join(', ')}` : '')
    + `; ${stats.startRetries} start retries, ${stats.statusErrors} status requests failed unexpectedly`);
  for (const e of ev.slice(0, 20)) log(`  bit ${e.r} (frame ${Math.floor(e.t / FB)}, bit ${e.t % FB}): ${e.type}${e.ms ?? ''}`);
  if (ev.length > 20) log(`  ... ${ev.length - 20} more`);
  if (ev.length > R.length / 50) log('  (so many errors that their kinds are a guess)');
  if (base === null) return;
  // times of the starts that were read right, by value
  const lv = [];
  syms.forEach((s, i) => { if (!bad.has(i) && s.v !== null) (lv[s.v] ??= []).push(s.t - base - s.v * step); });
  log(`value 0 takes ${base.toFixed(0)} ms, value v: v x ${step} ms more. Off by (ms, lowest..highest; read right from -${EARLY} to ${step - EARLY}): `
    + lv.map((a, v) => `${v}: ${Math.round(Math.min(...a))}..${Math.round(Math.max(...a))}`).filter(Boolean).join(', '));
}

// ---- main ----
let chan = null;
try {
  chan = simFile ? simChannel() : await usbChannel();
  if (!readOnly && !(await chan.runTest())) {
    log(`test still running after ${quiet || waitMax} ms: stopped, no report`);
    process.exitCode = 3;
  } else {
    const t0 = Date.now();
    let got = null;
    try {
      got = await readReport(chan);
    } finally {
      if (process.env.DEBUG) log('');
      if (R.length) log(`${R.length} bits in ${((Date.now() - t0) / 1000).toFixed(1)} s (${Math.round((Date.now() - t0) / R.length)} ms per bit)`);
      if (!got && process.env.DEBUG) log(R.join(''));
    }
    channelStats(got);
    log(`report: ${got.body.length} bytes, check ok`);
    console.log(got.body.map((b) => b.toString(16).padStart(2, '0')).join(' '));
  }
} catch (e) {
  console.error(process.env.DEBUG ? e.stack : String(e));
  process.exitCode = 1;
} finally {
  if (chan) await chan.close();
  process.exit(process.exitCode ?? 0);
}
