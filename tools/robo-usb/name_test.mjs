// download a .bin named "MARK-name-channel-test", start it, read the raw
// name reply while it runs, stop it (diagnostic for robo/diag_name.c)
import { readFileSync } from 'node:fs';
import { WebUSB } from 'usb';
Object.defineProperty(globalThis.navigator, 'usb', { value: new WebUSB({ allowAllDevices: true }), configurable: true });
const { RoboUSB } = await import('../../web/robousb.js');
const r = await RoboUSB.reconnect();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const show = (b) => Buffer.from(b).toString('hex').replace(/(..)/g, '$1 ').slice(0, 3 * 48);
try {
  await r.stopProgram().catch(() => {});
  await r.downloadProgram(2, new Uint8Array(readFileSync(process.argv[2])), 'MARK-name-channel-test');
  console.log('before ', show(await r.control(0xfa, 2, 81)));
  console.log('start', await r.startProgram(2));
  await sleep(300);
  console.log('running', show(await r.control(0xfa, 2, 81)));
} finally {
  console.log('stop', await r.stopProgram().catch((e) => String(e)));
  console.log('after  ', show(await r.control(0xfa, 2, 81)));
  process.exit(0);
}
