/*
 * diag_motorrev.c - M1 forward 1 s, reverse (with the pause of ta_motor),
 * then keep running: does USB still work? (diag_button stalled USB)
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

int main(void)
{
    unsigned short t0;
    TA_MPWM(0) = TA_MPWM(1) = 7;
    ta_motor(0, MOTOR_A, MOTOR_REVERSE_PAUSE);
    t0 = TA_TIMER_10MS;
    while ((unsigned short)(TA_TIMER_10MS - t0) < 100)
        ;
    ta_motor(0, MOTOR_B, MOTOR_REVERSE_PAUSE);
    for (;;)
        ;
}
