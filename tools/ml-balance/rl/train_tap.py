"""PPO trainer for the tap policy. Runs unattended, checkpoints atomically, resumes.

  python tools/ml-balance/rl/train_tap.py --hours 6 --run runs/tap-v1
  python tools/ml-balance/rl/train_tap.py --hours 6 --run runs/tap-v1 --resume     (continue)

Reward: per step, log(1 + coins so far this round) minus its previous value, so a round's
total reward is log(1 + coins earned in the round). Coins per round span ~100x across
builds (chain bonus is exponential in chain length); raw coins would let the biggest
boards dominate the gradient. The log objective weights a 10% gain the same on every build.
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
from envpool import EnvPool, OBS_DIM, GLOBAL_FEATURES, BALL_FEATURES  # noqa: E402
from model import TapPolicy, to_env_actions, make_policy  # noqa: E402

DEFAULT_LIMITS = {"decisionFrames": 2, "reactionFrames": 6, "tapNoise": 2.0, "noiseScreen": True,
                  "maxRoundFrames": 0, "maxWaitFrames": 480, "autoSettle": True}
DEFAULT_SAMPLER = {"minBalls": 6, "maxBalls": 48, "maxLevel": 10, "pUniform": 0.4, "pPerColor": 0.4}


def parse():
    p = argparse.ArgumentParser()
    p.add_argument("--run", default="tools/ml-balance/runs/tap-v2")
    p.add_argument("--resume", action="store_true")
    p.add_argument("--hours", type=float, default=1.0)
    p.add_argument("--servers", type=int, default=22)
    p.add_argument("--envs", type=int, default=64, help="envs per server")
    p.add_argument("--steps", type=int, default=32, help="rollout length per env")
    p.add_argument("--epochs", type=int, default=3)
    p.add_argument("--minibatch", type=int, default=8192)
    p.add_argument("--lr", type=float, default=2e-4)
    p.add_argument("--gamma", type=float, default=0.999)
    p.add_argument("--lam", type=float, default=0.95)
    p.add_argument("--clip", type=float, default=0.2)
    p.add_argument("--ent", type=float, default=0.01)
    p.add_argument("--vf", type=float, default=0.5)
    p.add_argument("--ckpt-min", type=float, default=5.0)
    p.add_argument("--snapshot-min", type=float, default=60.0)
    p.add_argument("--limits", default="{}", help="JSON overrides of the human limits")
    p.add_argument("--sampler", default="{}", help="JSON overrides of the board sampler")
    p.add_argument("--d", type=int, default=128)
    p.add_argument("--layers", type=int, default=2)
    return p.parse_args()


def atomic_save(obj, path):
    tmp = path + ".tmp"
    torch.save(obj, tmp)
    os.replace(tmp, path)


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
        print(f"resuming at update {state['update']}, {state['env_steps']} env steps", flush=True)
    else:
        cfg = {"limits": {**DEFAULT_LIMITS, **json.loads(a.limits)},
               "sampler": {**DEFAULT_SAMPLER, **json.loads(a.sampler)},
               "d": a.d, "layers": a.layers, "seed": 1, "obs_layout": [GLOBAL_FEATURES, BALL_FEATURES]}
        with open(os.path.join(a.run, "config.json"), "w") as f:
            json.dump({**cfg, "args": vars(a)}, f, indent=2)

    torch.manual_seed(cfg["seed"])
    net = make_policy(cfg).to(dev)
    opt = torch.optim.Adam(net.parameters(), lr=a.lr, eps=1e-5)
    update, env_steps, rounds_total, launches, wall = 0, 0, 0, 0, 0.0
    if state:
        net.load_state_dict(state["model"])
        opt.load_state_dict(state["opt"])
        update, env_steps, rounds_total = state["update"], state["env_steps"], state["rounds"]
        launches, wall = state["launches"] + 1, state["wall"]
        torch.set_rng_state(state["torch_rng"].cpu())
        if "cuda_rng" in state and torch.cuda.is_available():
            torch.cuda.set_rng_state(state["cuda_rng"].cpu())

    # Training boards use seeds >= 1e6 (held-out evaluation boards use seeds < 1e6);
    # each launch gets a fresh seed block so a resume never replays the same boards.
    seed0 = 1_000_000 + (launches % 9) * 400_000_000
    pool = EnvPool(a.servers, a.envs, limits=cfg["limits"], sampler=cfg["sampler"], seed0=seed0)
    N, T = pool.n, a.steps
    obs = pool.reset()
    coins = np.zeros(N, np.float64)

    log_path = os.path.join(a.run, "log.csv")
    new_log = not os.path.exists(log_path)
    logf = open(log_path, "a", newline="")
    log = csv.writer(logf)
    if new_log:
        log.writerow(["update", "wall_s", "env_steps", "rounds", "steps_per_s", "mean_coins", "mean_log_coins",
                      "truncated_frac", "refresh_per_round", "coins_6_12", "coins_13_24", "coins_25_48",
                      "pi_loss", "v_loss", "entropy", "approx_kl", "clipfrac", "off_std"])

    B_obs = torch.zeros(T, N, OBS_DIM, device=dev)
    B_a = torch.zeros(T, N, dtype=torch.long, device=dev)
    B_off = torch.zeros(T, N, 2, device=dev)
    B_logp = torch.zeros(T, N, device=dev)
    B_v = torch.zeros(T, N, device=dev)
    B_r = torch.zeros(T, N, device=dev)
    B_d = torch.zeros(T, N, device=dev)

    t_start = time.time()
    t_ck = t_snap = time.time()
    deadline = t_start + a.hours * 3600
    print(f"{N} envs on {a.servers} servers, device {dev}", flush=True)
    try:
        while time.time() < deadline:
            t0 = time.time()
            ep_coins, ep_trunc, ep_ref, ep_balls = [], [], [], []
            for t in range(T):
                o = torch.from_numpy(obs).to(dev)
                with torch.no_grad():
                    act, off, logp, v = net.act(o)
                a_np, off_np = act.cpu().numpy(), off.cpu().numpy()
                obs2, rew, done, infos = pool.step(to_env_actions(obs, a_np, off_np))
                prev = np.log1p(coins)
                coins += rew
                r = np.log1p(coins) - prev
                B_obs[t], B_a[t], B_off[t], B_logp[t], B_v[t] = o, act, off, logp, v
                B_r[t] = torch.from_numpy(r.astype(np.float32)).to(dev)
                B_d[t] = torch.from_numpy(done.astype(np.float32)).to(dev)
                for inf in infos:
                    if "episode" in inf:
                        rd = inf["episode"][0]
                        ep_coins.append(rd["earned"])
                        ep_trunc.append(1.0 if rd.get("truncated") else 0.0)
                        ep_ref.append(rd["refreshes"])
                        ep_balls.append(inf["board"]["ballCount"])
                coins[done] = 0
                obs = obs2
            with torch.no_grad():
                _, _, last_v = net.dist(torch.from_numpy(obs).to(dev))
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
                    logp, ent, v = net.evaluate(f_obs[mb], f_a[mb], f_off[mb])
                    ratio = (logp - f_logp[mb]).exp()
                    ad = f_adv[mb]
                    ad = (ad - ad.mean()) / (ad.std() + 1e-8)
                    pl = -torch.min(ratio * ad, ratio.clamp(1 - a.clip, 1 + a.clip) * ad).mean()
                    vl = 0.5 * ((v - f_ret[mb]) ** 2).mean()
                    el = ent.mean()
                    loss = pl + a.vf * vl - a.ent * el
                    opt.zero_grad(set_to_none=True)
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(net.parameters(), 0.5)
                    opt.step()
                    with torch.no_grad():
                        kl = ((ratio - 1) - (logp - f_logp[mb])).mean().item()
                        cf = ((ratio - 1).abs() > a.clip).float().mean().item()
                    stats.append((pl.item(), vl.item(), el.item(), kl, cf))
            update += 1
            env_steps += T * N
            rounds_total += len(ep_coins)
            dt = time.time() - t0
            st = np.mean(stats, 0)
            ec, eb = np.array(ep_coins), np.array(ep_balls)

            def bucket(lo, hi):
                m = (eb >= lo) & (eb <= hi)
                return round(float(ec[m].mean()), 1) if m.any() else ""

            row = [update, round(wall + time.time() - t_start, 1), env_steps, rounds_total, round(T * N / dt),
                   round(float(ec.mean()), 1) if len(ec) else "", round(float(np.log1p(ec).mean()), 4) if len(ec) else "",
                   round(float(np.mean(ep_trunc)), 4) if ep_trunc else "", round(float(np.mean(ep_ref)), 3) if ep_ref else "",
                   bucket(6, 12), bucket(13, 24), bucket(25, 48),
                   *[round(float(x), 5) for x in st], round(float(net.off_logstd.detach().exp().mean()), 4)]
            log.writerow(row)
            logf.flush()
            if update % 10 == 0:
                print(f"u{update} steps {env_steps} rounds {rounds_total} {row[4]}/s coins {row[5]} log {row[6]} "
                      f"trunc {row[7]} ref {row[8]} [6-12 {row[9]} 13-24 {row[10]} 25-48 {row[11]}] kl {st[3]:.4f} ent {st[2]:.3f}",
                      flush=True)
            now = time.time()
            if now - t_ck > a.ckpt_min * 60 or now >= deadline:
                save(a, net, opt, update, env_steps, rounds_total, launches, wall + now - t_start, cfg, ck_path)
                t_ck = now
            if now - t_snap > a.snapshot_min * 60:
                os.makedirs(os.path.join(a.run, "snapshots"), exist_ok=True)
                atomic_save({"model": net.state_dict(), "config": cfg, "update": update, "env_steps": env_steps},
                            os.path.join(a.run, "snapshots", f"u{update:06d}.pt"))
                t_snap = now
    finally:
        save(a, net, opt, update, env_steps, rounds_total, launches, wall + time.time() - t_start, cfg, ck_path)
        logf.close()
        pool.close()
    print("done", flush=True)


def save(a, net, opt, update, env_steps, rounds, launches, wall, cfg, path):
    st = {"model": net.state_dict(), "opt": opt.state_dict(), "update": update, "env_steps": env_steps, "rounds": rounds,
          "launches": launches, "wall": wall, "config": cfg, "torch_rng": torch.get_rng_state()}
    if torch.cuda.is_available():
        st["cuda_rng"] = torch.cuda.get_rng_state()
    atomic_save(st, path)
    atomic_save({"model": net.state_dict(), "config": cfg, "update": update, "env_steps": env_steps},
                os.path.join(os.path.dirname(path), "policy.pt"))


if __name__ == "__main__":
    main()
