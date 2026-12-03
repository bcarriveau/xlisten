#!/usr/bin/env python3
"""Make three NON-periodic 160 s test songs (song-a/b/c.mp3) in <outdir>/music.
harness/media holds songs that repeat every second, which makes "which copy of the show is which" ambiguous for the
show-relative (listen) test; real music does not do that.  Needs numpy and ffmpeg.
usage: tools/make-nonperiodic-media.py /tmp/media2"""
import sys, os, subprocess, wave
import numpy as np
out = os.path.join(sys.argv[1] if len(sys.argv) > 1 else "/tmp/media2", "music"); os.makedirs(out, exist_ok=True)
fs = 44100
for name, seed in [("song-a", 1), ("song-b", 2), ("song-c", 3)]:
    rng = np.random.default_rng(seed); T = 160; n = fs * T; x = np.zeros(n); t = 0.0
    while t < T - 1:
        d = rng.choice([0.12, 0.25, 0.4, 0.7]); f = 440 * 2 ** (rng.integers(-18, 18) / 12)
        k = int(d * fs); i = int(t * fs); tt = np.arange(k) / fs; env = np.exp(-tt * rng.uniform(3, 12))
        s = env * (np.sin(2 * np.pi * f * tt) + 0.4 * np.sin(2 * np.pi * f * 2.01 * tt) * rng.uniform(0, 1) + 0.2 * rng.standard_normal(k) * rng.uniform(0, 1))
        m = min(k, n - i); x[i:i + m] += 0.4 * s[:m]; t += d * rng.choice([0.5, 1, 1, 1.5])
    x /= np.abs(x).max() * 1.1
    w = wave.open(os.path.join(out, name + ".wav"), "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(fs); w.writeframes((x * 32767).astype("<i2").tobytes()); w.close()
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", os.path.join(out, name + ".wav"), "-b:a", "128k", os.path.join(out, name + ".mp3")], check=True)
    os.remove(os.path.join(out, name + ".wav"))
