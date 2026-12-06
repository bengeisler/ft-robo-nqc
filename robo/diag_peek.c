/*
 * diag_peek.c - report raw memory (debugging the readback experiments):
 * 16 bytes near at PEEK_NEAR, 16 bytes far at PEEK_FAR (with PEEK_WRITE it
 * first writes 01 12 23 .. ff to PEEK_NEAR).
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

#ifndef PEEK_NEAR
#define PEEK_NEAR 0xF000
#endif
#ifndef PEEK_FAR
#define PEEK_FAR 0x4F000UL
#endif

int main(void)
{
    unsigned char i;
    if (report_serve())
        return 0;
#ifdef PEEK_WRITE
    for (i = 0; i < 16; i++)
        *(volatile unsigned char *)(PEEK_NEAR + i) = (unsigned char)(i * 17 + 1);
#endif
    report_begin();
    for (i = 0; i < 16; i++)
        report_u8(*(volatile unsigned char *)(PEEK_NEAR + i));
    for (i = 0; i < 16; i++)
        report_u8(far_read8(PEEK_FAR + i));
    report_done();
    return 0;
}
