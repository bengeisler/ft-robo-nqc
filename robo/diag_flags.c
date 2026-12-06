/*
 * diag_flags.c - show how the firmware calls a program (test D).
 *
 * Reads the CPU flag register at program start and shows it for 5 s:
 *   M1 runs  = interrupts enabled (I flag)
 *   M2 runs  = user stack pointer in use (U flag)
 * then returns IPL + 1, so the red LED blinks (interrupt priority level + 1)
 * times.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

int main(void)
{
    unsigned short flg, t0;
    unsigned char m = 0;
    __asm__ volatile ("stc flg, %0" : "=r"(flg));
    if (flg & 0x40) m |= MOTOR_A;            /* I flag -> M1 */
    if (flg & 0x80) m |= MOTOR_A << 2;       /* U flag -> M2 */
    TA_MPWM(0) = TA_MPWM(1) = TA_MPWM(2) = TA_MPWM(3) = 7;
    TA_M_MAIN = m;
    TA_MPWM_UPDATE = 2;
    t0 = TA_TIMER_100MS;
    while ((unsigned short)(TA_TIMER_100MS - t0) < 50)
        ;
    TA_M_MAIN = 0;
    TA_MPWM_UPDATE = 2;
    return 1 + ((flg >> 12) & 7);
}
