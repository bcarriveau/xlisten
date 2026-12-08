#!/bin/sh
set -eu
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i 'color=c=0x17243c:s=160x96:r=30:d=180' \
  -f lavfi -i 'aevalsrc=0.12*sin(2*PI*440*t)*pow(max(0\,sin(PI*mod(t\,1)*2))\,4):s=48000:d=180' \
  -vf "drawbox=x=16:y=16:w=128:h=64:color=0x4da4ef:t=fill:enable='lt(mod(t,1),0.25)'" \
  -c:v libx264 -profile:v baseline -pix_fmt yuv420p -preset ultrafast -crf 24 -g 30 \
  -c:a aac -b:a 48k -movflags +faststart -shortest "$1"
