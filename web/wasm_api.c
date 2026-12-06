/*
 * wasm_api.c - WebAssembly bindings for the Robo VM (browser simulator).
 *
 * Built freestanding with clang --target=wasm32 (no emscripten needed).
 * JavaScript writes the .rcx image into rvm_image_buffer(), calls
 * w_load()/w_start() and then w_run() from requestAnimationFrame.
 * Events (messages, display, sounds) are reported through the imported
 * function js_event(kind, a, b).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robovm.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define IMPORT(name) __attribute__((import_module("env"), import_name(#name)))

IMPORT(js_event) extern void js_event(int kind, int a, int b);

enum { EV_SEND = 1, EV_DISPLAY, EV_TONE, EV_SOUND, EV_LOG_CREATE, EV_LOG, EV_MOTOR };

/* clang may emit calls to these even in freestanding mode */
void *memset(void *d, int c, unsigned long n)
{
    unsigned char *p = (unsigned char *)d;
    while (n--) *p++ = (unsigned char)c;
    return d;
}

void *memcpy(void *d, const void *s, unsigned long n)
{
    unsigned char *p = (unsigned char *)d;
    const unsigned char *q = (const unsigned char *)s;
    while (n--) *p++ = *q++;
    return d;
}

static rvm_t vm;
static rvm_u8 image[65535];
static rvm_i16 inputs[RVM_INPUTS];
static rvm_u8 motor_state[RVM_OUTPUTS];
static rvm_u8 motor_power[RVM_OUTPUTS];

/* ---- HAL ---- */

void rvm_hal_motor(rvm_u8 idx, rvm_u8 state, rvm_u8 power)
{
    if (idx < RVM_OUTPUTS) { motor_state[idx] = state; motor_power[idx] = power; }
    js_event(EV_MOTOR, idx, state * 256 + power);
}
rvm_i16 rvm_hal_input(rvm_u8 idx) { return idx < RVM_INPUTS ? inputs[idx] : 1023; }
void rvm_hal_send_message(rvm_u8 m) { js_event(EV_SEND, m, 0); }
void rvm_hal_display(rvm_i16 v) { js_event(EV_DISPLAY, v, 0); }
void rvm_hal_tone(rvm_u16 f, rvm_u8 d) { js_event(EV_TONE, f, d); }
void rvm_hal_sound(rvm_u8 s) { js_event(EV_SOUND, s, 0); }
void rvm_hal_datalog_create(rvm_i16 n) { js_event(EV_LOG_CREATE, n, 0); }
void rvm_hal_datalog_add(rvm_i16 v) { js_event(EV_LOG, v, 0); }

/* ---- exports ---- */

EXPORT(image_buffer) rvm_u8 *w_image_buffer(void) { return image; }
EXPORT(image_capacity) int w_image_capacity(void) { return (int)sizeof(image); }

EXPORT(init) void w_init(void)
{
    int i;
    for (i = 0; i < RVM_INPUTS; i++) inputs[i] = (rvm_i16)(i < 8 ? 1023 : 0);
    rvm_init(&vm);
}

EXPORT(load) int w_load(int len) { return rvm_load(&vm, image, (rvm_u16)len); }
EXPORT(start) int w_start(unsigned now) { return rvm_start(&vm, now); }
EXPORT(stop) void w_stop(void) { rvm_stop(&vm); }
EXPORT(run) int w_run(unsigned now, int budget) { return rvm_run(&vm, now, (rvm_u16)budget); }
EXPORT(message) void w_message(int m) { rvm_receive_message(&vm, (rvm_u8)m); }

EXPORT(set_input) void w_set_input(int idx, int raw)
{
    if (idx >= 0 && idx < RVM_INPUTS) inputs[idx] = (rvm_i16)raw;
}

EXPORT(motor_state) int w_motor_state(int i) { return (i >= 0 && i < RVM_OUTPUTS) ? motor_state[i] : 0; }
EXPORT(motor_power) int w_motor_power(int i) { return (i >= 0 && i < RVM_OUTPUTS) ? motor_power[i] : 0; }
EXPORT(get_var) int w_get_var(int task, int idx) { return rvm_get_var(&vm, (rvm_u8)task, (rvm_u8)idx); }
EXPORT(state) int w_state(void) { return vm.state; }
EXPORT(error) int w_error(void) { return vm.error; }
EXPORT(error_task) int w_error_task(void) { return vm.error_task; }
EXPORT(error_pc) int w_error_pc(void) { return vm.error_pc; }
EXPORT(error_op) int w_error_op(void) { return vm.error_op; }
EXPORT(task_running) int w_task_running(int t) { return (t >= 0 && t < RVM_MAX_TASKS) ? vm.task[t].running : 0; }
EXPORT(input_value) int w_input_value(int i) { return (i >= 0 && i < RVM_INPUTS) ? vm.in[i].raw : 0; }
EXPORT(message_value) int w_message_value(void) { return vm.message; }
