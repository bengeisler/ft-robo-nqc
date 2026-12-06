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

## Toolchain

GCC 5.5 + binutils 2.26 for `m32c-elf` (the M16C backend became unreliable
after 2016 and was removed in GCC 16):

```sh
sudo apt install gcc-9 g++-9 texinfo libgmp-dev libmpfr-dev libmpc-dev
tools/build-m32c-toolchain.sh /opt/m32c     # ~10 minutes
make robo                                   # build/robo/test_motor_ram.{bin,hex}
```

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

The firmware calls the program at slot base + `0x100`, the program uses the
firmware's stack (about 450 bytes free) and the value returned by `main()`
is shown by blinking the red LED.

## Upload

The `.bin` file (bytes from slot base + `0x100`) is sent with the same USB
commands that libroboint's `DownloadFtProgram()` uses: 128 byte packets,
each with a CRC-16/CCITT. The browser IDE does this over WebUSB
("Program on the interface"); it uses the RAM slot, which is cleared when the
interface is switched off, so a broken program can't do lasting harm.
