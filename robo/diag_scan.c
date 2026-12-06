/*
 * diag_scan.c - where does a press on the Prog button show up?
 *
 * The firmware does not stop a running program when Prog is pressed (tests
 * A-E), so a program has to notice the press itself. This test looks for
 * the press in a memory range:
 *   test F: the transfer area, 0x400-0x5FF, outputs included (a short
 *           Prog press: nothing; Port: found; long Prog press: try this)
 *   test G: the CPU's port registers, 0x3E0-0x3FF (SCAN_BASE, SCAN_SIZE);
 *           reading them has no side effects (Prog: nothing found, but a
 *           long press switched M1 off)
 *
 *   1. M1 turns forward for 3.5 s: calibration. Every byte that changes on
 *      its own in this time is ignored later. Don't touch anything.
 *   2. M1 stops briefly and reverses: armed. Now press Prog (or anything else you want to
 *      find, e.g. an IR key).
 *   3. M1 stops for 2 s, then shows the first changed byte as pulses:
 *        offset from the start of the range as three decimal digits
 *        (hundreds, tens, ones; n short pulses = n, one long pulse = 0),
 *        then the lowest changed bit of that byte + 1 (1..8 pulses).
 *      Digits are separated by 2 s pauses.
 *   4. The program ends; the red LED blinks once for every byte that
 *      changed (up to 15).
 *
 * If M1 keeps turning backwards after the press, the
 * press doesn't show up in the range; stop the test with the IDE's Stop.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robo.h"

#ifndef SCAN_BASE
#define SCAN_BASE TA_BASE
#define SCAN_SIZE 0x200
#endif
#define AT(i)   (*(volatile unsigned char *)(SCAN_BASE + (i)))
#define NONE    0xFFFFu

static unsigned char snap[SCAN_SIZE];
static unsigned char noisy[SCAN_SIZE / 8];

static void wait10(unsigned short n)
{
    unsigned short t0 = TA_TIMER_10MS;
    while ((unsigned short)(TA_TIMER_10MS - t0) < n)
        ;
}

static void motor1(unsigned char dir)
{
    ta_motor(0, dir, MOTOR_REVERSE_PAUSE);
}

static int ignored(unsigned short off)
{
#if SCAN_BASE == TA_BASE
    /* analog values, timers. The outputs are watched too: the program
     * doesn't write them after arming, and a long Prog press seems to
     * make the firmware switch them off (test G on hardware). */
    if (off >= 0x10 && off < 0x40)
        return 1;
#endif
    return noisy[off >> 3] & (1u << (off & 7));
}

static void take_snapshot(void)
{
    unsigned short i;
    for (i = 0; i < SCAN_SIZE; i++)
        snap[i] = AT(i);
}

/* first byte that differs from the snapshot, or NONE */
static unsigned short find_change(void)
{
    unsigned short i;
    for (i = 0; i < SCAN_SIZE; i++)
        if (!ignored(i) && AT(i) != snap[i])
            return i;
    return NONE;
}

static void show_digit(unsigned char n)
{
    if (n == 0) {
        motor1(MOTOR_A);
        wait10(150);
        motor1(0);
    } else {
        while (n--) {
            motor1(MOTOR_A);
            wait10(40);
            motor1(0);
            wait10(40);
        }
    }
    wait10(200);
}

int main(void)
{
    unsigned short i, t0, first;
    unsigned char diff, bit, count;

    TA_MPWM(0) = 7;
    TA_MPWM(1) = 7;

    /* 1. calibration: M1 forward, learn which bytes change by themselves */
    motor1(MOTOR_A);
    wait10(50);
    take_snapshot();
    t0 = TA_TIMER_10MS;
    while ((unsigned short)(TA_TIMER_10MS - t0) < 300)
        for (i = 0; i < SCAN_SIZE; i++)
            if (AT(i) != snap[i])
                noisy[i >> 3] |= (unsigned char)(1u << (i & 7));

    /* 2. armed: M1 reverses */
    motor1(MOTOR_B);
    wait10(50);
    take_snapshot();
    do
        first = find_change();
    while (first == NONE);
    diff = (unsigned char)(AT(first) ^ snap[first]);

    /* count every byte that changed with it (give the firmware 50 ms) */
    wait10(5);
    count = 1;
    for (i = 0; i < SCAN_SIZE; i++)
        if (i != first && !ignored(i) && AT(i) != snap[i] && count < 15)
            count++;

    /* 3. show offset and bit */
    motor1(0);
    wait10(200);
    show_digit((unsigned char)(first / 100));
    show_digit((unsigned char)(first / 10 % 10));
    show_digit((unsigned char)(first % 10));
    for (bit = 0; bit < 7 && !(diff & (1u << bit)); bit++)
        ;
    show_digit((unsigned char)(bit + 1));

    /* 4. the red LED blinks `count` times */
    return count;
}
