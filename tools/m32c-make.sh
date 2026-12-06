#!/usr/bin/env bash
# Run make with the M16C toolchain from the ft-m32c Docker image, for
# machines without /opt/m32c (e.g. macOS). Builds the image on first use.
#   tools/m32c-make.sh robo
#   tools/m32c-make.sh DIAG_FLAGS=-DFOO build/robo/diag_x_ram.bin
#
# The sources go into the container as a tar stream and build/robo comes
# back the same way, instead of a shared folder: Docker Desktop's file
# sharing on macOS sometimes showed the container an older or truncated
# copy of a file written just before, so a build could silently use stale
# sources.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! docker image inspect ft-m32c >/dev/null 2>&1; then
  cp tools/build-m32c-toolchain.sh tools/docker/
  docker build -t ft-m32c tools/docker
fi
mkdir -p build/robo
tar -cf - Makefile robo vm $( [[ -d build/robo ]] && echo build/robo ) |
  docker run --rm -i -w /src ft-m32c sh -c '
    tar -xf - && make "$@" >&2 && tar -cf - build/robo' sh "$@" |
  tar -xf -
