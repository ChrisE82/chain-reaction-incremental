# Strategy search: notes (stopped early, status partial)

The search was stopped after 62 minutes because Chris changed two rules that the tapper depends on:
- Refreshing during a chain is an exploit. A refresh should only be allowed when a tap is allowed.
- Good human tapping includes waiting 30 s or more, so the 8 s patience limit is too low.

The tapper and the search results below were both made under the old rules. Treat them as preliminary. The code is reusable as is.

## What was built (all committed on dev-ml-balance)

| file | what it does |
|---|---|
| `runenv.js`, `runenv-server.mjs` | Full runs (shop + economy) where an outside agent taps. A shopping policy makes every purchase, store pick, burn and bank-early decision. The tapper sees the same observation and actions as TapEnv, with the economy globals neutralized (coins ÷ quota 0, round 1, banking off) because the tapper never trained with them. Runs end on a missed quota, after 25 rounds, or at 64 balls (`endReason: 'ballCap'`, a runaway; the tapper observes at most 64 balls). The job queue can be topped up while it runs. Each step returns the tapper reward (log of the coins earned this round) and a round-boundary flag, which fine-tuning uses. |
| `shop-policy.js` | A readable shopping policy with 38 numbers: a base preference per option type, cost, color focus, hint, stat mix, balls-owned, save-vs-buy, mid-round reserve, store keep, a weight per relic plus a relic cost term, a weight per special plus a special cost term, burn and bank-early. `describeRun` gives the playstyle descriptors. |
| `eval-runs.mjs`, `rl/scripted.py` | The same full runs with a scripted aim (skilled, patient, planner-lite) across 26 processes. |
| `rl/runpool.py` | Python pool of RunEnv servers. A job backlog feeds idle envs, there is one batched GPU tapper pass per step, and sampling is seeded. Roughly 16–23 full runs/s with 22×48 envs. |
| `rl/train_tap_run.py` | PPO fine-tuning of a tap policy on full-run boards (`npm run ml:tap-train-run`). |
| `rl/tapcheck.py` | Which tapper to use: tappers vs the scripted skilled aim in full runs, on paired held-out seeds. |
| `rl/search.py` | CMA-ME search (`npm run ml:search`): 1 optimizing and 5 improvement CMA-ES emitters (pycma) feed a MAP-Elites archive. The archive is focus 5 × main stat 4 × ball-spend 4 × relics 3 = 240 cells. Generations are scored asynchronously on rotating seeds. Elites are re-scored on 48 fixed validation seeds. It checkpoints atomically every 5 min (`search.pkl`, `archive.json`), and `--resume` continues, including in-flight generations. A quick parity check runs before start, and it refuses to run on a mismatch or if the economy fingerprint changed since the run began. At the end it runs the held-out verification (`heldout.json`). |
| `rl/report.py` | `npm run ml:report -- --run <dir>` writes `report/report.html` (self-contained, inline SVG) and `report/summary.md` from archive.json and heldout.json. It covers strategy comparison, survival curves, distributions, the playstyle map, learned vs skilled tapper, ablations, relics per build (must-take / niche / dead), a representative median-seed decision log, bottlenecks, luck share, automatic flags and next experiments. |
| `rl/stats.py` | Paired bootstrap CIs. |
| `parity.mjs` | New `--status <path>`, so the quick gate doesn't overwrite the full 150-run record. |

Score: rounds cleared per run, capped at 25 (a run that reaches 64 balls counts as 25). Fitness = 0.5·median + 0.5·p10 + 0.05·mean log10(earned ÷ quota).

Seeds:
- Held-out: 100,000 + i·1,999 (never searched).
- Validation: 900,000 + 13i.
- Search: from 2,000,000.
- Tapper fine-tune runs: from 1,000,000 + launch·50M.

## The fine-tuned tapper (made under the old rules)

- Lives in `tools/ml-balance/runs/tap-run/` (gitignored). `policy.pt` is update 1652, `checkpoint.pt` holds the optimizer and RNG, and `log.csv` and `../tap-run.out` hold the logs.
- Started from `runs/tap-v2/policy.pt` (update 2173) and trained with the same human limits as tap-v2: decisionFrames 2, reactionFrames 6, tapNoise 2 (screen units), maxWaitFrames 480 (8 s patience).
- Command: `node tools/ml-balance/py.mjs rl/train_tap_run.py --run tools/ml-balance/runs/tap-run --hours 1.25`. It crashed once at 19 min on an int64 overflow in its log (fixed), then resumed with `--resume --hours 0.95`.
- Ran 55.9M decisions in 1.26 h at about 12.5k/s, on 22 servers × 48 envs.
- PPO settings: lr 1e-4, entropy 0.005, γ 0.999, λ 0.95, clip 0.2, 3 epochs, minibatch 8192, 32-step rollouts.
- Reward is log(1 + coins earned this round), and a round boundary ends the GAE trace.
- Training data was full runs with mixed shopping: 25% hint, 15% builder, 10% random, and 50% param policies at default + N(0, 1) noise.
- Why fine-tune: tap-v2 never saw relics, specials, Value levels, mid-round purchases or the early-game boards. On fixed 6-ball, level-0 boards it earns 30% less than the scripted skilled aim (lab eval: mean 780 vs 1,116 coins).
- Result, from `rl/tapcheck.py` on 300 held-out seeds, rounds cleared, paired with the scripted skilled aim, saved to `runs/tapcheck.json`:

| shopping | tap-v2 vs skilled | tap-run vs skilled |
|---|---|---|
| hint | −0.12 (−0.85..+0.63) | **+2.16 (+1.26..+3.06)** |
| builder | −0.80 (−1.28..−0.35) | **+1.06 (+0.54..+1.58)** |
| param-default | −0.77 (−1.34..−0.18) | **+2.18 (+1.55..+2.84)** |

**The tapping lab's +106% does not carry over to full runs.** The lab result comes from the large boards. Full runs are decided early, on small boards, where tap-v2 is weaker than the scripted aim. A replacement tapper must be judged with `tapcheck.py`, not only with the fixed-board lab.

## Results so far (preliminary; old refresh rule, 8 s patience)

Search run `runs/search-v1` (gitignored): 62 min, 3,312 candidates, 233 of 240 cells filled, 206 elites validated on 48 seeds. The verification pass and report were not run.

- **The score saturates because of runaway income.** Many very different strategies reach the 64-ball cap on most validation seeds:
  - The median elite reaches the cap on 36% of seeds, and the top 10% of elites on 84%.
  - Every main stat (Value, Size, Hold, Speed) has an elite at the maximum validation score of 25.2.
  - With the snowball in place, the objective cannot tell strategies apart at the top. Before the next search, decide whether to raise or remove the 64-ball cap. That needs a tapper observation over 64 balls, or a coarser runaway score such as rounds to reach N balls, or the earned ÷ quota growth rate.
- Hold-first cells score lowest: median validation score 12.8, against 15.7–16.9 for Value, Size and Speed.
- Following the hint with the fine-tuned tapper: median 10 rounds, 10th percentile 4 (tapcheck, 300 seeds).

## How to restart on a new tapper

1. Apply Chris's rule changes. Refresh is allowed only when a tap is allowed, which is a game rule (`canRefresh` in main.js and engine.js), so it needs his OK as a game change. Raise patience with `maxWaitFrames`, for example 1800 for 30 s or more. Re-run `npm run ml:parity` (the full 150-run gate) because the fingerprint will change.
2. Retrain the tapper from scratch on fixed boards (`npm run ml:tap-train -- --run tools/ml-balance/runs/tap-v3 --hours N --limits '{"maxWaitFrames":1800}'`). Then fine-tune on full runs:
   `npm run ml:tap-train-run -- --init tools/ml-balance/runs/tap-v3/policy.pt --run tools/ml-balance/runs/tap-run-v3 --hours 1.25`
   `train_tap_run.py` takes its limits from the init policy's config. Note that `observe` global 14 (elapsed / 3600 frames) saturates past 60 s, so check rounds longer than 60 s.
3. Check it: `node tools/ml-balance/py.mjs rl/tapcheck.py --tappers tools/ml-balance/runs/tap-run-v3/policy.pt --out tools/ml-balance/runs/tapcheck-v3.json`. It should beat the skilled aim in full runs.
4. Search: `npm run ml:search -- --run tools/ml-balance/runs/search-v2 --hours 3 --val-min 45 --tapper tools/ml-balance/runs/tap-run-v3/policy.pt`. Interrupt at any time and continue with `--resume`. This includes about 30–45 min of held-out verification at the end. `--no-verify` skips it, and `--verify-only` runs it alone.
5. `npm run ml:report -- --run tools/ml-balance/runs/search-v2`.

Old `search-v1` cannot be resumed under a new economy fingerprint, by design. Its frozen archive can be re-scored with `--verify-only`, which prints a note and verifies on the new economy.

## Not done

- Held-out verification, ablations, relic-per-build tests and the report for a full search. The pipeline ran end to end only on a tiny smoke run (6 seeds), so the numbers in that smoke report mean nothing.
- Runaway handling beyond the 64-ball cap (see above).
- Resume is functional but not bit-identical: tapper sampling depends on batch composition.
- Version comparison (v1, chosen3) and regression mode.
