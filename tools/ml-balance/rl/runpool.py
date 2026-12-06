"""Full runs (shopping policy in Node + learned tapper on the GPU), many at once.

RunPool starts `servers` runenv-server.mjs processes with `envs` RunEnvs each. Jobs
({id, seed, policy, maxRounds?, ballCap?, trace?}) wait in a Python-side backlog and are
handed to servers as their envs go idle, so long and short runs mix without stalls.
Every pump() steps all busy envs once with one batched tapper forward pass and returns
the runs that finished. The order of results depends only on the jobs and the seed, so a
rerun with the same submissions is reproducible.
"""
import json
import os
import subprocess
from collections import deque

import numpy as np
import torch

from envpool import ROOT, OBS_DIM
from model import TapPolicy, to_env_actions

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_POLICY = os.path.join(HERE, "..", "runs", "tap-v2", "policy.pt")


def load_tapper(path=DEFAULT_POLICY, device=None):
    dev = device or torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ck = torch.load(path, map_location=dev, weights_only=False)
    cfg = ck["config"]
    net = TapPolicy(d=cfg["d"], layers=cfg["layers"]).to(dev).eval()
    net.load_state_dict(ck["model"])
    return net, cfg, dev


class RunPool:
    def __init__(self, servers=20, envs=32, limits=None, tapper=None, seed=777, node="node", policy_path=None):
        self.k, self.m = servers, envs
        self.n = servers * envs
        self.net, self.cfg, self.dev = tapper or load_tapper(policy_path or DEFAULT_POLICY)
        self.limits = limits if limits is not None else dict(self.cfg["limits"])
        self.gen = torch.Generator(device=self.dev)
        self.gen.manual_seed(seed)
        self.procs = [subprocess.Popen(
            [node, "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/runenv-server.mjs"],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=1 << 20) for _ in range(servers)]
        for r in self._send({s: {"cmd": "make", "n": envs, "limits": self.limits} for s in range(servers)}).values():
            assert r.get("ok"), r
        self.obs = np.zeros((self.n, OBS_DIM), np.float32)
        self.idle = np.ones(self.n, bool)
        self.backlog = deque()
        self.steps = 0

    def spec(self):
        return self._send({0: {"cmd": "spec"}})[0]

    def _send(self, msgs):
        for s, m in msgs.items():
            p = self.procs[s]
            p.stdin.write((json.dumps(m) + "\n").encode())
            p.stdin.flush()
        out = {}
        for s in msgs:
            p = self.procs[s]
            line = p.stdout.readline()
            if not line:
                raise RuntimeError("runenv server died")
            r = json.loads(line)
            if r.get("ok") is False:
                raise RuntimeError(r.get("error"))
            if "obsBytes" in r:
                r["obs"] = p.stdout.read(r["obsBytes"])
            out[s] = r
        return out

    def _take(self, s, r, results):
        sl = slice(s * self.m, (s + 1) * self.m)
        self.obs[sl] = np.frombuffer(r["obs"], dtype="<f4").reshape(self.m, OBS_DIM)
        self.idle[sl] = np.array(r["idle"], bool)
        results.extend(r["results"])

    def submit(self, jobs):
        self.backlog.extend(jobs)

    @property
    def busy(self):
        return int((~self.idle).sum()) + len(self.backlog)

    def dispatch(self):
        """Hand backlog jobs to idle envs. Returns runs that ended without a single tap."""
        results = []
        if self.backlog:
            msgs = {}
            for s in range(self.k):
                free = int(self.idle[s * self.m:(s + 1) * self.m].sum())
                if free and self.backlog:
                    take = [self.backlog.popleft() for _ in range(min(free, len(self.backlog)))]
                    msgs[s] = {"cmd": "add", "jobs": take}
            for s, r in self._send(msgs).items():
                self._take(s, r, results)
        return results

    def step_actions(self, acts):
        """acts: [n, 4] env actions (rows of idle envs are ignored). Returns (results, rewards, round_done)."""
        results = []
        rew = np.zeros(self.n, np.float32)
        rdone = np.zeros(self.n, bool)
        msgs = {}
        for s in range(self.k):
            sl = slice(s * self.m, (s + 1) * self.m)
            if (~self.idle[sl]).any():
                msgs[s] = {"cmd": "step", "actions": [[int(r[0]), round(float(r[1]), 5), round(float(r[2]), 5), int(r[3])] for r in acts[sl]]}
        for s, r in self._send(msgs).items():
            sl = slice(s * self.m, (s + 1) * self.m)
            rew[sl] = r["rewards"]
            rdone[sl] = np.array(r["roundDone"], bool)
            self._take(s, r, results)
        self.steps += 1
        return results, rew, rdone

    def pump(self):
        """Hand backlog jobs to idle envs, then step every busy env once. Returns finished runs."""
        results = self.dispatch()
        act_rows = np.nonzero(~self.idle)[0]
        if len(act_rows) == 0:
            return results
        o = torch.from_numpy(self.obs[act_rows]).to(self.dev)
        with torch.no_grad():
            a, off = self._act(o)
        acts = np.zeros((self.n, 4), np.float32)
        acts[act_rows] = to_env_actions(self.obs[act_rows], a, off)
        res, _, _ = self.step_actions(acts)
        return results + res

    def _act(self, obs):
        net = self.net
        logits, off_mu, _ = net(obs)
        probs = torch.softmax(logits, 1)
        a = torch.multinomial(probs, 1, generator=self.gen).squeeze(1)
        from model import N_FIXED
        j = (a - N_FIXED).clamp(min=0)
        mu = off_mu[torch.arange(obs.shape[0], device=obs.device), j]
        std = net.off_logstd.exp().expand_as(mu)
        off = mu + std * torch.randn(mu.shape, device=obs.device, generator=self.gen)
        return a.cpu().numpy(), off.cpu().numpy()

    def run(self, jobs, progress=None):
        """Play all jobs to the end; returns {id: result}."""
        self.submit(jobs)
        out = {}
        while self.busy:
            for r in self.pump():
                out[r["id"]] = r
            if progress and self.steps % 500 == 0:
                progress(len(out), len(jobs))
        return out

    def close(self):
        for p in self.procs:
            try:
                p.stdin.write(b'{"cmd": "close"}\n')
                p.stdin.flush()
            except Exception:
                pass
        for p in self.procs:
            try:
                p.wait(timeout=10)
            except Exception:
                p.kill()
