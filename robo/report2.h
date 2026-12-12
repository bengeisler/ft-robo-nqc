/*
 * report2.h - results of a test program on the interface, read by the PC.
 * Same calls as report.h, but a readback that can't lose step:
 *
 *   int main(void)
 *   {
 *       if (report_serve()) return 0;   // later starts: report some bits
 *       report_begin();                 // first start: run the test ...
 *       report_u8(...);
 *       report_done();
 *       return 0;
 *   }
 *
 * The channel is the same: the PC can start the program and learns
 * whether it is still running. What went wrong with report.h, measured on
 * hardware (firmware 1.75): after a start request the firmware answers no
 * USB request for ~170 ms and only then calls the program (some ms later
 * for a larger image); the end of a program shows ~30 ms after it. A stop
 * request sent before that - readback.mjs sent it after 150 ms - is held
 * and sometimes hits a program that has not run yet (3 of 100): read as a
 * 0 bit, cursor not moved, every later bit off by one. Two changes:
 *
 * 1. Frames. The report (u16 length, data, CRC-16 of the data) is sent as
 *    frames of REPORT_K bytes, over and over:
 *        sync 0x72 | frame number | REPORT_K bytes | CRC-16 of number+bytes
 *    all least significant bit first. The PC checks every bit position for
 *    a valid frame, so it needs no common cursor: after any slip or wrong
 *    bit that frame is lost and read again in the next round, the others
 *    are fine. The cursor is two bytes (frame, bit), each written alone:
 *    a start that is cut off can at worst repeat some bits.
 *
 * 2. Every start ends by itself, and the time tells the value (step > 0,
 *    set by the PC): the program takes the next `bits` bits of the frames
 *    (1..8, as a number v, first bit = bit 0) and ends after v x step x
 *    10 ms; v = 0 ends at once. The PC polls the status until the program
 *    has ended and never stops it. So a program that is not ready is
 *    simply waited for; a wrong time gives wrong bits (caught by the
 *    frame's CRC) but can't move the cursor. A start costs ~205 ms
 *    whatever the program does, so several bits per start are what makes
 *    the readback fast (3 bits, step 30 ms: ~90 ms per bit).
 *    With step 0: one bit per start, 1 = ends at once, 0 = runs until the
 *    PC stops it, as in report.h; the stop must come late enough.
 *
 * The PC (tools/robo-usb/readback2.mjs) sets the bytes behind the marker
 * "RBCONF2" in the image before the download: step, bits and a nonce (a
 * report only counts if it carries the program's nonce, in case one
 * survives a download; on this firmware a download cleared 0x60000-
 * 0x6FFFF every time). They are read from the image itself (far), not
 * from the copy in near RAM, which the firmware may write to while it
 * handles USB. The PC can't change them later: a download clears the
 * report.
 *
 * To build an existing test with it: DIAG_FLAGS="-include robo/report2.h"
 * Only for programs in the RAM slot.
 *
 * SPDX-License-Identifier: MIT
 */
#if !defined(REPORT2_H) && !defined(__ASSEMBLER__)  /* -include reaches crt0.S too */
#define REPORT2_H
#define REPORT_H                    /* replaces report.h */

#include "robo.h"

/* GCC 5.5 -Os/-O2 for the M16C can move a "mov" (which changes the flags)
 * between a compare and its jump when it merges code ("cross-jumping").
 * Seen twice in this file: a CRC bit loop, and the frame counter below
 * never moving on. So not for this file and what follows it; better
 * still, -fno-crossjumping for the whole build. */
#pragma GCC optimize ("no-crossjumping")

#ifndef REPORT_BASE
#define REPORT_BASE  0x60000UL      /* RAM slot behind the program */
#endif
#ifndef REPORT_K
#define REPORT_K     8              /* data bytes per frame, 1..16 */
#endif
#define REPORT_MAGIC 0x3252u        /* "R2", written last */
#define REPORT_SYNC  0x72u
#define REPORT_FRAME_BITS (8u * (REPORT_K + 4u))
/* data bytes incl. the CRC: at most 255 frames */
#define REPORT_MAX   (255u * REPORT_K - 2u)

/* layout: u16 magic, u8 frame, u8 bit (the cursor), u8 nonce[4],
 * then what is sent: u16 length, u8 data[] */
#define REPORT_CUR   2
#define REPORT_NONCE 4
#define REPORT_LEN   8
#define REPORT_DATA  10

/* set by readback2.mjs in the image: marker, then */
#define REPORT_CFG_NONCE 8          /* 4 bytes */
#define REPORT_CFG_STEP  12         /* x 10 ms per unit of the value; 0: see above */
#define REPORT_CFG_BITS  13         /* bits per start if step > 0 */
#define REPORT_CFG_K     14         /* for the PC */
static const volatile unsigned char report_cfg[16] __attribute__((used)) =
    { 'R', 'B', 'C', 'O', 'N', 'F', '2', 0, 0, 0, 0, 0, 0, 1, REPORT_K, 0 };

/* where the startup code copies .data from (crt0.S, robo.ld.in) */
extern const char report_data_start[] __asm__("__data_start");
extern const char report_load_lo[] __asm__("__data_load_lo");
extern const char report_load_hi[] __asm__("__data_load_hi");

static unsigned long report_cfg_addr(void)
{
    return (((unsigned long)(unsigned short)report_load_hi << 16)
            | (unsigned short)report_load_lo)
           + (unsigned short)((const char *)report_cfg - report_data_start);
}

static unsigned char report_cfg_get(unsigned char i)
{
    return far_read8(report_cfg_addr() + i);
}

static int report_mine(void)
{
    unsigned char i;
    for (i = 0; i < 4; i++)
        if (far_read8(REPORT_BASE + REPORT_NONCE + i) != report_cfg_get(REPORT_CFG_NONCE + i))
            return 0;
    return 1;
}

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

/* CRC-16/CCITT-FALSE, as crc16() in web/robousb.js, a byte at a time */
static unsigned short report_crc(unsigned short crc, unsigned char b)
{
    unsigned char x = (unsigned char)((crc >> 8) ^ b);
    x ^= (unsigned char)(x >> 4);
    return (unsigned short)((crc << 8) ^ ((unsigned short)x << 12)
                            ^ ((unsigned short)x << 5) ^ x);
}

static __attribute__((unused)) void report_begin(void)
{
    unsigned char i;
    report_set16(0, 0);             /* no magic until report_done() */
    report_set16(REPORT_LEN, 0);
    for (i = 0; i < 4; i++)
        far_write8(REPORT_BASE + REPORT_NONCE + i, report_cfg_get(REPORT_CFG_NONCE + i));
}

static __attribute__((unused)) void report_u8(unsigned char v)
{
    unsigned short n = report_get16(REPORT_LEN);
    if (n < REPORT_MAX - 2u) {      /* room for the CRC */
        far_write8(REPORT_BASE + REPORT_DATA + n, v);
        report_set16(REPORT_LEN, (unsigned short)(n + 1));
    }
}

static __attribute__((unused)) void report_u16(unsigned short v)
{
    report_u8((unsigned char)v);
    report_u8((unsigned char)(v >> 8));
}

/* appends the CRC of all data bytes and marks the report complete */
static __attribute__((unused)) void report_done(void)
{
    unsigned short i, n = report_get16(REPORT_LEN), crc = 0xFFFF;
    for (i = 0; i < n; i++)
        crc = report_crc(crc, far_read8(REPORT_BASE + REPORT_DATA + i));
    far_write8(REPORT_BASE + REPORT_DATA + n, (unsigned char)crc);
    far_write8(REPORT_BASE + REPORT_DATA + n + 1, (unsigned char)(crc >> 8));
    report_set16(REPORT_LEN, (unsigned short)(n + 2));
    report_set16(REPORT_CUR, 0);
    report_set16(0, REPORT_MAGIC);
}

/* byte i of what is sent (length, data), 0 behind the end */
static unsigned char report_stream(unsigned short i, unsigned short len)
{
    return i < len + 2u ? far_read8(REPORT_BASE + REPORT_LEN + i) : 0;
}

/* byte i of frame f */
static unsigned char report_frame_byte(unsigned char f, unsigned char i, unsigned short len)
{
    unsigned short crc, o = (unsigned short)(f * REPORT_K);
    unsigned char j;
    if (i == 0)
        return REPORT_SYNC;
    if (i == 1)
        return f;
    if (i < REPORT_K + 2)
        return report_stream((unsigned short)(o + i - 2), len);
    crc = report_crc(0xFFFF, f);
    for (j = 0; j < REPORT_K; j++)
        crc = report_crc(crc, report_stream((unsigned short)(o + j), len));
    return i == REPORT_K + 2 ? (unsigned char)crc : (unsigned char)(crc >> 8);
}

/* The next n bits (1..8) from the cursor on, first bit = bit 0; moves the
 * cursor on (after the last frame it starts over). Any cursor value is
 * valid or becomes 0/0. */
static unsigned char report_bits(unsigned char n)
{
    unsigned short len = report_get16(REPORT_LEN);
    unsigned char nf = (unsigned char)((len + 2u + REPORT_K - 1u) / REPORT_K);
    unsigned char f = far_read8(REPORT_BASE + REPORT_CUR);
    unsigned char p = far_read8(REPORT_BASE + REPORT_CUR + 1);
    unsigned char i, v = 0;
    if (f >= nf || p >= REPORT_FRAME_BITS)
        f = p = 0;
    for (i = 0; i < n; i++) {
        if ((report_frame_byte(f, (unsigned char)(p >> 3), len) >> (p & 7)) & 1)
            v |= (unsigned char)(1u << i);
        if (++p == REPORT_FRAME_BITS) {
            p = 0;
            if (++f == nf)
                f = 0;
        }
    }
    /* single byte writes; cut off between them: some bits are repeated */
    far_write8(REPORT_BASE + REPORT_CUR + 1, p);
    far_write8(REPORT_BASE + REPORT_CUR, f);
    return v;
}

/* No report of this download yet: returns 0 (run the test). Otherwise
 * reports the next bits and returns 1 (the caller ends) after the time
 * that tells their value - or, with step 0, at once for a 1 bit and never
 * for a 0 bit. */
static __attribute__((unused)) int report_serve(void)
{
    unsigned char step = report_cfg_get(REPORT_CFG_STEP);
    unsigned char n = report_cfg_get(REPORT_CFG_BITS);
    unsigned short t0, ticks;
    if (report_get16(0) != REPORT_MAGIC || !report_mine())
        return 0;
    if (!step) {
        if (report_bits(1))
            return 1;
        for (;;)
            ;
    }
    ticks = (unsigned short)(report_bits(n >= 1 && n <= 8 ? n : 1) * step);
    if (ticks) {
        /* until the timer has moved on `ticks` times: 0..10 ms less than
         * ticks x 10 ms */
        t0 = TA_TIMER_10MS;
        while ((unsigned short)(TA_TIMER_10MS - t0) < ticks)
            ;
    }
    return 1;
}

#endif
