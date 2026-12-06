/*
 * diag_readscan.c - read SCAN_LO..SCAN_HI-1 in an endless loop: does the
 * firmware still answer USB? (finds addresses where reading has side
 * effects)
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

volatile unsigned char sink;

int main(void)
{
    unsigned short a;
    for (;;)
        for (a = SCAN_LO; a != SCAN_HI; a++)
            sink ^= *(volatile unsigned char *)a;
}
