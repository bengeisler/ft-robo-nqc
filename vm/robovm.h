/*
 * robovm.h - a small interpreter for LEGO RCX 2.0 bytecode, as produced by
 * NQC (Not Quite C), for the fischertechnik Robo Interface.
 *
 * The VM is written in portable C89 without dynamic memory, so the same
 * source runs on the Robo Interface (M16C), on a PC (simulator, tests) and
 * in the browser (WebAssembly).
 *
 * Hardware access goes through the rvm_hal_* functions declared at the end
 * of this file; each platform provides its own implementation.
 *
 * SPDX-License-Identifier: MIT
 */
#ifndef ROBOVM_H
#define ROBOVM_H

#include "rvm_types.h"

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------ */
/* Limits (RCX 2.0 compatible; may be lowered for small targets)      */
/* ------------------------------------------------------------------ */

#ifndef RVM_MAX_TASKS
#define RVM_MAX_TASKS      10   /* tasks 0..9                        */
#endif
#ifndef RVM_MAX_SUBS
#define RVM_MAX_SUBS        8   /* subroutines 0..7                  */
#endif
#define RVM_GLOBAL_VARS    32   /* var[0..31] shared by all tasks    */
#define RVM_LOCAL_VARS     16   /* var[32..47] private to each task  */
#define RVM_TIMERS          4
#define RVM_COUNTERS        3
#define RVM_EVENTS         16
#define RVM_OUTPUTS         4   /* M1..M4 = OUT_A..OUT_D             */
#define RVM_INPUTS         14   /* see input numbering below         */
#define RVM_SUB_DEPTH       2
#define RVM_LOOP_DEPTH      4
#define RVM_MON_DEPTH       4
#define RVM_ACQ_DEPTH       2

/*
 * Input numbering (index used by SensorValue(n) and the HAL):
 *   0..7   digital inputs I1..I8
 *   8      AX   (resistance, 0..5.5 kOhm)
 *   9      AY   (resistance)
 *   10     A1   (voltage, 0..10 V)
 *   11     A2   (voltage)
 *   12     D1   (distance sensor)
 *   13     D2   (distance sensor)
 */
#define RVM_IN_AX   8
#define RVM_IN_AY   9
#define RVM_IN_A1  10
#define RVM_IN_A2  11
#define RVM_IN_D1  12
#define RVM_IN_D2  13

/* Motor states passed to rvm_hal_motor() */
#define RVM_MOTOR_FLOAT  0      /* outputs open, motor coasts       */
#define RVM_MOTOR_BRAKE  1      /* motor off (braked)               */
#define RVM_MOTOR_FWD    2
#define RVM_MOTOR_REV    3

/* Results of rvm_run() */
#define RVM_STOPPED  0          /* no program running                */
#define RVM_RUNNING  1
#define RVM_ERROR    2

/* Error codes (rvm.error) */
#define RVM_OK               0
#define RVM_ERR_IMAGE        1  /* not a valid RCXI image            */
#define RVM_ERR_OPCODE       2  /* unsupported/illegal opcode        */
#define RVM_ERR_SOURCE       3  /* unsupported value source          */
#define RVM_ERR_INDEX        4  /* index out of range                */
#define RVM_ERR_NO_TASK      5  /* start of a task that doesn't exist*/
#define RVM_ERR_NO_SUB       6  /* call of a missing subroutine      */
#define RVM_ERR_STACK        7  /* sub/loop/monitor stack overflow   */
#define RVM_ERR_TRUNCATED    8  /* instruction runs past chunk end   */
#define RVM_ERR_NO_MAIN      9  /* image has no task 0               */

/* ------------------------------------------------------------------ */
/* State                                                              */
/* ------------------------------------------------------------------ */

typedef struct {
    rvm_u16 offset;             /* offset of the bytecode in the image */
    rvm_u16 length;             /* 0 = chunk not present               */
} rvm_chunk;

typedef struct {
    rvm_u16 mask;               /* events being monitored              */
    rvm_u16 handler;            /* pc of the catch handler (task chunk)*/
} rvm_monitor;

typedef struct {
    rvm_u8  resources;
    rvm_u16 handler;
} rvm_acquire;

typedef struct {
    rvm_u8  running;
    rvm_u8  in_sub;             /* >0: executing a subroutine          */
    rvm_u8  sub_id[RVM_SUB_DEPTH];
    rvm_u16 ret_pc[RVM_SUB_DEPTH];
    rvm_u8  ret_sub[RVM_SUB_DEPTH]; /* 0xff = returning into task      */
    rvm_u8  cur_sub;            /* 0xff = task chunk                   */
    rvm_u16 pc;
    rvm_u8  waiting;
    rvm_u32 wake_ms;
    rvm_u8  priority;
    rvm_u16 active_events;      /* ActiveEvents(n)                     */
    rvm_u8  loop_sp;
    rvm_i16 loop_cnt[RVM_LOOP_DEPTH];
    rvm_u8  mon_sp;
    rvm_monitor mon[RVM_MON_DEPTH];
    rvm_u8  acq_sp;
    rvm_acquire acq[RVM_ACQ_DEPTH];
    rvm_i16 locals[RVM_LOCAL_VARS];
} rvm_task;

typedef struct {
    rvm_u8  mode;               /* 0 float, 0x40 off, 0x80 on          */
    rvm_u8  dir;                /* 0 rev, 0x80 fwd                     */
    rvm_u8  power;              /* 0..7                                */
    rvm_u8  last_state;         /* what was last sent to the HAL       */
    rvm_u8  last_power;
} rvm_output;

typedef struct {
    rvm_u8  type;               /* RCX sensor type (switch, light...)  */
    rvm_u8  mode;               /* mode<<5 | slope                     */
    rvm_i16 raw;                /* last sample, 0..1023                */
    rvm_u8  boolean;            /* debounced boolean value             */
    rvm_u8  prev_bool;
    rvm_i16 counter;            /* edge/pulse counters                 */
    rvm_i16 value_override;     /* set by ClearSensor for counters     */
} rvm_input;

typedef struct {
    rvm_u8  source;             /* 0xff = event not defined            */
    rvm_u8  type;
    rvm_i16 upper;
    rvm_i16 lower;
    rvm_i16 hysteresis;
    rvm_i16 click_time;         /* in 10 ms                            */
    rvm_i16 click_count;
    rvm_u8  state;              /* 0 low, 1 normal, 2 high, 3 unknown  */
    rvm_u8  prev_bool;
    rvm_u32 press_ms;           /* time of last press (for clicks)     */
} rvm_event;

typedef struct {
    const rvm_u8 *image;
    rvm_u16 image_len;
    rvm_chunk tasks[RVM_MAX_TASKS];
    rvm_chunk subs[RVM_MAX_SUBS];

    rvm_u8  state;              /* RVM_STOPPED / RUNNING / ERROR        */
    rvm_u8  error;
    rvm_u8  error_task;
    rvm_u16 error_pc;
    rvm_u8  error_op;

    rvm_u32 now_ms;
    rvm_u32 start_ms;
    rvm_u32 timer_base[RVM_TIMERS];
    rvm_i32 watch_base_min;

    rvm_i16 globals[RVM_GLOBAL_VARS];
    rvm_i16 counters[RVM_COUNTERS];
    rvm_task task[RVM_MAX_TASKS];
    rvm_output out[RVM_OUTPUTS];
    rvm_input in[RVM_INPUTS];
    rvm_event ev[RVM_EVENTS];
    rvm_u16 pending_events;     /* triggered, not yet dispatched        */
    rvm_u8  resource_owner[8];  /* task owning each resource, 0xff=none */

    rvm_u8  message;            /* last message received               */
    rvm_u8  message_new;
    rvm_u16 rand_state;
    rvm_u8  cur;                /* task currently executing            */
} rvm_t;

/* ------------------------------------------------------------------ */
/* API                                                                */
/* ------------------------------------------------------------------ */

/* Initialise the VM (outputs off, sensors at defaults). */
void rvm_init(rvm_t *vm);

/* Load an RCXI image (the .rcx file written by `nqc -TRCX2 -O`).
 * The image is not copied; it must stay valid while the VM uses it.
 * Returns RVM_OK or an error code. */
rvm_u8 rvm_load(rvm_t *vm, const rvm_u8 *image, rvm_u16 len);

/* Start the loaded program (task 0) at time now_ms. */
rvm_u8 rvm_start(rvm_t *vm, rvm_u32 now_ms);

/* Stop the program and switch all outputs off. */
void rvm_stop(rvm_t *vm);

/* Run the VM. Call this regularly (every 1..10 ms). Samples the inputs,
 * processes events and executes at most `budget` instructions.
 * Returns RVM_STOPPED, RVM_RUNNING or RVM_ERROR. */
rvm_u8 rvm_run(rvm_t *vm, rvm_u32 now_ms, rvm_u16 budget);

/* Deliver a message (RCX "IR message"; here: from the PC over USB). */
void rvm_receive_message(rvm_t *vm, rvm_u8 msg);

/* Milliseconds until the next task wakes up (for sleeping); 0 = busy. */
rvm_u32 rvm_idle_ms(const rvm_t *vm);

/* Read a variable (for debugging / the simulator UI). */
rvm_i16 rvm_get_var(const rvm_t *vm, rvm_u8 task, rvm_u8 index);

/* ------------------------------------------------------------------ */
/* Hardware abstraction - implemented per platform                    */
/* ------------------------------------------------------------------ */

/* Set motor output idx (0..3 = M1..M4). state: RVM_MOTOR_*, power 0..7. */
void rvm_hal_motor(rvm_u8 idx, rvm_u8 state, rvm_u8 power);

/* Read input idx (see numbering above) as a raw value 0..1023.
 * Digital inputs I1..I8: return 0 when the switch is CLOSED and 1023
 * when it is OPEN (this matches the RCX touch sensor convention). */
rvm_i16 rvm_hal_input(rvm_u8 idx);

/* Send a message to the PC (NQC: SendMessage). */
void rvm_hal_send_message(rvm_u8 msg);

/* Sound (NQC: PlayTone/PlaySound). duration in 10 ms. */
void rvm_hal_tone(rvm_u16 freq, rvm_u8 duration);
void rvm_hal_sound(rvm_u8 sound);

/* Show a value (NQC: SetUserDisplay). */
void rvm_hal_display(rvm_i16 value);

/* Datalog (NQC: CreateDatalog / AddToDatalog). */
void rvm_hal_datalog_create(rvm_i16 size);
void rvm_hal_datalog_add(rvm_i16 value);

#ifdef RVM_TRACE
/* Called before each instruction (debug builds only). sub = 0xff: task. */
void rvm_hal_trace(rvm_u8 task, rvm_u8 sub, rvm_u16 pc, const rvm_u8 *ins, rvm_u8 len);
#endif

#ifdef __cplusplus
}
#endif

#endif /* ROBOVM_H */
