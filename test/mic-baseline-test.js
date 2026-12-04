#!/usr/bin/env node
// 0.6.7: a saved microphone baseline is only reused for the same capture path (engine, recorder, sample rate, processing flags, channels, device).
"use strict";
const store = {}; globalThis.self = globalThis; globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const { AutoSync } = require("../www/auto-sync.js");
let fails = 0; const ok = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const set = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, deviceId: "abcdef123456" };
const sig = AutoSync.micSig(set, 48000, "webaudio", "worklet");
AutoSync.saveMicCal(60, "Phone mic", 48000, { claimMs: 40, sig });
const au = new AutoSync({ platform: "android", actx: { sampleRate: 48000, resume() {} } });
const lat = (s, rate) => au._micLatency(set, { sampleRate: rate || 48000 }, "Phone mic", s);
ok(lat(sig).source === "measured" && lat(sig).ms === 60 && !au._baselineNote, "same capture path: the saved baseline is used");
const cases = [["different engine", AutoSync.micSig(set, 48000, "element", "worklet")], ["different recorder", AutoSync.micSig(set, 48000, "webaudio", "scriptprocessor")],
  ["voice processing on", AutoSync.micSig(Object.assign({}, set, { echoCancellation: true }), 48000, "webaudio", "worklet")], ["noise suppression on", AutoSync.micSig(Object.assign({}, set, { noiseSuppression: true }), 48000, "webaudio", "worklet")],
  ["different channel count", AutoSync.micSig(Object.assign({}, set, { channelCount: 2 }), 48000, "webaudio", "worklet")], ["different mic device", AutoSync.micSig(Object.assign({}, set, { deviceId: "zzzzzzzz" }), 48000, "webaudio", "worklet")],
  ["different sample rate", AutoSync.micSig(set, 44100, "webaudio", "worklet")]];
for (const [n, s] of cases) { const r = lat(s); ok(r.source !== "measured" && /not used/.test(au._baselineNote || ""), n + ": baseline refused (" + r.source + ")"); }
ok(lat(sig, 44100).source !== "measured", "ctx at another sample rate: refused");
store["phonesync.micLat.v2"] = JSON.stringify({ ms: 60, label: "Phone mic", rate: 48000, t: 1 });   // saved by 0.6.6: no setup recorded
ok(lat(sig).source !== "measured" && /older version/.test(au._baselineNote || ""), "a baseline saved without a setup (older version) is refused");
console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
