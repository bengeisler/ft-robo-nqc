// mock_usb.mjs - a Robo Interface for the tests, with the WebUSB functions
// that web/robousb.js uses. Behaviour as found on hardware (robo/README.md):
// online mode doesn't answer while a program runs, control requests do.
//
// SPDX-License-Identifier: MIT
const reply = (bytes) => ({ status: 'ok', data: new DataView(new Uint8Array(bytes).buffer) });

export class MockInterface {
  vendorId = 0x146a;
  productId = 0x01;
  opened = false;
  configuration = null;
  inputs = new Uint8Array(21);
  sent = [];                       // { t, bytes } of online mode
  controls = [];                   // requests while a program runs
  downloads = [];                  // { slot, name, image }
  names = ['Demo', null, null];
  running = null;                  // slot
  firmware = [1, 4, 0, 75, 1];
  gone = false;
  check = 0;

  check_() { if (this.gone || !this.opened) throw new Error('LIBUSB_ERROR_NO_DEVICE'); }
  async open() { if (this.openError) throw new Error(this.openError); this.opened = true; }
  async close() { this.opened = false; }
  async selectConfiguration() { this.configuration = {}; }
  async claimInterface() {}
  async releaseInterface() {}

  async controlTransferOut({ request, value, index }, data) {
    this.check_();
    if (request === 0x10) {
      if (this.running !== null) throw new Error('download while a program runs');
      this.check = value & 0xff;
      const bytes = new Uint8Array(data);
      this.current = { slot: value & 0xff, name: Buffer.from(bytes.subarray(0, bytes.indexOf(0))).toString(), packets: index, chunks: [] };
    }
    if (request === 0x11) {
      this.check = 1;
      this.current.chunks.push(Buffer.from(data));
      if (this.current.chunks.length === this.current.packets) {
        const { slot, name, chunks } = this.current;
        this.downloads.push({ slot, name, image: Buffer.concat(chunks) });
        this.names[slot] = name;
      }
    }
    return { status: 'ok', bytesWritten: data.length };
  }

  async controlTransferIn({ request, value }) {
    this.check_();
    if (this.running !== null) this.controls.push(request);
    switch (request) {
      case 0xf0:
        if (value === 0x20) return reply([1]);
        if (value === 1) return reply(this.firmware);
        if (value === 2) return reply([1, 45, 23, 1, 0]);
        if (value === 3) return reply([0, this.running === null ? 0 : 1, this.running ?? 0]);
        break;
      case 0x20: return reply([this.check]);
      case 0x12:
        if (this.names[value] === null) return reply([0]);
        this.running = value;
        return reply([1]);
      case 0x13: {
        const ran = this.running !== null;
        this.running = null;
        return reply([ran ? 1 : 0xec]);
      }
      case 0xfa: return this.names[value] === null ? reply([0xf3]) : reply([1, ...Buffer.from(this.names[value]), 0]);
    }
    return { status: 'stall' };
  }

  async transferOut(ep, data) {
    this.check_();
    if (this.running === null) this.sent.push({ t: performance.now(), bytes: [...data] });
    return { status: 'ok', bytesWritten: data.length };
  }
  async transferIn() {
    this.check_();
    await new Promise((r) => setTimeout(r, this.running === null ? 1 : 40));
    this.check_();
    if (this.running !== null) throw new Error('transferIn error: LIBUSB_TRANSFER_TIMED_OUT');
    return reply(this.inputs);
  }

  /** direction bits of the four motors in the last output packet */
  get motors() { return this.sent.at(-1)?.bytes[1]; }
}

export class MockUsb {
  constructor(...devices) { this.list = devices; }
  async devices() { return this.list; }
  onDisconnect(listener) { this.unplug = (d) => { d.gone = true; listener(d); }; }
}
