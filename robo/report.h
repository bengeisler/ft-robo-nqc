/*
 * report.h - results of a test program on the interface, read by the PC.
 *
 * The PC can't read the interface's memory, but the stop request tells it
 * whether a program was still running (0x01) or had ended (0xEC). So the
 * test program and a reader are one image:
 *
 *   int main(void)
 *   {
 *       if (report_serve()) return 0;   // later starts: report one bit
 *       report_begin();                 // first start: run the test ...
 *       report_u8(...);
 *       report_done();
 *       return 0;
 *   }
 *
 * The report lives in the RAM slot behind the program (0x60000), which
 * survives restarts and keeps its contents while a program runs (tested
 * for 10 s, also with a motor running). Near RAM 0x4000-0xFFFF is cleared
 * when a program starts, and writing into the program's own image makes
 * the next start hang (the firmware checks it). After a download
 * the first start runs the test; every later start reports the next bit,
 * length (16 bits) first, then the data, least significant bit first,
 * then two check bytes; after the last bit it starts over:
 *   1: the program ends at once        0: it runs until stopped
 * See tools/robo-usb/readback.mjs.
 *
 * Only for programs in the RAM slot.
 *
 * SPDX-License-Identifier: MIT
 */
#ifndef REPORT_H
#define REPORT_H

#include "robo.h"

#ifndef REPORT_BASE
#define REPORT_BASE  0x60000UL      /* RAM slot behind the program */
#endif
#define REPORT_MAGIC 0x5242u        /* "RB", written last */
#define REPORT_MAX   0x1000u

/* layout: u16 magic, u16 cursor, u16 length, u8 data[] */
static unsigned short report_get16(unsigned char off)
{
    return (unsigned short)(far_read8(REPORT_BASE + off)
                            | (far_read8(REPORT_BASE + off + 1) << 8));
}

static void report_set16(unsigned char off, unsigned short v)
{
    far_write8(REPORT_BASE + off, (unsigned char)v);
    far_write8(REPORT_BASE + off + 1, (unsigned char)(v >> 8));
}

static __attribute__((unused)) void report_begin(void)
{
    report_set16(0, 0);             /* no magic until report_done() */
    report_set16(2, 0);
    report_set16(4, 0);
}

static __attribute__((unused)) void report_u8(unsigned char v)
{
    unsigned short n = report_get16(4);
    if (n < REPORT_MAX) {
        far_write8(REPORT_BASE + 6 + n, v);
        report_set16(4, (unsigned short)(n + 1));
    }
}

static __attribute__((unused)) void report_u16(unsigned short v)
{
    report_u8((unsigned char)v);
    report_u8((unsigned char)(v >> 8));
}

/* appends a check (sum and xor of all data bytes) and marks the report
 * complete; the PC verifies the check and reads again on a mismatch */
static __attribute__((unused)) void report_done(void)
{
    unsigned short i, n = report_get16(4);
    unsigned char sum = 0, x = 0, b;
    for (i = 0; i < n; i++) {
        b = far_read8(REPORT_BASE + 6 + i);
        sum = (unsigned char)(sum + b);
        x ^= b;
    }
    report_u8(sum);
    report_u8(x);
    report_set16(2, 0);
    report_set16(0, REPORT_MAGIC);
}

/* No report yet: returns 0 (run the test). Otherwise reports the next bit:
 * returns 1 for a 1 bit (the caller ends), never returns for a 0 bit. */
static __attribute__((unused)) int report_serve(void)
{
    unsigned short c, len;
    unsigned char bit = 0;
    if (report_get16(0) != REPORT_MAGIC)
        return 0;
    c = report_get16(2);
    len = report_get16(4);
    if (c < 16)
        bit = (unsigned char)((len >> c) & 1);
    else if ((unsigned short)(c - 16) < len * 8u)
        bit = (unsigned char)((far_read8(REPORT_BASE + 6 + ((c - 16) >> 3)) >> ((c - 16) & 7)) & 1);
    /* after the last bit the cursor wraps, so the PC can read again */
    c++;
    if (c >= 16 && (unsigned short)(c - 16) >= len * 8u)
        c = 0;
    report_set16(2, c);
    if (bit)
        return 1;
    for (;;)
        ;
}

#endif
