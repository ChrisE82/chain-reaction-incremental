"""Fine-tune a tap policy on full runs (RunEnv): the boards a real run produces.

  python tools/ml-balance/rl/train_tap_run.py --init tools/ml-balance/runs/tap-v2/policy.pt \
      --run tools/ml-balance/runs/tap-run --hours 1          [--resume]

Why: tap-v2 trained on random fixed boards (6-48 balls, Size/Hold/Speed 0-10). Full runs also
have Value levels, relics, special balls, purchases during the round and, above all, many
rounds with 6-11 balls at low levels, where tap-v2 is weaker than the scripted skilled aim.
Shopping is done by a mix of policies (hint, builder, random-vector param policies) so the
tapper sees the states the strategy search will produce. Reward and PPO settings are the same
as train_tap.py (log coins per round); a round boundary ends the GAE trace.
Training run seeds are >= 1e6 (held-out evaluation seeds are below).
"""
import argparse
import csv
import json
import os
import sys
import time

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from envpool import OBS_DIM  # noqa: E402
from model import TapPolicy, to_env_actions  # noqa: E402
from runpool import RunPool  # noqa: E402
from train_tap import atomic_save  # noqa: E402


def parse():
    p = argparse.ArgumentParser()
    p.add_argument("--run", default="tools/ml-balance/runs/tap-run")
    p.add_argument("--init", default="tools/ml-balance/runs/tap-v2/policy.pt")
    p.add_argument("--resume", action="store_true")
    p.add_argument("--hours", type=float, default=1.0)
    p.add_argument("--servers", type=int, default=22)
    p.add_argument("--envs", type=int, default=48)
    p.add_argument("--steps", type=int, default=32)
    p.add_argument("--epochs", type=int, default=3)
    p.add_argument("--minibatch", type=int, default=8192)
    p.add_argument("--lr", type=float, default=1e-4)
    p.add_argument("--gamma", type=float, default=0.999)
    p.add_argument("--lam", type=float, default=0.95)
    p.add_argument("--clip", type=float, default=0.2)
    p.add_argument("--ent", type=float, default=0.005)
    p.add_argument("--vf", type=float, default=0.5)
    p.add_argument("--ckpt-min", type=float, default=5.0)
    return p.parse_args()


class JobGen:
    """Endless training jobs: a mix of shopping policies on fresh seeds."""
    def __init__(self, n_params, seed0, rng_seed):
        self.rng = np.random.default_rng(rng_seed)
        self.seed = seed0
        self.n_params = n_params
        self.k = 0

    def make(self, init):
        u = self.rng.random()
        if u < 0.25:
            pol = {"kind": "hint"}
        elif u < 0.4:
            pol = {"kind": "builder"}
        elif u < 0.5:
            pol = {"kind": "random"}
        else:
            pol = {"kind": "param", "vec": [round(float(x), 3) for x in init + self.rng.normal(0, 1.0, self.n_params)]}
        self.seed += 1
        self.k += 1
        return {"id": f"tr{self.k}", "seed": self.seed, "policy": pol}


def main():
    a = parse()
    os.makedirs(a.run, exist_ok=True)
    torch.set_num_threads(4)
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ck_path = os.path.join(a.run, "checkpoint.pt")
    state = None
    if a.resume and os.path.exists(ck_path):
        state = torch.load(ck_path, map_location=dev, weights_only=False)
        cfg = state["config"]
        print(f"resuming at update {state['update']}", flush=True)
    else:
        init = torch.load(a.init, map_location=dev, weights_only=False)
        cfg = dict(init["config"])
        cfg["init"] = a.init
        cfg["init_update"] = init.get("update")
        with open(os.path.join(a.run, "config.json"), "w") as f:
            json.dump({**{k: v for k, v in cfg.items()}, "args": vars(a)}, f, indent=2, default=str)
    net = TapPolicy(d=cfg["d"], layers=cfg["layers"]).to(dev)
    opt = torch.optim.Adam(net.parameters(), lr=a.lr, eps=1e-5)
    update, env_steps, rounds_total, launches, wall = 0, 0, 0, 0, 0.0
    if state:
        net.load_state_dict(state["model"]); opt.load_state_dict(state["opt"])
        update, env_steps, rounds_total = state["update"], state["env_steps"], state["rounds"]
        launches, wall = state["launches"] + 1, state["wall"]
        torch.set_rng_state(state["torch_rng"].cpu())
    else:
        net.load_state_dict(init["model"])
    torch.manual_seed(1000 + launches)

    pool = RunPool(a.servers, a.envs, limits=cfg["limits"], tapper=(net, cfg, dev), seed=1000 + launches)
    spec = pool.spec()
    p_init = np.array([d["init"] for d in spec["params"]], float)
    gen = JobGen(len(p_init), seed0=1_000_000 + launches * 50_000_000, rng_seed=launches)
    N, T = pool.n, a.steps

    def top_up():
        while len(pool.backlog) < N:
            pool.submit([gen.make(p_init)])
    top_up(); pool.dispatch()

    log_path = os.path.join(a.run, "log.csv")
    new_log = not os.path.exists(log_path)
    logf = open(log_path, "a", newline="")
    log = csv.writer(logf)
    if new_log:
        log.writerow(["update", "wall_s", "env_steps", "rounds", "steps_per_s", "runs", "mean_rounds_cleared",
                      "log_coins_r1_3", "log_coins_r4_8", "log_coins_r9p", "pi_loss", "v_loss", "entropy", "approx_kl", "clipfrac"])
    B_obs = torch.zeros(T, N, OBS_DIM, device=dev)
    B_a = torch.zeros(T, N, dtype=torch.long, device=dev)
    B_off = torch.zeros(T, N, 2, device=dev)
    B_logp = torch.zeros(T, N, device=dev)
    B_v = torch.zeros(T, N, device=dev)
    B_r = torch.zeros(T, N, device=dev)
    B_d = torch.zeros(T, N, device=dev)
    t_start = t_ck = time.time()
    deadline = t_start + a.hours * 3600
    print(f"{N} envs on {a.servers} servers, device {dev}", flush=True)
    try:
        while time.time() < deadline:
            t0 = time.time()
            runs = []
            for t in range(T):
                top_up()
                runs += pool.dispatch()
                obs = pool.obs.copy()
                o = torch.from_numpy(obs).to(dev)
                with torch.no_grad():
                    act, off, logp, v = net.act(o)
                res, rew, rdone = pool.step_actions(to_env_actions(obs, act.cpu().numpy(), off.cpu().numpy()))
                runs += res
                B_obs[t], B_a[t], B_off[t], B_logp[t], B_v[t] = o, act, off, logp, v
                B_r[t] = torch.from_numpy(rew).to(dev)
                B_d[t] = torch.from_numpy(rdone.astype(np.float32)).to(dev)
            top_up(); runs += pool.dispatch()
            with torch.no_grad():
                _, _, last_v = net.dist(torch.from_numpy(pool.obs.copy()).to(dev))
            adv = torch.zeros(T, N, device=dev)
            gae = torch.zeros(N, device=dev)
            for t in reversed(range(T)):
                nv = last_v if t == T - 1 else B_v[t + 1]
                nonterm = 1.0 - B_d[t]
                delta = B_r[t] + a.gamma * nv * nonterm - B_v[t]
                gae = delta + a.gamma * a.lam * nonterm * gae
                adv[t] = gae
            ret = adv + B_v
            f_obs, f_a, f_off = B_obs.reshape(-1, OBS_DIM), B_a.reshape(-1), B_off.reshape(-1, 2)
            f_logp, f_adv, f_ret = B_logp.reshape(-1), adv.reshape(-1), ret.reshape(-1)
            idx_all = np.arange(T * N)
            stats = []
            for _ in range(a.epochs):
                np.random.shuffle(idx_all)
                for s in range(0, len(idx_all), a.minibatch):
                    mb = torch.from_numpy(idx_all[s:s + a.minibatch]).to(dev)
                    lp, ent, v = net.evaluate(f_obs[mb], f_a[mb], f_off[mb])
                    ratio = (lp - f_logp[mb]).exp()
                    ad = f_adv[mb]
                    ad = (ad - ad.mean()) / (ad.std() + 1e-8)
                    pl = -torch.min(ratio * ad, ratio.clamp(1 - a.clip, 1 + a.clip) * ad).mean()
                    vl = 0.5 * ((v - f_ret[mb]) ** 2).mean()
                    loss = pl + a.vf * vl - a.ent * ent.mean()
                    opt.zero_grad(set_to_none=True)
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(net.parameters(), 0.5)
                    opt.step()
                    with torch.no_grad():
                        kl = ((ratio - 1) - (lp - f_logp[mb])).mean().item()
                        cf = ((ratio - 1).abs() > a.clip).float().mean().item()
                    stats.append((pl.item(), vl.item(), ent.mean().item(), kl, cf))
            update += 1
            env_steps += T * N
            dt = time.time() - t0
            st = np.mean(stats, 0)
            pr = [x for r in runs for x in r["perRound"]]
            rounds_total += len(pr)

            def lc(lo, hi):
                v = [np.log1p(float(x["earned"])) for x in pr if lo <= x["round"] <= hi]
                return round(float(np.mean(v)), 4) if v else ""
            rc = [r["roundsCleared"] for r in runs]
            row = [update, round(wall + time.time() - t_start, 1), env_steps, rounds_total, round(T * N / dt), len(runs),
                   round(float(np.mean(rc)), 3) if rc else "", lc(1, 3), lc(4, 8), lc(9, 99), *[round(float(x), 5) for x in st]]
            log.writerow(row); logf.flush()
            if update % 10 == 0:
                print(f"u{update} steps {env_steps} {row[4]}/s runs {len(runs)} cleared {row[6]} logc r1-3 {row[7]} r4-8 {row[8]} r9+ {row[9]} kl {st[3]:.4f} ent {st[2]:.3f}", flush=True)
            now = time.time()
            if now - t_ck > a.ckpt_min * 60:
                save(net, opt, update, env_steps, rounds_total, launches, wall + now - t_start, cfg, ck_path)
                t_ck = now
    finally:
        save(net, opt, update, env_steps, rounds_total, launches, wall + time.time() - t_start, cfg, ck_path)
        logf.close()
        pool.close()
    print("done", flush=True)


def save(net, opt, update, env_steps, rounds, launches, wall, cfg, path):
    st = {"model": net.state_dict(), "opt": opt.state_dict(), "update": update, "env_steps": env_steps, "rounds": rounds,
          "launches": launches, "wall": wall, "config": cfg, "torch_rng": torch.get_rng_state()}
    atomic_save(st, path)
    atomic_save({"model": net.state_dict(), "config": cfg, "update": update, "env_steps": env_steps},
                os.path.join(os.path.dirname(path), "policy.pt"))


if __name__ == "__main__":
    main()
