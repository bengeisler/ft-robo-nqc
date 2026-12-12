/*
 * diag_r2sim.c - checks report2.h in GDB's M16C simulator (not for the
 * interface): stores R2SIM_N bytes as a report and prints what the PC
 * would see.
 *
 *   tools/m32c-make.sh build/robo/diag_r2sim_ram.elf
 *   docker run --rm -i ft-m32c sh -c 'cat > /tmp/x && m32c-elf-run -m m16c /tmp/x' \
 *       < build/robo/diag_r2sim_ram.elf > r2sim.txt
 *   node tools/robo-usb/readback2.mjs --sim r2sim.txt
 *
 * The last command must print the bytes of the line "D" in r2sim.txt (add
 * e.g. --sim-err late=0.01 to see it read frames again). The other lines:
 *   A0 C1 O0 E0    no report: run the test; own nonce; other nonce: run it
 *   L F K          length with CRC, frames, bytes per frame
 *   S              two rounds, bit by bit (must be the same twice)
 *   U              a broken cursor starts over: must be frame 0
 *   M              one round, 3 bits per call, as digits
 *   V1 W1 X4       serve: a 1 bit ends; value 0 ends at once, cursor moved
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report2.h"
#ifndef R2SIM_N
#define R2SIM_N 89
#endif
static void pc(char c) { *(volatile unsigned char *)0x401 = (unsigned char)c; }
static void pn(unsigned short v) { char b[6]; int i = 0; do { b[i++] = (char)('0' + v % 10); v /= 10; } while (v); while (i) pc(b[--i]); pc('\n'); }
int main(void)
{
    unsigned short i, len, nf, total;
    /* no report yet: serve says "run the test" */
    report_set16(0, 0);
    pc('A'); pn((unsigned short)report_serve());            /* 0 */
    for (i = 0; i < 4; i++) far_write8(report_cfg_addr() + REPORT_CFG_NONCE + i, (unsigned char)(0x11 * (i + 1)));
    report_begin();
    for (i = 0; i < R2SIM_N; i++) report_u8((unsigned char)(i * 37 + 11));
    report_done();
    pc('D');
    for (i = 0; i < R2SIM_N; i++) {
        unsigned char b = far_read8(REPORT_BASE + REPORT_DATA + i);
        pc("0123456789abcdef"[b >> 4]); pc("0123456789abcdef"[b & 15]);
        if (i + 1 < R2SIM_N) pc(' ');
    }
    pc('\n');
    pc('C'); pn((unsigned short)report_mine());             /* 1 */
    far_write8(report_cfg_addr() + REPORT_CFG_NONCE, 0x99);
    pc('O'); pn((unsigned short)report_mine());             /* 0 */
    pc('E'); pn((unsigned short)report_serve());            /* 0: other nonce: run the test */
    far_write8(report_cfg_addr() + REPORT_CFG_NONCE, 0x11);
    len = report_get16(REPORT_LEN);
    nf = (unsigned short)((len + 2u + REPORT_K - 1u) / REPORT_K);
    total = (unsigned short)(nf * REPORT_FRAME_BITS);
    pc('L'); pn(len); pc('F'); pn(nf); pc('K'); pn(REPORT_K);
    pc('S');                                                /* two rounds */
    for (i = 0; i < 2 * total; i++) pc(report_bits(1) ? '1' : '0');
    pc('\n');
    /* a broken cursor becomes 0/0 */
    far_write8(REPORT_BASE + REPORT_CUR, 200); far_write8(REPORT_BASE + REPORT_CUR + 1, 250);
    pc('U');
    for (i = 0; i < REPORT_FRAME_BITS; i++) pc(report_bits(1) ? '1' : '0');
    pc('\n');
    /* three bits per call: one round and a bit, as digits */
    far_write8(REPORT_BASE + REPORT_CUR, 0); far_write8(REPORT_BASE + REPORT_CUR + 1, 0);
    pc('M');
    for (i = 0; i < total / 3 + 4; i++) pc((char)('0' + report_bits(3)));
    pc('\n');
    /* serve, step 0: a 1 bit returns 1 (frame 0 starts with the bits 0 1 0 0) */
    far_write8(REPORT_BASE + REPORT_CUR, 0); far_write8(REPORT_BASE + REPORT_CUR + 1, 1);
    pc('V'); pn((unsigned short)report_serve());
    /* with a step: value 0 returns at once */
    far_write8(report_cfg_addr() + REPORT_CFG_STEP, 3);
    far_write8(report_cfg_addr() + REPORT_CFG_BITS, 2);
    far_write8(REPORT_BASE + REPORT_CUR + 1, 2);
    pc('W'); pn((unsigned short)report_serve());
    pc('X'); pn(far_read8(REPORT_BASE + REPORT_CUR + 1));   /* 4 */
    __asm__ volatile ("mov.w #0, r1\n\tmov.b #1, 0x400");
    return 0;
}
