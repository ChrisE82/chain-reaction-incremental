# Tapper v3: refresh fix, longer patience, chain-planning inputs

## Rule change (Chris, 2026-12-06)
- Refresh is allowed only when a tap is allowed: no refresh during a chain, while balls animate, or during the refill lock.
- Game commit `0b2b146` (src/main.js only) can be cherry-picked onto dev-ui-rebuild by itself. The refresh button is disabled whenever a tap would be refused.
- Sim: `engine.js canRefresh = canTap && refreshesLeft > 0`.
- Full parity after the fix: 150/150 runs exact, now including 47 rejected refreshes (skilled-chaos tries to refresh mid-chain). Fingerprint `db6ee12be0067f7b`.

## What changed for the tapper
| change | why |
|---|---|
| Patience 8 s → 40 s per tap (`maxWaitFrames 2400`) | Chris times taps for 30+ s. |
| New global 16: elapsed round time, log scale (up to 10 min) | Global 14 (elapsed / 60 s) passes 1 after a minute; kept unchanged so older policies still read what they trained on. |
| Per-ball look-ahead at 2 s and 4 s (with wall bounces), added to 0.5 s and 1 s | Chris: good taps plan the chain, so balls head into holds. A blast grows and holds for 1–4 s, so the policy needs to see where balls will be over that window. Pairwise "time to reach another ball's blast" was not added; the attention layers can compare trajectories, and it keeps the observation at 1,553 numbers. |
| Sampler `pEarly 0.4`: 40% of training boards have 6–14 balls and levels 0–3 | Full runs are decided in the early rounds, where tap-v2 was weaker than the scripted bot. |
| Trained from scratch, not warm-started from tap-v2 | The observation shape changed, and tap-v2's main habit (refresh mid-chain) is now illegal. A fresh policy avoids inheriting a low-entropy habit built on the old rule. |
| Policies store `obs_layout`; older ones read a prefix of the observation | tap-v2 and tap-run still load and run for comparisons. |

## Chain-planning diagnostic
The engine counts what set each ball off: the tap circle or a ball's blast, and whether that blast was still growing or already at full size (holding). A ball set off by a holding blast moved into it after it stopped growing, which is what a planned chain looks like. Reported in the tapping-lab report, section 6, for every tapper.

Caveat: a Spark blast drifts, so for Spark the blast may have moved onto the ball rather than the ball into the blast.

## Unattended pipeline (`rl/overnight.py`)
`node tools/ml-balance/py.mjs rl/overnight.py` runs, or after any restart continues:
1. tap-v3 on fixed boards in 1-hour chunks until 7 h total or plateau (gain < 0.03 mean log coins per hour).
2. tap-run-v3 fine-tune on full runs from tap-v3, until 3 h or plateau (gain < 0.05 rounds cleared per hour).
3. tapcheck on 300 held-out seeds: tap-run-v3, tap-v3 and old tap-run vs scripted skilled → `runs/tapcheck-v3.json`.
4. Lab eval of tap-v3, plus tap-v2 re-evaluated under the new refresh rule (its own 8 s patience) for the chain-planning comparison.
5. Report → `runs/tap-v3/report/`.

State and logs are in `runs/overnight-v3/` (`state.json`, `overnight.log`, one `.out` per stage). The script is launched detached through `Win32_Process.Create`, so it survives the agent session ending. It asks Windows not to idle-sleep while it runs (`SetThreadExecutionState`, released when it exits). After a reboot it does not restart on its own. Rerun the command above to continue from the checkpoints.

## First training block (2026-12-06, 2.0 h of training)
Hourly mean log coins: 8.60, 9.15, 9.22 (partial hour). The overnight run continues from update 2200.

## Overnight run (2026-12-09)
- tap-v3: 4 more 1-hour chunks, 6.0 h total, 277M decisions. Hourly mean log coins 8.60, 9.15, 9.31, 9.40, 9.49, 9.50 (plateau rule: +0.014 < 0.03).
- tap-run-v3: 3 h from tap-v3 (cap reached). Full runs.
- tapcheck (300 held-out seeds, rounds cleared vs scripted skilled): tap-run-v3 +5.86 hint / +0.74 builder / +5.60 param; tap-v3 +3.88 / +0.27 / +3.79; old tap-run +2.16 / +1.06 / +2.18. Copy in reports/tapping-lab-v3/tapcheck-v3.json.
- Lab eval (tap-v3): +240% typical board vs skilled; chain planning 52% holding-blast triggers (skilled 43%, patient 27%, planner-lite 54%, tap-v2 52%).
- Failure: the report step crashed on a syntax error I introduced (a literal newline inside a string in report_tap.py, written by a patch script). Training and evals were unaffected. Fixed and re-ran only the report (overnight.py skips finished stages).
- Not done: earnings map for tap-run-v3 (the lab report uses tap-v3, the fixed-board tapper).
