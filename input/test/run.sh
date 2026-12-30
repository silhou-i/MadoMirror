#!/bin/sh
# Usage: run.sh HELPER_EXE WORKDIR   (inside a display, with `wine` on the PATH)
set -e
x86_64-w64-mingw32-gcc -municode -O2 -o "$2/target.exe" "$(dirname "$0")/target.c" 2>/dev/null || x86_64-w64-mingw32-gcc -O2 -o "$2/target.exe" "$(dirname "$0")/target.c"
wine "$2/target.exe" > "$2/got.txt" & target=$!
until grep -q ready "$2/got.txt"; do sleep .3; done
sleep 1
(for l in "m 400 300" "d l" "u l"; do echo "$l"; done; sleep 1
 for l in "m 700 500" "d r" "u r"; do echo "$l"; done; sleep .3
 for l in "m 100 100" "d l" "m 200 150" "m 1279 799" "u l"; do echo "$l"; sleep .1; done; sleep 1
 for l in "m 50 60" "d l" "u l"; do echo "$l"; done; sleep .05; echo "d l"; echo "u l"
 echo "w -240"; echo "t 0061304200e9"; echo "k 0 8"; echo "nonsense"; sleep .3
 echo "m 640 400"; echo "d l"; sleep .3) | wine "$1"    # ends while pressed: must let go
wait $target
tr -d '\r' < "$2/got.txt"
