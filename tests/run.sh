#!/usr/bin/env bash
# Compile every tests/*.nqc with NQC, run it in the simulator and compare
# the output with tests/<name>.expected.
#
#   tests/run.sh            run all tests
#   tests/run.sh --update   rewrite the .expected files
#
# Environment: NQC (default: nqc), ROBOSIM (default: build/robosim),
#              WASM (default: build/site/robovm.wasm; the WebAssembly build is
#              checked too when this file exists and node is installed)
set -euo pipefail

cd "$(dirname "$0")"
NQC=${NQC:-nqc}
ROBOSIM=${ROBOSIM:-../build/robosim}
WASM=${WASM:-../build/site/robovm.wasm}
check_wasm=0
if [[ -f "$WASM" ]] && command -v node > /dev/null; then check_wasm=1; fi
# lines with the same timestamp may come in a different order from the
# wasm build (it polls the motors), so compare sorted
normalize() { sort -k1,1n -k2 "$1"; }
UPDATE=0
[[ "${1:-}" == "--update" ]] && UPDATE=1

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pass=0; fail=0
for src in *.nqc; do
    name=${src%.nqc}
    # NQC resolves include paths by string concatenation: keep the slash
    if ! "$NQC" -TRCX2 -I../nqc/ -O"$tmp/$name.rcx" "$src" > "$tmp/$name.nqc.log" 2>&1; then
        echo "FAIL $name (compile)"; cat "$tmp/$name.nqc.log"; fail=$((fail+1)); continue
    fi
    args=$(grep -m1 '// SIM:' "$src" | sed 's#// SIM:##' || true)
    script=()
    [[ -f "$name.script" ]] && script=(-s "$name.script")
    # shellcheck disable=SC2086
    "$ROBOSIM" $args "${script[@]}" "$tmp/$name.rcx" > "$tmp/$name.out" || true

    if (( UPDATE )); then
        cp "$tmp/$name.out" "$name.expected"
        echo "updated $name"
    elif diff -u "$name.expected" "$tmp/$name.out" > "$tmp/$name.diff"; then
        echo "ok   $name"; pass=$((pass+1))
    else
        echo "FAIL $name"; cat "$tmp/$name.diff"; fail=$((fail+1))
        continue
    fi

    if (( check_wasm && ! UPDATE )); then
        # shellcheck disable=SC2086
        node wasm_run.mjs "$WASM" $args "${script[@]}" "$tmp/$name.rcx" > "$tmp/$name.wasm.out" || true
        if diff -u <(normalize "$name.expected") <(normalize "$tmp/$name.wasm.out") > "$tmp/$name.wdiff"; then
            echo "ok   $name (wasm)"; pass=$((pass+1))
        else
            echo "FAIL $name (wasm)"; cat "$tmp/$name.wdiff"; fail=$((fail+1))
        fi
    fi
done

(( UPDATE )) && exit 0
echo "$pass passed, $fail failed"
(( fail == 0 ))
