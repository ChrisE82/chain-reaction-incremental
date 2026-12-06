"""Run full-run jobs with a scripted aim (eval-runs.mjs) across many Node processes."""
import json
import os
import subprocess
import tempfile

from envpool import ROOT


def run_scripted(jobs, aim="skilled", procs=24, limits=None, node="node"):
    """Returns {id: result}. Jobs are dealt round-robin so slow runs spread across processes."""
    tmp = tempfile.mkdtemp(prefix="scripted-")
    ps, outs = [], []
    for k in range(procs):
        part = jobs[k::procs]
        if not part:
            continue
        jp, op = os.path.join(tmp, f"jobs{k}.json"), os.path.join(tmp, f"out{k}.jsonl")
        with open(jp, "w", encoding="utf-8") as f:
            json.dump(part, f)
        args = [node, "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/eval-runs.mjs", jp, aim, op]
        if limits:
            args.append(json.dumps(limits))
        ps.append(subprocess.Popen(args, cwd=ROOT))
        outs.append(op)
    for p in ps:
        if p.wait() != 0:
            raise RuntimeError("eval-runs.mjs failed")
    res = {}
    for op in outs:
        with open(op, encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    r = json.loads(line)
                    res[r["id"]] = r
    return res
