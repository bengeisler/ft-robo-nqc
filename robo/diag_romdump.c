/*
 * diag_romdump.c - copy the firmware (internal flash, 0xE0000-0xFFFFF) to
 * the RAM slot, where the PC can read it with USB request 0x30
 * (tools/robo-usb/mem.mjs; the firmware itself answers zeros for its own
 * code). Reads only; writes far 0x60FF0-0x6FFFF.
 *
 * Every start copies the next 0xF000 bytes to 0x61000 and ends:
 * start 1: 0xE0000, start 2: 0xEF000, start 3: 0xFE000 (0x2000 bytes).
 * 0x60FF0: "ROM", number of the part (1..3), u16 sum of the bytes.
 * (A download clears the slot, so the count starts at 0.)
 *
 * tools/robo-usb/romdump.mjs runs it and writes the image.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

#define INFO 0x60FF0UL
#define DST  0x61000UL
#define PART 0xF000UL

int main(void)
{
    unsigned char n = 0;
    unsigned long src, len, i;
    unsigned short sum = 0;
    unsigned char b;

    if (far_read8(INFO) == 'R' && far_read8(INFO + 1) == 'O' && far_read8(INFO + 2) == 'M')
        n = far_read8(INFO + 3);
    if (n >= 3)
        return 0;
    far_write8(INFO, 0);
    src = 0xE0000UL + n * PART;
    len = n == 2 ? 0x100000UL - src : PART;
    for (i = 0; i < len; i++) {
        b = far_read8(src + i);
        far_write8(DST + i, b);
        sum = (unsigned short)(sum + b);
    }
    far_write8(INFO + 1, 'O');
    far_write8(INFO + 2, 'M');
    far_write8(INFO + 3, (unsigned char)(n + 1));
    far_write8(INFO + 4, (unsigned char)sum);
    far_write8(INFO + 5, (unsigned char)(sum >> 8));
    far_write8(INFO, 'R');
    return 0;
}
