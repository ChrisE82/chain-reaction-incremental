"""Strategy-search report: self-contained HTML (inline SVG) + a short Markdown summary.

  npm run ml:report -- --run tools/ml-balance/runs/search-v1

Reads <run>/archive.json, <run>/heldout.json and <run>/config.json (written by search.py).
No simulation or model runs here, so it takes seconds and needs no GPU. Every number in the
report comes from the held-out pass unless it says "search" (search scores are optimistic:
they are the best of many noisy tries).
"""
import argparse
import html
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from stats import paired, boot_ci  # noqa: E402

STATS = ["value", "diameter", "duration", "speed"]
SL = {"value": "Value", "diameter": "Size", "duration": "Hold", "speed": "Speed"}
FOCUS_L = ["spread", "mostly spread", "leaning", "focused", "one color"]
COLORS = ["#4269d0", "#efb118", "#ff725c", "#6cc5b0", "#3ca951", "#ff8ab7", "#a463f2", "#97bbf5", "#9c6b4e"]
CAP = 25


def esc(s):
    return html.escape(str(s))


def pct(x, d=0):
    return f"{100 * x:.{d}f}%"


# ─── SVG helpers ───────────────────────────────────────────────────────────
def line_chart(series, xlab, ylab, w=640, h=260, ymax=1.0, xmax=None):
    """series: [(name, [(x, y)...])]"""
    xmax = xmax or max(x for _, pts in series for x, _ in pts)
    L, R, T, B = 48, 160, 12, 34
    pw, ph = w - L - R, h - T - B
    sx = lambda x: L + pw * x / xmax
    sy = lambda y: T + ph * (1 - y / ymax)
    o = [f'<svg viewBox="0 0 {w} {h}" width="{w}" height="{h}" role="img">']
    for k in range(5):
        y = ymax * k / 4
        o.append(f'<line x1="{L}" x2="{L + pw}" y1="{sy(y):.1f}" y2="{sy(y):.1f}" stroke="#ddd"/>'
                 f'<text x="{L - 6}" y="{sy(y) + 4:.1f}" font-size="11" text-anchor="end">{y:.2g}</text>')
    for x in range(0, int(xmax) + 1, max(1, int(xmax) // 10)):
        o.append(f'<text x="{sx(x):.1f}" y="{T + ph + 16}" font-size="11" text-anchor="middle">{x}</text>')
    o.append(f'<text x="{L + pw / 2}" y="{h - 2}" font-size="11" text-anchor="middle">{esc(xlab)}</text>')
    o.append(f'<text x="12" y="{T + ph / 2}" font-size="11" text-anchor="middle" transform="rotate(-90 12 {T + ph / 2})">{esc(ylab)}</text>')
    for i, (name, pts) in enumerate(series):
        c = COLORS[i % len(COLORS)]
        d = " ".join(f"{'M' if j == 0 else 'L'}{sx(x):.1f},{sy(y):.1f}" for j, (x, y) in enumerate(pts))
        o.append(f'<path d="{d}" fill="none" stroke="{c}" stroke-width="2"/>')
        o.append(f'<rect x="{L + pw + 10}" y="{T + 4 + 16 * i}" width="10" height="10" fill="{c}"/>'
                 f'<text x="{L + pw + 24}" y="{T + 13 + 16 * i}" font-size="11">{esc(name[:24])}</text>')
    o.append("</svg>")
    return "".join(o)


def hist_pair(a, b, na, nb, w=640, h=200):
    bins = np.arange(0, CAP + 2)
    ha = np.histogram(a, bins)[0] / max(1, len(a))
    hb = np.histogram(b, bins)[0] / max(1, len(b))
    ymax = max(ha.max(), hb.max(), 0.01)
    L, T, B = 40, 10, 30
    pw, ph = w - L - 150, h - T - B
    bw = pw / len(ha)
    o = [f'<svg viewBox="0 0 {w} {h}" width="{w}" height="{h}" role="img">']
    for i in range(len(ha)):
        for j, (v, c) in enumerate([(ha[i], COLORS[0]), (hb[i], COLORS[1])]):
            hh = ph * v / ymax
            o.append(f'<rect x="{L + i * bw + j * bw / 2:.1f}" y="{T + ph - hh:.1f}" width="{bw / 2 - 1:.1f}" height="{hh:.1f}" fill="{c}"/>')
        if i % 5 == 0:
            o.append(f'<text x="{L + i * bw + bw / 2:.1f}" y="{T + ph + 14}" font-size="11" text-anchor="middle">{i}</text>')
    o.append(f'<text x="{L + pw / 2}" y="{h - 2}" font-size="11" text-anchor="middle">rounds cleared ({CAP}+ = runaway: reached 64 balls, earlier scores higher)</text>')
    for j, (n, c) in enumerate([(na, COLORS[0]), (nb, COLORS[1])]):
        o.append(f'<rect x="{L + pw + 10}" y="{T + 4 + 16 * j}" width="10" height="10" fill="{c}"/><text x="{L + pw + 24}" y="{T + 13 + 16 * j}" font-size="11">{esc(n[:20])}</text>')
    o.append("</svg>")
    return "".join(o)


def heat_grid(vals, rows, cols, fmt=lambda v: f"{v:.1f}", vmax=None):
    vs = [v for r in vals for v in r if v is not None]
    vmax = vmax or (max(vs) if vs else 1)
    vmin = min(vs) if vs else 0
    o = ['<table class="heat"><tr><th></th>' + "".join(f"<th>{esc(c)}</th>" for c in cols) + "</tr>"]
    for i, r in enumerate(rows):
        o.append(f"<tr><th>{esc(r)}</th>")
        for v in vals[i]:
            if v is None:
                o.append('<td class="empty">–</td>')
            else:
                t = (v - vmin) / max(1e-9, vmax - vmin)
                o.append(f'<td style="background:rgba(66,105,208,{0.12 + 0.75 * t:.2f});color:{"#fff" if t > 0.6 else "#000"}">{fmt(v)}</td>')
        o.append("</tr>")
    o.append("</table>")
    return "".join(o)


# ─── analysis ──────────────────────────────────────────────────────────────
def survival(runs, cap=CAP):
    rc = np.array([r["rc"] for r in runs])
    return [(r, float((rc >= r).mean())) for r in range(0, cap + 1)]


def hazard(runs):
    """P(fail round r | reached round r) for r = 1..max."""
    out = []
    for r in range(1, CAP + 1):
        reached = [x for x in runs if len(x["perRound"]) >= r]
        if len(reached) < 20:
            break
        fail = sum(1 for x in reached if not x["perRound"][r - 1]["passed"])
        out.append((r, fail / len(reached), len(reached)))
    return out


def luck_share(pols):
    """Two-way split of rounds cleared over policies × seeds: share of variance from the seed."""
    M = np.array([[r["rc"] for r in p["runs"]] for p in pols], float)
    if M.shape[0] < 2:
        return None
    grand = M.mean()
    seed_eff = M.mean(0) - grand
    pol_eff = M.mean(1) - grand
    tot = ((M - grand) ** 2).mean()
    return {"seed": float((seed_eff ** 2).mean() / tot), "policy": float((pol_eff ** 2).mean() / tot),
            "rest": float(1 - (seed_eff ** 2).mean() / tot - (pol_eff ** 2).mean() / tot)}


def plain_policy(names, vec):
    """The policy's parameters as short phrases, strongest first."""
    p = dict(zip(names, vec))
    out = []
    base = {k[5:]: v for k, v in p.items() if k.startswith("base.")}
    lab = {"ball": "balls", "value": "Value", "diameter": "Size", "duration": "Hold", "speed": "Speed",
           "tapRadius": "tap radius", "tapDuration": "tap duration"}
    pref = sorted(base.items(), key=lambda kv: -kv[1])
    out.append("buys first: " + ", ".join(f"{lab[k]} ({v:+.1f})" for k, v in pref if v > 0) or "nothing has a positive base")
    never = [lab[k] for k, v in pref if v < -2]
    if never:
        out.append("almost never: " + ", ".join(never))
    out.append(f"keeps {np.exp(p['reserve']):.2f}× the quota in reserve mid-round")
    if p["save"] > 0:
        out.append("saves up for its top choice instead of buying the best affordable one")
    if p["focus"] > 0.5:
        out.append(f"concentrates on its strongest color (focus {p['focus']:+.1f})")
    elif p["focus"] < -0.5:
        out.append(f"spreads upgrades over colors (focus {p['focus']:+.1f})")
    if p["mix"] > 0.5:
        out.append("balances Size/Hold/Speed within a color")
    elif p["mix"] < -0.5:
        out.append("piles levels into one stat per color")
    if abs(p["hint"]) > 0.5:
        out.append(("follows" if p["hint"] > 0 else "avoids") + f" the in-game hint ({p['hint']:+.1f})")
    rel = sorted([(k[6:], v) for k, v in p.items() if k.startswith("relic.") and k != "relic.Cost"], key=lambda kv: -kv[1])
    rel = [(k, v) for k, v in rel if k != "Cost"]
    take = [k for k, v in rel if v + p["relicCost"] * np.log(0.5) > 0]
    out.append("relics it takes when offered: " + (", ".join(take) if take else "none"))
    sp = [k[8:] for k, v in p.items() if k.startswith("special.") and v + p["specialCost"] * np.log(0.5) > 0]
    out.append("special balls it takes: " + (", ".join(sp) if sp else "none"))
    out.append("banks early at " + (f"{np.exp(p['bank']):.1f}× the quota" if p["bank"] < 3 else "never"))
    if p["burn"] > 0:
        out.append("burns a ball from its weakest color each store")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", default="tools/ml-balance/runs/search-v1")
    ap.add_argument("--out", default=None, help="output folder (default: <run>/report)")
    a = ap.parse_args()
    arch = json.load(open(os.path.join(a.run, "archive.json")))
    held = json.load(open(os.path.join(a.run, "heldout.json")))
    cfg = json.load(open(os.path.join(a.run, "config.json")))
    out_dir = a.out or os.path.join(a.run, "report")
    os.makedirs(out_dir, exist_ok=True)
    names = arch["params"]
    P = held["policies"]
    best = held["best"]
    hint = "baseline hint"
    seeds = held["seeds"]
    rc = {n: [r["rc"] for r in p["runs"]] for n, p in P.items()}
    vs_hint = {n: paired(rc[n], rc[hint]) for n in P}
    order = sorted(P, key=lambda n: -P[n]["summary"]["fitness"])   # table order: held-out score
    # "best" was picked on validation seeds by search.py (held["best"]), so its held-out lead is not cherry-picked
    elites = [n for n in order if n.startswith("elite")]

    # ── balance flags ──
    flags = []
    bs = P[best]["summary"]
    main_stat = lambda n: STATS[int(np.argmax([P[n]["summary"]["stat"][k] for k in STATS]))]
    fam_best = {}
    for n in elites:
        fam_best.setdefault(main_stat(n), n)
    rivals = [n for s, n in fam_best.items() if s != main_stat(best)]
    dom = None
    if rivals:
        r2 = rivals[0]
        d = paired(rc[best], rc[r2])
        dom = (r2, d)
        if d["lo"] > 0 and P[best]["summary"]["fitness"] > 1.15 * P[r2]["summary"]["fitness"]:
            flags.append(("Dominant stat path", f"The best {SL[main_stat(best)]}-first strategy beats the best strategy built on any other stat "
                          f"({SL[main_stat(r2)]}-first) by {d['diff']:+.1f} rounds per run (95% CI {d['lo']:+.1f} to {d['hi']:+.1f}).",
                          f"held-out seeds n={d['n']}"))
    cells = arch["elites"]
    stat_cells = {s: [e for e in cells if STATS[e["cell"][1]] == s] for s in STATS}
    for s in STATS:
        if not stat_cells[s]:
            flags.append(("Playstyle never viable", f"No strategy in the whole search ended with {SL[s]} as its main stat.", "archive"))
    # never bought
    spend_tot = {}
    for n in elites:
        for k, v in P[n]["summary"]["spendShare"].items():
            spend_tot[k] = max(spend_tot.get(k, 0), v)
    for k in ["value", "diameter", "duration", "speed", "tapRadius", "tapDuration", "special", "burn", "relic"]:
        if spend_tot.get(k, 0) < 0.01:
            flags.append(("Never bought", f"No verified elite spends even 1% of its coins on {k}.", "spend shares of all verified elites"))
    relic_any = {}
    for n in elites:
        for rid, c in P[n]["summary"]["relicCounts"].items():
            relic_any[rid] = max(relic_any.get(rid, 0), c)
    # runaway
    for n in [best, hint]:
        runs = P[n]["runs"]
        cap = np.mean([r["endReason"] == "ballCap" for r in runs])
        big = np.mean([any(x["earned"] > 50 * x["goal"] for x in r["perRound"]) for r in runs])
        if cap > 0.05 or big > 0.1:
            flags.append(("Runaway income", f"{n}: {pct(big)} of runs earn over 50× the quota in some round; {pct(cap)} reach 64 balls (runaway, scored {CAP} to {CAP + 1}, earlier = higher).",
                          f"held-out n={len(runs)}"))
    # bottlenecks
    bott = {}
    for n in [best, hint]:
        hz = hazard(P[n]["runs"])
        bott[n] = hz
        if len(hz) >= 4:
            med = np.median([h for _, h, _ in hz])
            for r, h, k in hz:
                if h >= 0.1 and h > 2 * max(med, 0.02):
                    flags.append(("Bottleneck round", f"{n}: {pct(h)} of runs that reach round {r} fail it (typical round: {pct(med)}).", f"{k} runs reached round {r}"))
    luck = luck_share([P[n] for n in elites])
    if luck and luck["seed"] > luck["policy"]:
        flags.append(("Luck outweighs strategy", f"Among the verified strategies, the seed explains {pct(luck['seed'])} of the spread in rounds cleared and the strategy {pct(luck['policy'])}.",
                      "two-way variance split, policies × held-out seeds"))
    hv = vs_hint[best]
    flags.append(("Hint bot vs best", f"Best strategy minus following the in-game hint: {hv['diff']:+.1f} rounds per run (95% CI {hv['lo']:+.1f} to {hv['hi']:+.1f}); the best strategy does better on {pct(hv['win'])} of seeds and worse on {pct(hv['loss'])}.",
                  f"held-out n={hv['n']}"))
    bank = np.mean([np.mean([sum(x["banked"] for x in r["perRound"]) for r in P[n]["runs"]]) for n in elites])
    abl_best = held["ablations"].get(best, {})
    if "never bank early" in abl_best and abl_best["never bank early"]["hi"] < 0:
        d = abl_best["never bank early"]
        flags.append(("Bank-early bonus matters", f"Turning off banking early costs the best strategy {d['diff']:+.1f} rounds per run (CI {d['lo']:+.1f} to {d['hi']:+.1f}). Banking pays the board-clear bonus on an uncleared board (Step A finding).",
                      "paired ablation, 150 held-out seeds"))

    # relics per build
    rt = held["relic_tests"]
    builds = rt["builds"]
    relic_rows = []
    relic_ids = sorted({k for n in builds for k in rt["effects"][n] if not k.startswith("(")})
    for rid in relic_ids:
        effs = [rt["effects"][n][rid] for n in builds]
        good = sum(e["lo"] > 0 for e in effs)
        bad = sum(e["hi"] < 0 for e in effs)
        if good >= max(2, 0.75 * len(builds)):
            cls = "must-take?"
        elif good >= 1:
            cls = "niche (good for some builds)"
        elif bad >= 0.75 * len(builds):
            cls = "dead pick?"
        else:
            cls = "neutral / unclear"
        relic_rows.append((rid, effs, good, bad, cls))
    for rid, effs, good, bad, cls in relic_rows:
        if cls == "must-take?":
            flags.append(("Relic may be a must-take", f"Forcing {rid} helps {good} of {len(builds)} builds (CI above zero).", f"paired, {rt['seeds']} held-out seeds per build"))
        if cls == "dead pick?":
            flags.append(("Relic may be a dead pick", f"Forcing {rid} hurts {bad} of {len(builds)} builds and helps none.", f"paired, {rt['seeds']} held-out seeds per build"))

    # tapper vs skilled
    sk = held.get("skilled", {})
    tapcmp = {}
    for n, runs in sk.items():
        tapcmp[n] = paired(rc[n], [r["rc"] for r in runs])

    # ── next experiments ──
    nexts = []
    if luck and luck["seed"] > 0.4:
        nexts.append("Luck is large: compare strategies on more seeds (raise --heldout) before acting on gaps under ~1 round.")
    if any(f[0] == "Runaway income" for f in flags):
        nexts.append("Runaway runs end at the 64-ball cap and count as 25 rounds. Rerun with a quota or chain-table proposal on a separate branch and re-verify the frozen archive (--verify-only) to see if the snowball stops.")
    if any(f[0].startswith("Relic") for f in flags):
        nexts.append("Re-test the flagged relics with more seeds and with builds made for them (search with the relic forced on).")
    if dom:
        nexts.append(f"Search again with the best {SL[main_stat(best)]}-first strategy's stat removed (e.g. base.{main_stat(best)} fixed at -6) to measure how far the next playstyle is behind.")
    nexts.append("Check the learned tapper's human limits (reaction 100 ms, ~1 mm scatter, 8 s patience). Findings that depend on very patient tapping may not hold for players.")
    nexts.append("Run the same archive on old economies (dev v1, chosen3) with --verify-only for a version comparison.")

    # ── HTML ──
    css = """body{font:14px/1.45 system-ui,Segoe UI,sans-serif;max-width:980px;margin:24px auto;padding:0 16px;color:#222}
h1{font-size:22px}h2{font-size:18px;margin-top:28px;border-bottom:1px solid #ddd;padding-bottom:4px}
table{border-collapse:collapse;margin:8px 0;font-size:13px}td,th{border:1px solid #ddd;padding:3px 7px;text-align:right}
th{background:#f4f4f4}td.l,th.l{text-align:left}.heat td{min-width:70px;text-align:center}.empty{color:#bbb}
.flag{background:#fff6e5;border-left:4px solid #efb118;padding:6px 10px;margin:6px 0}.ev{color:#777;font-size:12px}
.small{color:#666;font-size:12px}code{background:#f4f4f4;padding:1px 4px}"""
    H = [f"<!doctype html><html><head><meta charset='utf-8'><title>Strategy search report</title><style>{css}</style></head><body>"]
    H.append("<h1>Strategy search: shopping strategies on the v2 economy</h1>")
    H.append(f"<p class='small'>Economy fingerprint <code>{esc(held['fingerprint'])}</code> · tapper <code>{esc(held['tapper'])}</code> · "
             f"search: {arch['evals']} candidate strategies, {arch['wall_s'] / 3600:.1f} h, {len(cells)} playstyle cells filled · "
             f"held-out: {len(seeds)} seeds never used in the search · generated {esc(held['time'])}, no agent involved.</p>")
    H.append("<p class='small'>Score = rounds cleared per run (capped at 25; a run that reaches 64 balls counts as 25). "
             "The search maximizes 0.5·median + 0.5·10th percentile. The best-scoring play is not necessarily fun play: flags below are "
             "balance signals, not design goals.</p>")
    H.append("<h2>Balance flags</h2>")
    for t, msg, ev in flags:
        H.append(f"<div class='flag'><b>{esc(t)}.</b> {esc(msg)} <span class='ev'>Evidence: {esc(ev)}.</span></div>")
    H.append("<h2>Strategy comparison (held-out seeds)</h2><table><tr><th class='l'>strategy</th><th>median</th><th>p10</th><th>mean</th>"
             "<th>reach round 12</th><th>runaway</th><th>vs hint (rounds, 95% CI)</th><th>main stat</th><th>focus</th><th>ball spend</th><th>relics</th></tr>")
    for n in order:
        s = P[n]["summary"]
        v = vs_hint[n]
        H.append(f"<tr><td class='l'>{esc(n)}</td><td>{s['median']:.1f}</td><td>{s['p10']:.1f}</td><td>{s['mean']:.1f}</td><td>{pct(s['reach12'])}</td>"
                 f"<td>{pct(s['ballCap'])}</td><td>{v['diff']:+.1f} ({v['lo']:+.1f}..{v['hi']:+.1f})</td><td>{SL[main_stat(n)]}</td>"
                 f"<td>{s['focus']:.2f}</td><td>{pct(s['ballShare'])}</td><td>{s['relics']:.1f}</td></tr>")
    H.append("</table>")
    surv = [(n.replace("baseline ", ""), survival(P[n]["runs"])) for n in ([best] + elites[1:4] + [hint, "baseline builder", "baseline param-default"]) if n in P]
    H.append("<h2>Survival: share of runs still alive at each round</h2>" + line_chart(surv, "round", "share of runs alive", xmax=CAP))
    H.append("<h2>Distribution of rounds cleared</h2>" + hist_pair(rc[best], rc[hint], "best elite", "hint baseline"))
    H.append("<h2>Playstyle map (search)</h2><p class='small'>Best search score per focus level × main stat (over ball-spend and relic bins). Empty = no strategy found there.</p>")
    grid = [[None] * 4 for _ in range(5)]
    for e in cells:
        f, m = e["cell"][0], e["cell"][1]
        v = e["val"] if e.get("val") is not None else e["fitness"]
        grid[f][m] = v if grid[f][m] is None else max(grid[f][m], v)
    H.append(heat_grid(grid, FOCUS_L, [SL[s] for s in STATS]))
    grid2 = [[None] * 3 for _ in range(4)]
    for e in cells:
        b, r = e["cell"][2], e["cell"][3]
        v = e["val"] if e.get("val") is not None else e["fitness"]
        grid2[b][r] = v if grid2[b][r] is None else max(grid2[b][r], v)
    H.append(heat_grid(grid2, ["few balls", "some balls", "many balls", "ball-heavy"], ["0-1 relics", "2-5 relics", "6+ relics"]))
    if tapcmp:
        H.append("<h2>Learned tapper vs scripted skilled aim (same shopping, same seeds)</h2><table><tr><th class='l'>shopping</th><th>learned − skilled (rounds)</th><th>95% CI</th><th>learned better on</th></tr>")
        for n, d in tapcmp.items():
            H.append(f"<tr><td class='l'>{esc(n)}</td><td>{d['diff']:+.2f}</td><td>{d['lo']:+.2f}..{d['hi']:+.2f}</td><td>{pct(d['win'])}</td></tr>")
        H.append("</table>")
    H.append("<h2>Why the top strategies win: ablations</h2><p class='small'>Each row turns one habit off and replays the same 150 held-out seeds. Negative = the habit matters.</p>")
    for n, ab in held["ablations"].items():
        H.append(f"<p><b>{esc(n)}</b></p><table><tr><th class='l'>change</th><th>rounds per run</th><th>95% CI</th></tr>")
        for k, d in sorted(ab.items(), key=lambda kv: kv[1]["diff"]):
            H.append(f"<tr><td class='l'>{esc(k)}</td><td>{d['diff']:+.2f}</td><td>{d['lo']:+.2f}..{d['hi']:+.2f}</td></tr>")
        H.append("</table>")
    H.append("<h2>Relics judged per build</h2><p class='small'>For each build, the relic is taken whenever offered and affordable; "
             "the cell shows the change in rounds per run (paired). A relic only needs to be good for some builds; flags mark relics good for "
             "nearly every build (must-take?) or for none (dead pick?).</p><table><tr><th class='l'>relic</th>" +
             "".join(f"<th>{esc(P[n]['label'].split(' · ')[1])}<br><span class='small'>{esc(P[n]['label'].split(' · ')[0])}</span></th>" for n in builds) + "<th class='l'>verdict</th></tr>")
    for rid, effs, good, bad, cls in relic_rows:
        cellsx = "".join(f"<td style='color:{'#1a7f37' if e['lo'] > 0 else '#c0392b' if e['hi'] < 0 else '#555'}'>{e['diff']:+.1f}</td>" for e in effs)
        H.append(f"<tr><td class='l'>{esc(rid)}</td>{cellsx}<td class='l'>{esc(cls)}</td></tr>")
    nr = [rt["effects"][n].get("(no relics)") for n in builds]
    if all(nr):
        H.append("<tr><td class='l'><i>no relics at all</i></td>" + "".join(f"<td>{e['diff']:+.1f}</td>" for e in nr) + "<td></td></tr>")
    H.append("</table>")
    H.append("<h2>The best strategy in plain words</h2><ul>" + "".join(f"<li>{esc(x)}</li>" for x in plain_policy(names, P[best]["vec"])) + "</ul>")
    rep = held["representative"]
    H.append(f"<h2>A representative run (best strategy, the median held-out seed {rep['seed']})</h2>")
    H.append("<table><tr><th>round</th><th>quota</th><th>earned</th><th>÷ quota</th><th>balls</th><th>longest chain</th><th>bought</th></tr>")
    dec = {}
    for d in rep["run"].get("decisions") or []:
        dec.setdefault(d["r"], []).extend(d["acts"])
    for x in rep["run"]["perRound"]:
        acts = dec.get(x["round"], [])
        summ = {}
        for t in acts:
            k = t.split(".")[-1] if t.count(".") == 1 and not t.startswith("tap") else t.split(":")[0]
            summ[k] = summ.get(k, 0) + 1
        H.append(f"<tr><td>{x['round']}</td><td>{x['goal']:.0f}</td><td>{x['earned']:.0f}</td><td>{x['earned'] / max(1, x['goal']):.1f}</td>"
                 f"<td>{x['balls']}</td><td>{x['maxChain']}</td><td class='l'>{esc(', '.join(f'{k}×{v}' for k, v in summ.items()))}</td></tr>")
    H.append(f"</table><p class='small'>End: {esc(rep['run']['endReason'])} after {rep['run']['roundsCleared']} rounds cleared. "
             f"The hint baseline on the same seed: {held['representative_hint']['run']['roundsCleared']} rounds ({esc(held['representative_hint']['run']['endReason'])}).</p>")
    H.append("<details><summary>Full decision log</summary><pre>" + esc("\n".join(f"r{d['r']} {d['kind']:5} coins {d['coins']:>9} quota {d['goal']:>9.0f}: {' '.join(d['acts'])}"
                                                                                    for d in rep["run"].get("decisions") or [])) + "</pre></details>")
    H.append("<h2>Where runs fail (bottlenecks)</h2><table><tr><th>round</th>" + "".join(f"<th>{esc(n)}</th>" for n in bott) + "</tr>")
    for r in range(1, CAP + 1):
        row = [next(((h, k) for rr, h, k in bott[n] if rr == r), None) for n in bott]
        if all(v is None for v in row):
            continue
        H.append(f"<tr><td>{r}</td>" + "".join(f"<td>{pct(v[0])} <span class='small'>of {v[1]}</span></td>" if v else "<td></td>" for v in row) + "</tr>")
    H.append("</table>")
    if luck:
        H.append(f"<h2>Luck vs strategy</h2><p>Among the {len(elites)} verified strategies: seed (board and store luck) {pct(luck['seed'])} of the variance in rounds cleared, "
                 f"strategy {pct(luck['policy'])}, interaction and noise {pct(luck['rest'])}.</p>")
    H.append("<h2>Search progress</h2>" + line_chart([("cells filled ÷ 240", [(h["time"] / 3600, h["cells"] / 240) for h in arch["history"]]),
                                                       ("best score ÷ 25", [(h["time"] / 3600, h["best"] / 25) for h in arch["history"]])],
                                                      "hours", "share", xmax=max(0.01, arch["wall_s"] / 3600)))
    H.append("<h2>Recommended next experiments</h2><ul>" + "".join(f"<li>{esc(x)}</li>" for x in nexts) + "</ul>")
    H.append("<h2>Caveats</h2><ul><li>Search scores are optimistic (best of many noisy tries); every comparison above uses held-out seeds.</li>"
             "<li>The tapper is a trained model under assumed human limits; a different tapper can change which shopping wins.</li>"
             "<li>Runs that reach 64 balls stop there and count as 25 rounds cleared (the tapper sees at most 64 balls).</li>"
             "<li>Strongest is not the same as most fun.</li></ul></body></html>")
    with open(os.path.join(out_dir, "report.html"), "w", encoding="utf-8") as f:
        f.write("\n".join(H))

    # ── Markdown summary ──
    M = ["# Strategy search: short summary", "",
         f"Full report: `report.html` (same folder). Generated automatically from `{os.path.basename(a.run)}`; economy `{held['fingerprint']}`; "
         f"{arch['evals']} strategies tried in {arch['wall_s'] / 3600:.1f} h; every number below is from {len(seeds)} held-out seeds.", "",
         "## Top strategies", "", "| strategy | median rounds | worst 10% | reach round 12 | vs following the hint |", "|---|---|---|---|---|"]
    for n in order[:6] + ([hint] if hint not in order[:6] else []):
        s, v = P[n]["summary"], vs_hint[n]
        M.append(f"| {n} | {s['median']:.1f} | {s['p10']:.1f} | {pct(s['reach12'])} | {v['diff']:+.1f} ({v['lo']:+.1f} to {v['hi']:+.1f}) |")
    M += ["", "## What the best strategy does", ""] + [f"- {x}" for x in plain_policy(names, P[best]["vec"])]
    if held["ablations"].get(best):
        top = sorted(held["ablations"][best].items(), key=lambda kv: kv[1]["diff"])[:4]
        M += ["", "Habits it depends on most (rounds lost when turned off): " + "; ".join(f"{k} {d['diff']:+.1f}" for k, d in top) + "."]
    M += ["", "## Balance flags (your call; nothing was changed)", ""] + [f"- **{t}.** {m}" for t, m, _ in flags]
    M += ["", "## Relics by build", ""]
    for rid, effs, good, bad, cls in relic_rows:
        M.append(f"- {rid}: {cls} (helps {good}, hurts {bad} of {len(builds)} builds)")
    if tapcmp:
        M += ["", "## Learned tapper vs skilled bot in full runs", ""]
        for n, d in tapcmp.items():
            M.append(f"- {n}: {d['diff']:+.2f} rounds per run (95% CI {d['lo']:+.2f} to {d['hi']:+.2f})")
    M += ["", "## Suggested next experiments", ""] + [f"- {x}" for x in nexts]
    with open(os.path.join(out_dir, "summary.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(M) + "\n")
    print(f"wrote {os.path.join(out_dir, 'report.html')} and summary.md")


if __name__ == "__main__":
    main()
