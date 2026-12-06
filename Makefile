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

.PHONY: all sim nqc test check-c89 wasm web-nqc site serve clean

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
	@if command -v node > /dev/null; then node tests/robousb_test.mjs; fi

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
	-sENVIRONMENT=web -sSINGLE_FILE=1 -sFORCE_FILESYSTEM=1 -sALLOW_MEMORY_GROWTH=1

$(BUILD)/site/nqc.js: $(NQC_SRC)/.patched
	@mkdir -p $(BUILD)/site
	cd $(NQC_SRC) && emmake make exec TARGETTYPE=JS-WebAssembly CFLAGS_EXEC="$(NQC_EMCC_FLAGS)"
	cp $(NQC_SRC)/build/js-wasm/nqc.js $@

web-nqc: $(BUILD)/site/nqc.js

site: wasm
	@mkdir -p $(BUILD)/site/examples
	cp web/index.html web/style.css web/app.js web/robovm.js web/robousb.js $(BUILD)/site/
	cp nqc/robo.nqh $(BUILD)/site/
	cp examples/*.nqc $(BUILD)/site/examples/
	cd $(BUILD)/site/examples && ls *.nqc > index.txt
	@test -f $(BUILD)/site/nqc.js || echo "note: build/site/nqc.js missing - run 'make web-nqc' (needs emscripten)"

serve: site
	cd $(BUILD)/site && python3 -m http.server 8000

clean:
	rm -rf $(BUILD)
