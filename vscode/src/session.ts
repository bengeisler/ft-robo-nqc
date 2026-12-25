// session.ts - what is running where: a program in the simulator, a program
// on the PC that drives the real interface (online mode), or a program on the
// interface itself. Doesn't depend on VS Code.
//
// While a program runs on the interface, nothing is sent over USB: the
// firmware writes into the RAM the program uses while it handles USB
// (robo/robo.ld.in). So the session can't notice that such a program ends by
// itself; checkInterface() asks once.
//
// SPDX-License-Identifier: MIT
import { EventEmitter } from 'node:events';
import { RoboVM } from '../../web/robovm.js';
import { readSymbols } from './compiler';
import { Robot, SLOTS, message, type Inputs, type Motor, type Slot, type UsbDevice, type UsbProvider } from './robot';

export type Mode = 'idle' | 'simulator' | 'online' | 'interface';

export interface LogLine { time: number; text: string; kind: 'info' | 'error' }

export interface State {
  mode: Mode;
  status: string;                                  // e.g. "running", "finished"
  statusKind: '' | 'running' | 'error';
  time: number;                                    // program time in ms
  program: string;
  connected: boolean;
  info: string;
  motors: Motor[];
  inputs: Inputs;
  inputsFromInterface: boolean;
  variables: { name: string; value: number }[];
}

export interface SessionOptions {
  vm: Uint8Array;                                  // robovm.wasm
  usb: UsbProvider;
  vmImage(slot: Slot): Uint8Array;                 // the VM for the interface
  swapDirection(): boolean;
}

const OFF: Motor[] = [0, 1, 2, 3].map(() => ({ state: 'float', power: 0 }));
const MAX_LOG = 300;
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/** Events: 'state' (something changed), 'log' (line: LogLine), 'tone' (Hz, ms) */
export class Session extends EventEmitter {
  private vm!: RoboVM;
  private robot: Robot | null = null;
  private mode: Mode = 'idle';
  private status = 'no program';
  private statusKind: State['statusKind'] = '';
  private program = '';
  private slot: Slot = 2;
  private symbols = new Map<number, string>();
  private time = 0;
  private lastTick = 0;
  private looping = false;
  private busy = false;                            // a command talks to the interface
  private exchanging: Promise<void> | null = null;
  private failures = 0;
  private live = false;                            // someone looks at the inputs
  private simInputs: Inputs = { digital: new Array(8).fill(false), analog: new Array(6).fill(0) };
  private realInputs: Inputs = { digital: new Array(8).fill(false), analog: new Array(6).fill(0) };
  readonly logLines: LogLine[] = [];

  private constructor(private readonly options: SessionOptions) { super(); }

  static async create(options: SessionOptions): Promise<Session> {
    const s = new Session(options);
    const onEvent = (kind: string, a: number, b: number) => s.onVmEvent(kind, a, b);
    s.vm = await RoboVM.create(options.vm as unknown as string, onEvent as () => void);
    return s;
  }

  // ------------------------------------------------------------ state

  get state(): State {
    const running = this.mode === 'simulator' || this.mode === 'online';
    const real = this.robot !== null && this.mode !== 'simulator';
    return {
      mode: this.mode,
      status: this.status,
      statusKind: this.statusKind,
      time: this.time,
      program: this.program,
      connected: this.robot !== null,
      info: this.robot ? `Robo Interface, firmware ${this.robot.info.firmware}, serial ${this.robot.info.serial}` : '',
      motors: running ? this.vmMotors() : OFF,
      inputs: real ? this.realInputs : this.simInputs,
      inputsFromInterface: real,
      variables: [...this.symbols].sort((a, b) => a[0] - b[0]).map(([i, name]) => ({ name, value: this.vm.variable(0, i) })),
    };
  }

  get connected(): boolean { return this.robot !== null; }

  private vmMotors(): Motor[] { return [0, 1, 2, 3].map((i) => this.vm.motor(i) as Motor); }

  private changed(): void { this.emit('state'); }

  private setStatus(text: string, kind: State['statusKind'] = ''): void {
    this.status = text;
    this.statusKind = kind;
    this.changed();
  }

  private log(text: string, kind: LogLine['kind'] = 'info'): void {
    const line = { time: this.time, text, kind };
    this.logLines.push(line);
    if (this.logLines.length > MAX_LOG) this.logLines.shift();
    this.emit('log', line);
  }

  private onVmEvent(kind: string, a: number, b: number): void {
    switch (kind) {
      case 'send': this.log(`message to PC: ${a}`); break;
      case 'display': this.log(`display: ${a}`); break;
      case 'tone': this.log(`tone ${a} Hz, ${b * 10} ms`); this.emit('tone', a, b * 10); break;
      case 'sound': this.log(`sound ${a}`); this.emit('tone', 880, 80); break;
      case 'datalog': this.log(`data log created (${a} entries)`); break;
      case 'log': this.log(`data log: ${a}`); break;
      default: break;                              // motors: see state
    }
  }

  // ------------------------------------------------------ input by hand

  setSwitch(index: number, closed: boolean): void {
    this.simInputs.digital[index] = closed;
    if (this.mode === 'simulator') this.vm.setSwitch(index, closed);
    this.changed();
  }

  setAnalog(index: number, raw: number): void {
    this.simInputs.analog[index] = raw;
    if (this.mode === 'simulator') this.vm.setRaw(8 + index, raw);
    this.changed();
  }

  sendMessage(value: number): void {
    if (this.mode !== 'simulator' && this.mode !== 'online') return;
    this.vm.message(value);
    this.log(`message from PC: ${value}`);
  }

  /** Show the inputs of the connected interface also when no program runs. */
  setLive(live: boolean): void {
    this.live = live;
    this.startLoop();
  }

  // -------------------------------------------------------- connection

  async connect(): Promise<void> {
    if (this.robot) return;
    await this.command(async () => {
      if (this.robot) return;
      const robot = await Robot.connect(this.options.usb);
      this.robot = robot;
      this.failures = 0;
      this.log(`connected: ${this.state.info}`);
      await this.adoptRunningProgram();
      this.changed();
    });
    this.startLoop();
  }

  /** Call once: reacts to the interface being unplugged. */
  watchUnplug(): void {
    this.options.usb.onDisconnect((device: UsbDevice) => {
      if (this.robot && this.robot.device === device) this.lost('Robo Interface unplugged');
    });
  }

  async disconnect(): Promise<void> {
    if (!this.robot) return;
    if (this.mode === 'online') this.endVm('stopped');
    await this.command(async () => {
      const robot = this.robot;
      if (!robot) return;
      // a program on the interface goes on without the PC
      if (this.mode !== 'interface') await robot.motorsOff().catch(() => {});
      await robot.release();
      this.robot = null;
      if (this.mode === 'interface') { this.mode = 'idle'; this.status = 'disconnected'; this.statusKind = ''; }
      this.log('disconnected');
      this.changed();
    });
  }

  private lost(reason: string): void {
    const robot = this.robot;
    if (!robot) return;
    this.robot = null;
    if (this.mode === 'online') this.endVm('connection lost', 'error');
    else if (this.mode === 'interface') { this.mode = 'idle'; this.setStatus('disconnected'); }
    this.log(reason, 'error');
    this.emit('lost', reason);
    this.changed();
    void robot.release();
  }

  /** If a program runs on the interface, say so and leave USB alone. */
  private async adoptRunningProgram(): Promise<boolean> {
    const st = await this.robot!.status();
    if (!st.running) return false;
    this.slot = (st.program in SLOTS ? st.program : 2) as Slot;
    this.mode = 'interface';
    this.program = SLOTS[this.slot];
    this.setStatus(`running on the interface (${SLOTS[this.slot]})`, 'running');
    return true;
  }

  /** Commands run one after the other and never during an exchange. */
  private queue: Promise<unknown> = Promise.resolve();
  private command<T>(fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      this.busy = true;
      try {
        await this.exchanging;
        return await fn();
      } finally {
        this.busy = false;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  private need(): Robot {
    if (!this.robot) throw new Error('The Robo Interface is not connected.');
    return this.robot;
  }

  // ---------------------------------------------------------- programs

  /** Run a program on the PC: simulated, or with the real inputs and motors. */
  async run(rcx: Uint8Array, name: string, online: boolean): Promise<void> {
    await this.stop();
    if (online) {
      await this.connect();
      await this.command(async () => {
        const robot = this.need();
        if (this.mode === 'interface') await this.stopOnInterface(robot);
        this.realInputs = await robot.exchange(OFF, this.options.swapDirection());
      });
    }
    this.logLines.length = 0;
    this.emit('clear');
    this.time = 0;
    this.program = name;
    this.symbols = readSymbols(rcx);
    const err = this.vm.load(rcx);
    if (err) { this.setStatus('load error', 'error'); throw new Error(err); }
    this.applyInputs(online ? this.realInputs : this.simInputs);
    this.vm.start(0);
    this.failures = 0;
    this.mode = online ? 'online' : 'simulator';
    this.lastTick = performance.now();
    this.setStatus(online ? 'running, online' : 'running in the simulator', 'running');
    this.startLoop();
  }

  /** Store a program on the interface and start it there. */
  async download(rcx: Uint8Array, name: string, slot: Slot, onProgress: (done: number, total: number) => void = () => {}): Promise<void> {
    await this.stop();
    await this.connect();
    await this.command(async () => {
      const robot = this.need();
      await robot.motorsOff().catch(() => {});     // no answer if a program runs: download() stops it
      this.setStatus(`downloading to ${SLOTS[slot]}`);
      try {
        await robot.download(slot, this.options.vmImage(slot), rcx, `NQC: ${name}`.slice(0, 60), onProgress);
      } catch (e) {
        this.mode = 'idle';
        this.setStatus('download failed', 'error');
        throw e;
      }
      this.log(`downloaded ${name} to ${SLOTS[slot]}`);
      await this.launch(robot, slot, name);
    });
  }

  /** Start a program that is stored on the interface. */
  async startStored(slot: Slot): Promise<void> {
    await this.stop();
    await this.connect();
    await this.command(async () => {
      const robot = this.need();
      if (this.mode === 'interface') await this.stopOnInterface(robot);
      await this.launch(robot, slot, SLOTS[slot]);
    });
  }

  private async launch(robot: Robot, slot: Slot, name: string): Promise<void> {
    if (!(await robot.start(slot))) {
      this.mode = 'idle';
      this.setStatus('not started', 'error');
      throw new Error(`The interface did not start the program in ${SLOTS[slot]}.`);
    }
    this.slot = slot;
    this.mode = 'interface';
    this.program = name;
    this.symbols = new Map();
    this.time = 0;
    this.log(`${name} started on the interface (${SLOTS[slot]})`);
    this.setStatus(`running on the interface (${SLOTS[slot]})`, 'running');
  }

  private async stopOnInterface(robot: Robot): Promise<void> {
    const ran = await robot.stop();
    this.mode = 'idle';
    this.log(ran ? 'program on the interface stopped' : 'the program on the interface had already ended');
    this.setStatus(ran ? 'stopped' : 'finished');
  }

  /** Stop whatever runs. The motors are off when this returns. */
  async stop(): Promise<void> {
    if (this.mode === 'simulator' || this.mode === 'online') {
      const online = this.mode === 'online';
      this.endVm('stopped');
      if (online) await this.command(async () => { await this.robot?.motorsOff(); });
    } else if (this.mode === 'interface') {
      await this.command(async () => {
        if (this.robot && this.mode === 'interface') await this.stopOnInterface(this.robot);
      });
    }
  }

  /** Ask once whether the program on the interface still runs. */
  async checkInterface(): Promise<boolean> {
    return this.command(async () => {
      const running = (await this.need().status()).running;
      if (!running && this.mode === 'interface') {
        this.mode = 'idle';
        this.log('the program on the interface has ended');
        this.setStatus('finished');
      }
      return running;
    }).finally(() => this.startLoop());
  }

  /** Names of the programs on the interface, null = empty. */
  async storedPrograms(): Promise<(string | null)[]> {
    await this.connect();
    return this.command(async () => {
      const names: (string | null)[] = [];
      for (const slot of [0, 1, 2] as Slot[]) names.push(await this.need().programName(slot).catch(() => null));
      return names;
    });
  }

  /** End of VS Code: motors off, device free. */
  async dispose(): Promise<void> {
    this.live = false;
    if (this.mode === 'simulator') this.endVm('stopped');
    await this.disconnect().catch(() => {});
  }

  // -------------------------------------------------------- the loop

  private endVm(status: string, kind: State['statusKind'] = ''): void {
    if (this.vm.state === 'running') this.vm.stop();
    this.mode = 'idle';
    this.log(`program ${status}`, kind === 'error' ? 'error' : 'info');
    this.setStatus(status, kind);
  }

  private applyInputs(inputs: Inputs): void {
    inputs.digital.forEach((closed, i) => this.vm.setSwitch(i, closed));
    inputs.analog.forEach((v, i) => this.vm.setRaw(8 + i, v));
  }

  private get wantsExchange(): boolean {
    return this.robot !== null && (this.mode === 'online' || (this.mode === 'idle' && this.live));
  }

  private startLoop(): void {
    if (this.looping) return;
    this.looping = true;
    void this.loop().finally(() => { this.looping = false; });
  }

  private async loop(): Promise<void> {
    while (this.mode === 'simulator' || this.wantsExchange) {
      if (this.wantsExchange && !this.busy) {
        this.exchanging = this.exchange();
        await this.exchanging;
        this.exchanging = null;
      }
      const online = this.mode === 'online';
      this.advance();
      if (online && (this.mode as Mode) !== 'online' && this.robot) {
        // the program ended by itself: there may be no further exchange
        await this.command(async () => { await this.robot?.motorsOff(); })
          .catch((e) => this.lost(`USB error: ${message(e)}`));
      }
      await sleep(this.mode === 'online' ? 5 : this.mode === 'simulator' ? 10 : 50);
    }
  }

  private async exchange(): Promise<void> {
    const robot = this.robot!;
    try {
      const online = this.mode === 'online';
      const inputs = await robot.exchange(online ? this.vmMotors() : OFF, this.options.swapDirection());
      this.failures = 0;
      this.realInputs = inputs;
      if (this.mode === 'online') this.applyInputs(inputs);
      this.changed();
    } catch (e) {
      if (this.robot !== robot) return;            // unplugged or disconnected
      // no answer: someone started a program with the Prog button?
      try {
        const online = this.mode === 'online';
        if (await this.adoptRunningProgram()) {
          if (online) {
            this.vm.stop();
            this.log('stopped: a program was started on the interface', 'error');
          }
          return;
        }
        if (++this.failures < 3) return;
      } catch { /* the interface is gone */ }
      if (this.robot === robot) this.lost(`USB error: ${message(e)}`);
    }
  }

  /** Let the VM catch up with the clock, 1 ms at a time. */
  private advance(): void {
    if (this.mode !== 'simulator' && this.mode !== 'online') return;
    const now = performance.now();
    const steps = Math.min(100, Math.floor(now - this.lastTick));
    this.lastTick = steps === 100 ? now : this.lastTick + steps;
    for (let i = 0; i < steps; i++) {
      this.time++;
      const st = this.vm.run(this.time, 20);
      if (st === 'running') continue;
      const e = this.vm.error;
      if (st === 'error' && e) {
        this.endVm(`runtime error: ${e.message} (task ${e.task}, pc ${e.pc}, opcode 0x${e.opcode.toString(16)})`, 'error');
      } else {
        this.endVm('finished');
      }
      return;
    }
    this.changed();
  }
}
