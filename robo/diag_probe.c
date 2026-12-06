/*
 * diag_probe.c - can a program send data to the PC through the transfer
 * area? (readback probe, run with tools/robo-usb: "run", then "poll")
 *
 * Keeps writing 0x80 | offset into every byte of the transfer area's input
 * part (0x00-0x2F) and never returns. Bytes of the USB input packet that
 * show such a value are copied from that offset and not overwritten by the
 * firmware, so a test program can report results through them.
 * Stop it over USB.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

int main(void)
{
    unsigned short off;
#ifdef PROBE_RETURN
    /* write the markers once and end: does the idle firmware keep them? */
    for (off = 0; off < 0x30; off++)
        TA8(off) = (unsigned char)(0x80 | off);
    for (off = 0; off < 0x10; off++)
        TA8(0x100 + off) = (unsigned char)(0xC0 | off);
    return 1;
#else
    for (;;) {
        for (off = 0; off < 0x30; off++)
            TA8(off) = (unsigned char)(0x80 | off);
#ifdef PROBE_DELAY
        ft_delay(1);   /* give the firmware a chance to answer USB */
#endif
    }
#endif
}
