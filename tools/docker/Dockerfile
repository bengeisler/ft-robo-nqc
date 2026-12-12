# M16C cross toolchain (GCC 5.5 for m32c-elf) for building programs for the
# Robo Interface on machines without it, e.g. macOS:
#   cp tools/build-m32c-toolchain.sh tools/docker/ && docker build -t ft-m32c tools/docker
#   tools/m32c-make.sh robo
FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential gcc-9 g++-9 texinfo libgmp-dev libmpfr-dev libmpc-dev libreadline-dev \
      curl ca-certificates xz-utils bzip2 flex bison make python3 \
    && rm -rf /var/lib/apt/lists/*
COPY build-m32c-toolchain.sh /tmp/
RUN /tmp/build-m32c-toolchain.sh /opt/m32c && rm -rf /tmp/*
ENV PATH=/opt/m32c/bin:$PATH
WORKDIR /src
