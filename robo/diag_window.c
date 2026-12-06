/*
 * diag_window.c - which bits of the internal RAM change when Prog is
 * pressed? Run it several times without a press (control) and once with a
 * press, then compare the reports (tools/robo-usb/decode_window.py).
 *
 *   1. WINDOW_LEARN s: every bit of 0x0400-0x2BFF (transfer area and the
 *      firmware's variables) that changes on its own is masked.
 *   2. M1 turns on: the cue to press Prog (once, short). From then on,
 *      WINDOW_SECONDS s: every unmasked bit that changes is recorded, with
 *      the time of its first change. Then M1 stops. (What the motor
 *      itself changes shows in the control runs as well.)
 *
 * With WINDOW_PORTS the port data registers P0-P10 are watched too (they
 * are read only; reading a wider SFR range in a loop made USB stall once,
 * so this is an option).
 *
 * Report: u16 masked bits, u16 changed bytes (all), u8 entries, then per
 * entry: u16 address, u8 value at the reference, u8 changed bits,
 * u8 time of the first change in 100 ms from the window start.
 * The arrays live in far RAM behind the report (near RAM belongs to the
 * firmware while it handles USB).
 *
 * Build: tools/m32c-make.sh "DIAG_FLAGS=-include robo/report2.h" \
 *          build/robo/diag_window_ram.bin
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

#ifndef WINDOW_LEARN
#define WINDOW_LEARN   20         /* s */
#endif
#ifndef WINDOW_SECONDS
#define WINDOW_SECONDS 15
#endif
#define WINDOW_MAX     80         /* report entries */

#define LO   0x0400u
#define HI   0x2C00u
#define NRAM (HI - LO)
#ifdef WINDOW_PORTS
static const unsigned short ports[] =
    { 0x3E0, 0x3E1, 0x3E4, 0x3E5, 0x3E8, 0x3E9, 0x3EC, 0x3ED, 0x3F0, 0x3F1, 0x3F4 };
#define NPORT (sizeof ports / sizeof ports[0])
#else
#define NPORT 0
#endif
#define N    (NRAM + NPORT)

#define SNAP 0x64000UL            /* value at the reference */
#define MASK 0x67000UL            /* bits that change on their own */
#define SEEN 0x6A000UL            /* bits that changed in the window */
#define TIME 0x6D000UL            /* first change, 100 ms from window start */

static unsigned short addr_of(unsigned short i)
{
#ifdef WINDOW_PORTS
    if (i >= NRAM)
        return ports[i - NRAM];
#endif
    return (unsigned short)(LO + i);
}

#define MEM(i) (*(volatile unsigned char *)addr_of(i))

static void snapshot(void)
{
    unsigned short i;
    for (i = 0; i < N; i++)
        far_write8(SNAP + i, MEM(i));
}

/* ORs the bits that differ from the reference into map (and, for SEEN,
 * notes the time of the first change); returns after ticks x 10 ms */
static void watch(unsigned long map, unsigned short ticks)
{
    unsigned short i, t0 = TA_TIMER_10MS;
    unsigned char d, m, s;
    while ((unsigned short)(TA_TIMER_10MS - t0) < ticks)
        for (i = 0; i < N; i++) {
            m = far_read8(MASK + i);
            d = (unsigned char)((MEM(i) ^ far_read8(SNAP + i)) & ~m);
            if (!d)
                continue;
            if (map == MASK) {
                far_write8(MASK + i, (unsigned char)(m | d));
            } else {
                s = far_read8(SEEN + i);
                if (d & ~s) {
                    if (!s)
                        far_write8(TIME + i,
                                   (unsigned char)((unsigned short)(TA_TIMER_10MS - t0) / 10u));
                    far_write8(SEEN + i, (unsigned char)(s | d));
                }
            }
        }
}

int main(void)
{
    unsigned short i, masked = 0, changed = 0;
    unsigned char b, n = 0;

    if (report_serve())
        return 0;

    for (i = 0; i < N; i++) {
        far_write8(MASK + i, 0);
        far_write8(SEEN + i, 0);
    }
    snapshot();
    watch(MASK, WINDOW_LEARN * 100u);

    TA_MPWM(0) = 7;
    ta_motor(0, MOTOR_A, MOTOR_REVERSE_PAUSE);      /* cue: press Prog now */
    /* no learning here: a press right at the cue would be masked (and with
     * it every later press of the same bit); what the motor itself changes
     * shows in the control runs too */
    watch(SEEN, WINDOW_SECONDS * 100u);
    ta_motor(0, 0, 0);

    report_begin();
    for (i = 0; i < N; i++) {
        for (b = far_read8(MASK + i); b; b &= (unsigned char)(b - 1))
            masked++;
        if (far_read8(SEEN + i))
            changed++;
    }
    report_u16(masked);
    report_u16(changed);
    report_u8((unsigned char)(changed > WINDOW_MAX ? WINDOW_MAX : changed));
    for (i = 0; i < N && n < WINDOW_MAX; i++)
        if (far_read8(SEEN + i)) {
            report_u16(addr_of(i));
            report_u8(far_read8(SNAP + i));
            report_u8(far_read8(SEEN + i));
            report_u8(far_read8(TIME + i));
            n++;
        }
    report_done();
    return 0;
}
