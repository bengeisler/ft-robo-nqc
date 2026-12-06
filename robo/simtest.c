/*
 * simtest.c - run an NQC program in the VM compiled for the M16C, inside
 * GDB's M16C simulator (m32c-elf-run -m m16c). Prints the same trace as
 * sim/robosim.c, so the expected traces in tests/ can check the
 * cross-compiled VM.
 *
 * The program and the input script come from simtest_case.h, generated
 * by tools/gen_simtest.py. Output goes to the simulator's console port.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robovm.h"
#include "rcxload.h"
#include "simtest_case.h"

/* GDB's m32c simulator: a byte written to 0x401 is printed, a write to
 * 0x400 is a system call (1 = exit, argument in R1). */
#define SIM_PUTCHAR (*(volatile unsigned char *)0x401)

static void put_c(char c) { SIM_PUTCHAR = (unsigned char)c; }
static void put_s(const char *s) { while (*s) put_c(*s++); }

static void put_u(rvm_u32 v)
{
    char buf[11];
    int i = 0;
    do { buf[i++] = (char)('0' + (int)(v % 10)); v /= 10; } while (v);
    while (i) put_c(buf[--i]);
}

static void put_i(rvm_i32 v)
{
    if (v < 0) { put_c('-'); put_u((rvm_u32)(-v)); }
    else put_u((rvm_u32)v);
}

static void sim_exit(int code)
{
    __asm__ volatile ("mov.w %0, r1\n\tmov.b #1, 0x400" : : "r"(code) : "r1", "memory");
    for (;;) ;
}

static rvm_u32 g_now;
static rvm_i16 g_raw[RVM_INPUTS];
static rvm_t vm;
static rvm_u8 program[8192];

static void stamp(void) { put_u(g_now); put_c(' '); }

void rvm_hal_motor(rvm_u8 idx, rvm_u8 state, rvm_u8 power)
{
    static const char *const names[] = { "float", "brake", "fwd", "rev" };
    stamp(); put_c('M'); put_u((rvm_u32)idx + 1); put_c(' '); put_s(names[state & 3]);
    if (state == RVM_MOTOR_FWD || state == RVM_MOTOR_REV) { put_c(' '); put_u(power); }
    put_c('\n');
}

rvm_i16 rvm_hal_input(rvm_u8 idx) { return idx < RVM_INPUTS ? g_raw[idx] : 1023; }
void rvm_hal_send_message(rvm_u8 m) { stamp(); put_s("send "); put_u(m); put_c('\n'); }
void rvm_hal_tone(rvm_u16 f, rvm_u8 d) { stamp(); put_s("tone "); put_u(f); put_c(' '); put_u(d); put_c('\n'); }
void rvm_hal_sound(rvm_u8 s) { stamp(); put_s("sound "); put_u(s); put_c('\n'); }
void rvm_hal_display(rvm_i16 v) { stamp(); put_s("display "); put_i(v); put_c('\n'); }
void rvm_hal_datalog_create(rvm_i16 n) { stamp(); put_s("datalog "); put_i(n); put_c('\n'); }
void rvm_hal_datalog_add(rvm_i16 v) { stamp(); put_s("log "); put_i(v); put_c('\n'); }

static const char *const err_names[] = { "ok", "bad image", "unsupported opcode",
    "unsupported value source", "index out of range", "no such task",
    "no such subroutine", "stack overflow", "truncated instruction", "no task main" };

int main(void)
{
    unsigned i, next = 0;
    rvm_u8 rc;

    for (i = 0; i < RVM_INPUTS; i++) g_raw[i] = (rvm_i16)(i < 8 ? 1023 : 0);
    g_now = 0;
    rvm_init(&vm);
    /* the program sits in the code slot (above 64 KB), as on the interface */
    i = rcx_from_slot(program, (rvm_u16)sizeof(program));
    if (i == 0) { put_s("no program in the slot\n"); sim_exit(1); }
    rc = rvm_load(&vm, program, (rvm_u16)i);
    if (rc) { put_s("load error: "); put_s(err_names[rc]); put_c('\n'); sim_exit(1); }
    rvm_start(&vm, 0);

    for (g_now = 0; g_now <= CASE_TOTAL_MS; g_now++) {
        while (next < CASE_EVENTS && case_events[next].t <= g_now) {
            const struct case_event *e = &case_events[next++];
            if (e->kind == 0) g_raw[e->idx] = e->val;
            else rvm_receive_message(&vm, (rvm_u8)e->val);
        }
        rc = rvm_run(&vm, g_now, CASE_BUDGET);
        if (rc == RVM_ERROR) {
            stamp(); put_s("error: "); put_s(err_names[vm.error]);
            put_s(" (task "); put_u(vm.error_task); put_s(", pc "); put_u(vm.error_pc);
            put_s(", op 0x");
            put_c("0123456789abcdef"[vm.error_op >> 4]); put_c("0123456789abcdef"[vm.error_op & 15]);
            put_s(")\n");
            sim_exit(1);
        }
        if (rc == RVM_STOPPED) { stamp(); put_s("stopped\n"); break; }
    }
    sim_exit(0);
    return 0;
}
