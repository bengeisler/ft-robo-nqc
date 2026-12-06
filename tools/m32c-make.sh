#!/usr/bin/env bash
# Run make with the M16C toolchain from the ft-m32c Docker image, for
# machines without /opt/m32c (e.g. macOS). Builds the image on first use.
#   tools/m32c-make.sh robo
set -euo pipefail
cd "$(dirname "$0")/.."
if ! docker image inspect ft-m32c >/dev/null 2>&1; then
  cp tools/build-m32c-toolchain.sh tools/docker/
  docker build -t ft-m32c tools/docker
fi
exec docker run --rm -v "$PWD":/src -w /src ft-m32c make "$@"
