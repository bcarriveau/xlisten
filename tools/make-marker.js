#!/usr/bin/env node
// Makes xlisten-marker.wav: ~24 s of chirps for FPP to play (e.g. as the first item of a playlist, or a test sequence).
// xlisten's "Listen to the radio / speakers" calibration uses it as a known sound; without it, it uses the show's own music
// (works too, but a little less sure).  The spacing is searched (seeded), so the same file is produced every time.
// Usage: node tools/make-marker.js [out.wav] [seconds]     default xlisten-marker.wav, 24 s, 44.1 kHz mono 16-bit
"use strict";
const fs = require("fs"), path = require("path");
const X = require(path.join(__dirname, "..", "www", "calibrate.js"));
const out = process.argv[2] || "xlisten-marker.wav", sec = +(process.argv[3] || 24), rate = 44100;
const m = X.makeMarker(rate, sec);
const pcm = Buffer.alloc(m.samples.length * 2);
for (let i = 0; i < m.samples.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(m.samples[i] * 30000))), i * 2);
const h = Buffer.alloc(44);
h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
fs.writeFileSync(out, Buffer.concat([h, pcm]));
console.log(`wrote ${out}: ${sec} s, ${m.starts.length} chirps, no time shift up to 1.2 s lines up more than ${m.maxCoincidences} of them`);
