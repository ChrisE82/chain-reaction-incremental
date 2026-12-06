"""Held-out evaluation of a tap policy against the scripted aims.

  python tools/ml-balance/rl/eval_tap.py --run tools/ml-balance/runs/tap-v1 [--seeds 30] [--planner-seeds 6]

Boards: seeds below 1,000,000 (training never uses them).
  grid  balls {6,12,24,48} x Size x Hold x Speed in {0,3,6,9} (all colors the same), --seeds boards each
  mix   600 random builds (uniform / per-color / specialized), one board each
Every tapper plays the same boards (paired comparison). Scripted aims get the same human limits
(reaction delay and tap noise) as the learned policy. Writes <run>/eval/results.json.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import time

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from envpool import EnvPool, ROOT, GLOBAL_FEATURES, BALL_FEATURES, MAX_BALLS  # noqa: E402
from model import TapPolicy, to_env_actions, WAITS, N_FIXED, make_policy  # noqa: E402

BALLS = [6, 12, 24, 48]
LV = [0, 3, 6, 9]
COLORS = ["violet", "blue", "green", "yellow", "orange", "red"]
COLLIDE = 2.76


def grid_jobs(n_seeds):
    jobs = []
    for n in BALLS:
        for s in LV:
            for h in LV:
                for v in LV:
                    for k in range(n_seeds):
                        seed = 1000 + k
                        jobs.append({"id": f"g|{n}|{s}|{h}|{v}|{seed}",
                                     "board": {"seed": seed, "ballCount": n,
                                               "levels": {"all": {"diameter": s, "duration": h, "speed": v}}}})
    return jobs


def mix_jobs(count=600, seed=424242):
    rng = np.random.default_rng(seed)
    jobs = []
    for i in range(count):
        n = int(rng.integers(6, 49))
        mode = ["uniform", "per-color", "specialized"][i % 3]
        st = ["diameter", "duration", "speed"]
        if mode == "uniform":
            levels = {"all": {k: int(rng.integers(0, 11)) for k in st}}
        elif mode == "per-color":
            levels = {c: {k: int(rng.integers(0, 11)) for k in st} for c in COLORS}
        else:
            base = {k: int(rng.integers(0, 3)) for k in st}
            c = COLORS[int(rng.integers(0, 6))]
            levels = {"all": base, c: {k: (int(rng.integers(4, 11)) if rng.random() < 0.6 else base[k]) for k in st}}
        jobs.append({"id": f"m|{mode}|{i}", "board": {"seed": 600000 + i, "ballCount": n, "levels": levels}})
    return jobs


def run_policy(policy_path, jobs, limits, servers, envs, greedy=False, seed=777, ablate=None):
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ck = torch.load(policy_path, map_location=dev, weights_only=False)
    cfg = ck["config"]
    net = make_policy(cfg).to(dev).eval()
    net.load_state_dict(ck["model"])
    torch.manual_seed(seed)             # sampled actions, reproducible for a given job order
    pool = EnvPool(servers, envs, limits=limits, sampler=None)
    obs = pool.set_jobs(jobs)
    jid = {}            # env index -> job id currently played
    per = [jobs[s::servers] for s in range(servers)]
    for s in range(servers):              # each server pulls its queue in order: env i takes job i first
        for i, j in enumerate(per[s][:envs]):
            jid[s * envs + i] = j["id"]
    nxt = {s: envs for s in range(servers)}
    trace = {}          # job id -> list of decision events
    elapsed = np.zeros(pool.n)
    res = {}
    df = limits.get("decisionFrames", 2)
    t0 = time.time()
    while len(res) < len(jobs):
        o_in = torch.from_numpy(obs).to(dev)
        if ablate == "no-refresh":        # policy sees refreshes as used up
            o_in = o_in.clone(); o_in[:, 6] = 0
        elif ablate == "no-wait":         # patience always used up: tap (or refresh) at the first possible moment
            o_in = o_in.clone(); o_in[:, 15] = 1
        with torch.no_grad():
            a, off, _, _ = net.act(o_in, greedy=greedy)
        a_np, off_np = a.cpu().numpy(), off.cpu().numpy()
        acts = to_env_actions(obs, a_np, off_np)
        g = obs[:, :GLOBAL_FEATURES]
        b = obs[:, GLOBAL_FEATURES:].reshape(-1, MAX_BALLS, BALL_FEATURES)
        for i in np.nonzero(~pool.idle)[0]:
            ev = trace.setdefault(jid[i], [])
            k = int(a_np[i])
            t_round = float(g[i, 14]) * (limits.get("maxRoundFrames") or 3600)
            if k < len(WAITS):
                if ev and ev[-1][0] == "w":
                    ev[-1][1] += WAITS[k] * df
                else:
                    ev.append(["w", WAITS[k] * df])
            elif k == len(WAITS):
                ev.append(["r", round(t_round), int(round(g[i, 0] * 6))])
            else:
                W, H = g[i, 9] * 267, g[i, 10] * 150
                R = g[i, 11] * W + COLLIDE
                tx, ty = acts[i, 1] * W, acts[i, 2] * H
                bb = b[i]
                live = (bb[:, 0] > 0.5) & (bb[:, 9] > 0.5)
                d2 = (bb[:, 1] * W - tx) ** 2 + (bb[:, 2] * H - ty) ** 2
                cluster = int((live & (d2 < R * R)).sum())
                d2f = (bb[:, 16] * W - tx) ** 2 + (bb[:, 17] * H - ty) ** 2      # straight-line position in 0.5 s
                cluster_ahead = int((live & (d2f < R * R)).sum())
                j = k - N_FIXED
                ev.append(["t", round(t_round), cluster, int(live.sum()), round(float(np.hypot(*off_np[i])), 3),
                           round(float(bb[j, 10]) * 4), round(float(np.hypot(bb[j, 3], bb[j, 4])), 3), cluster_ahead])
        obs, rew, done, infos = pool.step(acts)
        for inf in infos:
            if "episode" in inf:
                i = inf["i"]
                assert jid[i] == inf["job"], (jid[i], inf["job"])
                rd = inf["episode"][0]
                res[inf["job"]] = {"earned": rd["earned"], "pop": rd["popCoins"], "chain": rd["chainBonusCoins"],
                                   "clear": rd["clearBonusCoins"], "clears": rd["clears"], "pops": rd["pops"],
                                   "taps": rd["taps"], "refreshes": rd["refreshes"], "chains": rd["chains"],
                                   "frames": rd["frames"], "truncated": rd.get("truncated", False),
                                   "trig": rd.get("trig"),
                                   "events": trace.pop(inf["job"], [])}
                s = i // envs
                if nxt[s] < len(per[s]):
                    jid[i] = per[s][nxt[s]]["id"]
                    nxt[s] += 1
    pool.close()
    print(f"policy: {len(jobs)} rounds in {time.time() - t0:.0f}s", flush=True)
    return res


def run_aim(aim, jobs, limits, procs):
    tmp = tempfile.mkdtemp(prefix=f"eval-{aim}-")
    chunks = [jobs[i::procs] for i in range(procs)]
    ps = []
    lim = json.dumps({"reactionFrames": limits.get("reactionFrames", 0), "tapNoise": limits.get("tapNoise", 0),
                      "noiseScreen": limits.get("noiseScreen", False)})
    t0 = time.time()
    for i, ch in enumerate(chunks):
        if not ch:
            continue
        jp, op = os.path.join(tmp, f"j{i}.json"), os.path.join(tmp, f"o{i}.jsonl")
        with open(jp, "w") as f:
            json.dump(ch, f)
        ps.append((subprocess.Popen(["node", "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/eval-aims.mjs",
                                     jp, aim, op, lim], cwd=ROOT), op))
    res = {}
    for p, op in ps:
        p.wait()
        with open(op) as f:
            for line in f:
                if line.strip():
                    r = json.loads(line)
                    res[r.pop("id")] = r
    print(f"{aim}: {len(res)} rounds in {time.time() - t0:.0f}s", flush=True)
    return res


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--run", default="tools/ml-balance/runs/tap-v1")
    p.add_argument("--policy", default=None, help="default <run>/policy.pt")
    p.add_argument("--seeds", type=int, default=30)
    p.add_argument("--planner-seeds", type=int, default=4)
    p.add_argument("--servers", type=int, default=22)
    p.add_argument("--envs", type=int, default=64)
    p.add_argument("--procs", type=int, default=24)
    p.add_argument("--aims", default="skilled,patient,planner-lite")
    p.add_argument("--out", default=None)
    p.add_argument("--mix", type=int, default=600)
    p.add_argument("--ablations", default="no-refresh,no-wait", help="learned policy with an action removed, on a subset")
    p.add_argument("--greedy", action="store_true", help="argmax actions (default: sample, as trained; greedy can wait forever)")
    a = p.parse_args()
    cfg = json.load(open(os.path.join(a.run, "config.json")))
    limits = cfg["limits"]
    jobs = grid_jobs(a.seeds) + mix_jobs(a.mix)
    out = {"limits": limits, "seeds": a.seeds, "jobs": {j["id"]: j["board"] for j in jobs}, "tappers": {}}
    policy = a.policy or os.path.join(a.run, "policy.pt")
    ck = torch.load(policy, map_location="cpu", weights_only=False)
    out["policy"] = {"greedy": a.greedy, "path": policy, "update": ck.get("update"), "env_steps": ck.get("env_steps")}
    out["tappers"]["learned"] = run_policy(policy, jobs, limits, a.servers, a.envs, greedy=a.greedy)
    sub_ab = [j for j in jobs if (j["id"].startswith("g|") and int(j["id"].split("|")[5]) < 1010)] +              [j for j in jobs if j["id"].startswith("m|")][:200]
    for ab in [x for x in a.ablations.split(",") if x]:
        out["tappers"][f"learned-{ab}"] = run_policy(policy, sub_ab, limits, a.servers, a.envs, greedy=a.greedy, ablate=ab)
    for aim in [x for x in a.aims.split(",") if x]:
        if aim == "planner-lite":
            # superhuman ceiling, ~100x slower: a subset of the grid (Size/Hold/Speed 0 and 6) plus 120 mixes
            sub = [j for j in jobs if j["id"].startswith("g|") and all(x in ("0", "6") for x in j["id"].split("|")[2:5])
                   and int(j["id"].split("|")[5]) < 1000 + a.planner_seeds] + [j for j in jobs if j["id"].startswith("m|")][:120]
            out["tappers"][aim] = run_aim(aim, sub, limits, a.procs)
        else:
            out["tappers"][aim] = run_aim(aim, jobs, limits, a.procs)
    os.makedirs(os.path.join(a.run, "eval"), exist_ok=True)
    path = a.out or os.path.join(a.run, "eval", "results.json")
    with open(path + ".tmp", "w") as f:
        json.dump(out, f)
    os.replace(path + ".tmp", path)
    print("wrote", path)


if __name__ == "__main__":
    main()
