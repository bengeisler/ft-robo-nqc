/*
 * diag_mirror.c - is far 0x6xxxx the same memory as 0x4xxxx (a mirror)?
 * Writes a pattern to 0x60100 and reports what 0x40100 and 0x50100+0x8000
 * hold (8 bytes each), then 8 bytes at 0x40000 (the firmware's?).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

int main(void)
{
    unsigned char i;
    if (report_serve())
        return 0;
    for (i = 0; i < 8; i++)
        far_write8(0x60100UL + i, (unsigned char)(0xC3 ^ (i * 29)));
    report_begin();
    for (i = 0; i < 8; i++) report_u8(far_read8(0x60100UL + i));
    for (i = 0; i < 8; i++) report_u8(far_read8(0x40100UL + i));
    for (i = 0; i < 8; i++) report_u8(far_read8(0x58100UL + i));
    for (i = 0; i < 8; i++) report_u8(far_read8(0x40000UL + i));
    report_done();
    return 0;
}
