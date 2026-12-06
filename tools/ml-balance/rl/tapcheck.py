"""Which tapper should play the strategy search? Full runs, paired on held-out seeds.

  python tools/ml-balance/rl/tapcheck.py --tappers tools/ml-balance/runs/tap-v2/policy.pt,tools/ml-balance/runs/tap-run/policy.pt \
      --out tools/ml-balance/runs/tapcheck.json [--seeds 300]

Each tapper (and the scripted skilled aim) plays the same full runs with the same shopping
(hint, builder, param-default). Reports rounds cleared (capped at 25, 64 balls = runaway = 25),
paired differences with bootstrap CIs, and earned ÷ quota in early and late rounds.
"""
import argparse
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from runpool import RunPool, load_tapper  # noqa: E402
from scripted import run_scripted  # noqa: E402
from stats import paired  # noqa: E402

SHOPS = {"hint": {"kind": "hint"}, "builder": {"kind": "builder"}, "param-default": {"kind": "param"}}


def rc_of(r):
    return 25 if r["endReason"] == "ballCap" else min(25, r["roundsCleared"])


def ratio_at(runs, lo, hi):
    v = [x["earned"] / x["goal"] for r in runs for x in r["perRound"] if lo <= x["round"] <= hi]
    return float(np.median(v)) if v else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tappers", required=True)
    ap.add_argument("--seeds", type=int, default=300)
    ap.add_argument("--out", default="tools/ml-balance/runs/tapcheck.json")
    ap.add_argument("--servers", type=int, default=22)
    ap.add_argument("--envs", type=int, default=48)
    a = ap.parse_args()
    seeds = [100_000 + i * 1_999 for i in range(a.seeds)]      # held-out range (search uses >= 2,000,000)
    jobs = [{"id": f"{si}|{s}", "seed": s, "policy": sp} for si, sp in enumerate(SHOPS.values()) for s in seeds]
    res = {}
    for path in a.tappers.split(","):
        t = time.time()
        pool = RunPool(a.servers, a.envs, tapper=load_tapper(path))
        res[path] = pool.run(jobs)
        pool.close()
        print(f"{path}: {len(jobs)} runs in {time.time() - t:.0f} s", flush=True)
    t = time.time()
    res["skilled (scripted)"] = run_scripted(jobs, "skilled", procs=26)
    print(f"skilled: {time.time() - t:.0f} s", flush=True)
    out = {"seeds": len(seeds), "shops": list(SHOPS), "tappers": list(res), "table": []}
    for si, shop in enumerate(SHOPS):
        ids = [f"{si}|{s}" for s in seeds]
        ref = [rc_of(res["skilled (scripted)"][i]) for i in ids]
        for name, R in res.items():
            runs = [R[i] for i in ids]
            rcs = [rc_of(r) for r in runs]
            row = {"shop": shop, "tapper": name, "median": float(np.median(rcs)), "mean": float(np.mean(rcs)),
                   "p10": float(np.quantile(rcs, 0.1)), "ballCap": float(np.mean([r["endReason"] == "ballCap" for r in runs])),
                   "earn_r1_3": ratio_at(runs, 1, 3), "earn_r4_8": ratio_at(runs, 4, 8), "earn_r9p": ratio_at(runs, 9, 99),
                   "vs_skilled": paired(rcs, ref)}
            out["table"].append(row)
            v = row["vs_skilled"]
            print(f"{shop:14} {name[-40:]:40} median {row['median']:4.1f} mean {row['mean']:5.2f} p10 {row['p10']:4.1f} "
                  f"earn/quota r1-3 {row['earn_r1_3']:.2f} r4-8 {row['earn_r4_8']:.2f} | vs skilled {v['diff']:+.2f} ({v['lo']:+.2f}..{v['hi']:+.2f})", flush=True)
    with open(a.out, "w") as f:
        json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
