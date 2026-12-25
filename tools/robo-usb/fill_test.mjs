// download a .bin, start it, then do status requests: does USB still work?
import { readFileSync } from 'node:fs';
import { WebUSB } from 'usb';
Object.defineProperty(globalThis.navigator, 'usb', { value: new WebUSB({ allowAllDevices: true }), configurable: true });
const { RoboUSB } = await import('../../web/robousb.js');
const r = await RoboUSB.reconnect();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let res = 'ok';
try {
  await r.stopProgram().catch(() => {});
  await r.downloadProgram(2, new Uint8Array(readFileSync(process.argv[2])), 'fill');
  await r.startProgram(2);
  await sleep(Number(process.env.WAIT ?? 300));
  for (let i = 0; i < 5; i++) { await r.status(); await sleep(50); }
} catch (e) { res = 'FAIL ' + String(e.message || e); }
try { await r.stopProgram(); } catch (e) { res += ' (stop failed)'; }
try { await r.status(); } catch (e) { res += ' (dead after stop)'; }
console.log(res);
process.exit(0);
