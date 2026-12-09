"""Unattended tapper pipeline: train on fixed boards, fine-tune on full runs, then evaluate.

  node tools/ml-balance/py.mjs rl/overnight.py              (start, or continue after a restart)

Every stage is resumable and the script is safe to run again: training stages continue from
their checkpoints, finished stages are skipped (state in runs/overnight-v3/state.json).
Each training stage runs in 1-hour chunks and stops at its hour cap or when the last chunk
improved less than the plateau threshold over the chunk before it.

Stages
  1. tap-v3       fixed boards (6..48 balls, Size/Hold/Speed mixes, 40 s patience, 40% early boards)
  2. tap-run-v3   fine-tune on full runs, initialised from tap-v3
  3. tapcheck     300 held-out seeds, full runs, vs the scripted skilled aim
  4. lab eval     tap-v3 on the held-out lab boards (earnings map, ablations, chain planning);
                  tap-v2 re-evaluated under the new refresh rule for the chain-planning comparison
  5. report       HTML + Markdown for tap-v3
"""
import csv
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ML = os.path.dirname(HERE)
ROOT = os.path.dirname(os.path.dirname(ML))
RUNS = os.path.join(ML, "runs")
OUT = os.path.join(RUNS, "overnight-v3")
STATE = os.path.join(OUT, "state.json")
PY = sys.executable

V3 = os.path.join(RUNS, "tap-v3")
RUNV3 = os.path.join(RUNS, "tap-run-v3")

CFG = {
    "v3_cap_h": 7.0,            # total training wall hours for tap-v3 (it had 3.0 before this script)
    "v3_plateau": 0.03,         # mean log coins gain per chunk below this = plateau
    "run_cap_h": 3.0,           # total wall hours for tap-run-v3
    "run_plateau": 0.05,        # mean rounds cleared gain per chunk below this = plateau
    "chunk_h": 1.0,
}


def log(msg):
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
    print(line, flush=True)
    with open(os.path.join(OUT, "overnight.log"), "a", encoding="utf8") as f:
        f.write(line + "\n")


def load_state():
    return json.load(open(STATE)) if os.path.exists(STATE) else {"done": [], "chunks": {}}


def save_state(s):
    with open(STATE + ".tmp", "w") as f:
        json.dump(s, f, indent=1)
    os.replace(STATE + ".tmp", STATE)


def run(args, logname, tries=2):
    for attempt in range(1, tries + 1):
        log("run: " + " ".join(args))
        with open(os.path.join(OUT, logname), "a", encoding="utf8") as f:
            r = subprocess.run([PY, "-u"] + args, cwd=ROOT, stdout=f, stderr=subprocess.STDOUT)
        if r.returncode == 0:
            return
        log(f"FAILED ({r.returncode}), attempt {attempt}/{tries}: see {logname}")
        time.sleep(30)
    raise SystemExit(1)


def keep_awake():
    """Ask Windows not to idle-sleep while this process runs (released automatically when it exits)."""
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED


def chunk_means(run_dir, col):
    """Mean of a log.csv column per training hour (by cumulative wall time)."""
    p = os.path.join(run_dir, "log.csv")
    if not os.path.exists(p):
        return [], 0.0
    rows = [r for r in csv.DictReader(open(p)) if r.get(col)]
    if not rows:
        return [], 0.0
    by = {}
    for r in rows:
        by.setdefault(int(float(r["wall_s"]) // 3600), []).append(float(r[col]))
    wall = float(rows[-1]["wall_s"]) / 3600
    return [sum(v) / len(v) for k, v in sorted(by.items())], wall


def train_stage(name, run_dir, col, cap_h, plateau, first_args, resume_args, st):
    while True:
        means, wall = chunk_means(run_dir, col)
        log(f"{name}: {wall:.2f} h trained; hourly {col}: " + ", ".join(f"{m:.3f}" for m in means))
        if wall >= cap_h - 0.05:
            log(f"{name}: hour cap reached")
            break
        # plateau: compare the last two full hours (the current partial hour is ignored)
        full = means[:int(wall)]
        if len(full) >= 3 and full[-1] - full[-2] < plateau:
            log(f"{name}: plateau ({full[-1]:.3f} vs {full[-2]:.3f})")
            break
        hours = min(CFG["chunk_h"], cap_h - wall)
        has_ck = os.path.exists(os.path.join(run_dir, "checkpoint.pt"))
        args = (resume_args if has_ck else first_args) + ["--hours", f"{hours:.2f}"]
        try:
            run(args, f"{name}.out", tries=1)
        except SystemExit:
            pass    # a crashed chunk is retried by the loop, from its checkpoint
        if chunk_means(run_dir, col)[1] <= wall + 0.01:
            st["fails"] = st.get("fails", 0) + 1
            save_state(st)
            if st["fails"] > 3:
                log(f"{name}: no progress after repeated failures, stopping")
                raise SystemExit(1)
        st["chunks"][name] = st["chunks"].get(name, 0) + 1
        save_state(st)


def main():
    os.makedirs(OUT, exist_ok=True)
    st = load_state()
    keep_awake()
    log(f"start (pid {os.getpid()}); done so far: {st['done']}")
    rl = lambda s: os.path.join(HERE, s)

    if "tap-v3" not in st["done"]:
        train_stage("tap-v3", V3, "mean_log_coins", CFG["v3_cap_h"], CFG["v3_plateau"],
                    [rl("train_tap.py"), "--run", V3, "--limits", '{"maxWaitFrames":2400}', "--sampler", '{"pEarly":0.4}'],
                    [rl("train_tap.py"), "--run", V3, "--resume"], st)
        st["done"].append("tap-v3"); save_state(st)

    if "tap-run-v3" not in st["done"]:
        train_stage("tap-run-v3", RUNV3, "mean_rounds_cleared", CFG["run_cap_h"], CFG["run_plateau"],
                    [rl("train_tap_run.py"), "--run", RUNV3, "--init", os.path.join(V3, "policy.pt")],
                    [rl("train_tap_run.py"), "--run", RUNV3, "--resume"], st)
        st["done"].append("tap-run-v3"); save_state(st)

    if "tapcheck" not in st["done"]:
        tappers = ",".join(os.path.join(d, "policy.pt") for d in [RUNV3, V3, os.path.join(RUNS, "tap-run")])
        run([rl("tapcheck.py"), "--tappers", tappers, "--seeds", "300", "--out", os.path.join(RUNS, "tapcheck-v3.json")], "tapcheck.out")
        st["done"].append("tapcheck"); save_state(st)

    if "eval-v3" not in st["done"]:
        run([rl("eval_tap.py"), "--run", V3], "eval-v3.out")
        st["done"].append("eval-v3"); save_state(st)

    v2_new = os.path.join(OUT, "v2-new-rules.json")
    if "eval-v2" not in st["done"]:
        # learned tapper only (scripted aims are already in the v3 results)
        run([rl("eval_tap.py"), "--run", os.path.join(RUNS, "tap-v2"), "--aims", "", "--ablations", "", "--out", v2_new], "eval-v2.out")
        st["done"].append("eval-v2"); save_state(st)

    if "report" not in st["done"]:
        run([rl("report_tap.py"), "--run", V3, "--extra", f"tap-v2 (8 s patience)={v2_new}"], "report.out")
        st["done"].append("report"); save_state(st)

    log("ALL DONE")
    with open(os.path.join(OUT, "DONE"), "w") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S\n"))


if __name__ == "__main__":
    main()
