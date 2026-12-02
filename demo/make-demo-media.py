#!/usr/bin/env python3
"""Generate the demo show: two click-track mp3s + matching FSEQ v2 files + a playlist.

Click track: a 1 kHz tick every second (bright, 40 ms) plus a 1.5 kHz "bar" tick every 10 s,
so the audio is trivially checkable by ear or by a cross-correlator.
The FSEQ drives channel 1 = 255 for the first 80 ms of every second so the light
"blinks" with the click.  (No pixel outputs are configured: it only has to exist so
fppd runs a real sequence + media pair and emits real MultiSync SEQ+MEDIA packets.)

usage: make-demo-media.py <fpp-media-dir>
"""
import json, os, struct, subprocess, sys

media = sys.argv[1]
for d in ("music", "sequences", "playlists"):
    os.makedirs(os.path.join(media, d), exist_ok=True)

SONGS = [("demo-a", 40, 220), ("demo-b", 28, 330), ("demo-c", 36, 440)]
STEP_MS = 25                      # 40 fps
CHANNELS = 16

def write_fseq(path, seconds):
    frames = seconds * 1000 // STEP_MS
    hdr = bytearray(32)
    hdr[0:4] = b"PSEQ"
    struct.pack_into("<H", hdr, 4, 32)           # offset to channel data
    hdr[6] = 0; hdr[7] = 2                       # v2.0
    struct.pack_into("<H", hdr, 8, 32)           # header length
    struct.pack_into("<I", hdr, 10, CHANNELS)    # channel data per step
    struct.pack_into("<I", hdr, 14, frames)
    hdr[18] = STEP_MS
    hdr[19] = 0; hdr[20] = 0; hdr[21] = 0; hdr[22] = 0; hdr[23] = 0   # no compression, no sparse
    struct.pack_into("<Q", hdr, 24, 0x1234abcd + seconds)
    with open(path, "wb") as f:
        f.write(hdr)
        on = bytes([255]) + bytes(CHANNELS - 1)
        off = bytes(CHANNELS)
        for i in range(frames):
            f.write(on if (i * STEP_MS) % 1000 < 80 else off)

for name, secs, hz in SONGS:
    mp3 = os.path.join(media, "music", name + ".mp3")
    # demo-c: two clicks a second (and a 2 kHz "bar" every 8 s) so a track change is obvious by ear
    if name == "demo-c":
        expr = ("0.6*sin(2*PI*2000*t)*lt(mod(t\\,0.5)\\,0.04)"
                "+0.6*sin(2*PI*2500*t)*lt(mod(t\\,8)\\,0.08)+0.08*sin(2*PI*%d*t)" % hz)
    else:
        expr = ("0.6*sin(2*PI*1000*t)*lt(mod(t\\,1)\\,0.04)"
                "+0.6*sin(2*PI*1500*t)*lt(mod(t\\,10)\\,0.08)+0.08*sin(2*PI*%d*t)" % hz)
    subprocess.check_call(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                           "aevalsrc='%s':s=44100:d=%d" % (expr, secs), "-ac", "2", "-b:a", "128k", mp3])
    write_fseq(os.path.join(media, "sequences", name + ".fseq"), secs)

pl = {"name": "phonesync-demo", "mainPlaylist": [
        {"type": "both", "enabled": 1, "playOnce": 0, "sequenceName": n + ".fseq",
         "mediaName": n + ".mp3", "videoOut": "--Default--"} for n, _, _ in SONGS],
      "playlistInfo": {"total_duration": sum(s for _, s, _ in SONGS), "total_items": len(SONGS)}}
json.dump(pl, open(os.path.join(media, "playlists", "phonesync-demo.json"), "w"), indent=2)
print("demo media written to", media)
