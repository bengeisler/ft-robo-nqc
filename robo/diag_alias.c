/*
 * diag_alias.c - is near RAM 0x4000-0xFFFF the same memory as some far
 * address range (an alias)? Writes a pattern to near 0x8000..0x8003 and
 * reports, for each candidate far base, whether the pattern shows up at
 * base + 0x8000 (1 byte per candidate: 1 = alias).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

static const unsigned long bases[] = {
    0x10000UL, 0x20000UL, 0x30000UL, 0x40000UL, 0x50000UL, 0x60000UL, 0x70000UL,
};

int main(void)
{
    unsigned char i, k, ok;
    volatile unsigned char *p = (volatile unsigned char *)0x8000;

    if (report_serve())
        return 0;
    report_begin();
    for (k = 0; k < 2; k++) {               /* two patterns: no accidents */
        p[0] = (unsigned char)(0xA5 ^ k); p[1] = (unsigned char)(0x3C ^ k);
        p[2] = (unsigned char)(0x96 ^ k); p[3] = (unsigned char)(0x0F ^ k);
        for (i = 0; i < sizeof bases / sizeof bases[0]; i++) {
            ok = far_read8(bases[i] + 0x8000) == p[0] && far_read8(bases[i] + 0x8001) == p[1]
              && far_read8(bases[i] + 0x8002) == p[2] && far_read8(bases[i] + 0x8003) == p[3];
            if (k == 0) report_u8(ok);
            else if (!ok) far_write8(REPORT_BASE + 6 + i, 0);   /* clear: not both */
        }
    }
    report_done();
    return 0;
}
