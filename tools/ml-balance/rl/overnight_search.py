"""Unattended strategy search: search in 1-hour chunks, then held-out verification, then the report.

  node tools/ml-balance/py.mjs rl/overnight_search.py              (start, or continue after a restart)

Safe to run again: the search resumes from its checkpoint, finished stages are skipped
(state in runs/<run>/overnight.json, log in runs/<run>/overnight.log).

Stages
  1. search   CMA-ME with the learned tapper, SEARCH_H hours in total (1-hour chunks, --no-verify)
  2. verify   held-out verification of the archive (--verify-only)
  3. report   HTML + Markdown summary (rl/report.py)
"""
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ML = os.path.dirname(HERE)
ROOT = os.path.dirname(os.path.dirname(ML))
PY = sys.executable

RUN = os.path.join(ML, "runs", "search-v2")
TAPPER = os.path.join(ML, "runs", "tap-run-v3", "policy.pt")
SEARCH_H = 5.0
CHUNK_H = 1.0
STATE = os.path.join(RUN, "overnight.json")


def log(msg):
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
    print(line, flush=True)
    with open(os.path.join(RUN, "overnight.log"), "a", encoding="utf8") as f:
        f.write(line + "\n")


def load_state():
    return json.load(open(STATE)) if os.path.exists(STATE) else {"done": [], "search_h": 0.0}


def save_state(s):
    with open(STATE + ".tmp", "w") as f:
        json.dump(s, f, indent=1)
    os.replace(STATE + ".tmp", STATE)


def run(args, logname, tries=2):
    for attempt in range(1, tries + 1):
        log("run: " + " ".join(args))
        with open(os.path.join(RUN, logname), "a", encoding="utf8") as f:
            r = subprocess.run([PY, "-u"] + args, cwd=ROOT, stdout=f, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                               env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        if r.returncode == 0:
            return
        log(f"FAILED ({r.returncode}), attempt {attempt}/{tries}: see {logname}")
        time.sleep(30)
    log("giving up after repeated failures")
    raise SystemExit(1)


def keep_awake():
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED


def main():
    os.makedirs(RUN, exist_ok=True)
    keep_awake()
    st = load_state()
    search = os.path.join(HERE, "search.py")
    base = [search, "--run", RUN, "--tapper", TAPPER, "--val-min", "45"]
    if "search" not in st["done"]:
        while st["search_h"] < SEARCH_H - 0.05:
            h = min(CHUNK_H, SEARCH_H - st["search_h"])
            resume = os.path.exists(os.path.join(RUN, "search.pkl"))
            run(base + (["--resume"] if resume else []) + ["--hours", f"{h:.2f}", "--no-verify"], "search.out")
            st["search_h"] += h
            save_state(st)
            log(f"search: {st['search_h']:.2f} of {SEARCH_H} h")
        st["done"].append("search")
        save_state(st)
    if "verify" not in st["done"]:
        run(base + ["--verify-only"], "verify.out")
        st["done"].append("verify")
        save_state(st)
    if "report" not in st["done"]:
        run([os.path.join(HERE, "report.py"), "--run", RUN], "report.out")
        st["done"].append("report")
        save_state(st)
    log("ALL DONE")


if __name__ == "__main__":
    main()
