// Run a .rcx program in the WebAssembly build of the VM and print the same
// trace format as build/robosim, so both builds can be checked against the
// same tests/*.expected files.
//
//   node tests/wasm_run.mjs build/site/robovm.wasm prog.rcx [-t ms] [-s script]
//
import { readFileSync } from 'node:fs';
import { RoboVM, MOTOR_STATES } from '../web/robovm.js';

const args = process.argv.slice(2);
const wasmPath = args.shift();
let total = 10000, script = null, prog = null, budget = 20;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-t') total = +args[++i];
  else if (args[i] === '-s') script = args[++i];
  else if (args[i] === '-b') budget = +args[++i];
  else prog = args[i];
}

const events = [];
if (script) {
  for (let line of readFileSync(script, 'utf8').split('\n')) {
    line = line.replace(/#.*/, '').trim();
    if (!line) continue;
    const [t, kind, a, b] = line.split(/\s+/);
    events.push({ t: +t, kind, a: +a, b: +b });
  }
}

let now = 0;
const out = [];
const fmt = (i, m) => (m.state === 'fwd' || m.state === 'rev')
  ? `${now} M${i + 1} ${m.state} ${m.power}` : `${now} M${i + 1} ${m.state}`;

const vm = await RoboVM.create(readFileSync(wasmPath), (kind, a, b) => {
  if (kind === 'motor') out.push(fmt(a, { state: MOTOR_STATES[b >> 8], power: b & 0xff }));
  else if (kind === 'tone') out.push(`${now} tone ${a} ${b}`);
  else out.push(`${now} ${kind === 'datalog' ? 'datalog' : kind} ${a}`);
});

const err = vm.load(new Uint8Array(readFileSync(prog)));
if (err) { console.log(`load error: ${err}`); process.exit(1); }
vm.start(0);

let next = 0;
for (now = 0; now <= total; now++) {
  while (next < events.length && events[next].t <= now) {
    const e = events[next++];
    if (e.kind === 'in') vm.setSwitch(e.a - 1, e.b !== 0);
    else if (e.kind === 'raw') vm.setRaw(e.a, e.b);
    else if (e.kind === 'msg') vm.message(e.a);
  }
  const st = vm.run(now, budget);
  if (st === 'error') {
    const e = vm.error;
    out.push(`${now} error: ${e.message} (task ${e.task}, pc ${e.pc}, op 0x${e.opcode.toString(16).padStart(2, '0')})`);
    break;
  }
  if (st === 'stopped') { out.push(`${now} stopped`); break; }
}
console.log(out.join('\n'));
