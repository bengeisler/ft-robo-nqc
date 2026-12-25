import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { asset, core, rcx, sleep, until } from './helpers.mjs';
import { MockInterface, MockUsb } from './mock_usb.mjs';

const VM = { 0: 'flash1', 1: 'flash2', 2: 'ram' };
const vmImage = (slot) => readFileSync(asset(`firmware/robovm_${VM[slot]}.bin`));

async function setup(t, { device = new MockInterface(), swap = false } = {}) {
  const usb = new MockUsb(...(device ? [device] : []));
  const session = await core.Session.create({ vm: readFileSync(asset('robovm.wasm')), usb, vmImage, swapDirection: () => swap });
  session.watchUnplug();
  t.after(() => session.dispose());
  return { session, device, usb };
}
const M1_ON_I1 = '#include "robo.nqh"\nint n;\ntask main() { until (SENSOR_1 == 1); n = 42; OnFwd(OUT_A); Wait(20); Off(OUT_A); Wait(20); }';
const FOREVER = '#include "robo.nqh"\ntask main() { OnFwd(OUT_A); while (true) Wait(1); }';

test('simulator: inputs, motors, variables, end', async (t) => {
  const { session, device } = await setup(t);
  await session.run(await rcx(M1_ON_I1), 'test', false);
  await sleep(50);
  assert.equal(session.state.motors[0].state, 'float');
  session.setSwitch(0, true);
  await until(() => session.state.motors[0].state === 'fwd', 'M1 on');
  assert.deepEqual(session.state.variables, [{ name: 'n', value: 42 }]);
  await until(() => session.state.mode === 'idle', 'end');
  assert.equal(session.state.status, 'finished');
  assert.ok(Math.abs(session.state.time - 450) < 150, `took ${session.state.time} ms`);
  assert.equal(device.sent.length, 0, 'the simulator must not touch the interface');
});

test('simulator: analog inputs, messages both ways, display, runtime state', async (t) => {
  const { session } = await setup(t, { device: null });
  session.setAnalog(0, 700);
  await session.run(await rcx(`#include "robo.nqh"
task main() { SendMessage(INPUT_AX / 100); until (Message() != 0); SetUserDisplay(Message(), 0); }`), 'test', false);
  await until(() => session.logLines.some((l) => l.text === 'message to PC: 7'), 'message to PC');
  session.sendMessage(99);
  await until(() => session.logLines.some((l) => l.text === 'display: 99'), 'display');
});

test('online: real inputs, real motors, motors off at the end without a panel', async (t) => {
  const { session, device } = await setup(t);
  await session.run(await rcx(M1_ON_I1), 'test', true);
  assert.equal(session.state.mode, 'online');
  await sleep(50);
  assert.equal(device.motors, 0);
  device.inputs[0] = 1;
  await until(() => device.motors === 1, 'M1 forward');
  assert.equal(session.state.inputs.digital[0], true);
  await until(() => session.state.mode === 'idle', 'end');
  await sleep(30);
  assert.equal(device.motors, 0);
});

test('online: a program that ends with a motor on', async (t) => {
  const { session, device } = await setup(t);
  await session.run(await rcx('task main() { OnFwd(OUT_A); Wait(10); }'), 'test', true);
  await until(() => device.motors === 1, 'M1 on');
  await until(() => session.state.mode === 'idle', 'end');
  await sleep(30);
  assert.equal(device.motors, 0);
});

test('online: stop and disconnect switch the motors off', async (t) => {
  const { session, device } = await setup(t);
  const program = await rcx(FOREVER);
  await session.run(program, 'test', true);
  await until(() => device.motors === 1, 'M1 on');
  await session.stop();
  assert.equal(device.motors, 0);
  await session.run(program, 'test', true);
  await until(() => device.motors === 1, 'M1 on again');
  await session.disconnect();
  assert.equal(device.motors, 0);
  assert.equal(device.opened, false);
  assert.equal(session.state.status, 'stopped');
});

test('online: swapped direction', async (t) => {
  const { session, device } = await setup(t, { swap: true });
  await session.run(await rcx(FOREVER), 'test', true);
  await until(() => device.motors === 2, 'M1 reversed');
});

test('online: a pause of 100 ms before a motor reverses', async (t) => {
  const { session, device } = await setup(t);
  await session.run(await rcx('task main() { OnFwd(OUT_A); Wait(10); OnRev(OUT_A); Wait(30); Off(OUT_A); OnFwd(OUT_A); Wait(30); }'), 'test', true);
  await until(() => session.state.mode === 'idle', 'end');
  let last = null, turns = 0;
  for (const { t: time, bytes } of device.sent) {
    const m1 = bytes[1] & 3;
    if (!m1) continue;
    if (last && last.m1 !== m1) { turns++; assert.ok(time - last.time >= 100, `only ${time - last.time} ms`); }
    last = { m1, time };
  }
  assert.equal(turns, 2);
});

test('download: image, name, start, and silence while the program runs', async (t) => {
  const { session, device } = await setup(t);
  session.setLive(true);
  await session.connect();
  await until(() => device.sent.length > 2, 'live inputs');
  const program = await rcx(FOREVER);
  const progress = [];
  await session.download(program, 'my.nqc', 2, (i, n) => progress.push([i, n]));
  const [d] = device.downloads;
  assert.equal(d.slot, 2);
  assert.equal(d.name, 'NQC: my.nqc');
  const vm = vmImage(2);
  const base = Math.ceil(vm.length / 16) * 16;
  assert.deepEqual(d.image.subarray(0, vm.length), vm);
  assert.equal(d.image.subarray(base, base + 4).toString(), 'RVM1');
  assert.deepEqual(d.image.subarray(base + 8, base + 8 + program.length), Buffer.from(program));
  assert.deepEqual(progress.at(-1), [progress.length, progress.length]);
  assert.equal(device.running, 2);
  assert.equal(session.state.mode, 'interface');

  const sent = device.sent.length;
  device.controls.length = 0;
  await sleep(300);
  assert.equal(device.sent.length, sent, 'no online packets');
  assert.deepEqual(device.controls, [], 'no control requests');

  assert.equal(await session.checkInterface(), true);
  device.running = null;                                    // the program ends
  assert.equal(await session.checkInterface(), false);
  assert.equal(session.state.mode, 'idle');
  await until(() => device.sent.length > sent, 'live inputs again');
});

test('download while an online program runs, then stop on the interface', async (t) => {
  const { session, device } = await setup(t);
  const program = await rcx(FOREVER);
  await session.run(program, 'a', true);
  await until(() => device.motors === 1, 'M1 on');
  await session.download(program, 'a', 0);
  assert.equal(device.motors, 0);
  assert.equal(device.running, 0);
  await session.stop();
  assert.equal(device.running, null);
  assert.equal(session.state.status, 'stopped');
});

test('disconnect leaves a program on the interface running', async (t) => {
  const { session, device } = await setup(t);
  await session.download(await rcx(FOREVER), 'a', 2);
  await session.disconnect();
  assert.equal(device.running, 2);
  assert.equal(session.state.mode, 'idle');
});

test('connecting while a program runs, then running online stops it', async (t) => {
  const { session, device } = await setup(t);
  device.running = 0;
  await session.connect();
  assert.equal(session.state.mode, 'interface');
  await session.run(await rcx(FOREVER), 'a', true);
  assert.equal(device.running, null);
  await until(() => device.motors === 1, 'M1 on');
});

test('a program started with the Prog button is noticed', async (t) => {
  const { session, device } = await setup(t);
  session.setLive(true);
  await session.connect();
  await until(() => device.sent.length > 2, 'live inputs');
  device.running = 0;
  await until(() => session.state.mode === 'interface', 'noticed');
  assert.ok(session.connected);
});

test('stored programs', async (t) => {
  const { session, device } = await setup(t);
  assert.deepEqual(await session.storedPrograms(), ['Demo', null, null]);
  await assert.rejects(session.startStored(1), /did not start/);
  await session.startStored(0);
  assert.equal(device.running, 0);
});

test('unplugging during an online program', async (t) => {
  const { session, device, usb } = await setup(t);
  const lost = [];
  session.on('lost', (r) => lost.push(r));
  await session.run(await rcx(FOREVER), 'a', true);
  usb.unplug(device);
  await sleep(50);
  assert.equal(session.connected, false);
  assert.equal(session.state.mode, 'idle');
  assert.equal(session.state.status, 'connection lost');
  assert.equal(lost.length, 1);
  await assert.rejects(session.run(await rcx(FOREVER), 'a', true));
});

test('a USB error without an unplug event', async (t) => {
  const { session, device } = await setup(t);
  await session.run(await rcx(FOREVER), 'a', true);
  device.gone = true;
  await until(() => !session.connected, 'connection lost');
  assert.equal(session.state.mode, 'idle');
});

test('connection problems have a helpful message', async (t) => {
  const none = await setup(t, { device: null });
  await assert.rejects(none.session.connect(), /No Robo Interface found/);
  const other = Object.assign(new MockInterface(), { productId: 0x0a });
  await assert.rejects((await setup(t, { device: other })).session.connect(), /Robo LT Controller/);
  const taken = Object.assign(new MockInterface(), { openError: 'LIBUSB_ERROR_ACCESS' });
  await assert.rejects((await setup(t, { device: taken })).session.connect(), /Close other programs/);
  const old = Object.assign(new MockInterface(), { firmware: [1, 3, 0, 65, 1] });
  const { session } = await setup(t, { device: old });
  await assert.rejects(session.download(await rcx(FOREVER), 'a', 2), /firmware 1\.66 or newer/);
  assert.equal(old.downloads.length, 0);
});
