/*
 * diag_watch.c - log every change of a few candidate bytes with its time,
 * to confirm a Prog-press candidate from diag_window.c: press Prog a few
 * times while M1 runs; the changes should come in groups, one per press.
 *
 * Watched: the addresses in WATCH_LIST (default: around 0x123D and 0x14A0,
 * without the fast counter bytes there).
 * M1 runs for WATCH_SECONDS s (the cue). The report: u8 entries, then per
 * change: u16 time in 10 ms since M1 started, u16 address, u8 old value,
 * u8 new value (at most WATCH_MAX changes), and a final u8 overflow flag.
 *
 * With WATCH_IDLE only changes of the first listed byte from or to its
 * value at the start are logged (for a byte that is idle until a press).
 *
 * Build: tools/m32c-make.sh "DIAG_FLAGS=-include robo/report2.h" \
 *          build/robo/diag_watch_ram.bin
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

#ifndef WATCH_LIST                /* fast counters 0x123C, 0x123E, 0x14A1 left out */
#define WATCH_LIST 0x1238, 0x1239, 0x123A, 0x123B, 0x123D, 0x123F, \
                   0x14A0, 0x14A2, 0x14A3, 0x14A4, 0x14A5, 0x14A6, 0x14A7
#endif
static const unsigned short watched[] = { WATCH_LIST };
#ifndef WATCH_SECONDS
#define WATCH_SECONDS 20
#endif
#define WATCH_MAX 60
#define N    (sizeof watched / sizeof watched[0])
#define LOG  0x64000UL            /* 6 bytes per change */

#define addr_of(i) (watched[i])

int main(void)
{
    unsigned char last[N], v, i, n = 0, over = 0;
    unsigned short t0, t;
    unsigned long p;
#ifdef WATCH_IDLE
    unsigned char idle;
#endif

    if (report_serve())
        return 0;

    TA_MPWM(0) = 7;
    ta_motor(0, MOTOR_A, MOTOR_REVERSE_PAUSE);      /* cue: press Prog now */
    for (i = 0; i < N; i++)
        last[i] = *(volatile unsigned char *)addr_of(i);
#ifdef WATCH_IDLE
    idle = last[0];
#endif
    t0 = TA_TIMER_10MS;
    while ((t = (unsigned short)(TA_TIMER_10MS - t0)) < WATCH_SECONDS * 100u)
        for (i = 0; i < N; i++) {
            v = *(volatile unsigned char *)addr_of(i);
            if (v == last[i])
                continue;
#ifdef WATCH_IDLE
            /* only log leaving the idle value (that of the start) and
             * returning to it, for the first address in the list */
            if (i != 0 || ((last[i] != idle) && (v != idle))) {
                last[i] = v;
                continue;
            }
#endif
            if (n < WATCH_MAX) {
                p = LOG + 6u * n;
                far_write8(p, (unsigned char)t);
                far_write8(p + 1, (unsigned char)(t >> 8));
                far_write8(p + 2, (unsigned char)addr_of(i));
                far_write8(p + 3, (unsigned char)(addr_of(i) >> 8));
                far_write8(p + 4, last[i]);
                far_write8(p + 5, v);
                n++;
            } else {
                over = 1;
            }
            last[i] = v;
        }
    ta_motor(0, 0, 0);

    report_begin();
    report_u8(n);
    for (p = LOG; p < LOG + 6u * n; p++)
        report_u8(far_read8(p));
    report_u8(over);
    report_done();
    return 0;
}
