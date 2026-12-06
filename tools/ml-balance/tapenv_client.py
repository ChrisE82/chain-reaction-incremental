"""Minimal Python client for tapenv-server.mjs (numpy only). A PPO learner can wrap this.

    env = TapEnvClient(n=64, board={"ballCount": 12}, rounds=1, limits={"tapNoise": 1.0})
    obs = env.reset()                      # float32 array [n, obs_dim]
    obs, rew, done, infos = env.step(actions)   # actions: int array [n, 4] or list of (kind, x, y, k)
    kinds: 0 wait(k) · 1 tap(x, y in 0..1) · 2 refresh · 3 bank
"""
import base64, json, os, subprocess
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


class TapEnvClient:
    def __init__(self, n=1, board=None, rounds=1, limits=None, seed0=1, same_board=False, node="node"):
        self.p = subprocess.Popen(
            [node, "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/tapenv-server.mjs"],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        r = self._call({"cmd": "make", "n": n, "board": board or {}, "rounds": rounds,
                        "limits": limits or {}, "seed0": seed0, "sameBoard": same_board})
        self.n, self.obs_dim = r["n"], r["obsDim"]
        self.spec = r

    def _call(self, msg):
        self.p.stdin.write(json.dumps(msg) + "\n")
        r = json.loads(self.p.stdout.readline())
        if r.get("ok") is False:
            raise RuntimeError(r.get("error"))
        return r

    def _obs(self, s):
        return np.frombuffer(base64.b64decode(s), dtype="<f4").reshape(self.n, self.obs_dim)

    def reset(self):
        return self._obs(self._call({"cmd": "reset"})["obs"])

    def step(self, actions):
        acts = [[int(a[0]), float(a[1]), float(a[2]), int(a[3])] for a in actions]
        r = self._call({"cmd": "step", "actions": acts})
        return self._obs(r["obs"]), np.array(r["rewards"], "f4"), np.array(r["dones"], bool), r["infos"]

    def close(self):
        try:
            self.p.stdin.write(json.dumps({"cmd": "close"}) + "\n"); self.p.stdin.flush()
        finally:
            self.p.wait(timeout=10)


if __name__ == "__main__":
    import time
    env = TapEnvClient(n=64, board={"ballCount": 12}, rounds=1)
    obs = env.reset()
    rng = np.random.default_rng(0)
    t, steps, rounds = time.time(), 0, 0
    while time.time() - t < 3:
        a = np.zeros((env.n, 4)); a[:, 3] = 1
        tapping = rng.random(env.n) < 0.2
        a[tapping, 0] = 1; a[:, 1:3] = rng.random((env.n, 2))
        obs, rew, done, infos = env.step(a)
        steps += env.n; rounds += done.sum()
    dt = time.time() - t
    print(f"obs {obs.shape}, {steps/dt:.0f} env-steps/s, {rounds/dt:.0f} rounds/s over IPC")
    env.close()
