#!/bin/bash
# Private PulseAudio "room" for demo/autosync-browser.js --rig (nothing here touches the machine's own audio):
#   (the 'radio' sink also reaches micbus through one 30 ms loopback)
#   Chrome plays -> sink `cabin` -> N chained loopbacks (each ~30 ms, stable) -> `micbus` -> source `cabinmic` -> Chrome's microphone.
# usage: demo/pulse-rig.sh start | stages N | stop
#        then:  eval "$(demo/pulse-rig.sh env)"
DIR=${XL_RIG_DIR:-/tmp/xl-rig}; export XDG_RUNTIME_DIR=$DIR/xdg PULSE_SERVER=unix:$DIR/xdg/pulse/native; unset DBUS_SESSION_BUS_ADDRESS
case "$1" in
 env) echo "export XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR PULSE_SERVER=$PULSE_SERVER; unset DBUS_SESSION_BUS_ADDRESS";;
 start)
  mkdir -p $XDG_RUNTIME_DIR/pulse; chmod 700 $XDG_RUNTIME_DIR
  pulseaudio --daemonize=yes --exit-idle-time=-1 --use-pid-file=no -n -L "module-native-protocol-unix auth-anonymous=1 socket=$DIR/xdg/pulse/native" --log-target=file:$DIR/pulse.log
  sleep 1
  pactl load-module module-null-sink sink_name=cabin >/dev/null
  pactl load-module module-null-sink sink_name=micbus >/dev/null
  pactl load-module module-null-sink sink_name=radio >/dev/null      # a second 'speaker' in the room: the FM radio / show speakers
  for i in 1 2 3 4 5 6 7; do pactl load-module module-null-sink sink_name=h$i >/dev/null; done
  pactl load-module module-remap-source master=micbus.monitor source_name=cabinmic >/dev/null   # a non-monitor source, so Chrome lists it
  pactl set-default-sink cabin; pactl set-default-source cabinmic
  "$0" stages 1;;
 stages)
  N=${2:-1}
  for id in $(pactl list modules short | awk '$2=="module-loopback"{print $1}'); do pactl unload-module $id; done
  prev=cabin.monitor
  for i in $(seq 1 $((N-1))); do pactl load-module module-loopback source=$prev sink=h$i latency_msec=30 >/dev/null; prev=h$i.monitor; done
  pactl load-module module-loopback source=$prev sink=micbus latency_msec=30 >/dev/null
  pactl load-module module-loopback source=radio.monitor sink=micbus latency_msec=30 >/dev/null
  sleep 1;;
 stop) pkill -f "pulseaudio.*$DIR/xdg" ; rm -rf $DIR;;
esac
