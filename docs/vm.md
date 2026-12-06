# The Robo VM

The VM ([vm/robovm.c](../vm/robovm.c)) executes the RCX 2.0 bytecode that
`nqc -TRCX2` writes into `.rcx` files. Opcode numbers and argument encodings
follow NQC's own disassembler (`rcxlib/RCX_Disasm.cpp`).

## Program file (`.rcx`, "RCXI")

```
header   "RCXI"  u16 version (≤ 0x0102)  u16 fragments  u16 symbols  u8 target  u8 0
fragment u8 type (0 task, 1 subroutine)  u8 number  u16 length  bytecode…  (padded to 4)
symbols  (names of tasks, subroutines, variables – ignored by the VM, used by the IDE)
```

All values are little endian. The VM uses the image in place (no copy), so on
the interface it can live in flash.

## Execution model

* Up to 10 tasks and 8 subroutines. `rvm_run(now, budget)` executes up to
  `budget` instructions, **one instruction per runnable task per round**
  (round robin), so busy loops don't starve other tasks.
* `Wait()` puts a task to sleep until a wake-up time; `rvm_idle_ms()` tells
  the caller how long it may sleep.
* 32 global variables (`var[0..31]`) and 16 task-local variables
  (`var[32..47]`) per task, 16 bit signed with wrap-around.
* Inputs are sampled and events evaluated once per `rvm_run()` call.
* The program ends when no task is running; then all outputs float.
* Errors (unsupported opcode, bad index, …) stop the program; `vm.error`,
  `error_task`, `error_pc` and `error_op` tell what happened.

## Supported instructions

| Opcode | NQC | Notes |
|---|---|---|
| `21` out, `e1` dir, `13` pwr | `On/Off/Float`, `Fwd/Rev/Toggle`, `SetPower` | 4 outputs (mask bit 3 = `OUT_D`) |
| `32` sent, `42` senm, `d1` senz | `SetSensorType/Mode`, `ClearSensor` | 14 inputs, see below |
| `43` wait | `Wait` | 10 ms units |
| `14 24 34 44 54 64 74 84 94` | `=  +=  -=  /=  *=  sign  abs  &=  |=` | division by 0 leaves the variable unchanged |
| `05` set | assignments to timers, counters, sensor type/mode, event parameters, arrays (indirect) | |
| `27` jmp, `72` jmpl, `85` chk, `95` chkl | control flow | |
| `f2` / `f3` decvjn(l), `82 37 92` loop counter | `repeat` | |
| `71` start, `81` stop, `50` stop all | `start`, `stop`, `StopAllTasks` | |
| `17` calls, `f6` rets | `sub` calls | 2 levels |
| `a1` tmrz, `22` setw | `ClearTimer`, `SetWatch` | 4 timers |
| `97 a7 b7` | `IncCounter`, `DecCounter`, `ClearCounter` | 3 counters |
| `90` msgz, `f7`, `b2` msg | `ClearMessage`, `SetMessage`, `SendMessage` | messages to/from the PC |
| `93` sete, `06` dele, `03` event | `SetEvent`, `ClearAllEvents`, `Event` | 16 events |
| `b4 b5` mone(l), `b0` monex | `monitor … catch` | 4 levels |
| `73` monal, `a0` monax, `d7` setp | `acquire … catch`, `SetPriority` | 8 resources |
| `23 51 02` | `PlayTone`, `PlaySound` | forwarded to the HAL |
| `e5` disp | `SetUserDisplay` | value forwarded to the HAL when executed |
| `52 62` | `CreateDatalog`, `AddToDatalog` | forwarded to the HAL |
| `33 31 b1 c2 04 80 d0 e0 77 67 a3` | display/IR/sleep/sound control | accepted, no effect |
| `60` | `SetSleepTime(0)`/power off | stops the program |

Anything else stops the program with "unsupported opcode".

## Value sources

| Type | Source | Notes |
|---|---|---|
| 0 | variable | |
| 1 / 26 | `Timer(n)` / `FastTimer(n)` | 100 ms / 10 ms, writable |
| 2 | constant | |
| 3 | output status | `power | 0x08 (forward) | mode` |
| 4 | `Random(n)` | 0 … n |
| 8 | program number | always 1 |
| 9 / 10 / 11 / 12 / 13 | sensor value / type / mode / raw / boolean | |
| 14 | `Watch()` | minutes |
| 15 | `Message()` | |
| 21 | `Counter(n)` | |
| 23 | `ActiveEvents(task)` | 10 = current task |
| 25, 27–31 | event state, click counter, limits, hysteresis, click time | |
| 34 / 35 | battery (fixed 9000 mV) / firmware version | |
| 36 | indirect variable (arrays) | |

## Inputs

| Index | NQC | Default |
|---|---|---|
| 0 … 7 | `SENSOR_1` … `SENSOR_8` (I1 … I8) | type switch, mode boolean |
| 8 … 13 | `INPUT_AX`, `INPUT_AY`, `INPUT_A1`, `INPUT_A2`, `INPUT_D1`, `INPUT_D2` | raw |

The HAL delivers raw values 0 … 1023; a closed switch reads as 0, an open one
as 1023 (the RCX convention). Sensor modes follow the RCX: boolean with
thresholds 460/562, edge and pulse counters, percent, Celsius/Fahrenheit
(tenths of a degree).

## Events

Event sources (`SetEvent(e, source, type)`): 0–2 `SENSOR_1..3`, 3–6 timers,
7 `Message()`, 8–10 counters, and as Robo extension (via `SetRoboEvent`)
11–15 = I4–I8, 16–21 = AX … D2. Types: pressed, released, pulse, edge, low,
normal, high (with limits and hysteresis), click, double click, message.
Fast change is accepted but never fires. A switch that is already closed when
the event is defined doesn't fire *pressed*.

## Hardware abstraction

A platform implements the functions at the end of
[vm/robovm.h](../vm/robovm.h): `rvm_hal_motor`, `rvm_hal_input`,
`rvm_hal_send_message`, `rvm_hal_tone`, `rvm_hal_sound`, `rvm_hal_display`,
`rvm_hal_datalog_create`, `rvm_hal_datalog_add`. Implementations:
[sim/robosim.c](../sim/robosim.c) (PC) and [web/wasm_api.c](../web/wasm_api.c)
(browser).

## Portability

The VM is C89 without `//` comments, mixed declarations, `stdint.h`
(`-DRVM_NO_STDINT`), the C library or dynamic memory, because the M16C's C
compilers are old and `int` is 16 bit there. `make check-c89` enforces this.
State: about 1.7 KB RAM (`sizeof(rvm_t)` on x86-64), code about 9 KB (x86-64, `-Os`).
