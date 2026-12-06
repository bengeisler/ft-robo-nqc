/*
 * robo.h - bare-metal access to the fischertechnik Robo Interface for
 * programs built with GCC (m32c-elf-gcc -mcpu=m16c).
 *
 * The interface firmware (version >= 1.66) runs user programs from one of
 * three slots and exchanges all I/O through the "transfer area" at address
 * 0x400, which it updates every 10 ms. Offsets below follow the layout
 * documented by fischertechnik/Knobloch for the Robo Interface C kit.
 *
 * SPDX-License-Identifier: MIT
 */
#ifndef ROBO_H
#define ROBO_H

#define TA_BASE 0x400

#define TA8(off)  (*(volatile unsigned char  *)(TA_BASE + (off)))
#define TA16(off) (*(volatile unsigned short *)(TA_BASE + (off)))

/* ---- inputs ---- */
#define TA_E_MAIN       TA8(0x00)   /* bit n = input I(n+1), 1 = closed   */
#define TA_DISTANCE     TA8(0x0C)   /* bit0 D1, bit1 D2 detected          */
#define TA_IR_KEYS      TA8(0x0E)
#define TA_BUTTONS      TA8(0x0F)   /* bit 0 Prog, bit 1 Port: 1 = pressed */
#define TA_AX           TA16(0x10)  /* analog inputs 0..1023              */
#define TA_AY           TA16(0x12)
#define TA_A1           TA16(0x14)
#define TA_A2           TA16(0x16)
#define TA_AV           TA16(0x1A)  /* supply voltage                     */
#define TA_D1           TA16(0x1C)
#define TA_D2           TA16(0x1E)
#define TA_TIMER_1MS    TA16(0x30)  /* free running timers                */
#define TA_TIMER_10MS   TA16(0x32)
#define TA_TIMER_100MS  TA16(0x34)
#define TA_E16(n)       TA16(0x100 + 2 * (n))   /* input n (0..7) as 16 bit */

/* ---- outputs ---- */
#define TA_M_MAIN       TA8(0x40)   /* 2 bits per motor: |M4B M4A ... M1B M1A| */
#define TA_MES_MAIN     TA8(0x48)   /* energy saver bits, 1 = saving      */
#define TA_MPWM(n)      TA8(0x50 + (n)) /* PWM of output O(n+1), 0..7      */
#define TA_MPWM_UPDATE  TA8(0xE1)   /* 1 = update always, 2 = once        */

#define MOTOR_A  1u                 /* "A" output of a motor pair active  */
#define MOTOR_B  2u                 /* "B" output of a motor pair active  */

/* Pause before a motor changes direction, in 10 ms ticks. Reversing a
 * running motor directly makes the interface restart (current spike, seen
 * on hardware with tests A and F). The firmware applies the outputs every
 * 10 ms, so the pause must be at least 2 ticks to reach the motor at all. */
#ifndef MOTOR_REVERSE_PAUSE
#define MOTOR_REVERSE_PAUSE 10
#endif

/* Set motor idx (0..3) to 0, MOTOR_A or MOTOR_B; the PWM is not changed.
 * A motor that changes direction is switched off for `pause` ticks first. */
static inline void ta_motor(unsigned char idx, unsigned char bits,
                            unsigned short pause)
{
    unsigned char shift = (unsigned char)(idx * 2);
    unsigned char m = (unsigned char)(TA_M_MAIN & ~(3u << shift));
    unsigned char old = (unsigned char)((TA_M_MAIN >> shift) & 3u);
    if (old && bits && old != bits && pause) {
        unsigned short t0;
        TA_M_MAIN = m;
        TA_MPWM_UPDATE = 2;
        t0 = TA_TIMER_10MS;
        while ((unsigned short)(TA_TIMER_10MS - t0) < pause)
            ;
    }
    TA_M_MAIN = (unsigned char)(m | (bits << shift));
    TA_MPWM_UPDATE = 2;
}

/* ---- the buttons ----
 * Every 10 ms the firmware reads Prog at the CPU pin P9.3 and Port at P4.5
 * (low = pressed) and, after 5 equal samples, puts the state into
 * TA_BUTTONS (from its code, confirmed on hardware with
 * tools/robo-usb/progtest.mjs). The IR receiver is at P8.2.
 * A Prog click ends a running program by itself (no code needed here). */
#define TA_BUTTON_PROG  1u
#define TA_BUTTON_PORT  2u
#define CPU_P4          (*(volatile unsigned char *)0x3E8)
#define CPU_P8          (*(volatile unsigned char *)0x3F0)
#define CPU_P9          (*(volatile unsigned char *)0x3F1)
#define CPU_P9_PROG     0x08u
#define CPU_P4_PORT     0x20u

/* ---- memory above 64 KB ----
 * GCC 5.5's __far support for the M16C emits LDE/STE the wrong way round
 * (the assembler rejects it), so these use the instructions directly:
 * LDE.B [A1A0],R0L = 74 A0, STE.B R0L,[A1A0] = 74 20 (M16C/60 manual). */
static __attribute__((noinline, unused)) unsigned char far_read8(unsigned long addr)
{
    register unsigned short a0 __asm__("a0") = (unsigned short)addr;
    register unsigned short a1 __asm__("a1") = (unsigned short)(addr >> 16);
    register unsigned short r0 __asm__("r0");
    __asm__ volatile ("lde.b [a1a0],r0l" : "=r"(r0) : "r"(a0), "r"(a1) : "memory");
    return (unsigned char)r0;
}

static __attribute__((noinline, unused)) void far_write8(unsigned long addr, unsigned char v)
{
    register unsigned short a0 __asm__("a0") = (unsigned short)addr;
    register unsigned short a1 __asm__("a1") = (unsigned short)(addr >> 16);
    register unsigned short r0 __asm__("r0") = v;
    __asm__ volatile ("ste.b r0l,[a1a0]" : : "r"(r0), "r"(a0), "r"(a1) : "memory");
}

/* ---- firmware calls (JSRS special page vectors) ---- */

/* Wait about `ms` milliseconds (firmware busy wait). */
static inline void ft_delay(unsigned short ms)
{
    register unsigned short r1 __asm__("r1") = ms;
    __asm__ volatile ("jsrs #30"
                      : "+r"(r1) : : "r0", "r2", "r3", "a0", "a1", "memory");
}

#endif /* ROBO_H */
