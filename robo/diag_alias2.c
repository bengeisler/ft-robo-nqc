/*
 * diag_alias2.c - which near address is the same memory as far 0x60010?
 * Writes a pattern there (behind the report header) and searches near RAM
 * 0x4000-0xFFF0 for it; reports up to 8 addresses (u16 each).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

#define FAR 0x60400UL

int main(void)
{
    unsigned short a;
    unsigned char k, n = 0;
    static const unsigned char pat[6] = { 0xC7, 0x19, 0xE4, 0x5B, 0x82, 0x3D };

    if (report_serve())
        return 0;
    for (k = 0; k < 6; k++)
        far_write8(FAR + k, pat[k]);
    report_begin();
    for (a = 0x4100; a < 0xFFF0 && n < 8; a++) {
        volatile unsigned char *p = (volatile unsigned char *)a;
        for (k = 0; k < 6 && p[k] == pat[k]; k++)
            ;
        if (k == 6) { report_u16(a); n++; }
    }
    report_done();
    return 0;
}
