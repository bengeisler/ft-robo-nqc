# ft-robo-nqc

Program the **fischertechnik Robo Interface** (2004, item 93293) with
[NQC – Not Quite C](https://github.com/BrickBot/nqc), the classic language
for the LEGO RCX, and run the programs **offline on the interface**.

```
your.nqc ──► NQC (-TRCX2) ──► program.rcx ──► Robo VM ──► motors / inputs
             (PC or browser)   RCX 2.0 bytecode   (C, on the interface,
                                                   in the browser, on a PC)
```

NQC compiles to the bytecode of the LEGO RCX 2.0 firmware. This project
implements that bytecode as a small virtual machine in portable C89, so the
same interpreter runs

* **on the Robo Interface** as a user program (planned, see [roadmap](#roadmap)),
* **in the browser** as WebAssembly: an IDE with a simulated interface,
* **on a PC** as a command-line simulator used by the test suite.

The firmware of the interface is not replaced.

## Status

| Part | State |
|---|---|
| VM: tasks, subroutines, variables, arrays, timers, counters, motors, sensors, messages | done, tested |
| VM: events (`monitor`/`catch`) and access control (`acquire`, priorities) | done, tested |
| Simulator (`robosim`) + test suite, native and WebAssembly builds checked against the same traces | done |
| Browser IDE: compile NQC, run on a simulated interface | done |
| Browser IDE: run on the **real interface over USB** (online mode, WebUSB) | done, needs a hardware test |
| VS Code extension ([vscode/](vscode/)): highlighting, errors, simulator, online mode, download | done, needs a hardware test (macOS) |
| GCC toolchain + runtime for programs on the interface ([robo/](robo/)) | done, tested on hardware |
| Upload to the interface over USB (WebUSB in the IDE) | done, tested on hardware |
| VM running on the interface (offline NQC programs) | done, tested in the M16C simulator; hardware test pending |
| Messages PC ↔ program on the interface | next |
| Ext connector (I/O extension bus) reverse engineering | later |

## Quick start

Requirements: a C compiler, `make`, `git`, `flex` and `bison` (to build NQC),
optionally `clang` (WebAssembly VM), `node` and [emscripten](https://emscripten.org)
(NQC in the browser).

```sh
make test            # builds the simulator and a patched NQC, runs all tests
make serve           # browser IDE on http://localhost:8000 (after: make web-nqc)
```

Run a program in the simulator:

```sh
build/nqc -TRCX2 -Inqc/ -Oprog.rcx examples/02_bumper_robot.nqc
build/robosim -t 5000 -s my_inputs.txt prog.rcx
```

`robosim` prints every observable change (`1250 M1 fwd 7`, `1300 send 42`, …).
Input scripts set inputs over time – see the header of
[sim/robosim.c](sim/robosim.c) and the `tests/*.script` files.

## Running on your interface (online mode)

Open the IDE in **Chrome or Edge**, connect the Robo Interface by USB, switch it
on and click **Connect Robo Interface (USB)**. The IDE shows the firmware
version and the programs stored on the interface. From then on, *Compile &
run* runs the program in the browser but drives the real motors and reads the
real inputs – like ROBO Pro's online mode. Stop or disconnect switches all
motors off. If a motor turns the wrong way, tick *swap motor direction*.

* macOS, ChromeOS: works without a driver.
* Windows: the fischertechnik driver blocks WebUSB; switch the device to
  WinUSB with [Zadig](https://zadig.akeo.ie/) (ROBO Pro can't use it then).
* Linux: allow access with a udev rule for vendor `146a`.
* Close ROBO Pro and other programs that use the interface.

The USB protocol is reimplemented from
[libroboint](https://gitlab.com/Humpelstilzchen/libroboint).

## Writing programs

Start every program with `#include "robo.nqh"` and compile for the RCX 2.0
target (`-TRCX2`). The whole NQC RCX 2.0 API works; [nqc/robo.nqh](nqc/robo.nqh)
adds the Robo Interface's extra ports:

| NQC | Robo Interface |
|---|---|
| `OUT_A` … `OUT_D` (also `M1` … `M4`) | motor outputs M1 … M4, power 0 … 7 |
| `SENSOR_1` … `SENSOR_8` (also `I1` … `I8`) | digital inputs I1 … I8 – `1` = switch closed |
| `INPUT_AX`, `INPUT_AY` | analog resistance inputs, raw 0 … 1023 |
| `INPUT_A1`, `INPUT_A2` | analog voltage inputs, raw 0 … 1023 |
| `INPUT_D1`, `INPUT_D2` | distance sensor inputs, raw 0 … 1023 |
| `Message()` / `SendMessage()` | messages from / to the PC (USB instead of infrared) |

```c
#include "robo.nqh"

task main()
{
    until (SENSOR_1 == 1);      // wait for a switch on I1
    OnFwd(OUT_A);               // M1 forward
    Wait(200);                  // 2 s
    Off(OUT_A);
}
```

Differences from a LEGO RCX: I1–I8 start as touch sensors, so no
`SetSensor()` is needed; when a program ends, all outputs are switched off;
there is no display or speaker on the interface (`SetUserDisplay()`,
`PlayTone()` etc. are reported to the PC/simulator instead). Details:
[docs/vm.md](docs/vm.md).

More examples: [examples/](examples/).

## Repository layout

```
vm/         the virtual machine (C89, no dynamic memory, ~1.7 KB RAM)
robo/       runtime for C programs on the interface (GCC, startup, linker script)
tools/      build script for the M16C GCC toolchain
sim/        robosim – PC simulator / test runner
web/        browser IDE + WebAssembly bindings of the VM
vscode/     VS Code extension (uses the compiler, VM and USB code from above)
nqc/        robo.nqh and patches for the NQC compiler
tests/      NQC test programs with expected traces
examples/   example programs (also shown in the IDE)
docs/       VM reference and hardware notes
```

## Roadmap

1. **Port the VM to the Robo Interface.** A C user program for the interface
   (Renesas M16C, compiled with the Renesas/Knobloch C kit) that implements
   the `rvm_hal_*` functions on top of the firmware's transfer area and calls
   `rvm_run()` periodically. Open questions are listed in
   [docs/hardware.md](docs/hardware.md).
2. **Upload programs over USB** without reflashing: the VM receives `.rcx`
   files through the firmware's PC↔program message channel. Uploader as
   WebUSB in the IDE and as a CLI.
3. **Ext connector:** sniff the ROBO I/O Extension bus and emulate an
   extension with a microcontroller (e.g. a Raspberry Pi Pico in Rust).

## Licenses

This project: MIT (see [LICENSE](LICENSE)). NQC is © David Baum, John Hansen
and contributors under the Mozilla Public License 2.0; it is built from
source, the patches in [nqc/patches](nqc/patches) are under the MPL 2.0 as well.
fischertechnik and LEGO are trademarks of their owners; this project is not
affiliated with them.
