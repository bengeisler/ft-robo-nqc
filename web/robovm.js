// robovm.js - JavaScript wrapper around robovm.wasm (browser and Node).
//
//   const vm = await RoboVM.create(wasmBytesOrUrl, onEvent);
//   vm.load(rcxBytes); vm.start(0); vm.run(now, budget);
//
// SPDX-License-Identifier: MIT

export const MOTOR_STATES = ['float', 'brake', 'fwd', 'rev'];
export const VM_STATES = ['stopped', 'running', 'error'];
export const EVENT_KINDS = { 1: 'send', 2: 'display', 3: 'tone', 4: 'sound', 5: 'datalog', 6: 'log', 7: 'motor' };
export const ERRORS = [
  'ok', 'not a valid .rcx image', 'unsupported opcode', 'unsupported value source',
  'index out of range', 'no such task', 'no such subroutine', 'stack overflow',
  'truncated instruction', 'program has no task main',
];
export const INPUT_NAMES = ['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7', 'I8',
  'AX', 'AY', 'A1', 'A2', 'D1', 'D2'];

export class RoboVM {
  static async create(source, onEvent = () => {}) {
    let bytes = source;
    if (typeof source === 'string' || source instanceof URL) {
      bytes = await (await fetch(source)).arrayBuffer();
    }
    const imports = {
      env: {
        js_event: (kind, a, b) => onEvent(EVENT_KINDS[kind] || String(kind), a, b),
      },
    };
    const { instance } = await WebAssembly.instantiate(bytes, imports);
    return new RoboVM(instance.exports);
  }

  constructor(exports) {
    this.x = exports;
    this.x.init();
  }

  /** Load an .rcx image (Uint8Array). Returns an error string or null. */
  load(rcx) {
    const cap = this.x.image_capacity();
    if (rcx.length > cap) return `program too large (${rcx.length} > ${cap} bytes)`;
    new Uint8Array(this.x.memory.buffer, this.x.image_buffer(), rcx.length).set(rcx);
    const rc = this.x.load(rcx.length);
    return rc ? ERRORS[rc] || `error ${rc}` : null;
  }

  start(nowMs) { return this.x.start(nowMs >>> 0); }
  stop() { this.x.stop(); }
  /** Run until nowMs; returns 'stopped' | 'running' | 'error'. */
  run(nowMs, budget = 20) { return VM_STATES[this.x.run(nowMs >>> 0, budget)]; }
  message(m) { this.x.message(m & 0xff); }

  /** Digital input I1..I8 (index 0..7): closed = true. */
  setSwitch(index, closed) { this.x.set_input(index, closed ? 0 : 1023); }
  /** Raw value 0..1023 for any input index 0..13. */
  setRaw(index, raw) { this.x.set_input(index, raw | 0); }

  motor(i) {
    return { state: MOTOR_STATES[this.x.motor_state(i)], power: this.x.motor_power(i) };
  }
  variable(task, index) { return this.x.get_var(task, index); }
  taskRunning(t) { return !!this.x.task_running(t); }
  get state() { return VM_STATES[this.x.state()]; }
  get error() {
    if (this.x.state() !== 2) return null;
    return {
      message: ERRORS[this.x.error()] || `error ${this.x.error()}`,
      task: this.x.error_task(),
      pc: this.x.error_pc(),
      opcode: this.x.error_op(),
    };
  }
}
