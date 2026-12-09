"""Tapping-lab report: learned tapper vs scripted aims, earnings map, synergy, value per coin, tapping behavior.

  python tools/ml-balance/rl/report_tap.py --run tools/ml-balance/runs/tap-v1

Reads <run>/eval/results.json and <run>/log.csv; writes <run>/report/tapping-lab.html (self-contained)
and <run>/report/tapping-lab.md. No network, no agent: plain numpy.
"""
import argparse
import csv
import html
import json
import math
import os
import subprocess
from collections import defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
BALLS = [6, 12, 24, 48]
LV = [0, 3, 6, 9]
STATS = ["Size", "Hold", "Speed"]
RNG = np.random.default_rng(12345)
B = 2000          # bootstrap resamples


def boot_mean_ci(x, f=np.mean):
    x = np.asarray(x, float)
    if len(x) == 0:
        return (math.nan, math.nan, math.nan)
    idx = RNG.integers(0, len(x), (B, len(x)))
    bs = f(x[idx], axis=1)
    return float(f(x)), float(np.percentile(bs, 2.5)), float(np.percentile(bs, 97.5))


def paired_ratio(a, b):
    """Mean of a over mean of b, bootstrap over paired boards. Returns ratio, lo, hi."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    idx = RNG.integers(0, len(a), (B, len(a)))
    r = a[idx].mean(1) / np.maximum(1e-9, b[idx].mean(1))
    return float(a.mean() / max(1e-9, b.mean())), float(np.percentile(r, 2.5)), float(np.percentile(r, 97.5))


def pct(r):
    return f"{(r - 1) * 100:+.0f}%"


def fmt(x):
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return "–"
    x = float(x)
    if abs(x) >= 1e6:
        return f"{x / 1e6:.1f}M"
    if abs(x) >= 1e4:
        return f"{x / 1e3:.0f}k"
    if abs(x) >= 1e3:
        return f"{x / 1e3:.1f}k"
    return f"{x:.0f}" if abs(x) >= 10 else f"{x:.2f}"


# ─── SVG helpers ─────────────────────────────────────────────────────────
def heat_color(t):
    """t in 0..1 -> light-to-dark blue-green sequential."""
    t = min(1, max(0, t))
    c0, c1 = np.array([239, 246, 255]), np.array([12, 74, 110])
    c = (c0 + (c1 - c0) * t).astype(int)
    return f"rgb({c[0]},{c[1]},{c[2]})", ("#fff" if t > 0.55 else "#111")


def svg_heat(mat, row_labels, col_labels, title, vmin, vmax, xlab, ylab, cell=38, fmtf=fmt, log=True):
    nr, nc = len(row_labels), len(col_labels)
    W, H = 46 + nc * cell + 8, 34 + nr * cell + 30
    o = [f'<svg width="{W}" height="{H}" viewBox="0 0 {W} {H}" font-family="system-ui,sans-serif" font-size="10">',
         f'<text x="{W / 2}" y="12" text-anchor="middle" font-size="11" font-weight="600">{html.escape(title)}</text>']
    lo, hi = (math.log(max(vmin, 1)), math.log(max(vmax, 2))) if log else (vmin, vmax)
    for i in range(nr):
        y = 20 + (nr - 1 - i) * cell
        o.append(f'<text x="40" y="{y + cell / 2 + 3}" text-anchor="end">{row_labels[i]}</text>')
        for j in range(nc):
            v = mat[i][j]
            x = 46 + j * cell
            if v is None or (isinstance(v, float) and math.isnan(v)):
                o.append(f'<rect x="{x}" y="{y}" width="{cell - 2}" height="{cell - 2}" fill="#eee"/>')
                continue
            t = ((math.log(max(v, 1)) if log else v) - lo) / max(1e-9, hi - lo)
            fill, ink = heat_color(t)
            o.append(f'<rect x="{x}" y="{y}" width="{cell - 2}" height="{cell - 2}" fill="{fill}"><title>{html.escape(ylab)} {row_labels[i]}, {html.escape(xlab)} {col_labels[j]}: {v:,.0f}</title></rect>')
            o.append(f'<text x="{x + cell / 2 - 1}" y="{y + cell / 2 + 3}" text-anchor="middle" fill="{ink}">{fmtf(v)}</text>')
    for j in range(nc):
        o.append(f'<text x="{46 + j * cell + cell / 2 - 1}" y="{20 + nr * cell + 11}" text-anchor="middle">{col_labels[j]}</text>')
    o.append(f'<text x="{46 + nc * cell / 2}" y="{20 + nr * cell + 24}" text-anchor="middle" fill="#555">{html.escape(xlab)} →</text>')
    o.append(f'<text x="8" y="{20 + nr * cell / 2}" fill="#555" transform="rotate(-90 8 {20 + nr * cell / 2})" text-anchor="middle">{html.escape(ylab)} →</text>')
    o.append("</svg>")
    return "".join(o)


def svg_lines(series, title, xlab, ylab, w=520, h=220, logy=False):
    """series: [(name, color, xs, ys)]"""
    xs_all = [x for _, _, xs, _ in series for x in xs]
    ys_all = [y for _, _, _, ys in series for y in ys if y is not None and not math.isnan(y)]
    if not xs_all or not ys_all:
        return ""
    x0, x1 = min(xs_all), max(xs_all)
    tf = (lambda v: math.log10(max(v, 1e-9))) if logy else (lambda v: v)
    y0, y1 = min(tf(v) for v in ys_all), max(tf(v) for v in ys_all)
    if y1 == y0:
        y1 = y0 + 1
    L, R, T, Bm = 56, 110, 22, 34
    px = lambda x: L + (x - x0) / max(1e-9, x1 - x0) * (w - L - R)
    py = lambda y: T + (1 - (tf(y) - y0) / (y1 - y0)) * (h - T - Bm)
    o = [f'<svg width="{w}" height="{h}" viewBox="0 0 {w} {h}" font-family="system-ui,sans-serif" font-size="10">',
         f'<text x="{L}" y="13" font-size="11" font-weight="600">{html.escape(title)}</text>',
         f'<line x1="{L}" y1="{h - Bm}" x2="{w - R}" y2="{h - Bm}" stroke="#999"/>',
         f'<line x1="{L}" y1="{T}" x2="{L}" y2="{h - Bm}" stroke="#999"/>']
    for k in range(5):
        yv = y0 + (y1 - y0) * k / 4
        val = 10 ** yv if logy else yv
        yy = T + (1 - k / 4) * (h - T - Bm)
        o.append(f'<text x="{L - 4}" y="{yy + 3}" text-anchor="end" fill="#555">{fmt(val)}</text>')
        o.append(f'<line x1="{L}" y1="{yy}" x2="{w - R}" y2="{yy}" stroke="#eee"/>')
    for k in range(5):
        xv = x0 + (x1 - x0) * k / 4
        o.append(f'<text x="{px(xv)}" y="{h - Bm + 13}" text-anchor="middle" fill="#555">{fmt(xv)}</text>')
    o.append(f'<text x="{(L + w - R) / 2}" y="{h - 4}" text-anchor="middle" fill="#555">{html.escape(xlab)}</text>')
    o.append(f'<text x="12" y="{(T + h - Bm) / 2}" text-anchor="middle" fill="#555" transform="rotate(-90 12 {(T + h - Bm) / 2})">{html.escape(ylab)}</text>')
    for k, (name, color, xs, ys) in enumerate(series):
        pts = " ".join(f"{px(x):.1f},{py(y):.1f}" for x, y in zip(xs, ys) if y is not None and not math.isnan(y))
        o.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2"/>')
        o.append(f'<rect x="{w - R + 8}" y="{T + k * 15}" width="10" height="3" fill="{color}"/>'
                 f'<text x="{w - R + 22}" y="{T + k * 15 + 4}">{html.escape(name)}</text>')
    o.append("</svg>")
    return "".join(o)


TAPPER_COLOR = {"learned": "#0f766e", "skilled": "#b45309", "patient": "#6d28d9", "planner-lite": "#be123c"}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--run", default="tools/ml-balance/runs/tap-v1")
    p.add_argument("--results", default=None)
    p.add_argument("--extra", action="append", default=[], help="label=results.json: add that run's learned tapper to the chain-planning table")
    a = p.parse_args()
    res = json.load(open(a.results or os.path.join(a.run, "eval", "results.json")))
    T = res["tappers"]
    jobs = res["jobs"]
    costs = json.loads(subprocess.run(["node", "--import", "./tools/ml-balance/register.mjs", "tools/ml-balance/upgrade-costs.mjs"],
                                      cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    out_dir = os.path.join(a.run, "report")
    os.makedirs(out_dir, exist_ok=True)

    grid_ids = [j for j in jobs if j.startswith("g|")]
    mix_ids = [j for j in jobs if j.startswith("m|")]
    parse = lambda j: tuple(int(x) for x in j.split("|")[1:])          # n, s, h, v, seed
    seeds = sorted({parse(j)[4] for j in grid_ids})

    def cell(tapper, n, s, h, v):
        return np.array([T[tapper][f"g|{n}|{s}|{h}|{v}|{sd}"]["earned"] for sd in seeds
                         if f"g|{n}|{s}|{h}|{v}|{sd}" in T[tapper]], float)

    md, body = [], []
    findings = []

    # ── 1. Learned vs scripted ────────────────────────────────────────────
    comp_rows = []
    for other in [t for t in ["skilled", "patient", "planner-lite"] if t in T]:
        ids = [j for j in grid_ids + mix_ids if j in T[other] and j in T["learned"]]
        for label, sel in [("all boards", ids)] + [(f"{n} balls (grid)", [j for j in ids if j.startswith(f"g|{n}|")]) for n in BALLS] + \
                          [(f"mixed builds: {m}", [j for j in ids if j.startswith(f"m|{m}|")]) for m in ["uniform", "per-color", "specialized"]]:
            if len(sel) < 5:
                continue
            la = [T["learned"][j]["earned"] for j in sel]
            ob = [T[other][j]["earned"] for j in sel]
            r, lo, hi = paired_ratio(la, ob)
            gm = np.log1p(la) - np.log1p(ob)
            g, glo, ghi = boot_mean_ci(gm)
            win = float(np.mean(np.array(la) > np.array(ob)))
            comp_rows.append((other, label, len(sel), np.mean(la), np.mean(ob), r, lo, hi, math.exp(g), math.exp(glo), math.exp(ghi), win))
    md.append("## 1. Does the learned tapper beat the scripted bots?\n")
    md.append("Same boards for every tapper, same human limits (100 ms reaction delay, tap-position noise). "
              "\"Total coins\" compares sums, so big boards weigh more; \"typical board\" is the geometric mean, so every board counts the same.\n")
    md.append("| learned vs | boards | rounds | learned mean | other mean | total coins | 95% CI | typical board | 95% CI | learned wins |")
    md.append("|---|---|---|---|---|---|---|---|---|---|")
    for (o, lab, n, ml, mo, r, lo, hi, g, glo, ghi, win) in comp_rows:
        md.append(f"| {o} | {lab} | {n} | {fmt(ml)} | {fmt(mo)} | {pct(r)} | {pct(lo)} to {pct(hi)} | {pct(g)} | {pct(glo)} to {pct(ghi)} | {win:.0%} |")
    md.append("")
    for (o, lab, n, ml, mo, r, lo, hi, g, glo, ghi, win) in comp_rows:
        if lab == "all boards":
            sig = "significantly " if (glo > 1 or ghi < 1) else "not significantly "
            findings.append(f"Learned tapper vs **{o}**: typical board {pct(g)} ({sig}different; 95% CI {pct(glo)} to {pct(ghi)}), "
                            f"total coins {pct(r)}, better on {win:.0%} of boards.")

    # ── 2. Earnings map ────────────────────────────────────────────────────
    md.append("## 2. Earnings map (learned tapper)\n")
    md.append("Mean coins per round, all six colors at the same level. Rows Hold, columns Size; one map per Speed level and ball count (see HTML).\n")
    emap = {t: {} for t in T if t in ("learned", "skilled")}
    for t in emap:
        for n in BALLS:
            for s in LV:
                for h in LV:
                    for v in LV:
                        c = cell(t, n, s, h, v)
                        emap[t][(n, s, h, v)] = c
    maps_html = []
    for t in emap:
        allv = [c.mean() for c in emap[t].values() if len(c)]
        vmin, vmax = min(allv), max(allv)
        maps_html.append(f"<h3>{html.escape(t)} tapper</h3><div class='grid'>")
        for n in BALLS:
            maps_html.append(f"<div class='row'><div class='rowlab'>{n} balls</div>")
            for v in LV:
                mat = [[(emap[t][(n, s, h, v)].mean() if len(emap[t][(n, s, h, v)]) else math.nan) for s in LV] for h in LV]
                maps_html.append(svg_heat(mat, LV, LV, f"Speed {v}", vmin, vmax, "Size", "Hold"))
            maps_html.append("</div>")
        maps_html.append("</div>")
    # base table for md: learned at speed 0 / speed 9 summary
    md.append("| balls | all 0 | Size 9 only | Hold 9 only | Speed 9 only | Size+Hold 9 | all 9 |")
    md.append("|---|---|---|---|---|---|---|")
    for n in BALLS:
        e = lambda s, h, v: emap["learned"][(n, s, h, v)].mean()
        md.append(f"| {n} | {fmt(e(0, 0, 0))} | {fmt(e(9, 0, 0))} | {fmt(e(0, 9, 0))} | {fmt(e(0, 0, 9))} | {fmt(e(9, 9, 0))} | {fmt(e(9, 9, 9))} |")
    md.append("")

    # ── 3. Synergy ─────────────────────────────────────────────────────────
    md.append("## 3. Do Size, Hold and Speed work together?\n")
    md.append("Synergy = coins with both stats at 9 ÷ (coins with only the first at 9 × only the second at 9 ÷ coins with neither), averaged over the third stat. "
              "Above ×1 the two stats are worth more together than apart; below ×1 one makes the other partly redundant. "
              "Paired over the same boards, 95% bootstrap CI.\n")
    pairs = [(0, 1, "Size × Hold"), (0, 2, "Size × Speed"), (1, 2, "Hold × Speed")]
    syn_rows = []
    for t in emap:
        for n in BALLS:
            for (i, j, name) in pairs:
                k = 3 - i - j
                vals = []
                for third in LV:
                    def lv(ii, jj):
                        st = [0, 0, 0]
                        st[i], st[j], st[k] = ii, jj, third
                        return emap[t][(n, *st)]
                    a11, a10, a01, a00 = lv(9, 9), lv(9, 0), lv(0, 9), lv(0, 0)
                    m = min(map(len, (a11, a10, a01, a00)))
                    vals.append(np.stack([a11[:m], a10[:m], a01[:m], a00[:m]]))
                arr = np.concatenate(vals, 1)            # [4, boards]
                def stat(x):
                    mm = x.mean(-1) + 1.0          # +1 coin keeps empty cells finite
                    return np.log(mm[..., 0]) - np.log(mm[..., 1]) - np.log(mm[..., 2]) + np.log(mm[..., 3])
                idx = RNG.integers(0, arr.shape[1], (B, arr.shape[1]))
                bs = stat(np.transpose(arr[:, idx], (1, 0, 2)))
                syn_rows.append((t, n, name, math.exp(stat(arr)), math.exp(np.percentile(bs, 2.5)), math.exp(np.percentile(bs, 97.5))))
    md.append("| tapper | balls | pair | synergy | 95% CI |")
    md.append("|---|---|---|---|---|")
    for (t, n, name, s, lo, hi) in syn_rows:
        md.append(f"| {t} | {n} | {name} | ×{s:.2f} | ×{lo:.2f} to ×{hi:.2f} |")
    md.append("")
    for (t, n, name, s, lo, hi) in syn_rows:
        if t == "learned" and (lo > 1.25 or hi < 0.8):
            findings.append(f"{name} at {n} balls: {'synergy' if s > 1 else 'overlap (diminishing together)'} ×{s:.2f} (CI ×{lo:.2f}–×{hi:.2f}).")

    # ── 4. Value per coin ──────────────────────────────────────────────────
    md.append("## 4. What does each upgrade return per coin?\n")
    md.append("Raising one stat by 3 levels on all six colors (18 purchases, priced by the game's own upgrade formula, cheapest first). "
              "Payback = rounds until the extra coins per round repay the cost. Median over the other two stats' levels.\n")
    pay_rows = []
    best_count = defaultdict(lambda: defaultdict(int))
    wasted = []
    for t in emap:
        for n in BALLS:
            for si, sname in enumerate(STATS):
                for fr in LV[:-1]:
                    pays, gains = [], []
                    for o1 in LV:
                        for o2 in LV:
                            st = [o1, o2]
                            st.insert(si, fr)
                            st2 = list(st)
                            st2[si] = fr + 3
                            c0, c1 = emap[t][(n, *st)], emap[t][(n, *st2)]
                            m = min(len(c0), len(c1))
                            d = c1[:m] - c0[:m]
                            cost = costs[",".join(map(str, st2))] - costs[",".join(map(str, st))]
                            g, lo, hi = boot_mean_ci(d)
                            gains.append(g)
                            pays.append(cost / g if g > 0 else math.inf)
                            if t == "learned" and hi < 0:
                                wasted.append((n, sname, tuple(st), fr + 3, g, lo, hi))
                    pay_rows.append((t, n, sname, fr, float(np.median(gains)), float(np.median(pays))))
            for s in LV[:-1]:
                for h in LV[:-1]:
                    for v in LV[:-1]:
                        base = (s, h, v)
                        best, bv = None, -math.inf
                        for si, sname in enumerate(STATS):
                            st2 = list(base)
                            st2[si] += 3
                            g = emap[t][(n, *st2)].mean() - emap[t][(n, *base)].mean()
                            cost = costs[",".join(map(str, st2))] - costs[",".join(map(str, base))]
                            if g / cost > bv:
                                best, bv = sname, g / cost
                        best_count[(t, n)][best] += 1
    md.append("| tapper | balls | stat | from level | extra coins/round (median) | payback rounds (median) |")
    md.append("|---|---|---|---|---|---|")
    for (t, n, sname, fr, g, pb) in pay_rows:
        md.append(f"| {t} | {n} | {sname} | {fr}→{fr + 3} | {fmt(g)} | {'never' if math.isinf(pb) else f'{pb:.1f}'} |")
    md.append("")
    md.append("**Best next upgrade** (most extra coins per coin spent), counted over the 27 starting builds with every stat at 0, 3 or 6:\n")
    md.append("| tapper | balls | Size best | Hold best | Speed best |")
    md.append("|---|---|---|---|---|")
    for (t, n), d in best_count.items():
        md.append(f"| {t} | {n} | {d['Size']} | {d['Hold']} | {d['Speed']} |")
        if t == "learned":
            top = max(d, key=d.get)
            if d[top] >= 24:
                findings.append(f"At {n} balls, **{top}** is the best next upgrade in {d[top]} of 27 builds (learned tapper): close to a single dominant choice.")
    md.append("")
    if wasted:
        md.append(f"**Upgrades that lower earnings** (95% CI below zero, learned tapper): {len(wasted)} cases.\n")
        md.append("| balls | stat raised | from (Size, Hold, Speed) | to level | change coins/round | 95% CI |")
        md.append("|---|---|---|---|---|---|")
        for (n, sname, st, to, g, lo, hi) in sorted(wasted, key=lambda x: x[4])[:20]:
            md.append(f"| {n} | {sname} | {st} | {to} | {fmt(g)} | {fmt(lo)} to {fmt(hi)} |")
        md.append("")
        by = defaultdict(int)
        for w in wasted:
            by[w[1]] += 1
        findings.append("Some upgrades **lower** income: " + ", ".join(f"{k} in {v} cases" for k, v in by.items()) + " (see section 4).")

    # ── 4b. Ablations: what each learned habit is worth ───────────────────
    abl = [t for t in T if t.startswith("learned-")]
    if abl:
        md.append("## Why the learned tapper earns what it does (ablations)\n")
        md.append("The same learned policy with one option taken away, on the same boards. A big drop means that habit carries the result.\n")
        md.append("| policy | boards | total coins vs full policy | 95% CI | typical board vs full policy | 95% CI |")
        md.append("|---|---|---|---|---|---|")
        for t in abl:
            ids = [j for j in T[t] if j in T["learned"]]
            x, y = [T[t][j]["earned"] for j in ids], [T["learned"][j]["earned"] for j in ids]
            r, lo, hi = paired_ratio(x, y)
            g, glo, ghi = boot_mean_ci(np.log1p(x) - np.log1p(y))
            label = {"learned-no-refresh": "no refreshes", "learned-no-wait": "never waits (taps at the first possible moment)"}.get(t, t)
            md.append(f"| {label} | {len(ids)} | {pct(r)} | {pct(lo)} to {pct(hi)} | {pct(math.exp(g))} | {pct(math.exp(glo))} to {pct(math.exp(ghi))} |")
            if ghi < 0:
                findings.append(f"Taking away **{label}** costs the learned tapper {pct(math.exp(g))} on a typical board (CI {pct(math.exp(glo))} to {pct(math.exp(ghi))}).")
            elif glo > -0.05:
                findings.append(f"**{label.capitalize()}** barely matters to the learned tapper ({pct(math.exp(g))} on a typical board).")
        md.append("")

    # ── 5. How the learned tapper taps ─────────────────────────────────────
    md.append("## 5. How the learned tapper plays\n")
    beh = defaultdict(lambda: defaultdict(list))
    for j in grid_ids + mix_ids:
        r = T["learned"].get(j)
        if not r:
            continue
        n = jobs[j]["ballCount"]
        nb = 6 if n <= 9 else 12 if n <= 18 else 24 if n <= 36 else 48
        waited = 0
        tap_i = 0
        after_ref = False
        chains = r.get("chains", [])
        for ev in r["events"]:
            if ev[0] == "w":
                waited += ev[1]
            elif ev[0] == "t":
                beh[nb]["wait_s"].append(waited / 60)
                beh[nb]["cluster"].append(ev[2])
                beh[nb]["cluster_ahead"].append(ev[7] if len(ev) > 7 else math.nan)
                beh[nb]["cluster_share"].append(ev[2] / max(1, ev[3]))
                beh[nb]["offset"].append(ev[4])
                beh[nb]["target_state"].append(ev[5])
                if tap_i < len(chains):
                    beh[nb]["chain"].append(chains[tap_i])
                    beh[nb]["chain_after_ref" if after_ref else "chain_other"].append(chains[tap_i])
                tap_i += 1
                waited = 0
                after_ref = False
            elif ev[0] == "r":
                beh[nb]["refresh_taps_left"].append(ev[2])
                waited = 0
                after_ref = True
        beh[nb]["refreshes"].append(r["refreshes"])
        beh[nb]["round_s"].append(r["frames"] / 60)
        beh[nb]["trunc"].append(1.0 if r.get("truncated") else 0.0)
    md.append("| balls | wait before a tap (median s) | balls in tap circle when tapping (mean) | balls that will be in it 0.5 s later (mean) | taps aimed off-center (offset > 0.5 radius) | refreshes per round | refreshes with all 6 taps left | round length (s) | rounds cut off | mean chain per tap |")
    md.append("|---|---|---|---|---|---|---|---|---|---|")
    for nb in BALLS:
        d = beh[nb]
        if not d["wait_s"]:
            continue
        rl = d["refresh_taps_left"]
        md.append(f"| {nb} | {np.median(d['wait_s']):.2f} | {np.mean(d['cluster']):.1f} | {np.nanmean(d['cluster_ahead']):.1f} | {np.mean(np.array(d['offset']) > 0.5):.0%} | "
                  f"{np.mean(d['refreshes']):.2f} | {(np.mean(np.array(rl) == 6) if rl else 0):.0%} | {np.median(d['round_s']):.0f} | "
                  f"{np.mean(d['trunc']):.1%} | {np.mean(d['chain']) if d['chain'] else 0:.1f} |")
    md.append("")
    md.append("Chain length of a tap made right after a refresh vs other taps (learned):\n")
    md.append("| balls | after a refresh | other taps | share of taps right after a refresh |")
    md.append("|---|---|---|---|")
    for nb in BALLS:
        d = beh[nb]
        if d["chain_after_ref"] or d["chain_other"]:
            nr, no = len(d["chain_after_ref"]), len(d["chain_other"])
            md.append(f"| {nb} | {np.mean(d['chain_after_ref']) if nr else math.nan:.1f} | {np.mean(d['chain_other']) if no else math.nan:.1f} | {nr / max(1, nr + no):.0%} |")
    md.append("")
    # chain comparison with scripted
    md.append("Chain length per tap (mean, grid boards):\n")
    md.append("| balls | " + " | ".join(t for t in T) + " |")
    md.append("|---|" + "---|" * len(T))
    for n in BALLS:
        row = []
        for t in T:
            ch = [c for j in grid_ids if j.startswith(f"g|{n}|") and j in T[t] for c in T[t][j].get("chains", [])]
            row.append(f"{np.mean(ch):.1f}" if ch else "–")
        md.append(f"| {n} | " + " | ".join(row) + " |")
    md.append("")
    # behavior vs speed level: wait time
    wait_by_speed = defaultdict(list)
    for j in grid_ids:
        r = T["learned"].get(j)
        if not r:
            continue
        n, s, h, v, sd = parse(j)
        waited = 0
        for ev in r["events"]:
            if ev[0] == "w":
                waited += ev[1]
            elif ev[0] == "t":
                wait_by_speed[(n, v)].append(waited / 60)
                waited = 0
            else:
                waited = 0
    md.append("Median wait before a tap (s), by ball Speed level:\n")
    md.append("| balls | " + " | ".join(f"Speed {v}" for v in LV) + " |")
    md.append("|---|" + "---|" * len(LV))
    for n in BALLS:
        md.append(f"| {n} | " + " | ".join(f"{np.median(wait_by_speed[(n, v)]):.2f}" if wait_by_speed[(n, v)] else "–" for v in LV) + " |")
    md.append("")

    # where coins come from
    md.append("Where the coins come from (median share per round, grid boards):\n")
    md.append("| tapper | pops | chain bonus | clear bonus | rounds with a board clear |")
    md.append("|---|---|---|---|---|")
    for t in T:
        ids = [j for j in grid_ids if j in T[t] and T[t][j]["earned"] > 0]
        sh = lambda k: float(np.median([T[t][j][k] / T[t][j]["earned"] for j in ids])) if ids else math.nan
        clr = float(np.mean([T[t][j]["clears"] > 0 for j in ids])) if ids else math.nan
        md.append(f"| {t} | {sh('pop'):.1%} | {sh('chain'):.1%} | {sh('clear'):.1%} | {clr:.0%} |")
    md.append("")

    # luck: variation across boards for the same build
    cvs = defaultdict(list)
    for t in emap:
        for key, c in emap[t].items():
            if len(c) > 2 and c.mean() > 0:
                cvs[(t, key[0])].append(c.std() / c.mean())
    md.append("Board luck: spread of coins between boards for the same build (coefficient of variation, median over builds):\n")
    md.append("| tapper | " + " | ".join(f"{n} balls" for n in BALLS) + " |")
    md.append("|---|" + "---|" * len(BALLS))
    for t in emap:
        md.append(f"| {t} | " + " | ".join(f"{np.median(cvs[(t, n)]):.2f}" for n in BALLS) + " |")
    md.append("")

    # chain planning: did balls move into blasts that had already reached full size?
    extra = {}
    for spec in a.extra:
        lab, path = spec.split("=", 1)
        extra[lab] = json.load(open(path))["tappers"]["learned"]
    TT = {("learned" if t == "learned" else t): T[t] for t in T if not t.startswith("learned-")}
    TT.update(extra)
    if any(r.get("trig") for t in TT.values() for r in t.values()):
        md.append("## 6. Chain planning: do balls drift into blasts that are already holding?\n")
        md.append("Every ball set off in a chain is counted by what hit it: a blast that was still growing (the ball was already close) "
                  "or a blast that had reached full size and was holding (the ball moved into it). A high holding share means the chain "
                  "was set up so balls travel into holds, the way a planning human plays. Grid boards; share of all triggers.\n")
        md.append("| tapper | " + " | ".join(f"{n} balls" for n in BALLS) + " | all | of ball-blast triggers only |")
        md.append("|---|" + "---|" * (len(BALLS) + 2))
        plan_share = {}
        for t, R in TT.items():
            def tot(sel):
                c = defaultdict(float)
                for j in sel:
                    for k, v in (R[j].get("trig") or {}).items():
                        c[k] += v
                return c
            row = []
            for n in BALLS:
                c = tot([j for j in grid_ids if j.startswith(f"g|{n}|") and j in R])
                al = sum(c.values())
                row.append(f"{(c['tapHold'] + c['ballHold']) / al:.0%}" if al else "–")
            c = tot([j for j in grid_ids if j in R])
            al, bl = sum(c.values()), c["ballGrow"] + c["ballHold"]
            hs = (c["tapHold"] + c["ballHold"]) / al if al else math.nan
            plan_share[t] = hs
            md.append(f"| {t} | " + " | ".join(row) + f" | {hs:.0%} | {c['ballHold'] / bl:.0%} |" if bl else f"| {t} | " + " | ".join(row) + " | – | – |")
        md.append("")
        if "learned" in plan_share and "skilled" in plan_share:
            findings.append(f"Chain planning: {plan_share['learned']:.0%} of the learned tapper's triggers come from balls moving into a full-size (holding) blast, "
                            f"vs {plan_share['skilled']:.0%} for the scripted skilled bot (section 6).")

    # training curve
    log_path = os.path.join(a.run, "log.csv")
    curve = ""
    if os.path.exists(log_path):
        rows = list(csv.DictReader(open(log_path)))
        if rows:
            xs = [float(r["env_steps"]) / 1e6 for r in rows]
            sm = lambda col: np.convolve([float(r[col]) if r[col] else math.nan for r in rows], np.ones(20) / 20, mode="same")
            curve = svg_lines([("6–12 balls", "#0f766e", xs, list(sm("coins_6_12"))), ("13–24", "#b45309", xs, list(sm("coins_13_24"))),
                               ("25–48", "#6d28d9", xs, list(sm("coins_25_48")))],
                              "Training: mean coins per round (random builds, moving average)", "million decisions", "coins", logy=True)
            curve += svg_lines([("log coins", "#0f766e", xs, list(sm("mean_log_coins")))], "Training objective (mean log coins per round)", "million decisions", "")

    # ── assemble ───────────────────────────────────────────────────────────
    pol = res.get("policy", {})
    lim = res["limits"]
    cutoff = f", rounds cut off at {lim['maxRoundFrames'] // 60} s" if lim.get("maxRoundFrames") else ""
    head = ["# Tapping lab: what good tapping is worth, and how Size, Hold and Speed interact\n",
            f"Learned policy: update {pol.get('update')}, {pol.get('env_steps', 0) / 1e6:.0f}M decisions of training. "
            f"Human limits: decisions at {60 // lim.get('decisionFrames', 2)} per second, taps land {lim.get('reactionFrames', 0) * 1000 // 60} ms after the decision, "
            f"tap position noise σ {lim.get('tapNoise', 0)} (screen-scaled), patience {lim.get('maxWaitFrames', 0) / 60:.0f} s per tap{cutoff}. "
            f"{len(seeds)} held-out boards per build, {len(mix_ids)} random mixed builds.\n",
            "## Key findings (generated from the data below)\n"] + [f"- {f}" for f in findings] + [""]
    md_text = "\n".join(head + md)
    with open(os.path.join(out_dir, "tapping-lab.md"), "w", encoding="utf8") as f:
        f.write(md_text)

    def md_to_html(text):
        out, in_table = [], False
        for line in text.split("\n"):
            if line.startswith("|"):
                cells = [c.strip() for c in line.strip("|").split("|")]
                if all(set(c) <= set("-") for c in cells):
                    continue
                if not in_table:
                    out.append("<table>")
                    in_table = True
                    out.append("<tr>" + "".join(f"<th>{inline(c)}</th>" for c in cells) + "</tr>")
                else:
                    out.append("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in cells) + "</tr>")
                continue
            if in_table:
                out.append("</table>")
                in_table = False
            if line.startswith("# "):
                out.append(f"<h1>{inline(line[2:])}</h1>")
            elif line.startswith("## "):
                sec = line[3:]
                out.append(f"<h2>{inline(sec)}</h2>")
                if sec.startswith("2."):
                    out.append("<!--MAPS-->")
            elif line.startswith("- "):
                out.append(f"<li>{inline(line[2:])}</li>")
            elif line.strip():
                out.append(f"<p>{inline(line)}</p>")
        if in_table:
            out.append("</table>")
        return "\n".join(out)

    def inline(s):
        s = html.escape(s)
        while "**" in s:
            s = s.replace("**", "<b>", 1).replace("**", "</b>", 1)
        return s

    body = md_to_html(md_text).replace("<!--MAPS-->", "".join(maps_html), 1)
    page = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Tapping lab</title>
<style>body{{font-family:system-ui,sans-serif;max-width:1180px;margin:24px auto;padding:0 16px;color:#111;line-height:1.45}}
table{{border-collapse:collapse;margin:8px 0 18px;font-size:13px}}td,th{{border:1px solid #ddd;padding:3px 8px;text-align:right}}
th{{background:#f4f4f5}}td:first-child,th:first-child{{text-align:left}}h2{{margin-top:34px;border-bottom:1px solid #ddd}}
.grid .row{{display:flex;align-items:center;gap:6px;flex-wrap:wrap}}.rowlab{{width:70px;font-weight:600}}li{{margin:4px 0}}</style></head>
<body>{body}<h2>Training curve</h2>{curve}</body></html>"""
    with open(os.path.join(out_dir, "tapping-lab.html"), "w", encoding="utf8") as f:
        f.write(page)
    print("wrote", os.path.join(out_dir, "tapping-lab.html"))


if __name__ == "__main__":
    main()
