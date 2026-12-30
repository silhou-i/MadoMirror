#!/bin/sh
# Usage: build.sh UXPLAY_DIR DEPS_PREFIX BUILD_DIR [windows]
set -e
X=
[ "$4" = windows ] && X="-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc-posix"
cmake -S "$(dirname "$0")" -B "$3" $X -DUXPLAY="$1" -DDEPS_PREFIX="$2" -DCMAKE_BUILD_TYPE=Release
cmake --build "$3" -j4
