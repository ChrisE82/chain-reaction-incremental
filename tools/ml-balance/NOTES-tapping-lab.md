# ml-balance, tapping lab: RL learns how to tap

Branch `dev-ml-balance`. Results of the run are in `tools/ml-balance/runs/tap-v2/report/` (not committed; `runs/` is gitignored, regenerate with the commands below).

## What it is

One tap policy, trained by PPO on the GPU, that plays a single round on a fixed build (no shop). Every episode gets a random build: 6–48 balls and Size/Hold/Speed levels 0–10, either the same for all colors, different per color, or one specialized color. The build is visible to the policy only the way a player sees it (ball sizes, hold times, speeds on screen), so one model covers every mix.

Human limits (CLI overridable, `--limits '{...}'`):

| limit | value | why |
|---|---|---|
| decisions | 30 per second (`decisionFrames` 2) | mobile frame rate; a person cannot act every 16 ms |
| reaction delay | 100 ms (`reactionFrames` 6) | the tap lands after the decision while the board keeps moving, so the policy must lead moving balls |
| tap position noise | σ 2.0 screen units (`tapNoise`, `noiseScreen`) | about one ball radius (2.4) on the base arena, ~1 mm on a phone; scaled with arena size, since a bigger arena is drawn smaller |
| patience | 8 s per tap (`maxWaitFrames` 480) | after 8 s of waiting with a tap available, waiting is no longer allowed |

The scripted aims in the comparison get the same reaction delay and noise. Note: `skilled` and `patient` pick their moment by simulating the board 6 s ahead (exact future), `planner-lite` plays candidate taps to the end; the learned tapper only sees the current board plus a straight-line 0.5 s / 1 s projection of each ball.

## Files

| file | what |
|---|---|
| `tapenv.js` (extended) | random board mixes (`sampler`), evaluation job queues (`jobs`), binary IPC, screen-scaled noise, patience limit, look-ahead features. Observation now 16 globals + 64 × 20 per ball. |
| `rl/envpool.py` | 22 Node env servers stepped in parallel from Python |
| `rl/model.py` | set transformer over balls (order-free); action = wait 1/2/4/8/16 steps, refresh, or tap aimed at ball j plus a learned 2-d offset |
| `rl/train_tap.py` | PPO, atomic checkpoint every 5 min, hourly snapshots, `--resume`, CSV log |
| `rl/eval_tap.py` | held-out boards (seeds < 1,000,000; training uses ≥ 1,000,000), paired against scripted aims, ablations |
| `rl/report_tap.py` | self-contained HTML + Markdown report |
| `eval-aims.mjs`, `upgrade-costs.mjs` | scripted baselines on job lists; Size/Hold/Speed prices from the game's `colorUpgradeCost` |
| `py.mjs` | runs a script with the venv Python on any OS |

## Commands

```
python -m venv tools/ml-balance/.venv
tools/ml-balance/.venv/Scripts/python -m pip install numpy torch --index-url https://download.pytorch.org/whl/cu130   (CUDA 13 build; RTX 50 needs sm_120)
npm run ml:tap-train -- --run tools/ml-balance/runs/tap-v2 --hours 3.5
npm run ml:tap-train -- --run tools/ml-balance/runs/tap-v2 --hours 2 --resume
npm run ml:tap-eval -- --run tools/ml-balance/runs/tap-v2          (≈ 10 min)
npm run ml:tap-report -- --run tools/ml-balance/runs/tap-v2
```

## Decisions

- **PPO over a pointer action.** Taps aim at a ball plus an offset rather than at raw coordinates: the policy points at the board and learns to lead or tap between balls. PPO because the episode is short (one round), the action space mixes discrete and continuous parts, and it runs batched on the GPU.
- **Reward = log(1 + coins this round)**, paid out as it accrues. Coins per round range over ~1,000× across builds (the chain bonus is exponential); raw coins would let 48-ball high-level boards drive all learning. The log objective counts a 10% gain the same on every build. Evaluation reports both raw totals and the per-board (geometric) comparison.
- **One model for all builds** (Chris's choice), random builds per episode, no staged curriculum: the uniform mix already contains easy and hard boards.
- **Sampled actions in evaluation** (seeded), as trained. Greedy argmax waited forever on some boards in the first test.
- **Bank early off** (no quota on the board).

## Attempts

| run | change | outcome |
|---|---|---|
| tap-v1 | 60 s hard cut-off per round | unstable: the policy learned to wait longer and longer, crossed the cut-off on most rounds (truncation 80% at update 200), recovered later. Stopped after 16M decisions; evaluated at update 268: −84% vs skilled on a typical board. Checkpoint kept, incompatible with the v2 observation. |
| tap-v2 | per-tap patience (waiting masked after 8 s) instead of the cliff; 0.5 s / 1 s look-ahead features; lr 2e-4 | stable; at 7M decisions −12% vs skilled on a typical board; plateaued at 98M decisions (2.0 h wall, ~13.5k decisions/s on 22 env servers + GPU). Final policy: update 2173. |

## Results (tap-v2, update 2173, `reports/tapping-lab-v2/`)

Short version for Chris: `TAPPING-LAB-SUMMARY.md`. Evaluation: `npm run ml:tap-eval` with 30 held-out boards per grid build (4 ball counts × 4³ levels) + 600 mixed builds = 8,280 rounds per tapper, planner-lite on a 248-round subset, ablations on 2,760 rounds. Took about 2 minutes.

- Learned vs skilled: +106% typical board (CI +101 to +112%), +249% total coins, wins 73% of boards. vs patient +273%. vs planner-lite −57%.
- Ablations: no refresh −66%, no waiting −34% (typical board).
- Behavior: tap → refresh → tap → refresh → tap → refresh → tap, tap, tap; ~4 s wait per tap (longer for slow balls); taps placed in the balls' path.
- Synergy small at 6–12 balls, large at 24–48 (Hold × Speed ×2.2 / ×17). Best next upgrade per coin: Size on small boards, Speed on big boards (18–20 of 27 builds).
- Scripted skilled bot rates Speed negative at 6–12 balls; learned tapper rates it among the best.

Reproducibility: board seeds fixed; learned-policy actions are sampled with torch seed 777 on a fixed job order (same server count needed for identical numbers; GPU kernels may add tiny nondeterminism). Bootstrap uses numpy seed 12345, 2,000 resamples.

Not covered: relics, special balls, Value levels, mixed per-color levels in the map, bank early.
