/*
 * diag_store_test.c - store known bytes as a report (report.h), to check
 * the readback path: the PC should read back a5 3c 01 80 ff 00 5a.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"
#include "report.h"

int main(void)
{
    if (report_serve())
        return 0;
    report_begin();
    report_u8(0xA5);
    report_u8(0x3C);
    report_u8(0x01);
    report_u8(0x80);
    report_u8(0xFF);
    report_u8(0x00);
    report_u8(0x5A);
    report_done();
    return 0;
}
