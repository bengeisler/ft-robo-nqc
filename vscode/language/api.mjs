// api.mjs - the NQC API for the Robo Interface: one list for completion,
// hover and syntax highlighting (scripts/build.mjs puts the names into the
// grammar). tests check every entry against the compiler.
//
// One entry per line:  signature | description
// "~" at the start of a description: only visible in the simulator and in
// online mode, a program running on the interface itself has no such output.
//
// SPDX-License-Identifier: MIT

const FUNCTIONS = `
On(outputs) | Switch outputs on, with the direction and power set before.
Off(outputs) | Switch outputs off (brake).
Float(outputs) | Switch outputs off and let the motors coast.
Fwd(outputs) | Set the direction to forward; doesn't switch the outputs on.
Rev(outputs) | Set the direction to reverse; doesn't switch the outputs on.
Toggle(outputs) | Change the direction of the outputs.
OnFwd(outputs) | Switch outputs on, forward.
OnRev(outputs) | Switch outputs on, in reverse.
OnFor(outputs, ticks) | Switch outputs on for a time in 1/100 s, then off. The task waits meanwhile.
SetPower(outputs, power) | Set the power of outputs, 0 (lowest) to 7 (full).
SetOutput(outputs, mode) | Set the output mode: \`OUT_ON\`, \`OUT_OFF\` or \`OUT_FLOAT\`.
SetDirection(outputs, direction) | Set the direction: \`OUT_FWD\`, \`OUT_REV\` or \`OUT_TOGGLE\`.
OutputStatus(n) | Current setting of output n (0 to 3).
Wait(ticks) | Let the task sleep for a time in 1/100 s: \`Wait(100)\` is one second.
until(condition) | Wait until the condition is true, e.g. \`until (SENSOR_1 == 1);\`
StopAllTasks() | Stop all tasks: the program ends and all outputs are switched off.
Random(n) | Random number from 0 to n.
SetRandomSeed(value) | Set the start value of the random numbers.
SetSensor(sensor, config) | Set type and mode of a sensor, e.g. \`SetSensor(SENSOR_1, SENSOR_PULSE)\`. I1 to I8 are switches already when the program starts.
SetSensorType(sensor, type) | Set the type of a sensor (\`SENSOR_TYPE_...\`).
SetSensorMode(sensor, mode) | Set the mode of a sensor (\`SENSOR_MODE_...\`).
ClearSensor(sensor) | Set the value of a pulse, edge or rotation counter to 0.
SensorValue(n) | Value of input n: 0 to 7 are I1 to I8, 8 to 13 are AX, AY, A1, A2, D1, D2.
SensorValueRaw(n) | Raw value of input n, 0 to 1023. A closed switch reads 0.
SensorValueBool(n) | Value of input n as 0 or 1.
SensorType(n) | Type of input n.
SensorMode(n) | Mode of input n.
Timer(n) | Value of timer n (0 to 3) in 1/10 s.
FastTimer(n) | Value of timer n (0 to 3) in 1/100 s.
ClearTimer(n) | Set timer n (0 to 3) to 0.
SetTimer(n, value) | Set timer n (0 to 3) to a value in 1/10 s.
Counter(n) | Value of counter n (0 to 2).
IncCounter(n) | Add 1 to counter n (0 to 2).
DecCounter(n) | Subtract 1 from counter n (0 to 2).
ClearCounter(n) | Set counter n (0 to 2) to 0.
SetEvent(event, source, type) | Define event 0 to 15 for \`monitor\`. Sources: SENSOR_1 to SENSOR_3, timers, counters, Message(). For the other inputs use \`SetRoboEvent\`.
SetRoboEvent(event, source, type) | Like \`SetEvent\`, for all inputs of the Robo Interface: source is \`EVENT_SRC_I1\` to \`EVENT_SRC_D2\`.
ClearEvent(event) | Remove the definition of an event.
ClearAllEvents() | Remove the definitions of all events.
EVENT_MASK(event) | Mask of an event for \`monitor\` and \`catch\`; join several with \`|\`.
Event(mask) | Trigger events from the program.
ActiveEvents(task) | Events that have fired for a task.
CurrentEvents() | Events that have fired for the current task.
EventState(event) | State of an event.
SetUpperLimit(event, limit) | Limit above which an event counts as high.
SetLowerLimit(event, limit) | Limit below which an event counts as low.
SetHysteresis(event, value) | Hysteresis for the limits of an event.
SetClickTime(event, ticks) | Longest time of a click, in 1/100 s.
SetClickCounter(event, value) | Set the click counter of an event.
UpperLimit(event) | Upper limit of an event.
LowerLimit(event) | Lower limit of an event.
Hysteresis(event) | Hysteresis of an event.
ClickTime(event) | Click time of an event, in 1/100 s.
ClickCounter(event) | Click counter of an event.
SetPriority(priority) | Priority of the task for \`acquire\`, 0 to 255; lower numbers win.
Message() | ~Last message from the PC, 0 if there is none.
ClearMessage() | ~Set the message to 0, so that a new one can be recognised.
SendMessage(value) | ~Send a message (0 to 255) to the PC.
SetMessage(value) | Set the value of \`Message()\` from the program.
SetUserDisplay(value, decimals) | ~Show a value. The Robo Interface has no display: it appears in the log.
PlaySound(sound) | ~Play one of the sounds \`SOUND_CLICK\` to \`SOUND_FAST_UP\`.
PlayTone(frequency, ticks) | ~Play a tone: frequency in Hz, duration in 1/100 s.
CreateDatalog(size) | ~Create a data log with room for size values.
AddToDatalog(value) | ~Add a value to the data log.
Watch() | Time of the system clock in minutes.
SetWatch(hours, minutes) | Set the system clock.
`;

const KEYWORDS = `
task | Define a task. The program starts with \`task main()\`; up to 10 tasks run at the same time.
sub | Define a subroutine without parameters (at most 8). It exists once in memory.
void | Define an inline function: \`void name(int a, int &b)\`. Its code is copied to every call.
int | 16 bit integer, -32768 to 32767. The only variable type.
const | Constant parameter of an inline function.
start | Start a task: \`start name;\`
stop | Stop a task: \`stop name;\`
if | \`if (condition) ... else ...\`
else | Other branch of an \`if\`.
while | Repeat while the condition is true.
do | \`do ... while (condition);\`
for | \`for (init; condition; step) ...\`
repeat | Repeat a number of times: \`repeat (10) ...\`
switch | Choose a \`case\` by a value.
case | One value of a \`switch\`.
default | Branch of a \`switch\` for all other values.
break | Leave a loop or \`switch\`.
continue | Go on with the next round of a loop.
return | Leave a function or subroutine.
goto | Jump to a label.
monitor | Run a block until an event fires: \`monitor (EVENT_MASK(1)) { ... } catch { ... }\`
acquire | Get control of outputs for a block: \`acquire (ACQUIRE_OUT_A) { ... } catch { ... }\`
catch | Runs when an event of \`monitor\` fires or \`acquire\` loses control.
asm | Raw bytecode.
abs | Absolute value: \`abs(x)\`
sign | Sign of a value: -1, 0 or 1.
true | 1
false | 0
`;

const CONSTANTS = `
OUT_A | Motor output M1.
OUT_B | Motor output M2.
OUT_C | Motor output M3.
OUT_D | Motor output M4.
OUT_AB OUT_AC OUT_AD OUT_BC OUT_BD OUT_CD OUT_ABC OUT_ABD OUT_ACD OUT_BCD OUT_ABCD | Several motor outputs together (A = M1, B = M2, C = M3, D = M4).
M1 | Motor output M1, same as \`OUT_A\`.
M2 | Motor output M2, same as \`OUT_B\`.
M3 | Motor output M3, same as \`OUT_C\`.
M4 | Motor output M4, same as \`OUT_D\`.
OUT_ON OUT_OFF OUT_FLOAT | Output mode for \`SetOutput\`.
OUT_FWD OUT_REV OUT_TOGGLE | Direction for \`SetDirection\`.
OUT_LOW | Lowest power, 0.
OUT_HALF | Half power, 3.
OUT_FULL | Full power, 7.
SENSOR_1 SENSOR_2 SENSOR_3 SENSOR_4 SENSOR_5 SENSOR_6 SENSOR_7 SENSOR_8 | Digital input of the same number (I1 to I8): 1 = switch closed.
I1 I2 I3 I4 I5 I6 I7 I8 | Digital input, same as \`SENSOR_1\` to \`SENSOR_8\`: 1 = switch closed.
S1 S2 S3 S4 S5 S6 S7 S8 | Number of a digital input for \`SensorValue(n)\`.
INPUT_AX INPUT_AY | Analog resistance input, raw 0 to 1023.
INPUT_A1 INPUT_A2 | Analog voltage input, raw 0 to 1023.
INPUT_D1 INPUT_D2 | Input for a distance sensor, raw 0 to 1023.
SENSOR_TOUCH | Sensor config: switch, 0 or 1.
SENSOR_PULSE | Sensor config: counts complete presses of a switch.
SENSOR_EDGE | Sensor config: counts every change of a switch.
SENSOR_LIGHT | Sensor config: light in percent.
SENSOR_ROTATION | Sensor config: LEGO rotation sensor.
SENSOR_CELSIUS SENSOR_FAHRENHEIT | Sensor config: temperature in 1/10 degree.
SENSOR_TYPE_NONE SENSOR_TYPE_TOUCH SENSOR_TYPE_TEMPERATURE SENSOR_TYPE_LIGHT SENSOR_TYPE_ROTATION | Type for \`SetSensorType\`.
SENSOR_MODE_RAW SENSOR_MODE_BOOL SENSOR_MODE_EDGE SENSOR_MODE_PULSE SENSOR_MODE_PERCENT SENSOR_MODE_CELSIUS SENSOR_MODE_FAHRENHEIT SENSOR_MODE_ROTATION | Mode for \`SetSensorMode\`.
EVENT_TYPE_PRESSED | Event: a switch closes.
EVENT_TYPE_RELEASED | Event: a switch opens.
EVENT_TYPE_PULSE | Event: a switch is pressed and released.
EVENT_TYPE_EDGE | Event: a switch changes.
EVENT_TYPE_LOW | Event: the value falls below the lower limit.
EVENT_TYPE_NORMAL | Event: the value gets between the limits.
EVENT_TYPE_HIGH | Event: the value rises above the upper limit.
EVENT_TYPE_CLICK | Event: from low to high and back within the click time.
EVENT_TYPE_DOUBLECLICK | Event: two clicks within the click time.
EVENT_TYPE_MESSAGE | Event: a message arrives.
EVENT_SRC_I1 EVENT_SRC_I2 EVENT_SRC_I3 EVENT_SRC_I4 EVENT_SRC_I5 EVENT_SRC_I6 EVENT_SRC_I7 EVENT_SRC_I8 EVENT_SRC_AX EVENT_SRC_AY EVENT_SRC_A1 EVENT_SRC_A2 EVENT_SRC_D1 EVENT_SRC_D2 | Input as source for \`SetRoboEvent\`.
ACQUIRE_OUT_A ACQUIRE_OUT_B ACQUIRE_OUT_C ACQUIRE_SOUND ACQUIRE_USER_1 ACQUIRE_USER_2 ACQUIRE_USER_3 ACQUIRE_USER_4 | Resource for \`acquire\`; join several with \`+\`.
SOUND_CLICK SOUND_DOUBLE_BEEP SOUND_DOWN SOUND_UP SOUND_LOW_BEEP SOUND_FAST_UP | Sound for \`PlaySound\`.
`;

const OFFLINE_NOTE = 'Works in the simulator and in online mode; not available yet in programs on the interface.';

function parse(text, kind) {
  const entries = [];
  for (const line of text.trim().split('\n')) {
    const cut = line.indexOf(' | ');
    const left = line.slice(0, cut);
    let doc = line.slice(cut + 3);
    if (doc.startsWith('~')) doc = `${doc.slice(1)}\n\n${OFFLINE_NOTE}`;
    if (kind === 'function') {
      const [, name, args] = left.match(/^(\w+)\((.*)\)$/);
      entries.push({ name, kind, doc, signature: left, params: args ? args.split(', ') : [] });
    } else {
      for (const name of left.split(' ')) entries.push({ name, kind, doc, signature: name, params: [] });
    }
  }
  return entries;
}

export const API = [
  ...parse(FUNCTIONS, 'function'),
  ...parse(KEYWORDS, 'keyword'),
  ...parse(CONSTANTS, 'constant'),
];
export const API_BY_NAME = new Map(API.map((e) => [e.name, e]));
