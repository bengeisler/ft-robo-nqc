/*
 * rcxload.h - find the NQC program appended to the image in the program
 * slot and copy it to RAM.
 *
 * Layout at __rcx_area (16 byte aligned end of the image):
 *   "RVM1"  u16 length (little endian)  u16 0  then <length> bytes of .rcx
 *
 * SPDX-License-Identifier: MIT
 */
#ifndef RCXLOAD_H
#define RCXLOAD_H

#include "rvm_types.h"

#define RCX_MAGIC "RVM1"
#define RCX_HEADER_SIZE 8

/* Copy n bytes from a 20 bit address to near RAM (M16C SMOVF). */
void far_copy(void *dst, rvm_u32 src, rvm_u16 n);

/* Address of the appended program area. */
rvm_u32 rcx_area(void);

/* Copy the appended .rcx to buf; returns its length, 0 if there is none
 * or it doesn't fit. */
rvm_u16 rcx_from_slot(rvm_u8 *buf, rvm_u16 cap);

#endif
