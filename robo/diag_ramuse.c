/*
 * diag_ramuse.c - which near RAM (0x4000-0xFFFF) does the firmware use?
 * Read-only: checksums every 256 byte block, then keeps checksumming for
 * RAMUSE_SECONDS while the PC talks to the interface over USB.
 * Report (report.h), one bit per block, block n = 0x4000 + n * 256:
 *   24 bytes: block holds non-zero bytes at the start
 *   24 bytes: block changed during the run
 * Build it with -Wa,--defsym,NO_OWN_STACK=1 and DIAG_LD=ram_hi.ld: no own
 * stack in near RAM, GCC's helper registers at 0xF000 (block 176); its
 * data lives in far RAM.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

#define BLOCKS 192
#ifndef RAMUSE_SECONDS
#define RAMUSE_SECONDS 10
#endif

/* results in far RAM (the slot behind the program): the firmware writes
 * into near RAM while it handles USB, so nothing of ours may live there */
#define SUM0     0x61000UL                  /* u16 per block */
#define NONZERO  (0x61000UL + 2 * BLOCKS)   /* bitmap */
#define CHANGED  (NONZERO + BLOCKS / 8)     /* bitmap */

static unsigned short sum0_get(unsigned char n)
{
    return (unsigned short)(far_read8(SUM0 + 2u * n) | (far_read8(SUM0 + 2u * n + 1) << 8));
}

static void bit_set(unsigned long map, unsigned char n)
{
    far_write8(map + (n >> 3), (unsigned char)(far_read8(map + (n >> 3)) | (1u << (n & 7))));
}

static unsigned short block_sum(unsigned char n, unsigned char *nz)
{
    volatile unsigned char *p = (volatile unsigned char *)(0x4000u + n * 256u);
    unsigned short s = 0, i;
    unsigned char any = 0;
    for (i = 0; i < 256; i++) {
        unsigned char b = p[i];
        s = (unsigned short)(((s << 1) | (s >> 15)) + b);
        any |= b;
    }
    if (nz) *nz = any;
    return s;
}

int main(void)
{
    unsigned char n, nz, k;
    unsigned short t0;

    if (report_serve())
        return 0;
    for (k = 0; k < BLOCKS / 4; k++)
        far_write8(NONZERO + k, 0);          /* both bitmaps */
    for (n = 0; n < BLOCKS; n++) {
        unsigned short s = block_sum(n, &nz);
        far_write8(SUM0 + 2u * n, (unsigned char)s);
        far_write8(SUM0 + 2u * n + 1, (unsigned char)(s >> 8));
        if (nz) bit_set(NONZERO, n);
    }
    t0 = TA_TIMER_100MS;
    while ((unsigned short)(TA_TIMER_100MS - t0) < RAMUSE_SECONDS * 10u)
        for (n = 0; n < BLOCKS; n++)
            if (block_sum(n, 0) != sum0_get(n))
                bit_set(CHANGED, n);
#ifdef RAMUSE_SIM
    /* GDB's M16C simulator: print the bitmaps as hex on its console port */
    for (k = 0; k < BLOCKS / 8; k++) {
        static const char hx[] = "0123456789abcdef";
        *(volatile unsigned char *)0x401 = (unsigned char)hx[far_read8(NONZERO + k) >> 4];
        *(volatile unsigned char *)0x401 = (unsigned char)hx[far_read8(NONZERO + k) & 15];
    }
    *(volatile unsigned char *)0x401 = ' ';
    for (k = 0; k < BLOCKS / 8; k++) {
        static const char hx[] = "0123456789abcdef";
        *(volatile unsigned char *)0x401 = (unsigned char)hx[far_read8(CHANGED + k) >> 4];
        *(volatile unsigned char *)0x401 = (unsigned char)hx[far_read8(CHANGED + k) & 15];
    }
    *(volatile unsigned char *)0x401 = '\n';
    __asm__ volatile ("mov.w #0, r1\n\tmov.b #1, 0x400");
#endif
    report_begin();
    for (k = 0; k < BLOCKS / 4; k++)
        far_write8(0x62000UL + k, far_read8(NONZERO + k));   /* copy: report_begin is at 0x60000 */
    for (k = 0; k < BLOCKS / 4; k++)
        report_u8(far_read8(0x62000UL + k));
    report_done();
    return 0;
}
