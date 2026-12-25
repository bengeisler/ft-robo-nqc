# ft-robo-nqc build
#
#   make test       build simulator + NQC, run the test suite
#   make sim        build/robosim (PC simulator)
#   make nqc        build/nqc (NQC compiler, patched, from source)
#   make wasm       build/site/robovm.wasm (VM for the browser, needs clang)
#   make web-nqc    build/site/nqc.js (NQC for the browser, needs emscripten)
#   make site       assemble the browser IDE in build/site
#   make serve      serve build/site on http://localhost:8000

CC      ?= cc
CFLAGS  ?= -O2
WARN    := -std=c89 -pedantic -Wall -Wextra -Wconversion -Wno-sign-conversion
BUILD   := build

NQC_REPO := https://github.com/BrickBot/nqc
NQC_REV  := e13a1b5aa1f5e355a445f274d32806d8bb01c776
NQC_SRC  := $(BUILD)/nqc-src
NQC      ?= $(BUILD)/nqc

VM_SRC  := vm/robovm.c
VM_HDR  := vm/robovm.h vm/rvm_types.h

.PHONY: all sim nqc test check-c89 wasm web-nqc site serve clean robo test-m16c

all: sim

sim: $(BUILD)/robosim

$(BUILD)/robosim: $(VM_SRC) $(VM_HDR) sim/robosim.c
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARN) -Ivm $(VM_SRC) sim/robosim.c -o $@

$(BUILD)/robosim-trace: $(VM_SRC) $(VM_HDR) sim/robosim.c
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARN) -DRVM_TRACE -Ivm $(VM_SRC) sim/robosim.c -o $@

# The VM must stay plain C89 so it builds with the Renesas NC30 compiler.
check-c89:
	$(CC) -std=c89 -pedantic -Wall -Wextra -Werror -fsyntax-only -Ivm $(VM_SRC)
	$(CC) -std=c89 -pedantic -Wall -Wextra -Werror -fsyntax-only -DRVM_NO_STDINT -Ivm $(VM_SRC)

# ---- NQC compiler (patched) ----

$(NQC_SRC)/.patched:
	rm -rf $(NQC_SRC)
	git clone $(NQC_REPO) $(NQC_SRC)
	cd $(NQC_SRC) && git checkout -q $(NQC_REV)
	cd $(NQC_SRC) && for p in $(abspath nqc/patches)/*.patch; do git apply "$$p"; done
	touch $@

$(BUILD)/nqc: $(NQC_SRC)/.patched
	$(MAKE) -C $(NQC_SRC) exec
	cp $(NQC_SRC)/build/bin/nqc $@

nqc: $(BUILD)/nqc

test: sim check-c89 $(NQC)
	@if command -v clang > /dev/null; then $(MAKE) --no-print-directory wasm; fi
	NQC=$(abspath $(NQC)) ROBOSIM=$(abspath $(BUILD)/robosim) tests/run.sh
	@if command -v node > /dev/null; then node tests/robousb_test.mjs && node tests/rvmimage_test.mjs; fi

# ---- programs for the Robo Interface (needs m32c-elf-gcc, see tools/) ----

M32C_PREFIX ?= /opt/m32c
M32C_CC     := $(M32C_PREFIX)/bin/m32c-elf-gcc
M32C_OBJCOPY:= $(M32C_PREFIX)/bin/m32c-elf-objcopy
# -fno-crossjumping: GCC 5.5 -Os otherwise sometimes moves a flag-changing
# mov between a compare and its jump (seen in robo/report2.h)
ROBO_CFLAGS := -mcpu=m16c -Os -fno-crossjumping -Wall -ffreestanding -fno-jump-tables -nostdlib -Irobo
ROBO_BUILD  := $(BUILD)/robo

# slot name -> code address and size
SLOT_ram    := 0x50100 0x20100
SLOT_flash1 := 0x80100 0x1FF00
SLOT_flash2 := 0xA0100 0x1FF00

$(ROBO_BUILD)/%.ld: robo/robo.ld.in
	@mkdir -p $(ROBO_BUILD)
	set -- $(SLOT_$*); sed "s/@CODE_START@/$$1/; s/@CODE_LENGTH@/$$2/; s/@NEAR_START@/0x4000/g" $< > $@

# RAM slot, near data from 0xF000 (experiments on which near RAM is free)
$(ROBO_BUILD)/ram_hi.ld: robo/robo.ld.in
	@mkdir -p $(ROBO_BUILD)
	set -- $(SLOT_ram); sed "s/@CODE_START@/$$1/; s/@CODE_LENGTH@/$$2/; s/@NEAR_START@/0xF000/g" $< > $@

$(ROBO_BUILD)/test_motor_%.elf: robo/test_motor.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/%.ld
	$(M32C_CC) $(ROBO_CFLAGS) -T $(ROBO_BUILD)/$*.ld robo/crt0.S robo/test_motor.c -lgcc -o $@ -Wl,-Map,$(@:.elf=.map)

$(ROBO_BUILD)/%.bin: $(ROBO_BUILD)/%.elf
	$(M32C_OBJCOPY) -O binary $< $@

$(ROBO_BUILD)/%.hex: $(ROBO_BUILD)/%.elf
	$(M32C_OBJCOPY) -O ihex $< $@

ROBOVM_SRC := robo/crt0.S robo/vm_main.c robo/rcxload.c vm/robovm.c

$(ROBO_BUILD)/robovm_%.elf: $(ROBOVM_SRC) robo/robo.h robo/rcxload.h $(VM_HDR) $(ROBO_BUILD)/%.ld
	$(M32C_CC) $(ROBO_CFLAGS) -Werror -DRVM_NO_STDINT -Ivm -T $(ROBO_BUILD)/$*.ld $(ROBOVM_SRC) -lgcc -o $@ -Wl,-Map,$(@:.elf=.map)

# stop diagnostics (see robo/diag_stop.c, diag_flags.c, diag_scan.c), RAM slot only
$(ROBO_BUILD)/diag_a_ram.elf: robo/diag_stop.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -Wa,--defsym,NO_OWN_STACK=1 -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_stop.c -lgcc -o $@
$(ROBO_BUILD)/diag_b_ram.elf: robo/diag_stop.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_stop.c -lgcc -o $@
$(ROBO_BUILD)/diag_c_ram.elf: robo/diag_stop.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -DDIAG_DELAY -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_stop.c -lgcc -o $@
$(ROBO_BUILD)/diag_d_ram.elf: robo/diag_flags.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -Wa,--defsym,NO_OWN_STACK=1 -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_flags.c -lgcc -o $@
$(ROBO_BUILD)/diag_e_ram.elf: robo/diag_stop.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -DDIAG_UNMASK -Wa,--defsym,NO_OWN_STACK=1 -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_stop.c -lgcc -o $@
$(ROBO_BUILD)/diag_f_ram.elf: robo/diag_scan.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_scan.c -lgcc -o $@
$(ROBO_BUILD)/diag_g_ram.elf: robo/diag_scan.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -DSCAN_BASE=0x3E0 -DSCAN_SIZE=0x20 -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_scan.c -lgcc -o $@
$(ROBO_BUILD)/diag_probe_ram.elf: robo/diag_probe.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_probe.c -lgcc -o $@
$(ROBO_BUILD)/diag_prober_ram.elf: robo/diag_probe.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -DPROBE_RETURN -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_probe.c -lgcc -o $@
$(ROBO_BUILD)/diag_probed_ram.elf: robo/diag_probe.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld
	$(M32C_CC) $(ROBO_CFLAGS) -DPROBE_DELAY -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_probe.c -lgcc -o $@
RET ?= 5,10
$(ROBO_BUILD)/diag_ret_ram.elf: robo/diag_ret.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld FORCE
	$(M32C_CC) $(ROBO_CFLAGS) -DRET_VALUE=$(word 1,$(subst $(comma), ,$(RET))) -DRET_DELAY=$(word 2,$(subst $(comma), ,$(RET))) -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_ret.c -lgcc -o $@
RAMTEST ?= 0xF000
$(ROBO_BUILD)/diag_ramtest_ram.elf: robo/diag_ramtest.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld FORCE
	$(M32C_CC) $(ROBO_CFLAGS) -DRAMTEST_ADDR=$(RAMTEST) $(RAMTEST_FLAGS) -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_ramtest.c -lgcc -o $@
# other test programs: robo/diag_<name>.c -> build/robo/diag_<name>_ram.bin
# (DIAG_FLAGS: extra -D options; always rebuilt so they take effect)
DIAG_LD ?= ram.ld
$(ROBO_BUILD)/diag_%_ram.elf: robo/diag_%.c robo/crt0.S robo/robo.h robo/report.h $(ROBO_BUILD)/$(DIAG_LD) FORCE
	$(M32C_CC) $(ROBO_CFLAGS) $(DIAG_FLAGS) -T $(ROBO_BUILD)/$(DIAG_LD) robo/crt0.S $< -lgcc -o $@
# NAME=offset,value, e.g. make NAME=40,90 build/robo/diag_name_ram.bin
NAME ?= 0,77
$(ROBO_BUILD)/diag_name_ram.elf: robo/diag_name.c robo/crt0.S robo/robo.h $(ROBO_BUILD)/ram.ld FORCE
	$(M32C_CC) $(ROBO_CFLAGS) -DNAME_OFFSET=$(word 1,$(subst $(comma), ,$(NAME))) -DNAME_VALUE=$(word 2,$(subst $(comma), ,$(NAME))) $(NAME_FLAGS) -T $(ROBO_BUILD)/ram.ld robo/crt0.S robo/diag_name.c -lgcc -o $@
comma := ,
.PHONY: FORCE
FORCE:

.SECONDARY:

robo: $(ROBO_BUILD)/test_motor_ram.bin $(ROBO_BUILD)/test_motor_ram.hex \
      $(foreach s,ram flash1 flash2,$(ROBO_BUILD)/robovm_$(s).bin) \
      $(foreach d,a b c d e f g probe probed name store_test button,$(ROBO_BUILD)/diag_$(d)_ram.bin)

# the VM compiled for the M16C, run in GDB's M16C simulator against tests/
test-m16c: $(NQC)
	NQC=$(abspath $(NQC)) M32C_PREFIX=$(M32C_PREFIX) tests/run_m16c.sh

# ---- browser ----

WASM_FLAGS := --target=wasm32 -O2 -nostdlib -ffreestanding -fno-builtin \
	-Wl,--no-entry -Wl,--export-dynamic -Wl,--allow-undefined \
	-Wl,--initial-memory=1048576 -Wl,--max-memory=1048576 -Wl,--strip-all

$(BUILD)/site/robovm.wasm: $(VM_SRC) $(VM_HDR) web/wasm_api.c
	@mkdir -p $(BUILD)/site
	clang $(WASM_FLAGS) -Ivm $(VM_SRC) web/wasm_api.c -o $@

wasm: $(BUILD)/site/robovm.wasm

# NQC as WebAssembly, built with emscripten (emmake/emcc on PATH).
# NQC's own link flags use INVOKE_RUN=false, which current emcc rejects.
NQC_EMCC_FLAGS := --shell-file ./emscripten/webnqc_shell.html -sEXPORT_NAME=createWebNqc \
	-sEXPORTED_RUNTIME_METHODS=callMain,FS -sINVOKE_RUN=0 -sMODULARIZE=1 \
	-sENVIRONMENT=web,node -sSINGLE_FILE=1 -sFORCE_FILESYSTEM=1 -sALLOW_MEMORY_GROWTH=1

# The native build comes first: it makes NQC's helper program (mkdata), which
# emmake would otherwise compile to JavaScript and then fail to run.
$(BUILD)/site/nqc.js: $(BUILD)/nqc
	@mkdir -p $(BUILD)/site
	cd $(NQC_SRC) && emmake make exec TARGETTYPE=JS-WebAssembly CFLAGS_EXEC="$(NQC_EMCC_FLAGS)"
	cp $(NQC_SRC)/build/js-wasm/nqc.js $@

web-nqc: $(BUILD)/site/nqc.js

site: wasm
	@mkdir -p $(BUILD)/site/examples
	cp web/index.html web/style.css web/app.js web/robovm.js web/robousb.js web/rvmimage.js $(BUILD)/site/
	cp nqc/robo.nqh $(BUILD)/site/
	cp examples/*.nqc $(BUILD)/site/examples/
	cd $(BUILD)/site/examples && ls *.nqc > index.txt
	@mkdir -p $(BUILD)/site/firmware
	@if ls $(ROBO_BUILD)/*.bin > /dev/null 2>&1; then cp $(ROBO_BUILD)/*.bin $(BUILD)/site/firmware/; \
	  else echo "note: no Robo Interface programs - run 'make robo' (needs m32c-elf-gcc)"; fi
	@test -f $(BUILD)/site/nqc.js || echo "note: build/site/nqc.js missing - run 'make web-nqc' (needs emscripten)"

serve: site
	cd $(BUILD)/site && python3 -m http.server 8000

clean:
	rm -rf $(BUILD)
