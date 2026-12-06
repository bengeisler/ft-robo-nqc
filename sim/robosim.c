/*
 * robosim - run an NQC program (.rcx) in the Robo VM on a PC.
 *
 * Usage: robosim [options] program.rcx
 *   -t <ms>        simulated run time (default 10000)
 *   -s <script>    input script (see below)
 *   -b <n>         instruction budget per millisecond (default 20)
 *   -v             also print variables 0..7 at the end
 *
 * Script lines (times in ms, '#' starts a comment):
 *   <t> in <n> <0|1>     digital input I<n> (1..8): 1 = switch closed
 *   <t> raw <n> <value>  raw value 0..1023 for input index n (0..13)
 *   <t> msg <value>      deliver a message to the program
 *
 * Output: one line per observable event, e.g.
 *   1250 M1 fwd 7
 *   1300 send 42
 *   4000 stopped
 *
 * SPDX-License-Identifier: MIT
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "robovm.h"

static rvm_u32 g_now;
static rvm_i16 g_raw[RVM_INPUTS];

/* ---- HAL ---- */

void rvm_hal_motor(rvm_u8 idx, rvm_u8 state, rvm_u8 power)
{
    static const char *names[] = { "float", "brake", "fwd", "rev" };
    if (state == RVM_MOTOR_FLOAT || state == RVM_MOTOR_BRAKE)
        printf("%lu M%u %s\n", (unsigned long)g_now, idx + 1, names[state]);
    else
        printf("%lu M%u %s %u\n", (unsigned long)g_now, idx + 1, names[state], power);
}

rvm_i16 rvm_hal_input(rvm_u8 idx) { return idx < RVM_INPUTS ? g_raw[idx] : 1023; }
void rvm_hal_send_message(rvm_u8 m) { printf("%lu send %u\n", (unsigned long)g_now, m); }
void rvm_hal_tone(rvm_u16 f, rvm_u8 d) { printf("%lu tone %u %u\n", (unsigned long)g_now, f, d); }
void rvm_hal_sound(rvm_u8 s) { printf("%lu sound %u\n", (unsigned long)g_now, s); }
void rvm_hal_display(rvm_i16 v) { printf("%lu display %d\n", (unsigned long)g_now, v); }
void rvm_hal_datalog_create(rvm_i16 n) { printf("%lu datalog %d\n", (unsigned long)g_now, n); }
void rvm_hal_datalog_add(rvm_i16 v) { printf("%lu log %d\n", (unsigned long)g_now, v); }

#ifdef RVM_TRACE
void rvm_hal_trace(rvm_u8 task, rvm_u8 sub, rvm_u16 pc, const rvm_u8 *ins, rvm_u8 len)
{
    rvm_u8 i;
    if (!getenv("RVM_TRACE")) return;
    printf("%lu   t%u%s%u %03u:", (unsigned long)g_now, task, sub == 0xff ? " " : " s", sub == 0xff ? 0 : sub, pc);
    for (i = 0; i < len; i++) printf(" %02x", ins[i]);
    printf("\n");
}
#endif

/* ---- input script ---- */

typedef struct { unsigned long t; int kind; int idx; int val; } ev_t;
static ev_t g_ev[1024];
static int g_nev;

static void load_script(const char *fn)
{
    char line[256], kind[16];
    FILE *f = fopen(fn, "r");
    if (!f) { perror(fn); exit(2); }
    while (fgets(line, sizeof line, f)) {
        unsigned long t; int a = 0, b = 0, n;
        char *hash = strchr(line, '#');
        if (hash) *hash = 0;
        n = sscanf(line, "%lu %15s %d %d", &t, kind, &a, &b);
        if (n < 3) continue;
        if (g_nev >= 1024) break;
        g_ev[g_nev].t = t;
        if (!strcmp(kind, "in")) {
            g_ev[g_nev].kind = 0; g_ev[g_nev].idx = a - 1;
            g_ev[g_nev].val = b ? 0 : 1023;
        } else if (!strcmp(kind, "raw")) {
            g_ev[g_nev].kind = 0; g_ev[g_nev].idx = a; g_ev[g_nev].val = b;
        } else if (!strcmp(kind, "msg")) {
            g_ev[g_nev].kind = 1; g_ev[g_nev].val = a;
        } else {
            fprintf(stderr, "bad script line: %s", line);
            exit(2);
        }
        g_nev++;
    }
    fclose(f);
}

static const char *err_name(int e)
{
    static const char *n[] = { "ok", "bad image", "unsupported opcode",
        "unsupported value source", "index out of range", "no such task",
        "no such subroutine", "stack overflow", "truncated instruction",
        "no task main" };
    return (e >= 0 && e <= 9) ? n[e] : "?";
}

int main(int argc, char **argv)
{
    static rvm_t vm;
    static rvm_u8 img[65536];
    unsigned long total = 10000, budget = 20;
    const char *prog = 0, *script = 0;
    int verbose = 0, i, next_ev = 0, len, rc;
    FILE *f;

    for (i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-t") && i + 1 < argc) total = strtoul(argv[++i], 0, 10);
        else if (!strcmp(argv[i], "-s") && i + 1 < argc) script = argv[++i];
        else if (!strcmp(argv[i], "-b") && i + 1 < argc) budget = strtoul(argv[++i], 0, 10);
        else if (!strcmp(argv[i], "-v")) verbose = 1;
        else prog = argv[i];
    }
    if (!prog) {
        fprintf(stderr, "usage: robosim [-t ms] [-s script] [-b budget] [-v] program.rcx\n");
        return 2;
    }
    f = fopen(prog, "rb");
    if (!f) { perror(prog); return 2; }
    len = (int)fread(img, 1, sizeof img, f);
    fclose(f);
    if (script) load_script(script);

    for (i = 0; i < RVM_INPUTS; i++) g_raw[i] = (i < 8) ? 1023 : 0;

    g_now = 0;
    rvm_init(&vm);
    rc = rvm_load(&vm, img, (rvm_u16)len);
    if (rc) { printf("load error: %s\n", err_name(rc)); return 1; }
    rvm_start(&vm, 0);

    for (g_now = 0; g_now <= total; g_now++) {
        while (next_ev < g_nev && g_ev[next_ev].t <= g_now) {
            ev_t *e = &g_ev[next_ev++];
            if (e->kind == 0 && e->idx >= 0 && e->idx < RVM_INPUTS) g_raw[e->idx] = (rvm_i16)e->val;
            else if (e->kind == 1) rvm_receive_message(&vm, (rvm_u8)e->val);
        }
        rc = rvm_run(&vm, g_now, (rvm_u16)budget);
        if (rc == RVM_ERROR) {
            printf("%lu error: %s (task %u, pc %u, op 0x%02x)\n", (unsigned long)g_now,
                   err_name(vm.error), vm.error_task, vm.error_pc, vm.error_op);
            return 1;
        }
        if (rc == RVM_STOPPED) {
            printf("%lu stopped\n", (unsigned long)g_now);
            break;
        }
    }
    if (verbose) {
        printf("vars:");
        for (i = 0; i < 8; i++) printf(" %d", vm.globals[i]);
        printf("\n");
    }
    return 0;
}
