/*
 * diag_ports.c - what do the two buttons do at the CPU's pins while a
 * program runs? In firmware 1.75 the buttons are read at P9 bit 3 (Prog)
 * and P4 bit 5 (Port), both low when pressed, and the IR receiver at P8
 * bit 2 (see robo/README.md). This program samples the three ports as
 * fast as it can for PORTS_SECONDS s and keeps the result in the RAM
 * slot, where the PC reads it with USB request 0x30 while the program
 * runs (tools/robo-usb/progtest.mjs). It writes nothing but far RAM.
 *
 * 0x61000  "PORT", u8 done, u8 log entries, u16 passes of the loop / 256
 * 0x61008  P9, P4, P8 now; 0x6100C: the AND of all samples; 0x61010: the OR
 * 0x61014  u16 samples with P9.3 low / 16, u16 same for P4.5 (saturating)
 * 0x61018  u16 the ms timer when the sampling began
 * 0x61020  once at the start: 0x3E0-0x3F7 (ports and their directions)
 *          and 0x3FC-0x3FF (pull-ups)
 * 0x61100  log: u16 time (ms, timer of the transfer area), P9, P4, P8,
 *          whenever P9.3, P4.5 or P8.2 changed, at most PORTS_LOG entries
 *          of 5 bytes
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

#ifndef PORTS_SECONDS
#define PORTS_SECONDS 20
#endif
#define PORTS_LOG 200
#define OUT  0x61000UL
#define LOGA 0x61100UL

#define SFR(a) (*(volatile unsigned char *)(a))
#define WATCH9 0x08u
#define WATCH4 0x20u
#define WATCH8 0x04u

static void put16(unsigned long a, unsigned short v)
{
    far_write8(a, (unsigned char)v);
    far_write8(a + 1, (unsigned char)(v >> 8));
}

int main(void)
{
    unsigned char p9, p4, p8, l9, l4, l8, and9 = 0xFF, and4 = 0xFF, and8 = 0xFF;
    unsigned char or9 = 0, or4 = 0, or8 = 0, n = 0, i;
    unsigned short t0, low9 = 0, low4 = 0;
    unsigned long passes = 0, a;

    far_write8(OUT + 4, 0);
    for (i = 0; i < 0x18; i++)
        far_write8(OUT + 0x20 + i, SFR(0x3E0 + i));
    for (i = 0; i < 4; i++)
        far_write8(OUT + 0x38 + i, SFR(0x3FC + i));
    far_write8(OUT + 5, 0);
    put16(OUT + 0x14, 0);
    put16(OUT + 0x16, 0);
    far_write8(OUT, 'P'); far_write8(OUT + 1, 'O');
    far_write8(OUT + 2, 'R'); far_write8(OUT + 3, 'T');

    l9 = SFR(0x3F1); l4 = SFR(0x3E8); l8 = SFR(0x3F0);
    put16(OUT + 0x18, TA_TIMER_1MS);
    t0 = TA_TIMER_10MS;
    while ((unsigned short)(TA_TIMER_10MS - t0) < PORTS_SECONDS * 100u) {
        p9 = SFR(0x3F1); p4 = SFR(0x3E8); p8 = SFR(0x3F0);
        and9 &= p9; and4 &= p4; and8 &= p8;
        or9 |= p9; or4 |= p4; or8 |= p8;
        if (!(p9 & WATCH9) && low9 != 0xFFFF) low9++;
        if (!(p4 & WATCH4) && low4 != 0xFFFF) low4++;
        if (((p9 ^ l9) & WATCH9) || ((p4 ^ l4) & WATCH4) || ((p8 ^ l8) & WATCH8)) {
            if (n < PORTS_LOG) {
                a = LOGA + 5u * n;
                put16(a, TA_TIMER_1MS);
                far_write8(a + 2, p9); far_write8(a + 3, p4); far_write8(a + 4, p8);
                n++;
                far_write8(OUT + 5, n);
            }
            l9 = p9; l4 = p4; l8 = p8;
        }
        if (!(++passes & 0xFF)) {           /* every 256 passes: the summary */
            put16(OUT + 6, (unsigned short)(passes >> 8));
            far_write8(OUT + 8, p9); far_write8(OUT + 9, p4); far_write8(OUT + 10, p8);
            far_write8(OUT + 12, and9); far_write8(OUT + 13, and4); far_write8(OUT + 14, and8);
            far_write8(OUT + 16, or9); far_write8(OUT + 17, or4); far_write8(OUT + 18, or8);
            put16(OUT + 0x14, (unsigned short)(low9 >> 4));
            put16(OUT + 0x16, (unsigned short)(low4 >> 4));
        }
    }
    put16(OUT + 6, (unsigned short)(passes >> 8));
    far_write8(OUT + 12, and9); far_write8(OUT + 13, and4); far_write8(OUT + 14, and8);
    far_write8(OUT + 16, or9); far_write8(OUT + 17, or4); far_write8(OUT + 18, or8);
    put16(OUT + 0x14, (unsigned short)(low9 >> 4));
    put16(OUT + 0x16, (unsigned short)(low4 >> 4));
    far_write8(OUT + 4, 1);
    return 0;
}
