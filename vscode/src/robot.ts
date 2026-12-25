// robot.ts - the Robo Interface over USB: web/robousb.js (the protocol, shared
// with the browser IDE) on top of node-usb's WebUSB API.
//
// SPDX-License-Identifier: MIT
import { RoboUSB, ALL_OFF, FT_VENDOR_ID } from '../../web/robousb.js';
import { buildImage } from '../../web/rvmimage.js';

export type MotorState = 'float' | 'brake' | 'fwd' | 'rev';
export interface Motor { state: MotorState; power: number }
export interface Inputs { digital: boolean[]; analog: number[] }      // I1..I8; AX AY A1 A2 D1 D2
export type Slot = 0 | 1 | 2;
export const SLOTS: Record<Slot, string> = { 0: 'Flash 1', 1: 'Flash 2', 2: 'RAM' };

/** The part of WebUSB's USBDevice that is used here (a mock in the tests). */
export type UsbDevice = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface UsbProvider {
  /** fischertechnik devices that are connected */
  devices(): Promise<UsbDevice[]>;
  onDisconnect(listener: (device: UsbDevice) => void): void;
}

const REPLY_TIMEOUT = 500;       // ms; online mode has no answer while a program runs
const REVERSE_PAUSE = 100;       // ms, as MOTOR_REVERSE_PAUSE in robo/robo.h
const MIN_FIRMWARE = [1, 66];

/** node-usb, loaded on first use so that everything else works without it. */
export class NodeUsb implements UsbProvider {
  private webusb: any; // eslint-disable-line @typescript-eslint/no-explicit-any

  private get usb() {
    if (!this.webusb) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { WebUSB } = require('usb');
      // Only fischertechnik devices: node-usb opens every device it may use
      // (and on macOS sets its configuration), so never let it see the others.
      this.webusb = new WebUSB({ allowedDevices: [{ vendorId: FT_VENDOR_ID }] });
    }
    return this.webusb;
  }

  async devices(): Promise<UsbDevice[]> { return this.usb.getDevices(); }

  onDisconnect(listener: (device: UsbDevice) => void): void {
    this.usb.addEventListener('disconnect', (e: { device: UsbDevice }) => listener(e.device));
  }
}

/**
 * Reversing a running motor directly makes the interface restart (current
 * spike, see robo/robo.h), so a motor that changes direction is switched off
 * for a moment first.
 */
export class ReverseGuard {
  private last = [0, 1, 2, 3].map(() => ({ dir: 'float' as MotorState, offSince: 0, on: false }));

  apply(motors: Motor[], now: number): Motor[] {
    return motors.map((m, i) => {
      const l = this.last[i];
      const wantsOn = m.state === 'fwd' || m.state === 'rev';
      if (wantsOn && l.dir !== 'float' && l.dir !== m.state) {
        if (l.on) { l.on = false; l.offSince = now; }
        if (now - l.offSince < REVERSE_PAUSE) return { state: 'float', power: 0 };
      }
      if (wantsOn) { l.dir = m.state; l.on = true; }
      else if (l.on) { l.on = false; l.offSince = now; }
      return m;
    });
  }
}

export interface RobotInfo {
  firmware: string;
  serial: number;
}

export class Robot {
  private readonly robo: InstanceType<typeof RoboUSB>;
  private readonly guard = new ReverseGuard();
  info: RobotInfo = { firmware: '?', serial: 0 };

  private constructor(readonly device: UsbDevice) { this.robo = new RoboUSB(device); }

  static async connect(usb: UsbProvider): Promise<Robot> {
    const devices = await usb.devices();
    const device = devices.find((d) => d.productId === 0x01);
    if (!device) {
      if (devices.length) throw new Error(`Found a ${new RoboUSB(devices[0]).name}, but only the Robo Interface is supported.`);
      throw new Error('No Robo Interface found. Connect it by USB and switch it on.');
    }
    const robot = new Robot(device);
    try {
      await robot.robo.open();
    } catch (e) {
      try { await device.close(); } catch { /* wasn't open */ }
      throw new Error(`Could not open the Robo Interface (${message(e)}). `
        + 'Close other programs that use it, e.g. the browser IDE, then unplug it and plug it in again.');
    }
    // Interrupt transfers wait forever by default, also in the browser.
    for (const iface of device.device?.interfaces ?? []) {
      for (const endpoint of iface.endpoints) endpoint.timeout = REPLY_TIMEOUT;
    }
    try {
      robot.info = { firmware: await robot.robo.firmware(), serial: await robot.robo.serialNumber() };
    } catch (e) {
      await robot.release();
      throw new Error(`The Robo Interface doesn't answer (${message(e)}). Switch it off and on again.`);
    }
    return robot;
  }

  /** Online mode: set the motors, read the inputs. Fails while a program runs. */
  async exchange(motors: Motor[], swapDirection: boolean): Promise<Inputs> {
    const r = await this.robo.exchange(this.guard.apply(motors, performance.now()), swapDirection);
    return { digital: r.digital, analog: [r.ax, r.ay, r.a1, r.a2, r.d1, r.d2] };
  }

  async motorsOff(): Promise<void> { await this.exchange(ALL_OFF as Motor[], false); }

  /** Is a program running on the interface, and in which slot? */
  async status(): Promise<{ running: boolean; program: number }> { return this.robo.status(); }

  async programName(slot: Slot): Promise<string | null> { return this.robo.programName(slot); }

  checkFirmware(): void {
    const [major, minor] = this.info.firmware.split('.').map(Number);
    if (major < MIN_FIRMWARE[0] || (major === MIN_FIRMWARE[0] && minor < MIN_FIRMWARE[1])) {
      throw new Error(`Programs on the interface need firmware ${MIN_FIRMWARE.join('.')} or newer; this one has ${this.info.firmware}. Update it with ROBO Pro.`);
    }
  }

  async download(slot: Slot, vmImage: Uint8Array, rcx: Uint8Array, name: string, onProgress: (done: number, total: number) => void): Promise<void> {
    this.checkFirmware();
    const image = buildImage(vmImage, rcx);
    await this.robo.stopProgram().catch(() => false);
    await this.robo.downloadProgram(slot, image, name, { onProgress } as object);
  }

  async start(slot: Slot): Promise<boolean> { return this.robo.startProgram(slot); }
  /** false: no program was running */
  async stop(): Promise<boolean> { return this.robo.stopProgram(); }

  /** Close the device without sending anything to it. */
  async release(): Promise<void> {
    try { await this.device.releaseInterface(0); } catch { /* unplugged */ }
    try { await this.device.close(); } catch { /* unplugged */ }
  }
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
