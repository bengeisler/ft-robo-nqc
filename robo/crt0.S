; crt0.S - startup code for GCC programs on the fischertechnik Robo Interface.
;
; The firmware calls the program at <slot base> + 0x100 with a subroutine
; call and shows the value returned in R0L by blinking the red LED.
; We save the registers the firmware may rely on, copy initialised data
; and constants from the program slot to near RAM (GCC's m16c code uses
; 16 bit data pointers, so they must live below 64 KB), clear .bss, call
; main() and return to the firmware.
;
; SPDX-License-Identifier: MIT

        .ifndef STACK_SIZE
        .set    STACK_SIZE, 1024
        .endif

        .section .text.start,"ax",@progbits
        .global start
start:
        pushm   r1,r2,r3,a0,a1,sb,fb

        .ifndef NO_OWN_STACK
        ; switch to our own stack (the firmware's has only ~450 bytes free)
        stc     sp, a0
        mov.w   a0, __saved_sp
        ldc     #__stack_top, sp
        .endif

        ; copy .data (incl. .rodata) from the program slot to near RAM
        mov.w   #__data_size, r3
        cmp.w   #0, r3
        jeq     1f
        mov.b   #__data_load_hi, r1h
        mov.w   #__data_load_lo, a0
        mov.w   #__data_start, a1
        smovf.b
1:
        ; clear .bss
        mov.w   #__bss_size, r3
        cmp.w   #0, r3
        jeq     2f
        mov.b   #0, r0l
        mov.w   #__bss_start, a1
        sstr.b
2:
        jsr.a   _main

        .ifndef NO_OWN_STACK
        ; back to the firmware's stack; R0 (main's result) is kept
        mov.w   __saved_sp, a0
        ldc     a0, sp
        .endif
        popm    r1,r2,r3,a0,a1,sb,fb
        rts

; not cleared by the startup code
        .section .noinit,"aw",@nobits
        .balign 2
__saved_sp:
        .space  2
        .global __stack_top
__stack:
        .space  STACK_SIZE
__stack_top:

; GCC's m32c backend uses 16 bytes of RAM as extra "memory registers".
        .section .bss
        .global mem0, mem1, mem2, mem3, mem4, mem5, mem6, mem7
        .global mem8, mem9, mem10, mem11, mem12, mem13, mem14, mem15
mem0:   .space 1
mem1:   .space 1
mem2:   .space 1
mem3:   .space 1
mem4:   .space 1
mem5:   .space 1
mem6:   .space 1
mem7:   .space 1
mem8:   .space 1
mem9:   .space 1
mem10:  .space 1
mem11:  .space 1
mem12:  .space 1
mem13:  .space 1
mem14:  .space 1
mem15:  .space 1
