/*
 * diag_ramtest.c - is there RAM at RAMTEST_ADDR? Writes two patterns and
 * reads them back; ends at once if both read back, runs otherwise.
 * With RAMTEST_KEEP it only checks for the pattern left by an earlier
 * run (does the RAM survive between programs?) and then writes it.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

#if RAMTEST_ADDR > 0xFFFF
/* far RAM (the RAM program slot): through LDE/STE */
static unsigned char rd(unsigned char o) { return far_read8(RAMTEST_ADDR + o); }
static void wr(unsigned char o, unsigned char v) { far_write8(RAMTEST_ADDR + o, v); }
#else
static unsigned char rd(unsigned char o) { return *(volatile unsigned char *)(RAMTEST_ADDR + o); }
static void wr(unsigned char o, unsigned char v) { *(volatile unsigned char *)(RAMTEST_ADDR + o) = v; }
#endif

int main(void)
{
#ifdef RAMTEST_KEEP
    unsigned char ok = rd(0) == 0x5A && rd(1) == 0xC3;
    wr(0, 0x5A);
    wr(1, 0xC3);
    if (ok)
        return 0;
#else
    wr(0, 0x5A);
    wr(1, 0xA5);
    if (rd(0) == 0x5A && rd(1) == 0xA5) {
        wr(0, 0x3C);
        if (rd(0) == 0x3C)
            return 0;
    }
#endif
    for (;;)
        ;
}
