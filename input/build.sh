#!/bin/sh
# Usage: build.sh OUTPUT_DIR
set -e
mkdir -p "$1"
x86_64-w64-mingw32-gcc -O2 -Wall -Wextra -s -static -mwindows -o "$1/input-helper.exe" "$(dirname "$0")/input-helper.c"
