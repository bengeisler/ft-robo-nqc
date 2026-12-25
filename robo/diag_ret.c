/*
 * diag_ret.c - ends after RET_DELAY x 100 ms with return value RET_VALUE,
 * to see what the PC can read about a program that ended (status request
 * 0xF0/03 over USB).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

#ifndef RET_VALUE
#define RET_VALUE 5
#endif
#ifndef RET_DELAY
#define RET_DELAY 10
#endif

int main(void)
{
    unsigned short t0 = TA_TIMER_100MS;
    while ((unsigned short)(TA_TIMER_100MS - t0) < RET_DELAY)
        ;
    return RET_VALUE;
}
