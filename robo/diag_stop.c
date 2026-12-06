/*
 * diag_stop.c - which kind of program can the firmware stop?
 *
 * M1 runs forever (until the program is stopped). Built in three variants:
 *   diag_a: no own stack, busy loop          (like the Knobloch examples)
 *   diag_b: own stack, busy loop             (like robovm today)
 *   diag_c: own stack, calls the firmware's delay function in the loop
 *   diag_e: no own stack, lowers the interrupt priority to 0 and enables
 *           interrupts first (in case the firmware calls us from an interrupt)
 * Pressing I1 toggles M1's direction, so you can see the program is alive
 * (with a pause in between: a direct reversal resets the interface).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

int main(void)
{
    unsigned char last = 0, dir = MOTOR_A;
#ifdef DIAG_UNMASK
    __asm__ volatile ("ldipl #0\n\tfset i" : : : "memory");
#endif
    TA_MPWM(0) = 7;
    TA_MPWM(1) = 7;
    for (;;) {
        unsigned char in = (unsigned char)(TA_E_MAIN & 1);
        if (in && !last) dir = (unsigned char)(dir == MOTOR_A ? MOTOR_B : MOTOR_A);
        last = in;
        ta_motor(0, dir, MOTOR_REVERSE_PAUSE);
#ifdef DIAG_DELAY
        ft_delay(1);
#endif
    }
}
