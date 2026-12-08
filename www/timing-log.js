/* Timing log (0.6.7): one row every 2 s for the last ~10 minutes, so a drift during a session ("right at 0, a bit later it needs +165")
 * can be traced to its cause.  Pure data + text; the page feeds it.  No network, nothing leaves the phone unless the user copies it.
 * Row:   t(s) state | out base ts claim held | err rate drift | file | vis | counters
 *   out   = AudioContext.outputLatency      base = baseLatency       ts = latency from getOutputTimestamp()
 *   claim = the output latency the player ACTUALLY applies (median of recent reads; this is what makes "err" read ~0)
 *   err   = the engine's position error against the show, measured with the claim: it cannot see a wrong claim.
 */
(function (root) {
  "use strict";
  class TimingLog {
    constructor(o) { o = o || {}; this.keepMs = o.keepMs || 600000; this.rows = []; this.events = []; this.t0 = (o.now || Date.now)(); this.now = o.now || Date.now; this.last = {}; this.max = 1000; }
    sec() { return Math.round((this.now() - this.t0) / 100) / 10; }
    _trim() { const lim = this.sec() - this.keepMs / 1000; while (this.rows.length && this.rows[0].t < lim) this.rows.shift(); while (this.events.length && this.events[0].t < lim) this.events.shift(); while (this.rows.length > this.max) this.rows.shift(); while (this.events.length > this.max) this.events.shift(); }
    event(text) { this.events.push({ t: this.sec(), text: String(text) }); this._trim(); }
    // p: latProbe(); e: engine status {err (s), rate, driftPpm, file}; x: extras {vis, ctxDevMs, seeks, reanchors, ...}
    sample(p, e, x) {
      p = p || {}; e = e || {}; x = x || {};
      const row = { t: this.sec(), st: p.state || "-", out: p.outMs, base: p.baseMs, ts: p.tsMs, claim: p.claimMs, raw: p.rawMs, lock: p.lockMs, stored: p.storedMs, lsrc: p.lockSrc || "", path: p.path || "", ign: p.ignored,
        err: e.err == null ? null : Math.round(e.err * 1000), errExact: Number.isFinite(e.err) ? e.err * 1000 : null,
        playMode: e.mode, unc: e.uncMs, sampleLag: e.sampleLagMs, sampleSpan:e.sampleSpanMs,
        liveTs:p.liveTsMs, pairAge:p.pairedAgeMs, pairSpan:p.pairedSpanMs, rate: e.rate, drift: e.driftPpm == null ? null : Math.round(e.driftPpm), file: e.file || "", vis: x.vis || "", dev: x.ctxDevMs,
        steps: p.latSteps, jumps: p.ctxJumps, stalls: p.stalls, resumes: p.resumes, seeks: x.seeks, reanch: x.reanchors, lead: x.startLeadMs, off: x.userOffsetMs, glob: x.globalMs, mode: p.mode || "", ver: p.verMs, bclaim: p.browserClaimMs, resid: x.residMs };
      // counters that moved since the last row become events (these are the "glitch" hints)
      const L = this.last;
      for (const [k, name] of [["steps", "output-latency step followed (re-anchor + seek)"], ["ign", "ignored latency change (claim locked)"], ["jumps", "audio clock jump"], ["stalls", "audio stall"], ["resumes", "context resumed"], ["seeks", "seek"], ["reanch", "self-repair"]])
        if (row[k] != null && L[k] != null && row[k] > L[k]) this.event(name + " (+" + (row[k] - L[k]) + ")");
      if (L.st && row.st !== L.st) this.event("audio context " + L.st + " -> " + row.st);
      if (L.vis && row.vis !== L.vis) this.event("page " + row.vis);
      if (L.file != null && row.file !== L.file) this.event("song: " + (row.file || "(none)") + "  [claim " + (row.claim == null ? "-" : Math.round(row.claim)) + " ms, raw " + (row.raw == null ? "-" : Math.round(row.raw)) + ", outputLatency " + (row.out == null ? "-" : Math.round(row.out)) + ", base " + (row.base == null ? "-" : Math.round(row.base)) + ", clock " + (row.path || "-") + (row.lock != null ? ", locked " + Math.round(row.lock) : "") + "]");
      if (L.off != null && row.off !== L.off) this.event("timing changed to " + row.off + " ms");
      if (L.claim != null && row.claim != null && Math.abs(row.claim - L.claim) >= 20) this.event("applied claim moved " + Math.round(L.claim) + " -> " + Math.round(row.claim) + " ms");
      if (L.out != null && row.out != null && Math.abs(row.out - L.out) >= 20) this.event("outputLatency moved " + Math.round(L.out) + " -> " + Math.round(row.out) + " ms");
      this.last = row; this.rows.push(row); this._trim(); return row;
    }
    text(header) {
      const f = (v, d) => (v == null ? "-" : (typeof v === "number" ? (d ? v.toFixed(d) : String(Math.round(v))) : String(v)));
      const lines = [];
      if (header) lines.push(header);
      lines.push("xlisten timing log, last " + Math.round(this.keepMs / 60000) + " min. Columns (ms): t(s) ctx | raw = browser reading now, locked(source), APPLIED = output latency the player compensates (= browser claim in automatic mode, = the verified total in calibrated mode), mode = automatic | calibrated, verified = the held total, browser-claim = smoothed browser estimate, residual = derived: (verified total + change) - browser claim (in automatic mode = your offset), user = your change on top (engine offset), global = show-wide global_offset_ms, src = latency source | outputLatency baseLatency timestamp-latency | err rate drift ppm | counters steps/ignored/jumps/stalls/resumes/seeks/selfRepairs | page | song");
      // Summarize the latest uninterrupted configuration, not mixed manual
      // offsets or calibrated/automatic modes. These are internal errors, not acoustics.
      const tail = this.rows[this.rows.length-1];
      if (tail) {
        const group = [];
        for (let k=this.rows.length-1;k>=0;k--) {
          const r=this.rows[k];
          if (r.off!==tail.off || r.glob!==tail.glob || r.mode!==tail.mode || r.path!==tail.path || r.vis!==tail.vis ||
              (r.playMode && r.playMode!=="playing") || r.errExact==null) break;
          group.push(r);
        }
        if (group.length) {
          const v=group.map(r=>r.errExact), mean=v.reduce((a,b)=>a+b,0)/v.length;
          const abs=v.map(Math.abs).sort((a,b)=>a-b), sd=Math.sqrt(v.reduce((a,b)=>a+(b-mean)**2,0)/v.length);
          const avg=k=>{const q=group.map(r=>r[k]).filter(Number.isFinite);return q.length?q.reduce((a,b)=>a+b,0)/q.length:null;};
          lines.push("Estimated sync summary (latest matching configuration, n="+v.length+", "+f(group[group.length-1].t,1)+"–"+f(tail.t,1)+"s): signed mean "+f(mean,2)+" ms | abs p95 "+f(abs[Math.ceil(.95*abs.length)-1],2)+" ms | jitter SD "+f(sd,2)+" ms | clock uncertainty ±"+f(avg("unc"),2)+" ms | mean sample lag "+f(avg("sampleLag"),2)+" ms | NOT acoustic verification");
        }
      }
      // Separate the browser API reports from applied compensation and never
      // infer hardware transport from the magnitude of either number.
      const playing = this.rows.filter(r=>r.playMode==="playing" && r.st==="running" && Number.isFinite(r.bclaim));
      if (playing.length) {
        const range = k => { const v=playing.map(r=>r[k]).filter(Number.isFinite).sort((a,b)=>a-b); return v.length ? f(v[0],1)+"/"+f(v[Math.floor(v.length/2)],1)+"/"+f(v[v.length-1],1) : "-"; };
        lines.push("Browser latency report min/median/max (playing samples n="+playing.length+", ms): output "+range("out")+" | base "+range("base")+" | timestamp "+range("ts")+" | browser claim "+range("bclaim")+" | applied "+range("claim")+" | physical route unknown");
      }
      lines.push("ts = paired estimator timestamp; liveTs = separate diagnostic sample; pairAge/span = estimator sample age/read bracket (ms).");
      const evs = this.events.slice(), rows = this.rows.slice(); let i = 0;
      for (const r of rows) {
        while (i < evs.length && evs[i].t <= r.t) { lines.push("   >> " + f(evs[i].t, 1) + "s  " + evs[i].text); i++; }
        lines.push(f(r.t, 1).padStart(6) + " " + r.st.padEnd(9) + "| raw " + f(r.raw) + " locked " + f(r.lock) + (r.lsrc ? "(" + r.lsrc + ")" : "") + " APPLIED " + f(r.claim) + " mode " + (r.mode || "-") + " verified " + f(r.ver) + " browser-claim " + f(r.bclaim) + " residual " + f(r.resid) + " user " + f(r.off) + " global " + f(r.glob) + " src " + (r.path || "-") + " | out " + f(r.out) + " base " + f(r.base) + " ts " + f(r.ts,1) + " liveTs " + f(r.liveTs,1) + " pairAge " + f(r.pairAge,1) + " pairSpan " + f(r.pairSpan,2) + " | err " + f(r.err) + " rate " + f(r.rate, 4) + " drift " + f(r.drift) + " sampleLag " + f(r.sampleLag,2) + " sampleSpan " + f(r.sampleSpan,2) + " | "
          + [f(r.steps), f(r.ign), f(r.jumps), f(r.stalls), f(r.resumes), f(r.seeks), f(r.reanch)].join("/") + (r.dev != null && Math.abs(r.dev) > 15 ? " clockDev " + f(r.dev) : "") + " | " + (r.vis || "-") + " | " + (r.file || "-").slice(-28));
      }
      while (i < evs.length) { lines.push("   >> " + f(evs[i].t, 1) + "s  " + evs[i].text); i++; }
      return lines.join("\n");
    }
  }
  const api = { build: "0.6.78", TimingLog };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.XLTimingLog = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
