"""A pool of tapenv-server.mjs processes stepped together (one Node process per core).

All servers are written to first and then read, so the Node processes step in parallel
while Python waits. Observations come back as one float32 array [n_total, obs_dim].
"""
import base64
import json
import os
import subprocess

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))   # repo root
GLOBAL_FEATURES, BALL_FEATURES, MAX_BALLS = 17, 24, 64   # raw observation layout (tapenv.js)
OBS_DIM = GLOBAL_FEATURES + MAX_BALLS * BALL_FEATURES


class EnvPool:
    def __init__(self, servers, envs_per_server, limits=None, sampler=None, seed0=1_000_000, rounds=1, node="node"):
        self.k, self.m = servers, envs_per_server
        self.n = servers * envs_per_server
        self.procs = []
        for s in range(servers):
            p = subprocess.Popen(
                [node, "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/tapenv-server.mjs"],
                cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=1 << 20)
            self.procs.append(p)
        # Each server gets its own block of board seeds so no two envs share a board.
        msgs = [{"cmd": "make", "n": envs_per_server, "board": {}, "rounds": rounds, "limits": limits or {},
                 "seed0": seed0 + s * 10_000_000, "binary": True, "sampler": sampler, "samplerSeed": seed0 + 7919 * (s + 1)}
                for s in range(servers)]
        for r in self._all(msgs):
            assert r.get("ok") and r["obsDim"] == OBS_DIM, r
        self.idle = np.zeros(self.n, bool)

    def _all(self, msgs):
        for p, m in zip(self.procs, msgs):
            p.stdin.write((json.dumps(m) + "\n").encode())
            p.stdin.flush()
        out = []
        for p in self.procs:
            line = p.stdout.readline()
            if not line:
                raise RuntimeError("tapenv server died")
            r = json.loads(line)
            if r.get("ok") is False:
                raise RuntimeError(r.get("error"))
            if "obsBytes" in r:
                r["obs"] = p.stdout.read(r["obsBytes"])
            out.append(r)
        return out

    def _obs(self, rs):
        return np.concatenate([np.frombuffer(r["obs"], dtype="<f4").reshape(self.m, OBS_DIM) for r in rs])

    def reset(self):
        rs = self._all([{"cmd": "reset"}] * self.k)
        self.idle[:] = False
        return self._obs(rs)

    def set_jobs(self, jobs):
        """Evaluation: jobs [{id, board}] are split across servers; each env plays its queue."""
        per = [jobs[s::self.k] for s in range(self.k)]
        rs = self._all([{"cmd": "jobs", "jobs": j} for j in per])
        self.idle = np.concatenate([np.array(r["idle"], bool) for r in rs])
        return self._obs(rs)

    def step(self, actions):
        """actions: float array [n, 4] = kind, x, y, k. Returns obs, coin rewards, dones, infos (env index global)."""
        msgs = []
        for s in range(self.k):
            a = actions[s * self.m:(s + 1) * self.m]
            msgs.append({"cmd": "step", "actions": [[int(r[0]), float(r[1]), float(r[2]), int(r[3])] for r in a]})
        rs = self._all(msgs)
        rew = np.concatenate([np.array(r["rewards"], "f4") for r in rs])
        done = np.concatenate([np.array(r["dones"], bool) for r in rs])
        self.idle = np.concatenate([np.array(r["idle"], bool) for r in rs])
        infos = []
        for s, r in enumerate(rs):
            for inf in r["infos"]:
                inf["i"] += s * self.m
                infos.append(inf)
        return self._obs(rs), rew, done, infos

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
