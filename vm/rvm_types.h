/*
 * rvm_types.h - portable integer types for the Robo VM.
 *
 * The VM must compile with old embedded toolchains (e.g. the Renesas NC30
 * compiler for the M16C in the fischertechnik Robo Interface), which may
 * not ship <stdint.h>. On the M16C, `int` is 16 bit, so all code uses the
 * explicit types below.
 *
 * SPDX-License-Identifier: MIT
 */
#ifndef RVM_TYPES_H
#define RVM_TYPES_H

#if defined(RVM_NO_STDINT)
  /* M16C / NC30: char=8, short=16, int=16, long=32 */
  typedef signed char    rvm_i8;
  typedef unsigned char  rvm_u8;
  typedef short          rvm_i16;
  typedef unsigned short rvm_u16;
  typedef long           rvm_i32;
  typedef unsigned long  rvm_u32;
#else
  #include <stdint.h>
  typedef int8_t   rvm_i8;
  typedef uint8_t  rvm_u8;
  typedef int16_t  rvm_i16;
  typedef uint16_t rvm_u16;
  typedef int32_t  rvm_i32;
  typedef uint32_t rvm_u32;
#endif

#endif /* RVM_TYPES_H */
