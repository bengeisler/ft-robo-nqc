#!/usr/bin/env bash
# Build a GCC cross compiler for the Renesas M16C (CPU of the fischertechnik
# Robo Interface): binutils 2.26.1 + GCC 5.5.0 (C only) + libgcc, and the
# M16C simulator from GDB 12.1 (installed as m32c-elf-run) for the tests.
#
# Why these versions: GCC's m32c backend became unreliable after a change in
# 2016 and was removed in GCC 16; GCC 5.5 (2017) is the last release line
# from before that change. Ubuntu's archive keeps the original tarballs.
#
#   tools/build-m32c-toolchain.sh [prefix]      (default: /opt/m32c)
#
# Needs: gcc-9/g++-9 (a host compiler old enough for GCC 5), make, texinfo,
# libgmp-dev libmpfr-dev libmpc-dev libreadline-dev (simulator), curl, xz-utils.
set -euo pipefail

PREFIX=${1:-/opt/m32c}
WORK=${WORK:-$(mktemp -d)}
JOBS=${JOBS:-$(nproc)}
POOL=http://archive.ubuntu.com/ubuntu/pool/main
HOSTCC=${HOSTCC:-gcc-9}
HOSTCXX=${HOSTCXX:-g++-9}

cd "$WORK"
echo "building in $WORK, installing to $PREFIX"
# on failure, show the end of the newest log file
trap 'rc=$?; if (( rc )); then f=$(ls -t "$WORK"/build-*/*.log 2>/dev/null | head -1); [[ -n $f ]] && { echo "--- $f"; tail -40 "$f"; }; fi' EXIT

fetch() { [[ -f "$2" ]] || curl -fsSL -o "$2" "$1"; }
fetch "$POOL/b/binutils/binutils_2.26.1.orig.tar.gz" binutils.tar.gz
fetch "$POOL/g/gcc-5/gcc-5_5.5.0.orig.tar.gz" gcc-debian.tar.gz
fetch "$POOL/g/gdb/gdb_12.1.orig.tar.xz" gdb.tar.xz

tar xzf binutils.tar.gz
tar xzf gcc-debian.tar.gz
tar xJf gcc-5-5.5.0/gcc-5.5.0.tar.xz
tar xJf gdb.tar.xz

mkdir -p build-binutils build-gcc build-sim

(cd build-binutils &&
  CC=$HOSTCC CXX=$HOSTCXX ../binutils-2.26.1/configure --target=m32c-elf \
    --prefix="$PREFIX" --disable-nls --disable-werror --disable-gdb --disable-sim > configure.log 2>&1 &&
  make -j"$JOBS" > build.log 2>&1 &&
  make install > install.log 2>&1)

export PATH="$PREFIX/bin:$PATH"

(cd build-gcc &&
  CC=$HOSTCC CXX=$HOSTCXX CXXFLAGS="-O2 -std=gnu++98" \
  CFLAGS_FOR_TARGET="-Os -mcpu=m16c" \
  ../gcc-5.5.0/configure --target=m32c-elf --prefix="$PREFIX" \
    --enable-languages=c --disable-nls --with-newlib --without-headers \
    --disable-shared --disable-threads --disable-libssp --disable-libquadmath \
    --disable-libgomp --disable-multilib > configure.log 2>&1 &&
  make -j"$JOBS" all-gcc > build-gcc.log 2>&1 &&
  make -j"$JOBS" all-target-libgcc > build-libgcc.log 2>&1 &&
  make install-gcc install-target-libgcc > install.log 2>&1)

# simulator only (host compiler: the system's default)
(cd build-sim &&
  ../gdb-12.1/configure --target=m32c-elf --prefix="$PREFIX" --disable-gdb \
    --disable-gdbserver --disable-binutils --disable-ld --disable-gas --disable-gprof \
    --disable-nls --disable-werror --disable-readline --disable-libdecnumber \
    --enable-sim > configure.log 2>&1 &&
  make -j"$JOBS" all-sim > build.log 2>&1 &&
  cp sim/m32c/run "$PREFIX/bin/m32c-elf-run")

"$PREFIX/bin/m32c-elf-gcc" --version | head -1
echo "done: $PREFIX/bin/m32c-elf-gcc"
