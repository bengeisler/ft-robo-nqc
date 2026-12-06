// robousb.js - talk to a fischertechnik Robo Interface over WebUSB.
//
// Protocol reference: libroboint (https://gitlab.com/Humpelstilzchen/libroboint),
// reimplemented here. Works in Chrome/Edge. On macOS and ChromeOS no driver
// is needed; on Windows the device must use the WinUSB driver (Zadig); on
// Linux a udev rule must give the user access.
//
// SPDX-License-Identifier: MIT

export const FT_VENDOR_ID = 0x146a;
export const PRODUCTS = {
  0x01: 'Robo Interface',
  0x02: 'Robo I/O Extension',
  0x03: 'Robo RF Data Link',
  0x04: 'Robo Connect Box',
  0x0a: 'Robo LT Controller',
};

const EP = 1;              // interrupt endpoints 0x01 (OUT) and 0x81 (IN)
const OUT_LEN = 17;        // command 0xf2 + 16 bytes outputs
const IN_LEN = 21;

// Motor direction bits per motor in the output byte (2 bits per motor).
// Which one is "forward" depends on how the motor is wired; this is the
// direction libroboint calls "left".
export const DIR_FWD = 0x1;
export const DIR_REV = 0x2;

/**
 * Build the 17 byte output packet.
 * motors: array of 4 { state: 'fwd'|'rev'|'brake'|'float', power: 0..7 }
 */
export function packOutputs(motors, swapDirection = false) {
  const out = new Uint8Array(OUT_LEN);
  const pwm = new Array(8).fill(0);
  let m = 0;
  motors.forEach((mot, i) => {
    let dir = 0;
    if (mot.state === 'fwd') dir = swapDirection ? DIR_REV : DIR_FWD;
    else if (mot.state === 'rev') dir = swapDirection ? DIR_FWD : DIR_REV;
    m |= dir << (i * 2);
    pwm[i * 2] = pwm[i * 2 + 1] = dir ? (mot.power & 7) : 0;
  });
  out[0] = 0xf2;
  out[1] = m;
  out[2] = (pwm[0] & 0x7) | ((pwm[1] << 3) & 0x38) | ((pwm[2] << 6) & 0xc0);
  out[3] = ((pwm[2] >> 2) & 0x1) | ((pwm[3] << 1) & 0xe) | ((pwm[4] << 4) & 0x70) | ((pwm[5] << 7) & 0x80);
  out[4] = ((pwm[5] >> 1) & 0x3) | ((pwm[6] << 2) & 0x1c) | ((pwm[7] << 5) & 0xe0);
  // bytes 5..16: extension modules 1..3, all off
  return out;
}

/** Parse the 21 byte input packet. */
export function parseInputs(b) {
  const d = b instanceof DataView ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : b;
  if (d.length < 14) throw new Error(`short input packet (${d.length} bytes)`);
  const digital = [];
  for (let i = 0; i < 8; i++) digital.push(((d[0] >> i) & 1) === 1);
  return {
    digital,                                       // I1..I8, true = closed
    ax: d[4] | ((d[8] & 0x03) << 8),
    ay: d[5] | ((d[8] & 0x0c) << 6),
    a1: d[6] | ((d[8] & 0x30) << 4),
    a2: d[7] | ((d[8] & 0xc0) << 2),
    d1: d[10] | ((d[13] & 0x0c) << 6),
    d2: d[11] | ((d[13] & 0x30) << 4),
    av: d.length > 13 ? d[12] | ((d[13] & 0xc0) << 2) : 0,   // supply voltage (raw)
    irKeys: d.length > 14 ? d[14] : 0,
  };
}

export const ALL_OFF = [0, 1, 2, 3].map(() => ({ state: 'float', power: 0 }));

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xffff), used for program upload. */
export function crc16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export const PACKET = 128;
export const SLOTS = { flash1: 0, flash2: 1, ram: 2 };

/** Split a program image into 128 byte packets (zero padded). */
export function uploadPackets(image) {
  const n = Math.ceil(image.length / PACKET);
  const packets = [];
  for (let i = 0; i < n; i++) {
    const p = new Uint8Array(PACKET);
    p.set(image.subarray(i * PACKET, Math.min(image.length, (i + 1) * PACKET)));
    packets.push(p);
  }
  return packets;
}

export class RoboUSB {
  static supported() { return typeof navigator !== 'undefined' && !!navigator.usb; }

  /** Ask the user to pick an interface (must be called from a click). */
  static async request() {
    const device = await navigator.usb.requestDevice({ filters: [{ vendorId: FT_VENDOR_ID }] });
    const r = new RoboUSB(device);
    await r.open();
    return r;
  }

  /** Reconnect to an interface the user already allowed. */
  static async reconnect() {
    const devices = await navigator.usb.getDevices();
    const device = devices.find((d) => d.vendorId === FT_VENDOR_ID && d.productId === 0x01);
    if (!device) return null;
    const r = new RoboUSB(device);
    await r.open();
    return r;
  }

  constructor(device) {
    this.device = device;
    this.busy = false;
  }

  get name() { return PRODUCTS[this.device.productId] || `fischertechnik device 0x${this.device.productId.toString(16)}`; }
  get isRoboInterface() { return this.device.productId === 0x01; }

  async open() {
    const d = this.device;
    if (!d.opened) await d.open();
    if (d.configuration === null) await d.selectConfiguration(1);
    await d.claimInterface(0);
  }

  async close() {
    try { await this.exchange(ALL_OFF); } catch { /* ignore */ }
    try { await this.device.releaseInterface(0); } catch { /* ignore */ }
    try { await this.device.close(); } catch { /* ignore */ }
  }

  async control(request, value, length, index = 0) {
    const r = await this.device.controlTransferIn(
      { requestType: 'vendor', recipient: 'device', request, value, index }, length);
    if (r.status !== 'ok') throw new Error(`control 0x${request.toString(16)}: ${r.status}`);
    return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  }

  async controlOut(request, value, index, data) {
    const r = await this.device.controlTransferOut(
      { requestType: 'vendor', recipient: 'device', request, value, index }, data);
    if (r.status !== 'ok') throw new Error(`control out 0x${request.toString(16)}: ${r.status}`);
  }

  /** Run a function while no online exchange is in flight. */
  async exclusive(fn) {
    while (this.busy) await new Promise((r) => setTimeout(r, 2));
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }

  /**
   * Store a program on the interface (like FtLoader / libroboint's
   * DownloadFtProgram). image: the bytes from the slot's start address
   * (base + 0x100). slot: 0 flash 1, 1 flash 2, 2 RAM.
   */
  async downloadProgram(slot, image, name, { autostart = false, onProgress } = {}) {
    if (![0, 1, 2].includes(slot)) throw new Error(`bad slot ${slot}`);
    const packets = uploadPackets(image);
    return this.exclusive(async () => {
      let r = await this.control(0xf0, 0x20, 1);
      if (r[0] !== 1) throw new Error(`interface refused the download (0x${r[0].toString(16)})`);
      const nameBuf = new Uint8Array(80);
      nameBuf.set(new TextEncoder().encode(name).subarray(0, 79));
      const target = 0x100 + slot + (autostart && slot === 0 ? 0x100 : 0);
      await this.controlOut(0x10, target, packets.length, nameBuf);
      r = await this.control(0x20, 0, 1);
      if (r[0] !== slot) console.warn(`download target mismatch: ${r[0]} != ${slot}`);
      for (let i = 0; i < packets.length; i++) {
        await this.controlOut(0x11, i + 1, crc16(packets[i]), packets[i]);
        r = await this.control(0x20, 0, 1);
        if (r[0] !== 1) throw new Error(`packet ${i + 1}/${packets.length} rejected (0x${r[0].toString(16)})`);
        if (onProgress) onProgress(i + 1, packets.length);
      }
    });
  }

  /** Start the program in a slot; false if there is none. */
  async startProgram(slot) {
    return this.exclusive(async () => (await this.control(0x12, slot, 1))[0] === 1);
  }

  /** Stop the running program. */
  async stopProgram() {
    return this.exclusive(async () => (await this.control(0x13, 0, 1))[0] === 1);
  }

  /** Firmware version as "a.bb.cc.dd". */
  async firmware() {
    const b = await this.control(0xf0, 0x01, 5);
    const p = (n) => String(n).padStart(2, '0');
    return `${b[4]}.${p(b[3])}.${p(b[2])}.${p(b[1])}`;
  }

  async serialNumber() {
    const b = await this.control(0xf0, 0x02, 5);
    return b[1] + b[2] * 100 + b[3] * 10000 + b[4] * 1000000;
  }

  /** Name of the program in slot 0 (flash 1), 1 (flash 2) or 2 (RAM); null = empty. */
  async programName(slot) {
    const b = await this.control(0xfa, slot, 81);
    if (b[0] !== 0x01) return null;
    const bytes = b.subarray(1);
    const end = bytes.indexOf(0);
    return new TextDecoder('latin1').decode(end >= 0 ? bytes.subarray(0, end) : bytes).trim();
  }

  /** { running: bool, program: slot } */
  async status() {
    const b = await this.control(0xf0, 0x03, 3);
    return { running: b[1] !== 0, program: b[2] };
  }

  /** Online mode: send motor outputs, receive inputs. */
  async exchange(motors, swapDirection = false) {
    return this.exclusive(async () => {
      const w = await this.device.transferOut(EP, packOutputs(motors, swapDirection));
      if (w.status !== 'ok') throw new Error(`USB write: ${w.status}`);
      const r = await this.device.transferIn(EP, 64);
      if (r.status !== 'ok') throw new Error(`USB read: ${r.status}`);
      return parseInputs(r.data);
    });
  }
}

export { IN_LEN, OUT_LEN };
