/*
 * robovm.c - RCX 2.0 bytecode interpreter for the fischertechnik Robo
 * Interface. See robovm.h for the API and docs/vm.md for the
 * instruction set.
 *
 * Written in C89 on purpose: no // comments, no declarations after
 * statements, no stdint/stdlib/string dependency, no dynamic memory.
 *
 * SPDX-License-Identifier: MIT
 */
#include "robovm.h"

/* ------------------------------------------------------------------ */
/* RCX constants                                                      */
/* ------------------------------------------------------------------ */

/* value source types */
#define SRC_VAR          0
#define SRC_TIMER        1
#define SRC_CONST        2
#define SRC_OUTPUT       3
#define SRC_RANDOM       4
#define SRC_PROGRAM      8
#define SRC_INPUT        9
#define SRC_SENSOR_TYPE 10
#define SRC_SENSOR_MODE 11
#define SRC_SENSOR_RAW  12
#define SRC_SENSOR_BOOL 13
#define SRC_WATCH       14
#define SRC_MESSAGE     15
#define SRC_GLOBAL_OUT  17
#define SRC_COUNTER     21
#define SRC_TASK_EVENTS 23
#define SRC_EVENT_STATE 25
#define SRC_FAST_TIMER  26
#define SRC_CLICK_COUNT 27
#define SRC_UPPER       28
#define SRC_LOWER       29
#define SRC_HYST        30
#define SRC_CLICK_TIME  31
#define SRC_BATTERY     34
#define SRC_FW_VERSION  35
#define SRC_INDIRECT    36

/* event types */
#define EV_PRESSED      0
#define EV_RELEASED     1
#define EV_PULSE        2
#define EV_EDGE         3
#define EV_FASTCHANGE   7
#define EV_LOW          8
#define EV_NORMAL       9
#define EV_HIGH        10
#define EV_CLICK       11
#define EV_DOUBLECLICK 12
#define EV_MESSAGE     14
#define EV_NONE        16

#define NO_SUB  0xff
#define NO_TASK 0xff

#define LE16(p) ((rvm_i16)((rvm_u16)(p)[0] | ((rvm_u16)(p)[1] << 8)))

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

static void zero(void *p, rvm_u16 n)
{
    rvm_u8 *b = (rvm_u8 *)p;
    while (n--) *b++ = 0;
}

static void fail(rvm_t *vm, rvm_u8 err, rvm_u8 op)
{
    if (vm->state == RVM_ERROR) return;
    vm->state = RVM_ERROR;
    vm->error = err;
    vm->error_task = vm->cur;
    vm->error_pc = (vm->cur < RVM_MAX_TASKS) ? vm->task[vm->cur].pc : 0;
    vm->error_op = op;
}

static rvm_u16 rnd(rvm_t *vm)
{
    /* xorshift16 */
    rvm_u16 x = vm->rand_state;
    if (x == 0) x = 0xACE1u;
    x ^= (rvm_u16)(x << 7);
    x ^= (rvm_u16)(x >> 9);
    x ^= (rvm_u16)(x << 8);
    vm->rand_state = x;
    return x;
}

/* RCX relative jump encoding: 7 bits + sign bit in the low byte, the
 * high byte holds bits 7..14 (see NQC RCX_Disasm.cpp ComputeOffset). */
static rvm_i16 jump_offset(rvm_u8 b1, rvm_u8 b2)
{
    rvm_i16 x = (rvm_i16)((b1 & 0x7f) + ((rvm_i16)b2 << 7));
    return (b1 & 0x80) ? (rvm_i16)-x : x;
}

/* ------------------------------------------------------------------ */
/* Outputs                                                            */
/* ------------------------------------------------------------------ */

static void apply_outputs(rvm_t *vm)
{
    rvm_u8 i, st;
    for (i = 0; i < RVM_OUTPUTS; i++) {
        rvm_output *o = &vm->out[i];
        if (o->mode == 0x80)
            st = (o->dir == 0x80) ? RVM_MOTOR_FWD : RVM_MOTOR_REV;
        else if (o->mode == 0x40)
            st = RVM_MOTOR_BRAKE;
        else
            st = RVM_MOTOR_FLOAT;
        if (st != o->last_state || o->power != o->last_power) {
            o->last_state = st;
            o->last_power = o->power;
            rvm_hal_motor(i, st, o->power);
        }
    }
}

static void reset_outputs(rvm_t *vm)
{
    rvm_u8 i;
    for (i = 0; i < RVM_OUTPUTS; i++) {
        vm->out[i].mode = 0;        /* float */
        vm->out[i].dir = 0x80;      /* forward */
        vm->out[i].power = 7;
    }
    apply_outputs(vm);
}

/* ------------------------------------------------------------------ */
/* Inputs                                                             */
/* ------------------------------------------------------------------ */

static void reset_inputs(rvm_t *vm)
{
    rvm_u8 i;
    for (i = 0; i < RVM_INPUTS; i++) {
        rvm_input *in = &vm->in[i];
        /* I1..I8 default to touch sensors, so `SENSOR_1 == 1` works
         * without SetSensor(); analog inputs default to raw values. */
        in->type = (i < 8) ? 1 : 0;
        in->mode = (i < 8) ? 0x20 : 0x00;
        in->counter = 0;
        in->boolean = 0;
        in->prev_bool = 0;
    }
}

static void sample_inputs(rvm_t *vm)
{
    rvm_u8 i;
    for (i = 0; i < RVM_INPUTS; i++) {
        rvm_input *in = &vm->in[i];
        rvm_i16 raw = rvm_hal_input(i);
        if (raw < 0) raw = 0;
        if (raw > 1023) raw = 1023;
        in->raw = raw;
        in->prev_bool = in->boolean;
        /* RCX boolean thresholds with hysteresis (45% / 55%) */
        if (raw < 460) in->boolean = 1;
        else if (raw > 562) in->boolean = 0;
        if (in->boolean != in->prev_bool) {
            rvm_u8 m = (rvm_u8)(in->mode & 0xe0);
            if (m == 0x40) in->counter++;                 /* edge   */
            else if (m == 0x60 && !in->boolean) in->counter++; /* pulse */
        }
    }
}

static rvm_i16 input_value(const rvm_input *in)
{
    rvm_i32 v;
    switch (in->mode & 0xe0) {
    case 0x00: return in->raw;
    case 0x20: return in->boolean;
    case 0x40:
    case 0x60:
    case 0xe0: return in->counter;
    case 0x80:
        v = ((rvm_i32)(1023 - in->raw) * 100) / 1023;
        return (rvm_i16)v;
    case 0xa0:          /* tenths of degree Celsius (RCX formula) */
        v = ((rvm_i32)(785 - in->raw) * 10) / 8;
        return (rvm_i16)v;
    case 0xc0:          /* tenths of degree Fahrenheit */
        v = ((rvm_i32)(785 - in->raw) * 10) / 8;
        v = v * 9 / 5 + 320;
        return (rvm_i16)v;
    }
    return in->raw;
}

/* ------------------------------------------------------------------ */
/* Variables and value sources                                        */
/* ------------------------------------------------------------------ */

static rvm_i16 *var_ptr(rvm_t *vm, rvm_u8 tid, rvm_u16 idx)
{
    if (idx < RVM_GLOBAL_VARS) return &vm->globals[idx];
    if (idx < RVM_GLOBAL_VARS + RVM_LOCAL_VARS)
        return &vm->task[tid].locals[idx - RVM_GLOBAL_VARS];
    fail(vm, RVM_ERR_INDEX, 0);
    return 0;
}

static rvm_i16 timer_value(rvm_t *vm, rvm_u16 n, rvm_u16 div)
{
    if (n >= RVM_TIMERS) { fail(vm, RVM_ERR_INDEX, 0); return 0; }
    return (rvm_i16)((vm->now_ms - vm->timer_base[n]) / div);
}

static rvm_i16 output_status(rvm_t *vm, rvm_u16 n)
{
    rvm_output *o;
    if (n >= RVM_OUTPUTS) { fail(vm, RVM_ERR_INDEX, 0); return 0; }
    o = &vm->out[n];
    return (rvm_i16)(o->power | (o->dir == 0x80 ? 0x08 : 0) | o->mode);
}

static rvm_event *event_ptr(rvm_t *vm, rvm_u16 n)
{
    if (n >= RVM_EVENTS) { fail(vm, RVM_ERR_INDEX, 0); return 0; }
    return &vm->ev[n];
}

static rvm_i16 get_value(rvm_t *vm, rvm_u8 tid, rvm_u8 type, rvm_i16 data)
{
    rvm_u16 d = (rvm_u16)data;
    rvm_i16 *p;
    rvm_event *e;

    switch (type) {
    case SRC_VAR:
        p = var_ptr(vm, tid, d);
        return p ? *p : 0;
    case SRC_TIMER:      return timer_value(vm, d, 100);
    case SRC_FAST_TIMER: return timer_value(vm, d, 10);
    case SRC_CONST:      return data;
    case SRC_OUTPUT:     return output_status(vm, d);
    case SRC_RANDOM:
        if (data < 0) return 0;
        return (rvm_i16)(rnd(vm) % ((rvm_u16)data + 1));
    case SRC_PROGRAM:    return 1;
    case SRC_INPUT:
    case SRC_SENSOR_TYPE:
    case SRC_SENSOR_MODE:
    case SRC_SENSOR_RAW:
    case SRC_SENSOR_BOOL:
        if (d >= RVM_INPUTS) { fail(vm, RVM_ERR_INDEX, 0); return 0; }
        switch (type) {
        case SRC_INPUT:       return input_value(&vm->in[d]);
        case SRC_SENSOR_TYPE: return vm->in[d].type;
        case SRC_SENSOR_MODE: return vm->in[d].mode;
        case SRC_SENSOR_RAW:  return vm->in[d].raw;
        default:              return vm->in[d].boolean;
        }
    case SRC_WATCH:
        return (rvm_i16)((vm->watch_base_min +
                (rvm_i32)((vm->now_ms - vm->start_ms) / 60000UL)) % 1440);
    case SRC_MESSAGE:    return vm->message;
    case SRC_GLOBAL_OUT: return 0;
    case SRC_COUNTER:
        if (d >= RVM_COUNTERS) { fail(vm, RVM_ERR_INDEX, 0); return 0; }
        return vm->counters[d];
    case SRC_TASK_EVENTS:
        if (d == 10 || d == 16) d = vm->cur;   /* "current task" */
        if (d >= RVM_MAX_TASKS) { fail(vm, RVM_ERR_INDEX, 0); return 0; }
        return (rvm_i16)vm->task[d].active_events;
    case SRC_EVENT_STATE:
    case SRC_CLICK_COUNT:
    case SRC_UPPER:
    case SRC_LOWER:
    case SRC_HYST:
    case SRC_CLICK_TIME:
        e = event_ptr(vm, d);
        if (!e) return 0;
        switch (type) {
        case SRC_EVENT_STATE: return e->state;
        case SRC_CLICK_COUNT: return e->click_count;
        case SRC_UPPER:       return e->upper;
        case SRC_LOWER:       return e->lower;
        case SRC_HYST:        return e->hysteresis;
        default:              return e->click_time;
        }
    case SRC_BATTERY:    return 9000;     /* mV; not measured yet */
    case SRC_FW_VERSION: return 0x0100;
    case SRC_INDIRECT:
        p = var_ptr(vm, tid, d);
        if (!p) return 0;
        p = var_ptr(vm, tid, (rvm_u16)*p);
        return p ? *p : 0;
    }
    fail(vm, RVM_ERR_SOURCE, type);
    return 0;
}

static void set_value(rvm_t *vm, rvm_u8 tid, rvm_u8 type, rvm_u8 d, rvm_i16 v)
{
    rvm_i16 *p;
    rvm_event *e;

    switch (type) {
    case SRC_VAR:
        p = var_ptr(vm, tid, d);
        if (p) *p = v;
        return;
    case SRC_INDIRECT:
        p = var_ptr(vm, tid, d);
        if (!p) return;
        p = var_ptr(vm, tid, (rvm_u16)*p);
        if (p) *p = v;
        return;
    case SRC_TIMER:
    case SRC_FAST_TIMER:
        if (d >= RVM_TIMERS) { fail(vm, RVM_ERR_INDEX, 0); return; }
        vm->timer_base[d] = vm->now_ms -
            (rvm_u32)((rvm_i32)v * (type == SRC_TIMER ? 100 : 10));
        return;
    case SRC_RANDOM:
        vm->rand_state = (rvm_u16)v;
        return;
    case SRC_SENSOR_TYPE:
    case SRC_SENSOR_MODE:
        if (d >= RVM_INPUTS) { fail(vm, RVM_ERR_INDEX, 0); return; }
        if (type == SRC_SENSOR_TYPE) vm->in[d].type = (rvm_u8)v;
        else vm->in[d].mode = (rvm_u8)v;
        return;
    case SRC_WATCH:
        vm->watch_base_min = (rvm_i32)v -
            (rvm_i32)((vm->now_ms - vm->start_ms) / 60000UL);
        return;
    case SRC_MESSAGE:
        vm->message = (rvm_u8)v;
        return;
    case SRC_COUNTER:
        if (d >= RVM_COUNTERS) { fail(vm, RVM_ERR_INDEX, 0); return; }
        vm->counters[d] = v;
        return;
    case SRC_CLICK_COUNT:
    case SRC_UPPER:
    case SRC_LOWER:
    case SRC_HYST:
    case SRC_CLICK_TIME:
        e = event_ptr(vm, d);
        if (!e) return;
        switch (type) {
        case SRC_CLICK_COUNT: e->click_count = v; break;
        case SRC_UPPER:       e->upper = v; break;
        case SRC_LOWER:       e->lower = v; break;
        case SRC_HYST:        e->hysteresis = v; break;
        default:              e->click_time = v; break;
        }
        return;
    }
    fail(vm, RVM_ERR_SOURCE, type);
}

/* ------------------------------------------------------------------ */
/* Tasks, resources and events                                        */
/* ------------------------------------------------------------------ */

static void release_resources(rvm_t *vm, rvm_u8 tid, rvm_u8 res)
{
    rvm_u8 i;
    for (i = 0; i < 8; i++)
        if ((res & (1u << i)) && vm->resource_owner[i] == tid)
            vm->resource_owner[i] = NO_TASK;
}

static void reset_task(rvm_t *vm, rvm_u8 tid)
{
    rvm_task *t = &vm->task[tid];
    release_resources(vm, tid, 0xff);
    zero(t, sizeof(*t));
    t->cur_sub = NO_SUB;
}

static void start_task(rvm_t *vm, rvm_u8 tid)
{
    if (tid >= RVM_MAX_TASKS || vm->tasks[tid].length == 0) {
        fail(vm, RVM_ERR_NO_TASK, tid);
        return;
    }
    reset_task(vm, tid);
    vm->task[tid].running = 1;
}

static void stop_task(rvm_t *vm, rvm_u8 tid)
{
    if (tid >= RVM_MAX_TASKS) return;
    reset_task(vm, tid);
}

/* Jump a task to a catch handler (event or lost resource). */
static void jump_to_handler(rvm_t *vm, rvm_u8 tid, rvm_u16 handler, rvm_u8 sub)
{
    rvm_task *t = &vm->task[tid];
    t->waiting = 0;
    if (sub == NO_SUB) {
        t->in_sub = 0;
        t->cur_sub = NO_SUB;
    }
    t->pc = handler;
    (void)vm;
}

static void dispatch_events(rvm_t *vm)
{
    rvm_u8 tid, lvl;
    rvm_u16 ev = vm->pending_events;
    if (!ev) return;
    vm->pending_events = 0;

    for (tid = 0; tid < RVM_MAX_TASKS; tid++) {
        rvm_task *t = &vm->task[tid];
        if (!t->running) continue;
        for (lvl = 0; lvl < t->mon_sp; lvl++) {
            if (t->mon[lvl].mask & ev) {
                t->active_events = (rvm_u16)(t->mon[lvl].mask & ev);
                t->mon_sp = lvl;
                jump_to_handler(vm, tid, t->mon[lvl].handler, NO_SUB);
                break;
            }
        }
    }
}

static rvm_i16 event_source_value(rvm_t *vm, rvm_u8 src, rvm_u8 *is_bool, rvm_u8 *bval)
{
    rvm_input *in = 0;
    *is_bool = 0;
    *bval = 0;
    /* RCX2 sources: 0..2 sensors, 3..6 timers, 7 message, 8..10 counters.
     * Robo extension: 11..15 = inputs I4..I8, 16..21 = AX AY A1 A2 D1 D2 */
    if (src <= 2) in = &vm->in[src];
    else if (src >= 11 && src <= 15) in = &vm->in[src - 8];
    else if (src >= 16 && src <= 21) in = &vm->in[src - 8];
    if (in) {
        *is_bool = 1;
        *bval = in->boolean;
        return input_value(in);
    }
    if (src >= 3 && src <= 6) return timer_value(vm, (rvm_u16)(src - 3), 100);
    if (src == 7) return vm->message;
    if (src >= 8 && src <= 10) return vm->counters[src - 8];
    return 0;
}

static void process_events(rvm_t *vm, rvm_u8 msg_new)
{
    rvm_u8 i;
    for (i = 0; i < RVM_EVENTS; i++) {
        rvm_event *e = &vm->ev[i];
        rvm_u8 is_bool, b, st, fire = 0;
        rvm_i16 v;
        if (e->source == 0xff || e->type == EV_NONE) continue;
        v = event_source_value(vm, e->source, &is_bool, &b);
        if (!is_bool) b = (rvm_u8)(v != 0);

        /* low / normal / high state with hysteresis */
        st = e->state;
        if (st == 3) {
            st = (rvm_u8)((v > e->upper) ? 2 : (v < e->lower) ? 0 : 1);
        } else if (st == 2) {
            if ((rvm_i32)v < (rvm_i32)e->upper - e->hysteresis)
                st = (rvm_u8)((v < e->lower) ? 0 : 1);
        } else if (st == 0) {
            if ((rvm_i32)v > (rvm_i32)e->lower + e->hysteresis)
                st = (rvm_u8)((v > e->upper) ? 2 : 1);
        } else {
            if (v > e->upper) st = 2;
            else if (v < e->lower) st = 0;
        }

        switch (e->type) {
        case EV_PRESSED:  fire = (rvm_u8)(b && !e->prev_bool); break;
        case EV_RELEASED:
        case EV_PULSE:    fire = (rvm_u8)(!b && e->prev_bool); break;
        case EV_EDGE:     fire = (rvm_u8)(b != e->prev_bool); break;
        case EV_LOW:      fire = (rvm_u8)(st == 0 && e->state != 0); break;
        case EV_NORMAL:   fire = (rvm_u8)(st == 1 && e->state != 1); break;
        case EV_HIGH:     fire = (rvm_u8)(st == 2 && e->state != 2); break;
        case EV_MESSAGE:  fire = msg_new; break;
        case EV_CLICK:
        case EV_DOUBLECLICK:
            if (b && !e->prev_bool) e->press_ms = vm->now_ms;
            if (!b && e->prev_bool &&
                vm->now_ms - e->press_ms <= (rvm_u32)e->click_time * (rvm_u32)10) {
                e->click_count++;
                if (e->type == EV_CLICK) fire = 1;
                else if (e->click_count >= 2) { fire = 1; e->click_count = 0; }
            }
            break;
        default: break;
        }
        e->state = st;
        e->prev_bool = b;
        if (fire) vm->pending_events |= (rvm_u16)(1u << i);
    }
}

static void clear_events(rvm_t *vm)
{
    rvm_u8 i;
    for (i = 0; i < RVM_EVENTS; i++) {
        rvm_event *e = &vm->ev[i];
        zero(e, sizeof(*e));
        e->source = 0xff;
        e->type = EV_NONE;
        e->upper = 32767;
        e->lower = -32768;
        e->click_time = 50;
        e->state = 3;
    }
    vm->pending_events = 0;
}

/* acquire(): returns 1 if access was granted */
static rvm_u8 acquire(rvm_t *vm, rvm_u8 tid, rvm_u8 res, rvm_u16 handler)
{
    rvm_u8 i, j, owner;
    rvm_task *t = &vm->task[tid];

    for (i = 0; i < 8; i++) {
        if (!(res & (1u << i))) continue;
        owner = vm->resource_owner[i];
        if (owner == NO_TASK || owner == tid) continue;
        /* lower number = higher priority; equal priority can't preempt */
        if (vm->task[owner].priority <= t->priority) return 0;
    }
    /* preempt lower priority owners */
    for (i = 0; i < 8; i++) {
        if (!(res & (1u << i))) continue;
        owner = vm->resource_owner[i];
        if (owner == NO_TASK || owner == tid) continue;
        {
            rvm_task *o = &vm->task[owner];
            for (j = 0; j < o->acq_sp; j++) {
                if (o->acq[j].resources & (1u << i)) {
                    rvm_u8 k;
                    for (k = j; k < o->acq_sp; k++)
                        release_resources(vm, owner, o->acq[k].resources);
                    o->acq_sp = j;
                    jump_to_handler(vm, owner, o->acq[j].handler, NO_SUB);
                    break;
                }
            }
            release_resources(vm, owner, (rvm_u8)(1u << i));
        }
    }
    if (t->acq_sp >= RVM_ACQ_DEPTH) { fail(vm, RVM_ERR_STACK, 0x73); return 0; }
    t->acq[t->acq_sp].resources = res;
    t->acq[t->acq_sp].handler = handler;
    t->acq_sp++;
    for (i = 0; i < 8; i++)
        if (res & (1u << i)) vm->resource_owner[i] = tid;
    return 1;
}

/* ------------------------------------------------------------------ */
/* Instruction decoding                                               */
/* ------------------------------------------------------------------ */

/* Total length of an instruction (opcode + arguments), 0 = unknown. */
static rvm_u8 op_length(rvm_u8 op)
{
    switch (op) {
    case 0x50: case 0x90: case 0x60: case 0xf6: case 0xb0: case 0xa0:
    case 0x80: case 0x06: case 0xd0: case 0xe0:
        return 1;
    case 0x21: case 0xe1: case 0x51: case 0x71: case 0x81: case 0xd1:
    case 0x31: case 0xa1: case 0x17: case 0x37: case 0x27: case 0xa7:
    case 0x97: case 0xb7: case 0x77: case 0x67: case 0xd7: case 0xf7:
    case 0xb1:
        return 2;
    case 0x42: case 0x32: case 0xb2: case 0x52: case 0x62: case 0x22:
    case 0x82: case 0x92: case 0x72: case 0xf2: case 0x02: case 0xc2:
        return 3;
    case 0x13: case 0x43: case 0x23: case 0x33: case 0xf3: case 0x03:
    case 0x73: case 0xa3: case 0x93:
        return 4;
    case 0x14: case 0x24: case 0x34: case 0x44: case 0x54: case 0x64:
    case 0x74: case 0x84: case 0x94: case 0xb4: case 0x04:
        return 5;
    case 0xb5: case 0xe5: case 0x05:
        return 6;
    case 0x85:
        return 7;
    case 0x95:
        return 8;
    }
    return 0;
}

static const rvm_chunk *current_chunk(rvm_t *vm, rvm_u8 tid)
{
    rvm_task *t = &vm->task[tid];
    return (t->cur_sub == NO_SUB) ? &vm->tasks[tid] : &vm->subs[t->cur_sub];
}

static void do_return(rvm_t *vm, rvm_task *t)
{
    (void)vm;
    if (t->in_sub == 0) return;
    t->in_sub--;
    t->pc = t->ret_pc[t->in_sub];
    t->cur_sub = t->ret_sub[t->in_sub];
}

static rvm_u8 compare(rvm_i16 a, rvm_u8 rel, rvm_i16 b)
{
    switch (rel) {
    case 0: return (rvm_u8)(a <= b);
    case 1: return (rvm_u8)(a >= b);
    case 2: return (rvm_u8)(a != b);
    default: return (rvm_u8)(a == b);
    }
}

static void set_outputs_dir(rvm_t *vm, rvm_u8 b)
{
    rvm_u8 i;
    for (i = 0; i < RVM_OUTPUTS; i++) {
        if (!(b & (1u << i))) continue;
        switch (b & 0xc0) {
        case 0x00: vm->out[i].dir = 0x00; break;
        case 0x40: vm->out[i].dir = (rvm_u8)(vm->out[i].dir ^ 0x80); break;
        default:   vm->out[i].dir = 0x80; break;
        }
    }
    apply_outputs(vm);
}

static void set_outputs_mode(rvm_t *vm, rvm_u8 b)
{
    rvm_u8 i;
    for (i = 0; i < RVM_OUTPUTS; i++)
        if (b & (1u << i)) vm->out[i].mode = (rvm_u8)(b & 0xc0);
    apply_outputs(vm);
}

/* Execute one instruction of task tid. */
static void step(rvm_t *vm, rvm_u8 tid)
{
    rvm_task *t = &vm->task[tid];
    const rvm_chunk *ch = current_chunk(vm, tid);
    const rvm_u8 *code, *p;
    rvm_u16 pc = t->pc, next;
    rvm_u8 op, len;
    rvm_i16 v, *var;

    vm->cur = tid;

    if (pc >= ch->length) {
        /* end of chunk: return from sub, or the task ends */
        if (t->in_sub) do_return(vm, t);
        else stop_task(vm, tid);
        return;
    }

    code = vm->image + ch->offset;
    op = code[pc];
    len = op_length(op);
    if (len == 0) { fail(vm, RVM_ERR_OPCODE, op); return; }
    if ((rvm_u16)(pc + len) > ch->length) { fail(vm, RVM_ERR_TRUNCATED, op); return; }
    p = code + pc + 1;
    next = (rvm_u16)(pc + len);
#ifdef RVM_TRACE
    rvm_hal_trace(tid, t->cur_sub, pc, code + pc, len);
#endif

    switch (op) {

    /* ---- outputs ---- */
    case 0x21: set_outputs_mode(vm, p[0]); break;
    case 0xe1: set_outputs_dir(vm, p[0]); break;
    case 0x13: {                                    /* pwr */
        rvm_u8 i;
        v = get_value(vm, tid, p[1], (rvm_i16)p[2]);
        if (v < 0) v = 0;
        if (v > 7) v = 7;
        for (i = 0; i < RVM_OUTPUTS; i++)
            if (p[0] & (1u << i)) vm->out[i].power = (rvm_u8)v;
        apply_outputs(vm);
        break;
    }
    case 0x77: case 0x67: case 0xa3:                /* global output ctl */
        break;

    /* ---- sensors ---- */
    case 0x32:                                      /* sent */
    case 0x42:                                      /* senm */
    case 0xd1:                                      /* senz */
        if (p[0] >= RVM_INPUTS) { fail(vm, RVM_ERR_INDEX, op); return; }
        if (op == 0x32) vm->in[p[0]].type = p[1];
        else if (op == 0x42) { vm->in[p[0]].mode = p[1]; vm->in[p[0]].counter = 0; }
        else vm->in[p[0]].counter = 0;
        break;

    /* ---- timing ---- */
    case 0x43:                                      /* wait (10 ms) */
        v = get_value(vm, tid, p[0], LE16(p + 1));
        t->pc = next;
        if (v > 0) {
            t->waiting = 1;
            t->wake_ms = vm->now_ms + (rvm_u32)v * (rvm_u32)10;
        }
        return;
    case 0xa1:                                      /* tmrz */
        if (p[0] >= RVM_TIMERS) { fail(vm, RVM_ERR_INDEX, op); return; }
        vm->timer_base[p[0]] = vm->now_ms;
        break;
    case 0x22:                                      /* setw h m */
        vm->watch_base_min = (rvm_i32)p[0] * 60 + p[1] -
            (rvm_i32)((vm->now_ms - vm->start_ms) / 60000UL);
        break;

    /* ---- sound / display / misc ---- */
    case 0x23: rvm_hal_tone((rvm_u16)LE16(p), p[2]); break;
    case 0x51: rvm_hal_sound(p[0]); break;
    case 0x02:                                      /* playv var, dur */
        var = var_ptr(vm, tid, p[0]);
        if (var) rvm_hal_tone((rvm_u16)*var, p[1]);
        break;
    case 0x80: case 0xd0: case 0xe0: break;         /* sound control */
    case 0x33: break;                               /* SelectDisplay */
    case 0xe5:                                      /* SetUserDisplay */
        rvm_hal_display(get_value(vm, tid, p[2], LE16(p + 3)));
        break;
    case 0x31: case 0xb1: case 0xc2: case 0x04: break; /* tx power, sleep, uart, calibrate */
    case 0x52: rvm_hal_datalog_create(LE16(p)); break;
    case 0x62: rvm_hal_datalog_add(get_value(vm, tid, p[0], (rvm_i16)p[1])); break;
    case 0x60:                                      /* power off */
        rvm_stop(vm);
        return;

    /* ---- messages ---- */
    case 0x90: vm->message = 0; break;
    case 0xf7: vm->message = p[0]; break;
    case 0xb2:
        rvm_hal_send_message((rvm_u8)get_value(vm, tid, p[0], (rvm_i16)p[1]));
        break;

    /* ---- arithmetic: setv sumv subv divv mulv sgnv absv andv orv ---- */
    case 0x14: case 0x24: case 0x34: case 0x44: case 0x54:
    case 0x64: case 0x74: case 0x84: case 0x94:
        v = get_value(vm, tid, p[1], LE16(p + 2));
        var = var_ptr(vm, tid, p[0]);
        if (!var) return;
        switch (op) {
        case 0x14: *var = v; break;
        case 0x24: *var = (rvm_i16)(*var + v); break;
        case 0x34: *var = (rvm_i16)(*var - v); break;
        case 0x44: if (v != 0) *var = (rvm_i16)(*var / v); break;
        case 0x54: *var = (rvm_i16)((rvm_i32)*var * v); break;
        case 0x64: *var = (rvm_i16)(v > 0 ? 1 : (v < 0 ? -1 : 0)); break;
        case 0x74: *var = (rvm_i16)(v < 0 ? -v : v); break;
        case 0x84: *var = (rvm_i16)(*var & v); break;
        default:   *var = (rvm_i16)(*var | v); break;
        }
        break;
    case 0x05:                                      /* set dst, src */
        v = get_value(vm, tid, p[2], LE16(p + 3));
        set_value(vm, tid, p[0], p[1], v);
        break;

    /* ---- counters ---- */
    case 0x97: case 0xa7: case 0xb7:
        if (p[0] >= RVM_COUNTERS) { fail(vm, RVM_ERR_INDEX, op); return; }
        if (op == 0x97) vm->counters[p[0]]++;
        else if (op == 0xa7) vm->counters[p[0]]--;
        else vm->counters[p[0]] = 0;
        break;

    /* ---- control flow ---- */
    case 0x27:                                      /* jmp */
        t->pc = (rvm_u16)(pc + 1 + jump_offset(p[0], 0));
        return;
    case 0x72:                                      /* jmpl */
        t->pc = (rvm_u16)(pc + 1 + jump_offset(p[0], p[1]));
        return;
    case 0x85:                                      /* chk */
    case 0x95: {                                    /* chkl */
        rvm_i16 a = get_value(vm, tid, (rvm_u8)(p[0] & 0x3f), LE16(p + 2));
        rvm_i16 b = get_value(vm, tid, p[1], (rvm_i16)p[4]);
        if (compare(a, (rvm_u8)(p[0] >> 6), b)) {
            if (op == 0x85) t->pc = (rvm_u16)(pc + 6 + (rvm_i8)p[5]);
            else t->pc = (rvm_u16)(pc + 6 + LE16(p + 5));
            return;
        }
        break;
    }
    case 0xf2:                                      /* decvjn */
    case 0xf3:                                      /* decvjnl */
        var = var_ptr(vm, tid, p[0]);
        if (!var) return;
        (*var)--;
        if (*var < 0) {
            t->pc = (rvm_u16)(pc + 2 +
                (op == 0xf2 ? jump_offset(p[1], 0) : jump_offset(p[1], p[2])));
            return;
        }
        break;
    case 0x82:                                      /* loops */
        if (t->loop_sp >= RVM_LOOP_DEPTH) { fail(vm, RVM_ERR_STACK, op); return; }
        t->loop_cnt[t->loop_sp++] = get_value(vm, tid, p[0], (rvm_i16)p[1]);
        break;
    case 0x37:                                      /* loopc */
    case 0x92:                                      /* loopcl */
        if (t->loop_sp == 0) { fail(vm, RVM_ERR_STACK, op); return; }
        if (--t->loop_cnt[t->loop_sp - 1] < 0) {
            t->loop_sp--;
            t->pc = (rvm_u16)(pc + 1 + (op == 0x37 ? (rvm_i8)p[0] : LE16(p)));
            return;
        }
        break;

    /* ---- tasks and subroutines ---- */
    case 0x71:                                      /* start */
        start_task(vm, p[0]);
        if (p[0] == tid) return;                    /* restarted self */
        break;
    case 0x81:                                      /* stop */
        if (p[0] == tid) { stop_task(vm, tid); return; }
        stop_task(vm, p[0]);
        break;
    case 0x50:                                      /* stop all */
        {
            rvm_u8 i;
            for (i = 0; i < RVM_MAX_TASKS; i++) stop_task(vm, i);
        }
        return;
    case 0x17:                                      /* calls */
        if (p[0] >= RVM_MAX_SUBS || vm->subs[p[0]].length == 0) {
            fail(vm, RVM_ERR_NO_SUB, op);
            return;
        }
        if (t->in_sub >= RVM_SUB_DEPTH) { fail(vm, RVM_ERR_STACK, op); return; }
        t->ret_pc[t->in_sub] = next;
        t->ret_sub[t->in_sub] = t->cur_sub;
        t->in_sub++;
        t->cur_sub = p[0];
        t->pc = 0;
        return;
    case 0xf6:                                      /* rets */
        if (t->in_sub) { do_return(vm, t); return; }
        stop_task(vm, tid);
        return;
    case 0xd7:                                      /* setp */
        t->priority = p[0];
        break;

    /* ---- events and access control ---- */
    case 0x93: {                                    /* sete evt src type */
        rvm_event *e = event_ptr(vm, p[0]);
        if (!e) return;
        e->source = p[1];
        e->type = p[2];
        e->state = 3;
        e->click_count = 0;
        {   /* start from the current state: no event for a switch that
             * is already pressed when the event is defined */
            rvm_u8 is_bool, b;
            rvm_i16 v = event_source_value(vm, e->source, &is_bool, &b);
            e->prev_bool = is_bool ? b : (rvm_u8)(v != 0);
        }
        break;
    }
    case 0x06: clear_events(vm); break;             /* dele */
    case 0x03:                                      /* event mask */
        vm->pending_events |= (rvm_u16)get_value(vm, tid, p[0], LE16(p + 1));
        t->pc = next;
        dispatch_events(vm);
        return;
    case 0xb4:                                      /* mone */
    case 0xb5:                                      /* monel */
        if (t->mon_sp >= RVM_MON_DEPTH) { fail(vm, RVM_ERR_STACK, op); return; }
        t->mon[t->mon_sp].mask = (rvm_u16)get_value(vm, tid, p[0], LE16(p + 1));
        t->mon[t->mon_sp].handler = (rvm_u16)(pc + 4 +
            (op == 0xb4 ? jump_offset(p[3], 0) : jump_offset(p[3], p[4])));
        t->mon_sp++;
        t->active_events = 0;
        break;
    case 0xb0:                                      /* monex */
        if (t->mon_sp) t->mon_sp--;
        break;
    case 0x73: {                                    /* monal res, handler */
        rvm_u16 handler = (rvm_u16)(pc + 2 + jump_offset(p[1], p[2]));
        if (!acquire(vm, tid, p[0], handler)) {
            if (vm->state == RVM_ERROR) return;
            t->pc = handler;
            return;
        }
        break;
    }
    case 0xa0:                                      /* monax */
        if (t->acq_sp) {
            t->acq_sp--;
            release_resources(vm, tid, t->acq[t->acq_sp].resources);
        }
        break;

    default:
        fail(vm, RVM_ERR_OPCODE, op);
        return;
    }

    if (vm->state == RVM_ERROR) return;
    /* the instruction may have stopped this task (e.g. via an event) */
    if (t->running && t->pc == pc) t->pc = next;
}

/* ------------------------------------------------------------------ */
/* Image loading                                                      */
/* ------------------------------------------------------------------ */

static rvm_u16 rd16(const rvm_u8 *p) { return (rvm_u16)(p[0] | (p[1] << 8)); }

rvm_u8 rvm_load(rvm_t *vm, const rvm_u8 *img, rvm_u16 len)
{
    rvm_u16 count, i, off, flen;
    rvm_u8 type, idx;

    rvm_stop(vm);
    zero(vm->tasks, sizeof(vm->tasks));
    zero(vm->subs, sizeof(vm->subs));
    vm->image = 0;
    vm->image_len = 0;

    /* header: "RCXI" u16 version, u16 fragments, u16 symbols, u8 target, u8 0 */
    if (len < 12 || img[0] != 'R' || img[1] != 'C' || img[2] != 'X' || img[3] != 'I')
        return RVM_ERR_IMAGE;
    if (rd16(img + 4) > 0x0102) return RVM_ERR_IMAGE;
    count = rd16(img + 6);
    off = 12;
    for (i = 0; i < count; i++) {
        if ((rvm_u16)(off + 4) > len) return RVM_ERR_IMAGE;
        type = img[off];
        idx = img[off + 1];
        flen = rd16(img + off + 2);
        off = (rvm_u16)(off + 4);
        if ((rvm_u32)off + flen > len) return RVM_ERR_IMAGE;
        if (type == 0 && idx < RVM_MAX_TASKS) {
            vm->tasks[idx].offset = off;
            vm->tasks[idx].length = flen;
        } else if (type == 1 && idx < RVM_MAX_SUBS) {
            vm->subs[idx].offset = off;
            vm->subs[idx].length = flen;
        } else {
            return RVM_ERR_IMAGE;
        }
        off = (rvm_u16)(off + ((flen + 3) & ~3u));
    }
    if (vm->tasks[0].length == 0) return RVM_ERR_NO_MAIN;
    vm->image = img;
    vm->image_len = len;
    return RVM_OK;
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

void rvm_init(rvm_t *vm)
{
    rvm_u8 i;
    zero(vm, sizeof(*vm));
    for (i = 0; i < RVM_MAX_TASKS; i++) vm->task[i].cur_sub = NO_SUB;
    for (i = 0; i < 8; i++) vm->resource_owner[i] = NO_TASK;
    for (i = 0; i < RVM_OUTPUTS; i++) vm->out[i].last_state = 0xff;
    vm->rand_state = 0xACE1u;
    reset_inputs(vm);
    clear_events(vm);
    reset_outputs(vm);
}

rvm_u8 rvm_start(rvm_t *vm, rvm_u32 now_ms)
{
    rvm_u8 i;
    if (!vm->image) return RVM_ERR_NO_MAIN;
    rvm_stop(vm);
    vm->now_ms = now_ms;
    vm->start_ms = now_ms;
    vm->watch_base_min = 0;
    vm->error = RVM_OK;
    vm->message = 0;
    vm->message_new = 0;
    zero(vm->globals, sizeof(vm->globals));
    zero(vm->counters, sizeof(vm->counters));
    for (i = 0; i < RVM_TIMERS; i++) vm->timer_base[i] = now_ms;
    for (i = 0; i < 8; i++) vm->resource_owner[i] = NO_TASK;
    vm->rand_state = (rvm_u16)(0xACE1u ^ (rvm_u16)now_ms);
    reset_inputs(vm);
    sample_inputs(vm);
    sample_inputs(vm);   /* twice, so prev_bool == boolean (no fake edges) */
    clear_events(vm);
    reset_outputs(vm);
    vm->state = RVM_RUNNING;
    start_task(vm, 0);
    return vm->error;
}

void rvm_stop(rvm_t *vm)
{
    rvm_u8 i;
    for (i = 0; i < RVM_MAX_TASKS; i++) {
        zero(&vm->task[i], sizeof(vm->task[i]));
        vm->task[i].cur_sub = NO_SUB;
    }
    for (i = 0; i < 8; i++) vm->resource_owner[i] = NO_TASK;
    if (vm->state != RVM_ERROR) vm->state = RVM_STOPPED;
    for (i = 0; i < RVM_OUTPUTS; i++) vm->out[i].mode = 0;
    apply_outputs(vm);
}

void rvm_receive_message(rvm_t *vm, rvm_u8 msg)
{
    vm->message = msg;
    vm->message_new = 1;
}

rvm_u8 rvm_run(rvm_t *vm, rvm_u32 now_ms, rvm_u16 budget)
{
    rvm_u8 tid, any_running, progressed;

    if (vm->state != RVM_RUNNING) return vm->state;
    vm->now_ms = now_ms;

    sample_inputs(vm);
    process_events(vm, vm->message_new);
    vm->message_new = 0;
    dispatch_events(vm);

    /* round robin: one instruction per runnable task per round */
    while (budget) {
        progressed = 0;
        for (tid = 0; tid < RVM_MAX_TASKS && budget; tid++) {
            rvm_task *t = &vm->task[tid];
            if (!t->running) continue;
            if (t->waiting) {
                if ((rvm_i32)(now_ms - t->wake_ms) < 0) continue;
                t->waiting = 0;
            }
            step(vm, tid);
            budget--;
            progressed = 1;
            if (vm->state != RVM_RUNNING) return vm->state;
        }
        if (!progressed) break;
    }

    any_running = 0;
    for (tid = 0; tid < RVM_MAX_TASKS; tid++)
        if (vm->task[tid].running) any_running = 1;
    if (!any_running) rvm_stop(vm);
    return vm->state;
}

rvm_u32 rvm_idle_ms(const rvm_t *vm)
{
    rvm_u8 tid;
    rvm_u32 best = 0xffffffffUL, d;
    if (vm->state != RVM_RUNNING) return best;
    for (tid = 0; tid < RVM_MAX_TASKS; tid++) {
        const rvm_task *t = &vm->task[tid];
        if (!t->running) continue;
        if (!t->waiting) return 0;
        d = ((rvm_i32)(t->wake_ms - vm->now_ms) > 0) ? t->wake_ms - vm->now_ms : 0;
        if (d < best) best = d;
    }
    return best;
}

rvm_i16 rvm_get_var(const rvm_t *vm, rvm_u8 task, rvm_u8 index)
{
    if (index < RVM_GLOBAL_VARS) return vm->globals[index];
    if (task < RVM_MAX_TASKS && index < RVM_GLOBAL_VARS + RVM_LOCAL_VARS)
        return vm->task[task].locals[index - RVM_GLOBAL_VARS];
    return 0;
}
