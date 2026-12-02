#!/usr/bin/env node
// Long-running headless phones for the live demo. They speak the same
// sync-engine as the browser player and report {t:"tel"} so status.html
// can draw a live sync-error sparkline.
"use strict";
const { PhoneSyncClient } = require("../www/sync-engine.js");
const url = process.argv[2] || "ws://127.0.0.1:8099/ws";
const n = parseInt(process.argv[3] || "3", 10);

class VA {
  constructor({ driftPpm = 80, seekDelayMs = [60, 150], loadDelayMs = 200 } = {}) {
    Object.assign(this, { driftPpm, seekDelayMs, loadDelayMs });
    this._pos = 0; this._t = performance.now(); this._rate = 1; this.paused = true;
    this.readyState = 4; this.seeking = false; this.duration = 600; this._src = "";
  }
  _adv() {
    const t = performance.now();
    if (!this.paused && !this.seeking) this._pos += (t - this._t) / 1000 * this._rate * (1 + this.driftPpm * 1e-6);
    this._t = t;
  }
  get currentTime() { this._adv(); return this._pos; }
  set currentTime(x) {
    this._adv(); this.seeking = true;
    const d = this.seekDelayMs[0] + Math.random() * (this.seekDelayMs[1] - this.seekDelayMs[0]);
    clearTimeout(this._seekT);
    this._seekT = setTimeout(() => { this._adv(); this._pos = x; this._t = performance.now(); this.seeking = false; }, d);
  }
  get playbackRate() { return this._rate; }
  set playbackRate(r) { this._adv(); this._rate = r; }
  get src() { return this._src; }
  set src(s) {
    this._src = s; this.currentSrc = s; this.readyState = 0; this._adv(); this._pos = 0;
    clearTimeout(this._loadT);
    this._loadT = setTimeout(() => { this.readyState = 4; }, this.loadDelayMs);
  }
  load() {}
  play() { this._adv(); this.paused = false; return Promise.resolve(); }
  pause() { this._adv(); this.paused = true; }
  addEventListener() {}
  removeEventListener() {}
}

const phones = [];
const names = ["phone-1", "phone-2", "phone-3", "phone-4"];
const drifts = [80, -150, 220];
for (let i = 0; i < n; i++) {
  const audio = new VA({ driftPpm: drifts[i % drifts.length], seekDelayMs: [60 + 20*i, 160 + 40*i] });
  const client = new PhoneSyncClient({
    wsUrl: url, audio, WebSocketImpl: WebSocket, audioBase: "/audio/",
    clientName: names[i],
    onStatus: () => {},
  });
  client.start();
  // Unlock-equivalent: the virtual element is already allowed to play.
  audio.play();
  client.kick();
  phones.push({ name: names[i], audio, client });
  console.log(`[live-phones] started ${names[i]} -> ${url}`);
}

setInterval(() => {
  const line = phones.map((p) => {
    const e = p.client.lastErr;
    return p.name + " err=" + (e == null ? "n/a" : (e * 1000).toFixed(1) + "ms") +
      " file=" + (p.client.loadedFile || "-") + " rate=" + p.audio.playbackRate.toFixed(3);
  }).join(" | ");
  console.log(new Date().toISOString() + "  " + line);
}, 5000);

process.on("SIGTERM", () => { phones.forEach((p) => p.client.stop()); process.exit(0); });
process.on("SIGINT", () => { phones.forEach((p) => p.client.stop()); process.exit(0); });
