// run a .bin n times: after 3 s, does the stop request say it was still
// running (01) or had ended (ec)?
import { readFileSync } from 'node:fs';
import { WebUSB } from 'usb';
Object.defineProperty(globalThis.navigator, 'usb', { value: new WebUSB({ allowAllDevices: true }), configurable: true });
const { RoboUSB } = await import('../../web/robousb.js');
const r = await RoboUSB.reconnect();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const img = new Uint8Array(readFileSync(process.argv[2]));
const out = [];
for (let i = 0; i < Number(process.argv[3] ?? 3); i++) {
  await r.stopProgram().catch(() => {});
  await r.downloadProgram(2, img, process.argv[4] ?? 'MARK-name-channel-test');
  await r.startProgram(2);
  await sleep(3000);
  const b = await r.control(0x13, 0, 1);
  out.push(b[0] === 1 ? 'running' : b[0] === 0xec ? 'ended' : b[0].toString(16));
}
console.log(out.join(' '));
process.exit(0);
