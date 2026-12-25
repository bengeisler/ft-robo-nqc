// download, start, status requests every 200 ms for 12 s, then: ended?
import { readFileSync } from 'node:fs';
import { WebUSB } from 'usb';
Object.defineProperty(globalThis.navigator, 'usb', { value: new WebUSB({ allowAllDevices: true }), configurable: true });
const { RoboUSB } = await import('../../web/robousb.js');
const r = await RoboUSB.reconnect();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
await r.stopProgram().catch(() => {});
await r.downloadProgram(2, new Uint8Array(readFileSync(process.argv[2])), 'keep');
await r.startProgram(2);
const t0 = Date.now();
while (Date.now() - t0 < 12000) { try { await r.status(); } catch { } await sleep(200); }
console.log((await r.control(0x13, 0, 1))[0] === 0xec ? 'intact' : 'CHANGED');
process.exit(0);
