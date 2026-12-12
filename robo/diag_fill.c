/*
 * diag_fill.c - fill near RAM FILL_LO..FILL_HI-1 with a pattern and keep
 * running: does the firmware still answer USB? (finds RAM the firmware
 * uses itself)
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

int main(void)
{
    unsigned short a;
    for (a = FILL_LO; a != FILL_HI; a++)
        *(volatile unsigned char *)a = (unsigned char)(a ^ 0x5A);
    for (;;)
        ;
}
