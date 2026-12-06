# Robo Interface: hardware notes and port plan

## The interface

* CPU: Renesas M16C/62 core, type **M30245** – 128 KB flash, 10 KB RAM,
  16 MHz, USB function controller on chip.
* Up to three downloaded programs (two in flash, one in RAM), selected with
  the *Prog* button. Programs can be written in C with the Renesas C kit
  that Knobloch GmbH made for fischertechnik ("Instructions for Use of the
  Renesas C Compiler for the Robo Interface", 2006).
* Firmware ≥ 1.66; the firmware offers a *transfer area* (inputs, outputs,
  timers) and a message exchange between a PC program and the program
  running on the interface.
* Connectors: M1–M4 (or O1–O8), I1–I8, AX/AY, A1/A2, D1/D2, 26-pin strip with
  all I/O, 10-pin *Ext* plug for the ROBO I/O Extension, RF Data Link slot,
  USB, RS-232, IR receiver.

## Port of the VM (phase 2)

The VM runs as a normal C user program; the firmware stays untouched.

```c
static rvm_t vm;

void main(void)                       /* Renesas C entry point */
{
    rvm_init(&vm);
    if (rvm_load(&vm, PROGRAM_IN_FLASH, PROGRAM_SIZE) == RVM_OK)
        rvm_start(&vm, now_ms());
    for (;;) {
        rvm_run(&vm, now_ms(), 50);
        /* handle messages from the PC: program upload, start/stop, msg */
        /* leave when the user presses the Prog button */
    }
}
```

HAL mapping (to be confirmed against the C kit headers):

| HAL | Robo Interface |
|---|---|
| `rvm_hal_motor(i, state, power)` | transfer area: output pair O(2i+1)/O(2i+2), PWM 0..7 |
| `rvm_hal_input(0..7)` | digital inputs: closed → 0, open → 1023 |
| `rvm_hal_input(8..13)` | AX, AY (0–5.5 kΩ), A1, A2 (0–10 V), D1, D2 – scaled to 0..1023 |
| `rvm_hal_send_message` | firmware message to the PC |
| time | firmware timer / 1 ms tick |

### Open questions

1. **C kit:** names and layout of the transfer area and the message API.
   Sources: the Knobloch PDF above, the `RoboFish`/`RunRenesas` examples on
   ftcommunity.de, the "Graphical LCD interface" project (written in C,
   communicates through the transfer area).
2. **Memory:** how much of the 10 KB RAM and of the flash program slot a
   user program may use. The VM needs about 1.7 KB of RAM plus stack; the
   limits in `robovm.h` (`RVM_MAX_TASKS` …) can be lowered.
3. **Program storage:** the VM in program slot 1 (flash) and the bytecode
   either linked in (simple, needs the C kit for every program) or written
   to a reserved flash area by the VM itself (needs the M16C flash rewrite
   procedure – possible risk; data flash or RAM slot as alternatives).
4. **Upload channel:** use the firmware's PC↔program messages to transfer a
   `.rcx` file in chunks; protocol to be defined once (1) is known.
5. **Compiler:** the original Renesas toolchain (Windows). GCC's `m32c`
   backend was removed from GCC and has been unreliable since 2016.

### USB

The interface is a vendor-specific USB device, so WebUSB can talk to it
(Chrome/Edge). On Windows the fischertechnik driver claims the device; for
WebUSB it must be switched to WinUSB (e.g. with Zadig). On Linux a udev rule
is needed. The PC side protocol is implemented in
[libroboint](https://gitlab.com/Humpelstilzchen/libroboint).

## Ext connector (phase 3)

The 10-pin *Ext* plug connects the ROBO I/O Extension (4 motors, 8 digital
inputs, 1 analog input each). The bus protocol is not documented. Plan:
record it with a logic analyzer (sigrok/PulseView) while an extension is
connected, then emulate an extension with a microcontroller so that extra
sensors/actuators appear to the firmware as extension I/O.
