#!/bin/sh
# xvfb-run -a -s "-screen 0 1280x800x24 -extension MIT-SHM" sh test/linux-sound.sh WORKDIR
export XDG_RUNTIME_DIR="$(mktemp -d)"
pulseaudio --daemonize=no --exit-idle-time=-1 -n -L module-native-protocol-unix -L "module-null-sink sink_name=a sink_properties=device.description=SpeakerA" -L "module-null-sink sink_name=b sink_properties=device.description=SpeakerB" 2>/dev/null & PA=$!
sleep 2
pactl set-default-sink a
for x in a:440 b:880; do ffmpeg -v error -f lavfi -i "sine=frequency=${x#*:}:duration=70:sample_rate=48000" -ac 2 -f wav - 2>/dev/null | paplay --device="${x%:*}" & done
node "$(dirname "$0")/linux-sound.js" "$1"; R=$?
kill $PA; exit $R
