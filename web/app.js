// app.js - browser IDE: edit NQC, compile with NQC (WebAssembly) and run the
// program on a simulated Robo Interface (the VM, also WebAssembly).
//
// SPDX-License-Identifier: MIT
import { RoboVM, INPUT_NAMES } from './robovm.js';
import { RoboUSB, ALL_OFF } from './robousb.js';
import { buildImage, SLOT_FILES } from './rvmimage.js';

const $ = (id) => document.getElementById(id);
const source = $('source');
const gutter = $('gutter');
const compilerOut = $('compiler-output');
const logEl = $('log');
const statusEl = $('status');
const clockEl = $('clock');

const STORAGE_KEY = 'robo-nqc-source';
const DEFAULT_PROGRAM = `#include "robo.nqh"

// Press I1 (click the button on the right) to start motor M1.
task main()
{
    until (SENSOR_1 == 1);
    OnFwd(OUT_A);
    Wait(200);          // 2 seconds (Wait counts in 10 ms)
    Off(OUT_A);
}
`;

let vm = null;
let roboNqh = '';
let rcx = null;            // last compiled program
let symbols = new Map();   // var index -> name
let simNow = 0;
let lastFrame = 0;
let running = false;
let audio = null;
const inputs = { switches: new Array(8).fill(false), analog: new Array(6).fill(0) };
let usb = null;            // RoboUSB when a real interface is connected
let usbLoopRunning = false;
let usbPaused = false;     // true while a program runs on the interface itself

// ---------------------------------------------------------------- editor

function storageGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function storageSet(key, v) { try { localStorage.setItem(key, v); } catch { /* ignore */ } }

function updateGutter(badLines = new Set()) {
  const n = source.value.split('\n').length;
  let html = '';
  for (let i = 1; i <= n; i++) html += badLines.has(i) ? `<span class="bad">${i}</span>\n` : `${i}\n`;
  gutter.innerHTML = html;
  gutter.scrollTop = source.scrollTop;
}

source.addEventListener('input', () => { updateGutter(); storageSet(STORAGE_KEY, source.value); });
source.addEventListener('scroll', () => { gutter.scrollTop = source.scrollTop; });
source.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey) {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: t } = source;
    source.setRangeText('    ', s, t, 'end');
    source.dispatchEvent(new Event('input'));
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    compileAndRun();
  }
});

function gotoLine(line) {
  const lines = source.value.split('\n');
  let pos = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  source.focus();
  source.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
  const lh = parseFloat(getComputedStyle(source).lineHeight) || 20;
  source.scrollTop = Math.max(0, (line - 5) * lh);
}

async function loadExamples() {
  const sel = $('examples');
  try {
    const list = (await (await fetch('examples/index.txt')).text()).split('\n').filter(Boolean);
    for (const name of list) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name.replace(/\.nqc$/, '').replace(/_/g, ' ');
      sel.appendChild(opt);
    }
  } catch { /* no examples */ }
  sel.addEventListener('change', async () => {
    if (!sel.value) return;
    source.value = await (await fetch(`examples/${sel.value}`)).text();
    source.dispatchEvent(new Event('input'));
    sel.value = '';
  });
}

// --------------------------------------------------------------- compiler

function writeCompilerOutput(lines, ok) {
  compilerOut.innerHTML = '';
  const bad = new Set();
  for (const line of lines) {
    const div = document.createElement('div');
    const m = line.match(/line (\d+)/);
    if (m && /^File "program\.nqc"/.test(line)) {
      const n = +m[1];
      bad.add(n);
      div.className = 'err line-link';
      div.textContent = line;
      div.addEventListener('click', () => gotoLine(n));
    } else {
      div.className = /error/i.test(line) ? 'err' : (ok ? 'ok' : '');
      div.textContent = line;
    }
    compilerOut.appendChild(div);
  }
  updateGutter(bad);
  return bad;
}

async function compile(text) {
  if (typeof globalThis.createWebNqc !== 'function') {
    writeCompilerOutput(['The NQC compiler (nqc.js) is not available.',
      'Build it with `make web-nqc` (needs emscripten) or use the published site.'], false);
    return null;
  }
  const messages = [];
  // a fresh instance per compile: NQC keeps global state between runs
  const nqc = await globalThis.createWebNqc({
    print: (t) => messages.push(t),
    printErr: (t) => messages.push(t),
  });
  // NQC 3.2 - 4.1 rejects include names longer than sizeof(char*) - 1
  // (DirList::Find bug, fixed by nqc/patches). To work with any build,
  // the header is stored under a 1-letter name; line numbers stay the same.
  nqc.FS.writeFile('R', roboNqh);
  text = text.replace(/^(\s*#\s*include\s*)"robo\.nqh"/gm, '$1"R"');
  nqc.FS.writeFile('program.nqc', text.endsWith('\n') ? text : text + '\n');
  let rc;
  try {
    rc = nqc.callMain(['-TRCX2', '-I./', '-Oprogram.rcx', 'program.nqc']);
  } catch (e) {
    messages.push(`Compiler crashed: ${e.message || e}`);
    rc = -1;
  }
  if (rc !== 0) {
    writeCompilerOutput(messages.filter((l) => l.trim() !== '#' && !/^#-+$/.test(l)
      && !/^nqc version|^\s*Copyright|^\s*(Original|Updates) Copyright|^\s*https?:/.test(l)), false);
    return null;
  }
  const bytes = nqc.FS.readFile('program.rcx');
  writeCompilerOutput([`Compiled: ${bytes.length} bytes.`], true);
  return bytes;
}

// Read the symbol table at the end of an .rcx file (variable names).
function readSymbols(bytes) {
  const map = new Map();
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frags = dv.getUint16(6, true);
  const syms = dv.getUint16(8, true);
  let off = 12;
  for (let i = 0; i < frags; i++) off += 4 + ((dv.getUint16(off + 2, true) + 3) & ~3);
  for (let i = 0; i < syms && off + 4 <= bytes.length; i++) {
    const type = bytes[off], index = bytes[off + 1], len = bytes[off + 2];
    const name = new TextDecoder().decode(bytes.subarray(off + 4, off + 4 + Math.max(0, len - 1)));
    if (type === 2 && index < 32 && !map.has(index)) map.set(index, name);
    off += 4 + len;
  }
  return map;
}

// ---------------------------------------------------------------- running

function log(text, cls = '') {
  const div = document.createElement('div');
  div.textContent = `${(simNow / 1000).toFixed(2).padStart(6)} s  ${text}`;
  if (cls) div.className = cls;
  logEl.appendChild(div);
  while (logEl.childNodes.length > 300) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

function beep(freq, durationMs) {
  try {
    audio = audio || new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.value = 0.05;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + Math.min(durationMs, 2000) / 1000);
  } catch { /* no audio */ }
}

function onVmEvent(kind, a, b) {
  switch (kind) {
    case 'send': log(`message to PC: ${a}`); break;
    case 'display': log(`display: ${a}`); break;
    case 'tone': log(`tone ${a} Hz, ${b * 10} ms`); beep(a, b * 10); break;
    case 'sound': log(`sound ${a}`); beep(880, 80); break;
    case 'datalog': log(`datalog created (${a} entries)`); break;
    case 'log': log(`datalog: ${a}`); break;
    default: break;   // motor events are shown by the motor panel
  }
}

function applyInputs() {
  inputs.switches.forEach((closed, i) => vm.setSwitch(i, closed));
  inputs.analog.forEach((v, i) => vm.setRaw(8 + i, v));
}

async function compileAndRun() {
  stopProgram(false);
  if (usb && usbPaused) {                // a program runs on the interface: stop it
    await usb.stopProgram().catch(() => {});
    usbPaused = false;
    hwStatus('stopped');
  }
  $('compile').disabled = true;
  try {
    const bytes = await compile(source.value);
    if (!bytes) { setStatus('compile error', 'error'); return; }
    rcx = bytes;
    $('download').disabled = false;
    symbols = readSymbols(bytes);
    const err = vm.load(bytes);
    if (err) { setStatus('load error', 'error'); log(err, 'err'); return; }
    logEl.innerHTML = '';
    simNow = 0;
    applyInputs();
    vm.start(0);
    running = true;
    $('stop').disabled = false;
    setStatus('running', 'running');
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  } finally {
    $('compile').disabled = false;
  }
}

function stopProgram(byUser = true) {
  if (!vm) return;
  if (running) vm.stop();
  running = false;
  $('stop').disabled = true;
  if (byUser) { setStatus('stopped'); log('stopped'); }
  render();
}

function setStatus(text, cls = '') {
  statusEl.textContent = text;
  statusEl.className = `badge ${cls}`;
}

function frame(t) {
  if (!running) return;
  const dt = Math.min(100, Math.max(0, Math.round(t - lastFrame)));
  lastFrame = t;
  for (let i = 0; i < dt && running; i++) {
    simNow++;
    const st = vm.run(simNow, 20);
    if (st === 'error') {
      const e = vm.error;
      running = false;
      setStatus('runtime error', 'error');
      log(`runtime error: ${e.message} (task ${e.task}, pc ${e.pc}, opcode 0x${e.opcode.toString(16)})`, 'err');
    } else if (st === 'stopped') {
      running = false;
      setStatus('finished');
      log('program finished');
    }
  }
  if (!running) $('stop').disabled = true;
  render();
  if (running) requestAnimationFrame(frame);
}

// --------------------------------------------------------------- the panel

const motorEls = [];
function buildPanel() {
  const motors = $('motors');
  ['A', 'B', 'C', 'D'].forEach((letter, i) => {
    const el = document.createElement('div');
    el.className = 'motor';
    el.innerHTML = `<div class="name">M${i + 1}</div><div class="alias">OUT_${letter}</div>
      <div class="icon" aria-hidden="true">○</div><div class="state">float</div>
      <div class="bar"><div></div></div>`;
    motors.appendChild(el);
    motorEls.push({
      icon: el.querySelector('.icon'),
      state: el.querySelector('.state'),
      bar: el.querySelector('.bar > div'),
    });
  });

  const sw = $('switches');
  for (let i = 0; i < 8; i++) {
    const b = document.createElement('button');
    b.className = 'switch';
    b.textContent = `I${i + 1}`;
    b.title = `SENSOR_${i + 1} (key ${i + 1})`;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => toggleSwitch(i));
    sw.appendChild(b);
  }

  const an = $('analog');
  INPUT_NAMES.slice(8).forEach((name, i) => {
    const label = document.createElement('label');
    label.textContent = name;
    label.htmlFor = `an-${name}`;
    const range = document.createElement('input');
    Object.assign(range, { type: 'range', min: 0, max: 1023, value: 0, id: `an-${name}` });
    const out = document.createElement('output');
    out.textContent = '0';
    range.addEventListener('input', () => {
      inputs.analog[i] = +range.value;
      out.textContent = range.value;
      if (vm) vm.setRaw(8 + i, +range.value);
    });
    an.append(label, range, out);
  });

  $('msg-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Math.max(0, Math.min(255, +$('msg-value').value | 0));
    if (vm && running) { vm.message(v); log(`message from PC: ${v}`); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target === source || e.target.tagName === 'INPUT') return;
    if (e.key >= '1' && e.key <= '8') toggleSwitch(+e.key - 1);
  });
}

function toggleSwitch(i) {
  if (usb) return;                       // inputs come from the real interface
  inputs.switches[i] = !inputs.switches[i];
  $('switches').children[i].setAttribute('aria-pressed', String(inputs.switches[i]));
  if (vm) vm.setSwitch(i, inputs.switches[i]);
}

function render() {
  clockEl.textContent = `${(simNow / 1000).toFixed(1)} s`;
  for (let i = 0; i < 4; i++) {
    const m = vm.motor(i);
    const el = motorEls[i];
    const on = m.state === 'fwd' || m.state === 'rev';
    el.icon.textContent = on ? '⟳' : (m.state === 'brake' ? '■' : '○');
    el.icon.className = `icon ${on ? `spin-${m.state}` : ''}`;
    el.icon.style.animationDuration = on ? `${1.6 - m.power * 0.18}s` : '';
    el.state.textContent = on ? `${m.state} ${m.power}` : m.state;
    el.bar.style.width = on ? `${((m.power + 1) / 8) * 100}%` : '0';
  }
  const tbody = $('vars').tBodies[0];
  let html = '';
  for (const [index, name] of [...symbols.entries()].sort((a, b) => a[0] - b[0])) {
    html += `<tr><td>${name}</td><td>${vm.variable(0, index)}</td></tr>`;
  }
  tbody.innerHTML = html || '<tr><td>(no global variables)</td></tr>';
}

// ------------------------------------------------------- real interface

function currentMotors() {
  return [0, 1, 2, 3].map((i) => (running ? vm.motor(i) : { state: 'float', power: 0 }));
}

function showInputsFromInterface(inp) {
  const sw = $('switches').children;
  inp.digital.forEach((closed, i) => {
    inputs.switches[i] = closed;
    vm.setSwitch(i, closed);
    sw[i].setAttribute('aria-pressed', String(closed));
  });
  [inp.ax, inp.ay, inp.a1, inp.a2, inp.d1, inp.d2].forEach((v, i) => {
    inputs.analog[i] = v;
    vm.setRaw(8 + i, v);
    const range = $('analog').querySelectorAll('input')[i];
    range.value = v;
    range.nextElementSibling.textContent = v;
  });
}

async function usbLoop() {
  if (usbLoopRunning) return;
  usbLoopRunning = true;
  const swap = () => $('usb-swap').checked;
  while (usb) {
    if (usbPaused) { await new Promise((r) => setTimeout(r, 50)); continue; }
    try {
      const inp = await usb.exchange(currentMotors(), swap());
      showInputsFromInterface(inp);
    } catch (e) {
      if (usb) usbLost(`USB error: ${e.message || e}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  usbLoopRunning = false;
}

function setUsbUi(connected, info = '') {
  $('usb-connect').textContent = connected ? 'Disconnect' : 'Connect Robo Interface (USB)';
  $('usb-state').textContent = connected ? 'real interface (online)' : 'simulated interface';
  document.querySelector('.usb').classList.toggle('connected', connected);
  $('usb-info').hidden = !info;
  $('usb-info').textContent = info;
  document.querySelector('.usb-swap').hidden = !connected;
  $('hw').hidden = !connected;
  if (!connected) { usbPaused = false; $('hw-status').textContent = ''; }
  $('switch-hint').textContent = connected ? 'read from the interface' : 'click to close / open a switch';
  $('analog-hint').textContent = connected ? 'read from the interface, raw 0–1023' : 'raw 0–1023';
  for (const b of $('switches').children) b.disabled = connected;
  for (const r of $('analog').querySelectorAll('input')) r.disabled = connected;
}

function usbLost(message) {
  usb = null;
  stopProgram(false);
  setUsbUi(false, message);
  log(message, 'err');
}

async function connectUsb() {
  if (usb) {                                  // disconnect
    const u = usb;
    usb = null;
    stopProgram(true);
    await u.close();
    setUsbUi(false);
    return;
  }
  if (!RoboUSB.supported()) {
    setUsbUi(false, 'WebUSB is not available in this browser. Use Chrome or Edge.');
    return;
  }
  let u;
  try {
    u = await RoboUSB.request();
  } catch (e) {
    if (e && e.name === 'NotFoundError') return;          // chooser cancelled
    setUsbUi(false, `Could not open the interface: ${e.message || e}\n` +
      'Windows: the device needs the WinUSB driver (Zadig). Linux: add a udev rule. ' +
      'Close ROBO Pro and other programs that use the interface.');
    return;
  }
  if (!u.isRoboInterface) {
    await u.close();
    setUsbUi(false, `${u.name} found - only the Robo Interface is supported so far.`);
    return;
  }
  const lines = [];
  try {
    lines.push(`${u.name} · firmware ${await u.firmware()} · serial ${await u.serialNumber()}`);
    const names = [];
    for (const [slot, label] of [[0, 'flash 1'], [1, 'flash 2'], [2, 'RAM']]) {
      const n = await u.programName(slot).catch(() => null);
      names.push(`${label}: ${n || '—'}`);
    }
    lines.push(`programs on the interface: ${names.join(', ')}`);
  } catch (e) {
    lines.push(`(could not read device info: ${e.message || e})`);
  }
  usb = u;
  setUsbUi(true, lines.join('\n'));
  log(`connected: ${lines[0]}`);
  usbLoop();
}

if (RoboUSB.supported()) {
  navigator.usb.addEventListener('disconnect', (e) => {
    if (usb && e.device === usb.device) usbLost('Robo Interface disconnected');
  });
}
window.addEventListener('pagehide', () => { if (usb) usb.exchange(ALL_OFF).catch(() => {}); });

// ------------------------------------------- programs on the interface

const SLOT_NAMES = { 0: 'flash 1', 1: 'flash 2', 2: 'RAM' };
const HW_BUTTONS = ['hw-download', 'hw-stop', 'diag-run'];

function hwStatus(text, cls = '') {
  $('hw-status').textContent = text;
  $('hw-status').className = `usb-info ${cls}`;
}

async function hwAction(label, fn) {
  if (!usb) return;
  for (const id of HW_BUTTONS) $(id).disabled = true;
  try {
    await fn();
  } catch (e) {
    hwStatus(`${label} failed: ${e.message || e}`, 'err');
    log(`${label} failed: ${e.message || e}`, 'err');
  } finally {
    for (const id of HW_BUTTONS) $(id).disabled = false;
  }
}

function programName() {
  const m = source.value.match(/^\s*\/\/\s*(.+)$/m);
  return `NQC: ${(m ? m[1] : 'program').trim()}`.slice(0, 60);
}

// Compile, append the program to the VM for the interface, download, start.
$('hw-download').addEventListener('click', () => hwAction('download', async () => {
  const slot = +$('hw-slot').value;
  stopProgram(false);
  const rcxBytes = await compile(source.value);
  if (!rcxBytes) { setStatus('compile error', 'error'); throw new Error('the program does not compile'); }
  rcx = rcxBytes;
  $('download').disabled = false;
  const res = await fetch(`firmware/${SLOT_FILES[slot]}`);
  if (!res.ok) throw new Error(`firmware/${SLOT_FILES[slot]} not found (build it with 'make robo')`);
  const image = buildImage(new Uint8Array(await res.arrayBuffer()), rcxBytes);
  usbPaused = true;                      // the interface drives its outputs itself
  await usb.stopProgram().catch(() => {});
  await usb.downloadProgram(slot, image, programName(), {
    onProgress: (i, n) => hwStatus(`downloading to ${SLOT_NAMES[slot]}… ${i}/${n}`),
  });
  if (!(await usb.startProgram(slot))) throw new Error(`the interface did not start the program in ${SLOT_NAMES[slot]}`);
  setStatus('running on the interface', 'running');
  hwStatus(`running offline from ${SLOT_NAMES[slot]} (${rcxBytes.length} bytes NQC + ${image.length - rcxBytes.length} bytes VM). ` +
    'You can unplug USB. When the program ends the red LED blinks once; ' +
    '2 = no program, 3 = invalid program, 4 or more = runtime error.', 'ok');
}));

$('diag-run').addEventListener('click', () => hwAction('stop test', async () => {
  const v = $('diag-variant').value;
  const res = await fetch(`firmware/diag_${v}_ram.bin`);
  if (!res.ok) throw new Error(`firmware/diag_${v}_ram.bin not found`);
  const image = new Uint8Array(await res.arrayBuffer());
  stopProgram(false);
  usbPaused = true;
  await usb.stopProgram().catch(() => {});
  await usb.downloadProgram(2, image, `stop test ${v.toUpperCase()}`, {
    onProgress: (i, n) => hwStatus(`downloading test ${v.toUpperCase()}… ${i}/${n}`),
  });
  if (!(await usb.startProgram(2))) throw new Error('the interface did not start the test');
  hwStatus(v === 'f' || v === 'g'
    ? `test ${v.toUpperCase()} running: M1 turns forward (calibrating, don\'t touch anything). When it reverses, press Prog once. ` +
      'Then count the pulses: three digits (offset), one more (bit + 1), then the red LED blinks.'
    : `test ${v.toUpperCase()} running: M1 should turn. Try a short press on the Prog button, then the Stop button.`, 'ok');
}));

$('hw-stop').addEventListener('click', () => hwAction('stop', async () => {
  const ok = await usb.stopProgram();
  usbPaused = false;
  setStatus('stopped');
  hwStatus(ok ? 'stop command accepted by the interface' : 'the interface answered: no program running', ok ? 'ok' : '');
}));

$('usb-connect').addEventListener('click', connectUsb);
$('compile').addEventListener('click', compileAndRun);
$('stop').addEventListener('click', () => stopProgram(true));
$('download').addEventListener('click', () => {
  if (!rcx) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rcx], { type: 'application/octet-stream' }));
  a.download = 'program.rcx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ------------------------------------------------------------------- start

source.value = storageGet(STORAGE_KEY) || DEFAULT_PROGRAM;
updateGutter();
buildPanel();
loadExamples();
roboNqh = await (await fetch('robo.nqh')).text();
vm = await RoboVM.create('robovm.wasm', onVmEvent);
render();
