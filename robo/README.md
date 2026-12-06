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

Online mode (inputs over the interrupt endpoint) doesn't answer while a
program runs, but the control requests always work: start, stop, status,
program name, and `0x30` (read memory, see below). Results of a test
program come back over a 1-bit channel built from start and status:

* the test program and a reader are one image (`report2.h`); after a
  download the first start runs the test, which stores its results in the
  RAM slot behind the program (`0x60000`) – that area survives restarts, a
  download clears it
* every later start reports the next bits by *when* it ends: it takes 3
  bits as a value v and ends after v × 30 ms. The PC never stops it, only
  watches the status, so a program the firmware hasn't called yet can't be
  mistaken for data
* the report goes out over and over as numbered frames with a CRC-16, so a
  wrong bit costs one frame, which is read again; about 94 ms per bit

```sh
tools/m32c-make.sh robo           # GCC for the M16C in Docker (built on first use)
tools/m32c-make.sh "DIAG_FLAGS=-include robo/report2.h" build/robo/diag_store_test_ram.bin
cd tools/robo-usb && npm install
node readback2.mjs ../../build/robo/diag_store_test_ram.bin   # a5 3c 01 80 ff 00 5a
```

The older `report.h`/`readback.mjs` reads one bit per start from the stop
reply (`0x01`: still running, `0xEC`: ended). The firmware calls the
program only ~170 ms after the start request; a stop sent before that
hits a program that hasn't run (3 % of the starts at 150 ms), so it needs
at least 250 ms per bit and loses its place on a single wrong start.

Other tools: `progtest.mjs` (buttons: pins, debouncer and transfer area
in one run), `mem.mjs` (memory over `0x30`), `latency.mjs` (start
timing), `diag_window.c` + `decode_window.py` (which RAM bits change in a
time window, compared between runs).

Findings on hardware (firmware 1.66–1.75, December 2026):

| Question | Result |
|---|---|
| near RAM `0x4000–0xFFFF` | is RAM, but cleared when a program starts; writing it continuously for seconds while USB is busy hung the interface (power cycle) |
| RAM slot behind the program (`0x60000`) | survives restarts, cleared by a download |
| online mode while a program runs | no answer, also when the program calls the firmware's delay |
| program name (request `0xFA`) while running | readable; the firmware keeps several copies and checks them – changing all copies makes it answer `0xFB` |
| reversing a running motor directly | the interface restarts (current spike): `ta_motor()` pauses first |
| Prog button while a program runs | the firmware ends the program by itself on a click (also robovm, tested from the IDE). On a worn button only a deep press closes the contact – that's why it looked like Prog never worked |
| Port button while a program runs | shows in the transfer area (`0x40F` bit 1); no effect on the program |
| GCC 5.5 `__far` | emits LDE/STE the wrong way round: use `far_read8()`/`far_write8()` from `robo.h` |
| GCC 5.5 `-Os` | cross-jumping can put a flag-changing `mov` between a compare and its jump: built with `-fno-crossjumping` |

## What the firmware does (from its code)

USB request `0x30` reads the interface's memory: 64 bytes from a 20 bit
address (wValue = low 16 bits, wIndex = the rest). The firmware allows
`0x00400–0xBFFFF` (internal RAM, external RAM, the program slots) and
answers zeros for the CPU's registers and for its own code.
`tools/robo-usb/mem.mjs` uses it; it is much faster than the 1-bit
readback. The firmware itself (`0xE0000–0xFFFFF`) can be read with
`robo/diag_romdump.c` + `tools/robo-usb/romdump.mjs`: the program copies
it to the RAM slot, the PC reads it from there. Disassembler:
`m32c-elf-objdump -D -b binary -m m32c:m16c --adjust-vma=0xe0000`.

Read from the code of firmware 1.75.00.04 this way (the buttons are
confirmed on hardware, the rest isn't tested):

| What | Where |
|---|---|
| buttons | CPU pins P9.3 (Prog) and P4.5 (Port), low = pressed; sampled every 10 ms, 5 equal samples count. State in RAM `0x233F` and in the transfer area at `0x40F` (bit 0 Prog, bit 1 Port) |
| Prog while a program runs | every 100 ms the timer interrupt (code at `0xE3602`) ends the program – the same way as the USB stop – after a Prog click (released after 50–490 ms) or when Prog is held for 0.8 s (confirmed: a deep press stopped the program on release) |
| IR receiver | pin P8.2, interrupt on both edges; state in RAM `0x149C–0x14B7`: `0x14A0` = ms since the last edge (stops at 250), `0x14A3/0x14A5` = timer values of the last two edges, `0x14B7` = decoded key (copied to the transfer area at `0x40E`). |
| program start | checks the header at slot base (CRC over the image, hence ~11 ms per KB), clears RAM `0x4000–0xFFFF` and `0x0600–0x11FF`, saves its registers, calls the program; `0x20CD` = 1 while it runs |
| calls for programs | `JSRS #n` goes through a table at `0xFBE00 + 4·(126 − n)` |
| USB request `0x31` | writes one byte (address as for `0x30`, value in the high byte of wIndex) to `0x00400–0x7FFFF`; not used here |

The firmware update files of ROBO Pro (`RoboIf_Ver_*.FW1`) hold the same
image: after a prefix, `0xE0000–0xFBFFF` follows with every byte XORed
with a counter, then `0xFC000–0xFFFFF` (the boot block) as it is.
