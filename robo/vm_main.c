/*
 * vm_main.c - the Robo VM as a program on the fischertechnik Robo Interface.
 *
 * Runs the NQC program appended to this image (see rcxload.h) until it
 * ends. The value returned to the firmware is shown by the red LED:
 *   1 blink      program finished
 *   2 blinks     no NQC program appended
 *   3 blinks     the appended program is not a valid .rcx
 *   4 + n        runtime error n (see RVM_ERR_* in robovm.h)
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "rcxload.h"
#include "robovm.h"

#ifndef RCX_MAX
#define RCX_MAX 8192
#endif

static rvm_t vm;
static rvm_u8 program[RCX_MAX];

/* ---- time: 32 bit milliseconds from the firmware's 16 bit timer ---- */

static rvm_u16 last_tick;
static rvm_u32 now_ms;

static rvm_u32 clock_ms(void)
{
    rvm_u16 t = TA_TIMER_1MS;
    now_ms += (rvm_u16)(t - last_tick);
    last_tick = t;
    return now_ms;
}

/* ---- hardware abstraction for the VM ---- */

void rvm_hal_motor(rvm_u8 idx, rvm_u8 state, rvm_u8 power)
{
    rvm_u8 shift, bits = 0, m;
    if (idx > 3) return;
    shift = (rvm_u8)(idx * 2);
    /* same direction convention as the IDE's online mode (fwd = "A") */
    if (state == RVM_MOTOR_FWD) bits = MOTOR_A;
    else if (state == RVM_MOTOR_REV) bits = MOTOR_B;
    TA_MPWM(shift) = power;
    TA_MPWM(shift + 1) = power;
    m = TA_M_MAIN;
    m = (rvm_u8)((m & ~(3u << shift)) | (rvm_u8)(bits << shift));
    TA_M_MAIN = m;
    TA_MPWM_UPDATE = 2;
}

rvm_i16 rvm_hal_input(rvm_u8 idx)
{
    if (idx < 8) return (TA_E_MAIN & (1u << idx)) ? 0 : 1023;  /* closed -> 0 */
    switch (idx) {
    case RVM_IN_AX: return (rvm_i16)TA_AX;
    case RVM_IN_AY: return (rvm_i16)TA_AY;
    case RVM_IN_A1: return (rvm_i16)TA_A1;
    case RVM_IN_A2: return (rvm_i16)TA_A2;
    case RVM_IN_D1: return (rvm_i16)TA_D1;
    case RVM_IN_D2: return (rvm_i16)TA_D2;
    }
    return 0;
}

/* not available on the interface yet */
void rvm_hal_send_message(rvm_u8 m) { (void)m; }
void rvm_hal_tone(rvm_u16 f, rvm_u8 d) { (void)f; (void)d; }
void rvm_hal_sound(rvm_u8 s) { (void)s; }
void rvm_hal_display(rvm_i16 v) { (void)v; }
void rvm_hal_datalog_create(rvm_i16 n) { (void)n; }
void rvm_hal_datalog_add(rvm_i16 v) { (void)v; }

int main(void)
{
    rvm_u16 n;
    rvm_u8 st;

    last_tick = TA_TIMER_1MS;
    now_ms = 0;

    n = rcx_from_slot(program, (rvm_u16)sizeof(program));
    if (n == 0) return 2;

    rvm_init(&vm);
    if (rvm_load(&vm, program, n) != RVM_OK) return 3;
    rvm_start(&vm, clock_ms());

    for (;;) {
        st = rvm_run(&vm, clock_ms(), 50);
        if (st == RVM_STOPPED) return 1;
        if (st == RVM_ERROR) {
            rvm_stop(&vm);
            return 4 + vm.error;
        }
    }
}
