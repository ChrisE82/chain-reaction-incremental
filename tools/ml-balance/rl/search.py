"""Strategy search: CMA-ES emitters + a MAP-Elites archive of shopping policies (shop-policy.js),
played with the learned tapper on full v2 runs. Unattended, checkpointed, resumable.

  npm run ml:search -- --run tools/ml-balance/runs/search-v1 --hours 3
  npm run ml:search -- --run tools/ml-balance/runs/search-v1 --hours 2 --resume
  npm run ml:search -- --run tools/ml-balance/runs/search-v1 --verify-only     (held-out pass only)
  npm run ml:report -- --run tools/ml-balance/runs/search-v1

Score of a policy on a set of seeds (Chris's default, see ml-balance-plan.md Q1):
  rounds cleared per run, capped at 25. A run that reaches the 64-ball cap is a runaway and scores
  25 + (25 - rounds cleared at that point)/25, so earlier runaways rank higher (see rc_of; the
  runaway share is reported as 'ballCap'), fitness = 0.5·median + 0.5·p10, plus a
  tie-break 0.05·mean log10(earned ÷ quota over the run).
Playstyle cell (MAP-Elites): focus bin × main stat × ball-spend bin × relic bin (5×4×4×3).
Seeds: search seeds start at 2,000,000 and rotate every generation; validation seeds (fixed,
900,000+) re-score archive elites; held-out seeds (100,000-899,999) are used only by the
final verification pass. Every result records the economy fingerprint.
"""
import argparse
import json
import os
import pickle
import subprocess
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cma  # noqa: E402
from envpool import ROOT  # noqa: E402
from runpool import RunPool, load_tapper  # noqa: E402
from scripted import run_scripted  # noqa: E402
from stats import paired, boot_ci  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
FOCUS_BINS = [0.25, 0.35, 0.5, 0.7]          # top color's share of all upgrade levels (1/6 = even spread)
STATS = ["value", "diameter", "duration", "speed"]
STAT_LABEL = {"value": "Value", "diameter": "Size", "duration": "Hold", "speed": "Speed"}
BALL_BINS = [0.1, 0.25, 0.45]                # share of coins spent on balls
RELIC_BINS = [2, 6]                          # relics owned at the end of the run (mean)
CAP = 25
VAL_SEEDS = [900_000 + i * 13 for i in range(48)]
HELD_SEEDS = [100_000 + i * 1_999 for i in range(400)]


def parse():
    p = argparse.ArgumentParser()
    p.add_argument("--run", default="tools/ml-balance/runs/search-v1")
    p.add_argument("--resume", action="store_true")
    p.add_argument("--hours", type=float, default=3.0)
    p.add_argument("--tapper", default=None, help="tap policy .pt (default: runs/tap-run, else runs/tap-v2)")
    p.add_argument("--servers", type=int, default=22)
    p.add_argument("--envs", type=int, default=48)
    p.add_argument("--seeds", type=int, default=16, help="search seeds per candidate")
    p.add_argument("--emitters", type=int, default=6)
    p.add_argument("--lam", type=int, default=12)
    p.add_argument("--sigma", type=float, default=0.6)
    p.add_argument("--ckpt-min", type=float, default=5.0)
    p.add_argument("--val-min", type=float, default=30.0, help="re-score new elites on validation seeds this often")
    p.add_argument("--heldout", type=int, default=300, help="held-out seeds per policy in the verification pass")
    p.add_argument("--verify-only", action="store_true")
    p.add_argument("--no-verify", action="store_true")
    p.add_argument("--skip-parity", action="store_true", help="debug only: do not run the parity gate")
    return p.parse_args()


# ─── scoring and descriptors ────────────────────────────────────────────────
def rc_of(r):
    """Rounds cleared, capped at CAP. A runaway (reached the 64-ball cap) scores above every
    non-runaway run, and earlier runaways score higher: CAP + (CAP - round reached) / CAP, so in (CAP, CAP+1].
    Without this, all runaway strategies tied at CAP and the search could not rank them."""
    if r["endReason"] == "ballCap":
        return CAP + (CAP - min(CAP, r["roundsCleared"])) / CAP
    return min(CAP, r["roundsCleared"])


def log_ratio(r):
    e = sum(x["earned"] for x in r["perRound"])
    g = sum(x["goal"] for x in r["perRound"])
    return float(np.log10(max(1.0, e) / max(1.0, g)))


def fitness_of(rcs, lrs):
    rcs = np.asarray(rcs, float)
    return float(0.5 * np.median(rcs) + 0.5 * np.quantile(rcs, 0.1) + 0.05 * np.clip(np.mean(lrs), -2, 4))


def summarize(results):
    """Aggregate the runs of one policy: score, descriptors, purchase profile."""
    rcs = [rc_of(r) for r in results]
    lrs = [log_ratio(r) for r in results]
    d = [r["desc"] for r in results]
    stat = {s: float(np.mean([x["statShare"][s] for x in d])) for s in STATS}
    spend_tot = {}
    for x in d:
        tot = sum(x["spend"].values()) or 1
        for k, v in x["spend"].items():
            spend_tot[k] = spend_tot.get(k, 0) + v / tot / len(d)
    relic_counts = {}
    for x in d:
        for rid in x["relicIds"]:
            relic_counts[rid] = relic_counts.get(rid, 0) + 1 / len(d)
    s = {
        "n": len(results), "fitness": fitness_of(rcs, lrs), "rc": rcs,
        "median": float(np.median(rcs)), "p10": float(np.quantile(rcs, 0.1)), "mean": float(np.mean(rcs)),
        "reach12": float(np.mean([x >= 12 for x in rcs])), "ballCap": float(np.mean([r["endReason"] == "ballCap" for r in results])),
        "focus": float(np.mean([x["focus"] for x in d])), "stat": stat,
        "ballShare": float(np.mean([x["ballShare"] for x in d])), "relics": float(np.mean([x["relics"] for x in d])),
        "specials": float(np.mean([x["specials"] for x in d])), "spendShare": spend_tot, "relicCounts": relic_counts,
        "banked": float(np.mean([sum(p["banked"] for p in r["perRound"]) for r in results])),
    }
    s["cell"] = cell_of(s)
    return s


def cell_of(s):
    f = int(np.searchsorted(FOCUS_BINS, s["focus"], side="right"))
    m = int(np.argmax([s["stat"][k] for k in STATS]))
    b = int(np.searchsorted(BALL_BINS, s["ballShare"], side="right"))
    r = int(np.searchsorted(RELIC_BINS, s["relics"], side="right"))
    return (f, m, b, r)


def cell_label(c):
    f, m, b, r = c
    fl = ["spread", "mostly spread", "leaning", "focused", "one color"][f]
    bl = ["few balls", "some balls", "many balls", "ball-heavy"][b]
    rl = ["0-1 relics", "2-5 relics", "6+ relics"][r]
    return f"{fl} · {STAT_LABEL[STATS[m]]}-first · {bl} · {rl}"


# ─── state ──────────────────────────────────────────────────────────────────
class Search:
    def __init__(self, a, spec, fingerprint, tapper_path):
        self.a = a
        self.spec = spec
        self.names = [p["name"] for p in spec["params"]]
        self.x0 = np.array([p["init"] for p in spec["params"]], float)
        self.fp = fingerprint
        self.tapper_path = tapper_path
        self.rng = np.random.default_rng(12345)
        self.archive = {}           # cell -> elite dict
        self.history = []           # per generation: time, evals, archive size, best fitness, qd score
        self.emitters = []
        self.pending = {}           # gen uid -> {emitter, X, seeds, results}
        self.next_seed = 2_000_000
        self.uid = 0
        self.evals = 0
        self.wall = 0.0
        self.val_done = set()
        self.baselines_seeded = False

    # policies
    def named_vec(self, **over):
        v = self.x0.copy()
        for k, val in over.items():
            v[self.names.index(k.replace("__", "."))] = val
        return v

    def seed_vectors(self):
        """Hand-made starting points: the default, specialist, spread and a few stat-first variants."""
        out = {"param-default": self.x0, "specialist": self.named_vec(focus=3.0), "spread": self.named_vec(focus=-3.0)}
        for s in ["diameter", "duration", "speed", "value"]:
            out[f"{STAT_LABEL[s]}-first"] = self.named_vec(**{f"base__{s}": 2.0})
        out["ball-heavy"] = self.named_vec(base__ball=2.5, cost=-0.2)
        return out

    def new_emitter(self, kind, x0):
        es = cma.CMAEvolutionStrategy(list(x0), self.a.sigma, {"popsize": self.a.lam, "verbose": -9,
                                                              "seed": int(self.rng.integers(1, 2**31 - 1)), "bounds": [-6, 6]})
        return {"kind": kind, "es": es, "gens": 0, "restarts": 0}

    def random_elite_vec(self):
        if not self.archive:
            return self.x0 + self.rng.normal(0, 0.5, len(self.x0))
        keys = list(self.archive)
        return np.array(self.archive[keys[int(self.rng.integers(len(keys)))]]["vec"])

    def best_elite(self, key="fitness"):
        return max(self.archive.values(), key=lambda e: (e.get(key) if e.get(key) is not None else -1e9)) if self.archive else None

    def ensure_emitters(self):
        while len(self.emitters) < self.a.emitters:
            kind = "optimize" if len(self.emitters) == 0 else "improve"
            x0 = self.best_elite()["vec"] if (kind == "optimize" and self.archive) else self.random_elite_vec()
            self.emitters.append(self.new_emitter(kind, x0))

    # jobs
    def jobs_for(self, uid, X, seeds, tag="g"):
        jobs = []
        for c, x in enumerate(X):
            vec = [round(float(v), 4) for v in x]
            for s in seeds:
                jobs.append({"id": f"{tag}{uid}|{c}|{s}", "seed": int(s), "policy": {"kind": "param", "vec": vec}})
        return jobs

    def submit_gen(self, pool, ei):
        em = self.emitters[ei]
        X = em["es"].ask()
        seeds = list(range(self.next_seed, self.next_seed + self.a.seeds))
        self.next_seed += self.a.seeds
        self.uid += 1
        self.pending[self.uid] = {"emitter": ei, "X": [list(map(float, x)) for x in X], "seeds": seeds, "results": {}}
        pool.submit(self.jobs_for(self.uid, X, seeds))

    def consider(self, vec, s, source):
        """MAP-Elites insertion. Returns (status, delta): new cell, improved, or not."""
        c = s["cell"]
        cur = self.archive.get(c)
        entry = {"vec": [float(v) for v in vec], "fitness": s["fitness"], "summary": {k: v for k, v in s.items() if k != "rc"},
                 "rc": s["rc"], "source": source, "evals": self.evals, "time": self.wall_now(), "val": None, "fingerprint": self.fp}
        if cur is None:
            self.archive[c] = entry
            return 2, s["fitness"]
        if s["fitness"] > cur["fitness"]:
            self.archive[c] = entry
            return 1, s["fitness"] - cur["fitness"]
        return 0, s["fitness"] - cur["fitness"]

    def wall_now(self):
        return self.wall + (time.time() - self.t_launch)

    def finish_gen(self, uid):
        g = self.pending.pop(uid)
        em = self.emitters[g["emitter"]]
        X = g["X"]
        per = [[] for _ in X]
        for jid, r in g["results"].items():
            c = int(jid.split("|")[1])
            per[c].append(r)
        ranks = []
        improved = 0
        for c, x in enumerate(X):
            s = summarize(per[c])
            self.evals += 1
            st, delta = self.consider(x, s, f"{em['kind']}-emitter")
            improved += st > 0
            if em["kind"] == "optimize":
                ranks.append(-s["fitness"])
            else:
                ranks.append(-(st * 1000 + (delta if st else s["fitness"] / 100)))
        try:
            em["es"].tell([np.array(x) for x in X], ranks)
        except Exception as e:      # stale emitter after a resume with changed popsize etc.
            print("tell failed, restarting emitter:", e, flush=True)
            em["es"] = None
        em["gens"] += 1
        restart = em["es"] is None or em["es"].stop() or (em["kind"] == "improve" and improved == 0 and em["gens"] >= 3)
        if restart:
            x0 = self.best_elite()["vec"] if em["kind"] == "optimize" else self.random_elite_vec()
            new = self.new_emitter(em["kind"], x0)
            new["restarts"] = em["restarts"] + 1
            self.emitters[g["emitter"]] = new
        best = self.best_elite()
        qd = sum(e["fitness"] for e in self.archive.values())
        self.history.append({"time": round(self.wall_now(), 1), "evals": self.evals, "cells": len(self.archive),
                             "best": round(best["fitness"], 3), "qd": round(qd, 2), "emitter": g["emitter"], "kind": em["kind"],
                             "improved": improved})

    def save(self, path):
        st = {k: v for k, v in self.__dict__.items() if k not in ("a", "t_launch")}
        st["wall"] = self.wall_now()
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            pickle.dump(st, f)
        os.replace(tmp, path)
        arch = [{"cell": list(c), "label": cell_label(c), **{k: v for k, v in e.items() if k != "rc"}} for c, e in self.archive.items()]
        with open(os.path.join(os.path.dirname(path), "archive.json.tmp"), "w") as f:
            json.dump({"fingerprint": self.fp, "params": self.names, "tapper": self.tapper_path, "evals": self.evals,
                       "wall_s": round(self.wall_now()), "elites": arch, "history": self.history}, f)
        os.replace(os.path.join(os.path.dirname(path), "archive.json.tmp"), os.path.join(os.path.dirname(path), "archive.json"))

    @staticmethod
    def load(path, a):
        with open(path, "rb") as f:
            st = pickle.load(f)
        s = Search.__new__(Search)
        s.__dict__.update(st)
        s.a = a
        return s


# ─── parity gate ────────────────────────────────────────────────────────────
def fingerprint():
    out = subprocess.run(["node", "--input-type=module", "-e",
                          "import { economyFingerprint } from './tools/ml-balance/fingerprint.mjs'; console.log(economyFingerprint())"],
                         cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return out.stdout.strip()


def parity_gate(run_dir):
    st_path = os.path.join(run_dir, "parity-quick.json")
    # A passed gate for this exact economy fingerprint is reused. Detached runs on Windows may not see
    # the Playwright browser, so the unattended pipeline runs the gate once up front from a normal shell.
    if os.path.exists(st_path):
        prev = json.load(open(st_path))
        fp_now = fingerprint()
        if prev.get("passed") and prev.get("fingerprint") == fp_now:
            print(f"parity OK (reused {prev.get('checkedAt')}), fingerprint {fp_now}", flush=True)
            return fp_now
    print("parity gate: 5 seeds x 3 bots, 4 rounds ...", flush=True)
    r = subprocess.run(["node", "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/parity.mjs",
                        "--seeds", "5", "--rounds", "4", "--status", st_path], cwd=ROOT, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
    ok = r.returncode == 0
    st = json.load(open(st_path)) if os.path.exists(st_path) else {}
    if not ok or not st.get("passed"):
        print((r.stdout or "")[-3000:], (r.stderr or "")[-3000:])
        raise SystemExit("PARITY FAILED: the sim does not match the game for this economy. Not searching.")
    print(f"parity OK, fingerprint {st.get('fingerprint')}", flush=True)
    return st.get("fingerprint")


# ─── evaluation helpers ─────────────────────────────────────────────────────
def eval_policies(pool, pols, seeds, tag, max_rounds=CAP, trace_seed=None):
    """pols: {name: policy spec}. Returns {name: [results in seed order]}."""
    jobs = []
    for i, (name, spec) in enumerate(pols.items()):
        for s in seeds:
            jobs.append({"id": f"{tag}|{i}|{s}", "seed": int(s), "policy": spec, "maxRounds": max_rounds,
                         "trace": trace_seed is not None and s == trace_seed})
    t = time.time()
    res = pool.run(jobs)
    print(f"  {tag}: {len(jobs)} runs in {time.time() - t:.0f} s", flush=True)
    return {name: [res[f"{tag}|{i}|{s}"] for s in seeds] for i, name in enumerate(pols)}


def baseline_specs(search):
    b = {"hint": {"kind": "hint"}, "builder": {"kind": "builder"}, "random": {"kind": "random"}}
    for n, v in search.seed_vectors().items():
        if n in ("param-default", "specialist", "spread"):
            b[n] = {"kind": "param", "vec": [float(x) for x in v]}
    return b


def validate(search, pool):
    todo = [c for c, e in search.archive.items() if e["val"] is None]
    if not todo:
        return
    print(f"validation: {len(todo)} new elites x {len(VAL_SEEDS)} seeds", flush=True)
    pols = {f"c{i}": {"kind": "param", "vec": search.archive[c]["vec"]} for i, c in enumerate(todo)}
    res = eval_policies(pool, pols, VAL_SEEDS, "val")
    for i, c in enumerate(todo):
        s = summarize(res[f"c{i}"])
        search.archive[c]["val"] = s["fitness"]
        search.archive[c]["val_summary"] = {k: v for k, v in s.items() if k != "rc"}


# ─── main search loop ───────────────────────────────────────────────────────
def run_search(a, search, pool, ck):
    search.t_launch = time.time()
    deadline = time.time() + a.hours * 3600
    t_ck = t_val = time.time()
    # resubmit generations that were in flight when the last launch stopped
    for uid, g in list(search.pending.items()):
        g["results"] = {}
        pool.submit(search.jobs_for(uid, g["X"], g["seeds"]))
    if not search.baselines_seeded:
        # evaluate the hand-made starting points once, as ordinary candidates
        sv = search.seed_vectors()
        seeds = list(range(search.next_seed, search.next_seed + a.seeds))
        search.next_seed += a.seeds
        res = eval_policies(pool, {n: {"kind": "param", "vec": [float(x) for x in v]} for n, v in sv.items()}, seeds, "seed")
        for n, v in sv.items():
            search.consider(v, summarize(res[n]), f"start:{n}")
        search.baselines_seeded = True
    search.ensure_emitters()
    for ei in range(len(search.emitters)):
        if not any(g["emitter"] == ei for g in search.pending.values()):
            search.submit_gen(pool, ei)
    last_print = time.time()
    while time.time() < deadline:
        for r in pool.pump():
            uid = gen_uid(r["id"])
            g = search.pending.get(uid)
            if g is None:
                continue
            g["results"][r["id"]] = r
            if len(g["results"]) == len(g["X"]) * len(g["seeds"]):
                ei = g["emitter"]
                search.finish_gen(uid)
                search.submit_gen(pool, ei)
        now = time.time()
        if now - last_print > 60:
            h = search.history[-1] if search.history else {}
            print(f"[{search.wall_now() / 60:.0f} min] evals {search.evals} cells {len(search.archive)} best {h.get('best')} qd {h.get('qd')} "
                  f"pending gens {len(search.pending)} backlog {len(pool.backlog)}", flush=True)
            last_print = now
        if now - t_ck > a.ckpt_min * 60:
            search.save(ck)
            t_ck = now
        if now - t_val > a.val_min * 60:
            # drain nothing: validation shares the pool with in-flight generations
            validate(search, pool_side(pool, search))
            t_val = time.time()
    search.save(ck)


def gen_uid(jid):
    head = jid.split("|")[0]
    return int(head[1:]) if head.startswith("g") and head[1:].isdigit() else None


def drain(pool, search):
    pool.backlog.clear()
    while pool.busy:            # let in-flight runs finish; their results are dropped
        pool.pump()
    search.pending = {}


def pool_side(pool, search):
    """Validation runs through the same pool; generation results that finish meanwhile are kept."""
    class Side:
        def run(self, jobs):
            pool.submit(jobs)
            want = {j["id"] for j in jobs}
            out = {}
            while want - out.keys():
                for r in pool.pump():
                    if r["id"] in want:
                        out[r["id"]] = r
                    else:
                        g = search.pending.get(gen_uid(r["id"]))
                        if g is not None:
                            g["results"][r["id"]] = r
            # generations completed during validation are finished on the next loop turn
            for uid, g in list(search.pending.items()):
                if len(g["results"]) == len(g["X"]) * len(g["seeds"]):
                    ei = g["emitter"]
                    search.finish_gen(uid)
                    search.submit_gen(pool, ei)
            return out
    return Side()


# ─── verification on held-out seeds ─────────────────────────────────────────
ABLATIONS = {
    "no relics": {"relic.*": -6.0},
    "no special balls": {"special.*": -6.0},
    "never bank early": {"bank": 6.0},
    "no burns": {"burn": -6.0},
    "no Size": {"base.diameter": -6.0},
    "no Hold": {"base.duration": -6.0},
    "no Speed": {"base.speed": -6.0},
    "no Value": {"base.value": -6.0},
    "no tap upgrades": {"base.tapRadius": -6.0, "base.tapDuration": -6.0},
    "ignore the hint": {"hint": 0.0},
    "no color focus": {"focus": 0.0},
    "reserve = 1x quota": {"reserve": 0.0},
}


def ablate(names, vec, rule):
    v = list(vec)
    for k, val in rule.items():
        for i, n in enumerate(names):
            if (k.endswith("*") and n.startswith(k[:-1])) or n == k:
                v[i] = val
    return v


def pick_for_verify(search, k_top=8):
    el = list(search.archive.items())
    score = lambda e: e["val"] if e["val"] is not None else e["fitness"] - 1.0
    chosen = {}
    for c, e in sorted(el, key=lambda ce: -score(ce[1]))[:k_top]:
        chosen[c] = e
    # best per main stat, per focus bin, per ball bin, per relic bin: every playstyle family gets a voice
    for dim, n in [(0, 5), (1, 4), (2, 4), (3, 3)]:
        for v in range(n):
            fam = [(c, e) for c, e in el if c[dim] == v]
            if fam:
                c, e = max(fam, key=lambda ce: score(ce[1]))
                chosen[c] = e
    return chosen


def verify(a, search, pool, run_dir):
    seeds = HELD_SEEDS[:a.heldout]
    out = {"fingerprint": search.fp, "seeds": seeds, "tapper": search.tapper_path, "policies": {}, "time": time.strftime("%Y-%m-%d %H:%M")}
    chosen = pick_for_verify(search)
    pols = {}
    meta = {}
    for c, e in chosen.items():
        name = "elite " + cell_label(c)
        pols[name] = {"kind": "param", "vec": e["vec"]}
        meta[name] = {"cell": list(c), "label": cell_label(c), "vec": e["vec"], "search_fitness": e["fitness"], "val": e["val"]}
    for n, sp in baseline_specs(search).items():
        pols["baseline " + n] = sp
        meta["baseline " + n] = {"baseline": n, "vec": sp.get("vec")}
    print(f"verification: {len(pols)} policies x {len(seeds)} held-out seeds", flush=True)
    res = eval_policies(pool, pols, seeds, "held")
    for n in pols:
        s = summarize(res[n])
        out["policies"][n] = {**meta[n], "summary": s, "runs": [compact(r) for r in res[n]]}
    # The "best" strategy is chosen on validation seeds, not on the held-out seeds it is then judged on
    # (choosing on held-out results would overstate its lead: the winner's curse).
    vscore = lambda n: meta[n]["val"] if meta[n]["val"] is not None else meta[n]["search_fitness"] - 1.0
    ranked = sorted([n for n in pols if n.startswith("elite")], key=lambda n: -vscore(n))
    best = ranked[0]
    out["best"] = best
    # learned tapper vs scripted skilled aim, same shopping, same seeds
    print("verification: scripted skilled aim on the same seeds (best elite, hint)", flush=True)
    sj = []
    for i, n in enumerate([best, "baseline hint"]):
        for s in seeds:
            sj.append({"id": f"sk|{i}|{s}", "seed": s, "policy": pols[n]})
    sk = run_scripted(sj, "skilled", procs=26)
    out["skilled"] = {n: [compact(sk[f"sk|{i}|{s}"]) for s in seeds] for i, n in enumerate([best, "baseline hint"])}
    # ablations of the top 3 elites (150 seeds each, paired)
    ab_seeds = seeds[:min(150, len(seeds))]
    out["ablations"] = {}
    for n in ranked[:3]:
        vec = out["policies"][n]["vec"]
        apols = {k: {"kind": "param", "vec": ablate(search.names, vec, rule)} for k, rule in ABLATIONS.items()}
        r = eval_policies(pool, apols, ab_seeds, "abl")
        base_rc = [rc_of(x) for x in res[n][:len(ab_seeds)]]
        out["ablations"][n] = {k: {**paired([rc_of(x) for x in r[k]], base_rc), "mean": float(np.mean([rc_of(x) for x in r[k]]))} for k in apols}
    # relics judged per build: force-take each relic (when offered and affordable) for diverse elites
    builds = pick_builds(out, ranked)
    rel_seeds = seeds[:min(100, len(seeds))]
    out["relic_tests"] = {"builds": builds, "seeds": len(rel_seeds), "effects": {}}
    for n in builds:
        vec = out["policies"][n]["vec"]
        rpols = {rid: {"kind": "param", "vec": ablate(search.names, vec, {f"relic.{rid}": 6.0, "relicCost": 0.0})} for rid in search.spec["relics"]}
        rpols["(no relics)"] = {"kind": "param", "vec": ablate(search.names, vec, {"relic.*": -6.0})}
        r = eval_policies(pool, rpols, rel_seeds, "rel")
        base_rc = [rc_of(x) for x in res[n][:len(rel_seeds)]]
        out["relic_tests"]["effects"][n] = {k: paired([rc_of(x) for x in r[k]], base_rc) for k in rpols}
    # a representative run of the best elite: the held-out seed whose result is the median
    rcs = np.array([rc_of(x) for x in res[best]])
    med_seed = seeds[int(np.argsort(rcs)[len(rcs) // 2])]
    tr = eval_policies(pool, {"rep": pols[best]}, [med_seed], "trace", trace_seed=med_seed)["rep"][0]
    out["representative"] = {"policy": best, "seed": med_seed, "run": tr}
    tr2 = eval_policies(pool, {"rep": pols["baseline hint"]}, [med_seed], "trace", trace_seed=med_seed)["rep"][0]
    out["representative_hint"] = {"seed": med_seed, "run": tr2}
    with open(os.path.join(run_dir, "heldout.json.tmp"), "w") as f:
        json.dump(out, f)
    os.replace(os.path.join(run_dir, "heldout.json.tmp"), os.path.join(run_dir, "heldout.json"))
    print(f"verification written: {os.path.join(run_dir, 'heldout.json')}", flush=True)


def pick_builds(out, ranked, k=8):
    """Up to k verified elites from different main stats / focus bins, best first."""
    seen, builds = set(), []
    for n in ranked:
        c = tuple(out["policies"][n]["cell"])
        key = (c[0], c[1])
        if key in seen:
            continue
        seen.add(key)
        builds.append(n)
        if len(builds) >= k:
            break
    return builds


def compact(r):
    pr = [{k: x[k] for k in ("round", "goal", "earned", "passed", "balls", "chain", "clear", "pop", "bankBonus", "banked", "spentMid", "spentStore", "maxChain", "frames")} for x in r["perRound"]]
    return {"seed": r["seed"], "rc": rc_of(r), "roundsCleared": r["roundsCleared"], "endReason": r["endReason"], "perRound": pr,
            "desc": r["desc"], "decisions": r.get("decisions")}


def main():
    a = parse()
    os.makedirs(a.run, exist_ok=True)
    ck = os.path.join(a.run, "search.pkl")
    tapper = a.tapper
    if tapper is None:
        cand = os.path.join(HERE, "..", "runs", "tap-run", "policy.pt")
        tapper = cand if os.path.exists(cand) else os.path.join(HERE, "..", "runs", "tap-v2", "policy.pt")
    fp = fingerprint() if a.skip_parity else parity_gate(a.run)
    if fp != fingerprint():
        raise SystemExit("fingerprint changed while checking parity")
    net = load_tapper(tapper)
    pool = RunPool(a.servers, a.envs, tapper=net)
    try:
        spec = pool.spec()
        if a.resume and os.path.exists(ck):
            search = Search.load(ck, a)
            if search.fp != fp:
                raise SystemExit(f"economy changed since this search started ({search.fp} -> {fp}). Start a new run; "
                                 "re-evaluate its archive with --verify-only on the new economy instead.")
            print(f"resumed: {search.evals} evals, {len(search.archive)} cells, {search.wall / 60:.0f} min so far", flush=True)
        elif a.verify_only and os.path.exists(ck):
            search = Search.load(ck, a)
            if search.fp != fp:
                print(f"NOTE: archive from economy {search.fp}, verifying on {fp} (re-evaluation of frozen strategies)", flush=True)
                search.fp = fp
        else:
            search = Search(a, spec, fp, os.path.relpath(tapper, ROOT))
            with open(os.path.join(a.run, "config.json"), "w") as f:
                json.dump({"args": vars(a), "fingerprint": fp, "tapper": search.tapper_path, "params": spec["params"],
                           "focus_bins": FOCUS_BINS, "ball_bins": BALL_BINS, "relic_bins": RELIC_BINS, "cap": CAP}, f, indent=2)
        search.t_launch = time.time()
        if not a.verify_only:
            run_search(a, search, pool, ck)
            # In-flight generations are kept in the checkpoint (a --resume resubmits them) before draining.
            search.save(ck)
            pending = search.pending
            drain(pool, search)
            validate(search, pool)
            search.pending = pending
            search.save(ck)
        if not a.no_verify:
            drain(pool, search)
            verify(a, search, pool, a.run)
            search.save(ck)
    finally:
        pool.close()
    print("done", flush=True)


if __name__ == "__main__":
    main()
