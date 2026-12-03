#!/bin/bash
# Ground truth for the pulse rig: how long the CURRENT loopback chain really delays sound (cabin -> cabinmic), by playing a noise
# burst and recording both ends with two parecord processes.  Their start times differ by a few ms, so the answer is the value most
# of 7 trials agree on (a start-skew only ever shows up as an outlier).  Prints milliseconds.
DIR=${XL_RIG_DIR:-/tmp/xl-rig}; export XDG_RUNTIME_DIR=$DIR/xdg PULSE_SERVER=unix:$DIR/xdg/pulse/native; unset DBUS_SESSION_BUS_ADDRESS
T=$(mktemp -d); python3 - "$T/clk.wav" <<'PY'
import wave,struct,random,sys
random.seed(1); d=[0]*88200
for i in range(22050,22050+4410): d[i]=int(random.uniform(-1,1)*20000)
w=wave.open(sys.argv[1],'w'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(44100); w.writeframes(struct.pack('<%dh'%len(d),*d)); w.close()
PY
for t in 1 2 3 4 5 6 7; do
  parecord -d cabin.monitor --channels=1 --rate=44100 --file-format=wav $T/a$t.wav & A=$!
  parecord -d cabinmic --channels=1 --rate=44100 --file-format=wav $T/b$t.wav & B=$!
  sleep 0.7; paplay -d cabin $T/clk.wav; sleep 0.8; kill $A $B; wait $A $B 2>/dev/null
done
python3 - "$T" <<'PY'
import wave,struct,sys
def load(f):
    w=wave.open(f); n=w.getnframes(); d=struct.unpack('<%dh'%(n*w.getnchannels()),w.readframes(n)); return d[::w.getnchannels()]
def first(d):
    for i,v in enumerate(d):
        if abs(v)>3000: return i
r=[(first(load(sys.argv[1]+'/b%d.wav'%t))-first(load(sys.argv[1]+'/a%d.wav'%t)))/44.1 for t in range(1,8)]
best=max(r,key=lambda x:(sum(abs(x-y)<1.5 for y in r),x)); print("%.1f"%best)
PY
rm -rf "$T"
