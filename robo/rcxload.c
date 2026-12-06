/*
 * rcxload.c - see rcxload.h
 *
 * SPDX-License-Identifier: MIT
 */
#include "rcxload.h"

/* absolute symbols from the linker script */
extern char _rcx_area_lo[], _rcx_area_hi[];   /* = __rcx_area_lo/hi (C names get a leading _) */

void far_copy(void *dst, rvm_u32 src, rvm_u16 n)
{
    register rvm_u16 r3 __asm__("r3") = n;
    register rvm_u16 a0 __asm__("a0") = (rvm_u16)(src & 0xffffu);
    register rvm_u16 a1 __asm__("a1") = (rvm_u16)dst;
    register rvm_u16 r1 __asm__("r1") = (rvm_u16)(((src >> 16) & 0x0fu) << 8);  /* R1H */
    if (n == 0) return;
    __asm__ volatile ("smovf.b" : "+r"(r3), "+r"(a0), "+r"(a1), "+r"(r1) : : "memory");
}

rvm_u32 rcx_area(void)
{
    return ((rvm_u32)(rvm_u16)_rcx_area_hi << 16) | (rvm_u16)_rcx_area_lo;
}

rvm_u16 rcx_from_slot(rvm_u8 *buf, rvm_u16 cap)
{
    rvm_u8 h[RCX_HEADER_SIZE];
    rvm_u16 len;
    rvm_u32 at = rcx_area();

    far_copy(h, at, RCX_HEADER_SIZE);
    if (h[0] != 'R' || h[1] != 'V' || h[2] != 'M' || h[3] != '1') return 0;
    len = (rvm_u16)(h[4] | (h[5] << 8));
    if (len == 0 || len > cap) return 0;
    far_copy(buf, at + RCX_HEADER_SIZE, len);
    return len;
}
