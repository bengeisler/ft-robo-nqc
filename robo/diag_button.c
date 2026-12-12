/*
 * diag_button.c - find where a button press (Prog) shows up while a program
 * runs, and report it to the PC (report.h, tools/robo-usb/readback.mjs).
 *
 * Watches all of the internal RAM (0x0400-0x2BFF: transfer area and the
 * firmware's variables) bit by bit. (Reading the registers 0x03C0-0x03FF in
 * a loop made USB requests stall on hardware - the M30245 has its USB
 * controller there - so they are left out.)
 *   1. M1 forward, 4 s: every bit that changes on its own is ignored later
 *      (per bit, so a button pin next to a toggling pin is still seen).
 *   2. M1 reverses (after a pause), 1 s more calibration, then it is armed.
 *   3. The first change of a watched bit starts a 1.5 s window in which all
 *      changed bits are collected (press and release).
 *   4. M1 stops; the report holds:
 *        u16 noisy bits ignored
 *        u16 time from arming to the first change, in 10 ms
 *        u8  entries, then per entry: u16 address, u8 value at arming,
 *            u8 bits that changed in the window
 *      (at most BUTTON_MAX entries). Without any change within
 *      BUTTON_TIMEOUT s the report has 0 entries and time 0xFFFF.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

#ifdef BUTTON_SIM
/* GDB's M16C simulator has no firmware: advance the 10 ms timer by hand */
#define SIM_TICK() (TA_TIMER_10MS = (unsigned short)(TA_TIMER_10MS + 1))
#else
#define SIM_TICK() ((void)0)
#endif

#define LO        0x0400u
#define HI        0x2C00u
#define N         (HI - LO)
#define BUTTON_MAX 24
#ifndef BUTTON_LEARN
#define BUTTON_LEARN 400       /* first calibration, 10 ms ticks */
#endif
#ifndef BUTTON_TIMEOUT
#define BUTTON_TIMEOUT 60
#endif

/* Near RAM use must stay small: the startup code clears .bss on every
 * start - also on every start that reads one bit of the report - and with
 * 10-20 KB of .bss from 0x4000 the readback broke at random on hardware
 * (the firmware uses that RAM while it answers USB). So the arrays live in
 * the RAM slot behind the program (far). */
#define SNAP 0x64000UL            /* values at arming */
#define MASK 0x67000UL            /* bits that changed on their own */
#define SEEN 0x6A000UL            /* bits that changed after the first change */
#define snap_get(i)    far_read8(SNAP + (i))
#define mask_get(i)    far_read8(MASK + (i))
#define seen_get(i)    far_read8(SEEN + (i))

#define MEM(i) (*(volatile unsigned char *)(LO + (i)))

static void learn(unsigned short ticks)
{
    unsigned short i, t0 = TA_TIMER_10MS;
    unsigned char d, m;
    while ((unsigned short)(TA_TIMER_10MS - t0) < ticks)
        for (i = 0, SIM_TICK(); i < N; i++) {
            m = mask_get(i);
            d = (unsigned char)((MEM(i) ^ snap_get(i)) & ~m);
            if (d)
                far_write8(MASK + i, (unsigned char)(m | d));
        }
}

/* debugging: leave a report with the stage reached (BUTTON_STAGES) */
#ifdef BUTTON_STAGES
#ifndef BUTTON_STOP_AT
#define BUTTON_STOP_AT 99
#endif
#ifdef BUTTON_SIM
static void sim_dump(void)          /* report header + 4 bytes, hex */
{
    static const char hx[] = "0123456789abcdef";
    unsigned char i, b;
    for (i = 0; i < 10; i++) {
        b = far_read8(REPORT_BASE + i);
        *(volatile unsigned char *)0x401 = (unsigned char)hx[b >> 4];
        *(volatile unsigned char *)0x401 = (unsigned char)hx[b & 15];
        *(volatile unsigned char *)0x401 = ' ';
    }
    *(volatile unsigned char *)0x401 = '\n';
    __asm__ volatile ("mov.w #0, r1\n\tmov.b #1, 0x400");
}
#define SIM_END() sim_dump()
#else
#define SIM_END() do { } while (0)
#endif
#define STAGE(n) do { report_begin(); report_u8(n); report_done(); \
                      if ((n) == BUTTON_STOP_AT) { ta_motor(0, 0, 0); SIM_END(); return 0; } } while (0)
#else
#define STAGE(n) do { } while (0)
#endif

static void wait10(unsigned short n)
{
    unsigned short t0 = TA_TIMER_10MS;
    while ((unsigned short)(TA_TIMER_10MS - t0) < n)
        SIM_TICK();
}

int main(void)
{
    unsigned short i, t0, first = 0xFFFF, noisy = 0;
    unsigned char b, count = 0;

    if (report_serve())
        return 0;

    STAGE(1);
    TA_MPWM(0) = TA_MPWM(1) = 7;
    ta_motor(0, MOTOR_A, MOTOR_REVERSE_PAUSE);
    wait10(30);
    for (i = 0; i < N; i++) {
        far_write8(SNAP + i, MEM(i));
        far_write8(MASK + i, 0);
    }
    STAGE(2);
    learn(BUTTON_LEARN);
    STAGE(3);
    ta_motor(0, MOTOR_B, MOTOR_REVERSE_PAUSE);
    learn(100);
    STAGE(4);

    /* armed: take the reference again (outputs changed) */
    for (i = 0; i < N; i++) {
        far_write8(SNAP + i, MEM(i));
        far_write8(SEEN + i, 0);
    }
    t0 = TA_TIMER_10MS;
    while (first == 0xFFFF && (unsigned short)(TA_TIMER_10MS - t0) < BUTTON_TIMEOUT * 100u)
        for (i = 0; i < N; i++)
            if ((MEM(i) ^ snap_get(i)) & (unsigned char)~mask_get(i)) {
                first = (unsigned short)(TA_TIMER_10MS - t0);
                break;
            }
    STAGE(5);
    if (first != 0xFFFF) {
        unsigned short t1 = TA_TIMER_10MS;
        unsigned char d;
        while ((unsigned short)(TA_TIMER_10MS - t1) < 150)
            for (i = 0; i < N; i++) {
                d = (unsigned char)((MEM(i) ^ snap_get(i)) & ~mask_get(i));
                if (d && (d & ~seen_get(i)))
                    far_write8(SEEN + i, (unsigned char)(seen_get(i) | d));
            }
    }
    ta_motor(0, 0, 0);
    STAGE(6);

    report_begin();
    for (i = 0; i < N; i++)
        for (b = mask_get(i); b; b &= (unsigned char)(b - 1))
            noisy++;
    report_u16(noisy);
    report_u16(first);
    for (i = 0; i < N; i++)
        if (seen_get(i) && count < 255)
            count++;
    report_u8(count > BUTTON_MAX ? BUTTON_MAX : count);
    for (i = 0, count = 0; i < N && count < BUTTON_MAX; i++)
        if (seen_get(i)) {
            report_u16((unsigned short)(LO + i));
            report_u8(snap_get(i));
            report_u8(seen_get(i));
            count++;
        }
    report_done();
    return 0;
}
