# Programs that run on the Robo Interface

This folder contains a small runtime for C programs that run **on** the
fischertechnik Robo Interface (firmware ≥ 1.66), built with GCC instead of
the original Renesas compiler:

| File | Purpose |
|---|---|
| `crt0.S` | startup: saves registers, copies `.data`/`.rodata` to RAM, clears `.bss`, calls `main()`, returns to the firmware |
| `robo.ld.in` | linker script template (program slot address filled in by the Makefile) |
| `robo.h` | transfer area (inputs, outputs, timers at `0x400`) and firmware calls |
| `test_motor.c` | first hardware test: M1 runs until I1 is pressed, then the LED blinks 3× |
| `vm_main.c` | **the NQC VM as a program on the interface** (HAL on the transfer area) |
| `rcxload.c/.h` | finds the NQC program appended to the image and copies it to RAM |
| `simtest.c` | runs the VM + test programs in GDB's M16C simulator (`make test-m16c`) |

## Running NQC programs offline

`make robo` builds `build/robo/robovm_{ram,flash1,flash2}.bin` (~11.5 KB). The
IDE appends the compiled NQC program to it and downloads the result:

```
robovm_<slot>.bin, zero padded to a multiple of 16   (= linker symbol __rcx_area)
"RVM1"  u16 length  u16 0
program.rcx                                          (up to 8 KB)
```

On start, `rcx_from_slot()` copies the program to RAM with `SMOVF` (it lives
above 64 KB) and the VM runs it. When it ends, the red LED shows the result:
1 blink = finished, 2 = no program, 3 = invalid program, 4 + n = runtime
error n (`RVM_ERR_*` in `vm/robovm.h`).

Not available on the interface yet: `SendMessage`/`Message()` (needs the
firmware's message calls), sounds, display, datalog.

## Toolchain

GCC 5.5 + binutils 2.26 for `m32c-elf` (the M16C backend became unreliable
after 2016 and was removed in GCC 16):

```sh
sudo apt install gcc-9 g++-9 texinfo libgmp-dev libmpfr-dev libmpc-dev libreadline-dev
tools/build-m32c-toolchain.sh /opt/m32c     # ~10 minutes
make robo                                   # test program + VM images in build/robo/
make test-m16c                              # VM tests in the M16C simulator
```

The script also builds GDB 12.1's M16C simulator (`m32c-elf-run`), used by
`make test-m16c` to run the cross-compiled VM against the same expected
traces as the PC and browser builds.

Compiler flags: `-mcpu=m16c -Os -ffreestanding -fno-jump-tables -nostdlib`,
linked with `-lgcc`. Data pointers are 16 bit, so all data – including
constants – lives in RAM below 64 KB; the startup code copies it there.
Jump tables are disabled because they would hold 16 bit code addresses
while the code runs above 64 KB.

## Memory map

| Area | Address |
|---|---|
| transfer area (firmware ↔ program) | `0x00400 – 0x005FF` |
| RAM for the program's data | `0x04000 – 0x0FFFF` |
| program in RAM slot | `0x50100 – 0x701FF` |
| program in flash 1 / flash 2 | `0x80100 – 0x9FFFF` / `0xA0100 – 0xBFFFF` |

The firmware calls the program at slot base + `0x100`. The startup code
switches to its own 1 KB stack (the firmware's has only about 450 bytes free)
and switches back before returning; the value returned by `main()` is shown
by blinking the red LED.

## Upload

The `.bin` file (bytes from slot base + `0x100`) is sent with the same USB
commands that libroboint's `DownloadFtProgram()` uses: 128 byte packets,
each with a CRC-16/CCITT. The browser IDE does this over WebUSB
("Program on the interface"); it uses the RAM slot, which is cleared when the
interface is switched off, so a broken program can't do lasting harm.

## Testing on the interface without a person

The PC can't read the interface's memory, and online mode (inputs over the
interrupt endpoint) doesn't answer while a program runs. What always works
are the control requests: start, stop, status, program name. The stop
request answers `0x01` if a program was running and `0xEC` if not, and a
program that returns 0 is reported as ended within 50 ms. That is a
reliable 1-bit channel (0 errors in 140 trials), and `report.h` builds a
readback on it:

* the test program and a reader are one image; after a download the first
  start runs the test, which stores its results in the RAM slot behind the
  program (`0x60000`) – that area survives restarts, a download clears it
* every later start reports the next bit: it ends at once for a 1 and runs
  until stopped for a 0; length, data and a check (sum, xor) are read this
  way, about 0.25 s per bit

```sh
tools/m32c-make.sh robo           # GCC for the M16C in Docker (built on first use)
tools/m32c-make.sh build/robo/diag_store_test_ram.bin
cd tools/robo-usb && npm install
node readback.mjs ../../build/robo/diag_store_test_ram.bin   # a5 3c 01 80 ff 00 5a
```

Findings on hardware (firmware 1.66+, December 2026):

| Question | Result |
|---|---|
| near RAM `0x4000–0xFFFF` | is RAM, but cleared when a program starts |
| RAM slot behind the program (`0x60000`) | survives restarts, cleared by a download |
| online mode while a program runs | no answer, also when the program calls the firmware's delay |
| program name (request `0xFA`) while running | readable; the firmware keeps several copies and checks them – changing all copies makes it answer `0xFB` |
| reversing a running motor directly | the interface restarts (current spike): `ta_motor()` pauses first |
| Prog button while a program runs | the firmware doesn't stop the program; Port does show up in the transfer area |
| GCC 5.5 `__far` | emits LDE/STE the wrong way round: use `far_read8()`/`far_write8()` from `robo.h` |
