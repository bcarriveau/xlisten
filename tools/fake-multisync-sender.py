#!/usr/bin/env python3
"""
Fake FPP MultiSync *player*: sends real MultiSync media packets (the exact
wire format of FPP's src/MultiSync.h ControlPkt + SyncPkt) so you can test
`harness/fpp-sim --scenario udp`, or a real FPP *remote* running the plugin,
without an FPP player.

  python3 tools/fake-multisync-sender.py --file song-a.mp3 --dest 239.70.80.80
  python3 tools/fake-multisync-sender.py --dest 192.168.1.50   (unicast to one remote)

Packet: "FPPD" | u8 pktType=1 (CTRL_PKT_SYNC) | u16le extraDataLen |
        u8 syncType (0 start,1 stop,2 sync,3 open) | u8 fileType (0 seq,1 media) |
        u32le frameNumber | f32le secondsElapsed | filename NUL
Real FPP sends media sync every 0.5 s of media time and sequence sync every
10 frames (every 4 for the first 32), on UDP 32320, multicast 239.70.80.80
by default (or broadcast/unicast per the MultiSync settings).
"""
import argparse, socket, struct, time

def pkt(sync_type, file_type, frame, secs, name):
    body = struct.pack("<BBIf", sync_type, file_type, frame, secs) + name.encode() + b"\0"
    return b"FPPD" + struct.pack("<BH", 1, len(body)) + body  # extraDataLen = sizeof(SyncPkt)(11) + strlen

ap = argparse.ArgumentParser()
ap.add_argument("--file", default="song-a.mp3")
ap.add_argument("--dest", default="239.70.80.80")
ap.add_argument("--port", type=int, default=32320)
ap.add_argument("--seconds", type=float, default=30)
ap.add_argument("--start-at", type=float, default=0)
a = ap.parse_args()
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
d = (a.dest, a.port)
s.sendto(pkt(3, 1, 0, 0, a.file), d)           # open
time.sleep(0.3)
s.sendto(pkt(0, 1, 0, a.start_at, a.file), d)   # start
t0 = time.monotonic()
while (el := time.monotonic() - t0) < a.seconds:
    s.sendto(pkt(2, 1, 0, a.start_at + el, a.file), d)
    time.sleep(0.5)
s.sendto(pkt(1, 1, 0, 0, a.file), d)            # stop
print("done")
