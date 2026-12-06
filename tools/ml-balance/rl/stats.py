"""Paired statistics: bootstrap confidence intervals on per-seed differences."""
import numpy as np


def boot_ci(x, stat=np.mean, n=4000, seed=0, alpha=0.05):
    x = np.asarray(x, float)
    if len(x) == 0:
        return (float("nan"),) * 3
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(x), (n, len(x)))
    bs = np.array([stat(x[i]) for i in idx]) if stat is not np.mean else x[idx].mean(1)
    return float(stat(x)), float(np.quantile(bs, alpha / 2)), float(np.quantile(bs, 1 - alpha / 2))


def paired(a, b, **kw):
    """a, b: per-seed values on the same seeds. Returns mean(a-b) with CI and win/tie/loss shares."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = a - b
    m, lo, hi = boot_ci(d, **kw)
    return {"diff": m, "lo": lo, "hi": hi, "win": float((d > 0).mean()), "tie": float((d == 0).mean()),
            "loss": float((d < 0).mean()), "n": int(len(d))}
