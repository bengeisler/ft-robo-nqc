/*
 * test_motor.c - first hardware test for the GCC toolchain.
 *
 * M1 runs until I1 is pressed, then the program ends and the red LED
 * blinks 3 times (the firmware shows main()'s return value).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

/* volatile, so the compiler keeps them in memory: this checks that the
 * startup code copies .rodata/.data and clears .bss */
static const volatile unsigned char speeds[2] = { 7, 7 };
static volatile unsigned char blink = 3;
static volatile unsigned short counter;

int main(void)
{
    TA_MPWM(0) = speeds[0];
    TA_MPWM(1) = speeds[1];
    TA_M_MAIN = (unsigned char)((TA_M_MAIN & ~3u) | MOTOR_A);  /* M1 on */
    TA_MPWM_UPDATE = 2;

    while (!(TA_E_MAIN & 0x01))                     /* wait for I1 */
        counter++;

    TA_M_MAIN = (unsigned char)(TA_M_MAIN & ~3u);   /* M1 off */
    TA_MPWM_UPDATE = 2;
    return blink;
}
