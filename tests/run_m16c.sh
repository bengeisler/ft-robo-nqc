#!/usr/bin/env bash
# Run the test suite on the VM compiled for the M16C (the Robo Interface's
# CPU) inside GDB's M16C simulator, and compare with tests/*.expected.
#
# Environment: NQC (default nqc), M32C_PREFIX (default /opt/m32c)
set -euo pipefail
cd "$(dirname "$0")/.."
NQC=${NQC:-nqc}
P=${M32C_PREFIX:-/opt/m32c}
CC="$P/bin/m32c-elf-gcc"
RUN="$P/bin/m32c-elf-run"
CFLAGS="-mcpu=m16c -Os -Wall -Werror -ffreestanding -fno-jump-tables -nostdlib -DRVM_NO_STDINT"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed 's/@CODE_START@/0x50100/; s/@CODE_LENGTH@/0x20100/; s/@NEAR_START@/0x4000/g' robo/robo.ld.in > "$tmp/ram.ld"

pass=0; fail=0
for src in tests/*.nqc; do
    name=$(basename "$src" .nqc)
    "$NQC" -TRCX2 -Inqc/ -O"$tmp/$name.rcx" "$src" > /dev/null
    total=$(grep -m1 '// SIM:' "$src" | grep -o -- '-t [0-9]*' | cut -d' ' -f2 || true)
    script=tests/$name.script; [[ -f $script ]] || script=-
    mkdir -p "$tmp/$name"
    python3 tools/gen_simtest.py "$tmp/$name.rcx" "$script" "${total:-10000}" > "$tmp/$name/simtest_case.h"
    "$CC" $CFLAGS -Irobo -Ivm -I"$tmp/$name" -T "$tmp/ram.ld" \
        robo/crt0.S robo/simtest.c robo/rcxload.c vm/robovm.c -lgcc -o "$tmp/$name.elf"
    timeout 300 "$RUN" -m m16c "$tmp/$name.elf" > "$tmp/$name.out" || true
    if diff -u "tests/$name.expected" "$tmp/$name.out" > "$tmp/$name.diff"; then
        echo "ok   $name (m16c)"; pass=$((pass+1))
    else
        echo "FAIL $name (m16c)"; cat "$tmp/$name.diff"; fail=$((fail+1))
    fi
done
echo "$pass passed, $fail failed (M16C simulator)"
(( fail == 0 ))
