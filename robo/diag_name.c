/*
 * diag_name.c - can a running program report data through its program
 * name? The PC can read the name over USB (request 0xFA) while the
 * program runs.
 *
 * Download it with a name starting with "MARK". The program looks for
 * that name in the RAM slot's header (0x50000-0x500FF, far) and then
 * writes NAME_VALUE to the byte NAME_OFFSET after the 'M', once, and
 * idles. NAME_VALUE 'M' with NAME_OFFSET 0 rewrites the same content.
 * If the name isn't found, nothing is written. Stop it over USB.
 * With NAME_REPORT it writes nothing and ends as soon as it finds the name
 * (the stop request then answers 0xEC instead of 0x01).
 *
 * Result on hardware with the first version, which overwrote the name
 * with text: the interface answered 0xFB instead of 0x01 + name and the
 * slot no longer started, so the firmware checks the name area.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

#ifndef NAME_OFFSET
#define NAME_OFFSET 0
#endif
#ifndef NAME_VALUE
#define NAME_VALUE 'M'
#endif

static const char mark[4] = { 'M', 'A', 'R', 'K' };

int main(void)
{
    unsigned short i, j;

#ifdef NAME_ALL
    /* change every copy of the name, in internal RAM and the slot header */
    for (i = 0x0600; i <= 0x2C00 - 4; i++) {
        volatile unsigned char *p = (volatile unsigned char *)i;
        for (j = 0; j < 4 && p[j] == (unsigned char)mark[j]; j++)
            ;
        if (j == 4)
            p[NAME_OFFSET] = (unsigned char)NAME_VALUE;
    }
    for (i = 0; i <= 0x100 - 4; i++) {
        for (j = 0; j < 4 && far_read8(0x50000UL + i + j) == (unsigned char)mark[j]; j++)
            ;
        if (j == 4)
            far_write8(0x50000UL + i + NAME_OFFSET, (unsigned char)NAME_VALUE);
    }
    for (;;)
        ;
#endif

#ifdef NAME_NEAR
    /* internal RAM (found here on hardware: the copy the firmware reports) */
    for (i = 0x0600; i <= 0x2C00 - 4; i++) {
        volatile unsigned char *p = (volatile unsigned char *)i;
        for (j = 0; j < 4 && p[j] == (unsigned char)mark[j]; j++)
            ;
        if (j == 4) {
#ifdef NAME_REPORT
            return 1;
#endif
            p[NAME_OFFSET] = (unsigned char)NAME_VALUE;
            break;
        }
    }
#else
    for (i = 0; i <= 0x100 - 4; i++) {
        for (j = 0; j < 4 && far_read8(0x50000UL + i + j) == (unsigned char)mark[j]; j++)
            ;
        if (j == 4) {
#ifdef NAME_REPORT
            return 1;
#endif
            far_write8(0x50000UL + i + NAME_OFFSET, (unsigned char)NAME_VALUE);
            break;
        }
    }
#endif
    for (;;)
        ;
}
