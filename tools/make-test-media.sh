#!/bin/bash
# Generates test "songs" with a 1 kHz click every second (easy to hear whether
# two phones / the PA are in sync).  Output: harness/media/music/*.mp3
set -e
OUT="$(dirname "$0")/../harness/media/music"
mkdir -p "$OUT"
gen() { # name seconds basefreq
  ffmpeg -loglevel error -y -f lavfi -i "aevalsrc='0.6*sin(2*PI*1000*t)*lt(mod(t\,1)\,0.04)+0.6*sin(2*PI*1500*t)*lt(mod(t\,10)\,0.08)+0.08*sin(2*PI*$3*t)':s=44100:d=$2" -ac 2 -b:a 128k "$OUT/$1"
}
gen song-a.mp3 75 220
gen song-b.mp3 40 330
gen song-c.mp3 30 440
ls -la "$OUT"
