// node tests/rvmimage_test.mjs
import assert from 'node:assert/strict';
import { buildImage } from '../web/rvmimage.js';

const vm = new Uint8Array(37).fill(0xaa);
const rcx = new Uint8Array([0x52, 0x43, 0x58, 0x49, 2, 1, 0, 0, 0, 0, 3, 0, 9, 9]);
const img = buildImage(vm, rcx);
assert.equal(img.length, 48 + 8 + rcx.length);
assert.deepEqual([...img.subarray(0, 37)], [...vm]);
assert.deepEqual([...img.subarray(37, 48)], new Array(11).fill(0));
assert.deepEqual([...img.subarray(48, 56)], [0x52, 0x56, 0x4d, 0x31, rcx.length, 0, 0, 0]);
assert.deepEqual([...img.subarray(56)], [...rcx]);
assert.equal(buildImage(new Uint8Array(32), rcx)[32], 0x52);   // already aligned
assert.throws(() => buildImage(vm, new Uint8Array(20)));
assert.throws(() => buildImage(vm, new Uint8Array(9000)));
console.log('rvmimage: all tests passed');
