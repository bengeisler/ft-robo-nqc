// rvmimage.js - build the program image for the Robo Interface: the VM
// compiled for the interface (firmware/robovm_<slot>.bin) with an NQC
// program appended, as robo/rcxload.h expects:
//   VM image, zero padded to a multiple of 16
//   "RVM1"  u16 length (little endian)  u16 0
//   the .rcx file
//
// SPDX-License-Identifier: MIT

export const MAGIC = [0x52, 0x56, 0x4d, 0x31];   // "RVM1"
export const HEADER = 8;
export const RCX_MAX = 8192;                      // RCX_MAX in robo/vm_main.c

export function buildImage(vmBin, rcx) {
  if (rcx.length > RCX_MAX) throw new Error(`program too large (${rcx.length} > ${RCX_MAX} bytes)`);
  if (rcx.length < 12 || String.fromCharCode(...rcx.subarray(0, 4)) !== 'RCXI') {
    throw new Error('not an .rcx file');
  }
  const base = Math.ceil(vmBin.length / 16) * 16;
  const image = new Uint8Array(base + HEADER + rcx.length);
  image.set(vmBin, 0);
  image.set(MAGIC, base);
  image[base + 4] = rcx.length & 0xff;
  image[base + 5] = rcx.length >> 8;
  image.set(rcx, base + HEADER);
  return image;
}

/** What the LED blink count means when the VM program ends. */
export const BLINK_CODES = {
  1: 'program finished',
  2: 'no NQC program in the image',
  3: 'not a valid .rcx program',
  4: 'runtime error (see the simulator for details)',
};

export const SLOT_FILES = { 0: 'robovm_flash1.bin', 1: 'robovm_flash2.bin', 2: 'robovm_ram.bin' };
