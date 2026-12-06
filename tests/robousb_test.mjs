// Unit tests for the WebUSB protocol helpers (node tests/robousb_test.mjs).
// Expected values follow the bit layout used by libroboint's FtThread().
import assert from 'node:assert/strict';
import { packOutputs, parseInputs } from '../web/robousb.js';

// reference packing, written like libroboint (8 PWM values, 3 bits each)
function refPack(m, pwm) {
  return [
    0xf2, m,
    (pwm[0] & 0x7) | (pwm[1] << 3 & 0x38) | (pwm[2] << 6 & 0xC0),
    (pwm[2] >> 2 & 0x1) | (pwm[3] << 1 & 0xE) | (pwm[4] << 4 & 0x70) | (pwm[5] << 7 & 0x80),
    (pwm[5] >> 1 & 0x3) | (pwm[6] << 2 & 0x1C) | (pwm[7] << 5 & 0xE0),
  ];
}

const states = ['float', 'brake', 'fwd', 'rev'];
let seed = 1;
const rand = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
for (let k = 0; k < 2000; k++) {
  const motors = [0, 1, 2, 3].map(() => ({ state: states[rand(4)], power: rand(8) }));
  let m = 0; const pwm = [];
  motors.forEach((mo, i) => {
    const dir = mo.state === 'fwd' ? 1 : mo.state === 'rev' ? 2 : 0;
    m |= dir << (2 * i);
    pwm.push(dir ? mo.power : 0, dir ? mo.power : 0);
  });
  const got = packOutputs(motors);
  assert.equal(got.length, 17);
  assert.deepEqual([...got.slice(0, 5)], refPack(m, pwm), JSON.stringify(motors));
  assert.deepEqual([...got.slice(5)], new Array(12).fill(0));
}

// a concrete case: M1 fwd 7, M2 rev 3
assert.deepEqual([...packOutputs([
  { state: 'fwd', power: 7 }, { state: 'rev', power: 3 },
  { state: 'float', power: 7 }, { state: 'brake', power: 7 }]).slice(0, 5)],
  [0xf2, 0x09, 0xff, 0x06, 0x00]);
// swapped direction
assert.equal(packOutputs([{ state: 'fwd', power: 1 }, ...new Array(3).fill({ state: 'float', power: 0 })], true)[1], 0x02);

// inputs: I1 and I8 closed, AX=0x3ff, AY=0x155, A1=0x2aa, A2=0x001, D1=0x2ff, D2=0x1ff
const pkt = new Uint8Array(21);
pkt[0] = 0x81;
pkt[4] = 0xff; pkt[5] = 0x55; pkt[6] = 0xaa; pkt[7] = 0x01;
pkt[8] = 0x03 | (0x1 << 2) | (0x2 << 4) | (0x0 << 6);
pkt[10] = 0xff; pkt[11] = 0xff;
pkt[13] = (0x2 << 2) | (0x1 << 4);
const inp = parseInputs(pkt);
assert.deepEqual(inp.digital, [true, false, false, false, false, false, false, true]);
assert.equal(inp.ax, 0x3ff); assert.equal(inp.ay, 0x155); assert.equal(inp.a1, 0x2aa);
assert.equal(inp.a2, 0x001); assert.equal(inp.d1, 0x2ff); assert.equal(inp.d2, 0x1ff);

console.log('robousb: all tests passed');

// CRC-16/CCITT-FALSE check value and libroboint's table-driven result
import { crc16, uploadPackets } from '../web/robousb.js';
assert.equal(crc16(new TextEncoder().encode('123456789')), 0x29b1);
{
  // reference: table-driven implementation as in libroboint/lib/crc.c
  const table = [];
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let k = 0; k < 8; k++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    table.push(c);
  }
  assert.equal(table[1], 0x1021); assert.equal(table[255], 0x1ef0);
  const data = Uint8Array.from({ length: 128 }, (_, i) => (i * 37 + 11) & 0xff);
  let crc = 0xffff;
  for (const b of data) crc = (table[((crc >> 8) ^ b) & 0xff] ^ (crc << 8)) & 0xffff;
  assert.equal(crc16(data), crc);
}
const pk = uploadPackets(new Uint8Array(300).fill(1));
assert.equal(pk.length, 3);
assert.equal(pk[2][300 - 256 - 1], 1); assert.equal(pk[2][300 - 256], 0);
console.log('robousb upload helpers: all tests passed');
