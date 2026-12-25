/*
 * diag_farkeep.c - does far RAM at KEEP_ADDR keep its contents for 10 s
 * while the program runs (with KEEP_MOTOR: while M1 runs; with
 * KEEP_SCAN_LO/HI: while it reads that near range in a loop)? Writes 16 pattern bytes, waits, checks: ends at
 * once if they are intact, runs otherwise.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

volatile unsigned char sink;

int main(void)
{
    unsigned char i, ok = 1;
    unsigned short t0;
    for (i = 0; i < 16; i++)
        far_write8(KEEP_ADDR + i, (unsigned char)(0xA5 ^ (i * 37)));
#ifdef KEEP_MOTOR
    TA_MPWM(0) = TA_MPWM(1) = 7;
    ta_motor(0, MOTOR_A, MOTOR_REVERSE_PAUSE);
#endif
    t0 = TA_TIMER_100MS;
    while ((unsigned short)(TA_TIMER_100MS - t0) < 100) {
#ifdef KEEP_FILL_LO
        unsigned short f;
        for (f = KEEP_FILL_LO; f != KEEP_FILL_HI; f++)
            *(volatile unsigned char *)f = (unsigned char)f;
#endif
#ifdef KEEP_SCAN_LO
        unsigned short a;
        for (a = KEEP_SCAN_LO; a != KEEP_SCAN_HI; a++)
            sink ^= *(volatile unsigned char *)a;
#endif
    }
#ifdef KEEP_MOTOR
    ta_motor(0, 0, 0);
#endif
    for (i = 0; i < 16; i++)
        if (far_read8(KEEP_ADDR + i) != (unsigned char)(0xA5 ^ (i * 37)))
            ok = 0;
    if (ok)
        return 0;
    for (;;)
        ;
}
