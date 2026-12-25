// download a .bin, start it, then a status request every 200 ms for
// argv[3] ms: when (if) does USB fail?
import { readFileSync } from 'node:fs';
import { WebUSB } from 'usb';
Object.defineProperty(globalThis.navigator, 'usb', { value: new WebUSB({ allowAllDevices: true }), configurable: true });
const { RoboUSB } = await import('../../web/robousb.js');
const r = await RoboUSB.reconnect();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let res = 'ok', n = 0;
const total = Number(process.argv[3] ?? 10000);
await r.stopProgram().catch(() => {});
await r.downloadProgram(2, new Uint8Array(readFileSync(process.argv[2])), 'poll');
await r.startProgram(2);
const t0 = Date.now();
let last = '';
try {
  while (Date.now() - t0 < total) {
    const s = JSON.stringify(await r.status()); n++;
    if (s !== last) { console.log(String(Date.now() - t0).padStart(6), s); last = s; }
    await sleep(200);
  }
} catch (e) { res = `FAIL after ${Date.now() - t0} ms, ${n} requests: ${e.message || e}`; }
try { await r.stopProgram(); } catch (e) { res += ' (stop failed)'; }
console.log(res);
process.exit(0);
