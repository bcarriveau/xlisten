#!/usr/bin/env python3
"""Plot results/timeseries.csv + summary.json -> sync-error.png"""
import csv, json, sys, os
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
d = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results")
rows = {}
for r in csv.DictReader(open(os.path.join(d, "timeseries.csv"))):
    rows.setdefault(r["phone"], []).append((float(r["t_s"]), float(r["err_ms"])))
ev = json.load(open(os.path.join(d, "summary.json")))["events"]
fig, ax = plt.subplots(figsize=(12, 4.8))
for n, pts in sorted(rows.items()):
    ax.plot([p[0] for p in pts], [p[1] for p in pts], lw=0.7, label=n)
ax.axhspan(-20, 20, color="green", alpha=0.08)
ax.set_xlim(0, max((p[0] for pts in rows.values() for p in pts), default=130) + 2)
ax.set_ylim(-150, 150); ax.set_xlabel("seconds since start"); ax.set_ylabel("audio position - fppd position (ms)")
ax.set_title("Real fppd 9.5.3 (Docker) -> fpp-phone-sync -> headless Chrome <audio>")
for e in ev:
    if e["what"] in ("measurement start", "screenshot") or e["atS"] < 0: continue
    ax.axvline(e["atS"], color="k", lw=0.5, ls=":"); ax.text(e["atS"] + 0.3, 135, e["what"].split(" (")[0][:28], rotation=90, va="top", fontsize=6)
ax.legend(loc="lower right", ncol=4, fontsize=8); fig.tight_layout()
fig.savefig(os.path.join(os.path.dirname(d), "sync-error.png"), dpi=130)
print("wrote sync-error.png")
