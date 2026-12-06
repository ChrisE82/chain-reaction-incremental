# ml-balance, Step A: faithful sim, parity gate, tap-level env

Branch `dev-ml-balance` (cut from `dev-ui-rebuild` 23bbcd4). Node 24, Windows, i7-14700F (28 threads).

## Summary

- **The sim now matches the shipped v2 game exactly.** 150 runs (50 seeds × 3 bots, up to 12 rounds) replayed in the real game: every action and every coin total agree, including mid-round purchases, store picks, relics, burns, banking early and refreshes during a chain.
- **Two learner interfaces:** a macro API (`runEpisode`, the shopping decisions) and a tap-level env (`TapEnv`, observe/act per decision, batched, with a stdin/stdout server and a Python client) for RL on tapping.
- **Runaway income is real but seed-dependent.** With a skilled tapper and the in-game hint as shopper, median income is 5–7× the quota through round 9, but the top 10% of runs earn 50–120× the quota, and one run owned 3,134 balls by round 17. Chain bonus is 95–100% of income from round 4 on. Details below.
- **Possible exploit found while porting:** banking early pays a board-clear bonus on a board that was not cleared. Details below. Not changed (design decision for Chris).

## What changed in the game code (behavior-neutral, on this branch only)

| file | change | why |
|---|---|---|
| `src/rules.js` (new) | Pure rules moved out of `main.js`: arena scale, ball count, live ball stats, chain-end bonus, clear bonus, relic tier odds, store offer generation, store prices, the hint (`expectedTapPayout`, `findSuggestedColorUpgrade`). Code copied verbatim, made to take state as a parameter. | The game and the sim now run the same code for every rule except the frame loop, so economy edits reach the sim automatically. |
| `src/store.js` | `colorUpgradeCost(…, st = state)`: optional state parameter. | It read the module's own state, so the old sim priced upgrades wrong. |
| `src/main.js` | Calls `rules.js`. Canvas tap handler body moved into `playerTap(x, y)`. Store card handlers moved into named actions (same checks). A test hook `window.__crTest` inside `if (import.meta.env.DEV)`. | Lets the parity check drive the real game through the same functions the buttons call. The hook is absent from the production build (`vite build`, checked: 0 matches for `__crTest` in `dist/`). |

No economy values changed. `vite build` passes. Parity (below) runs against the refactored game; the refactored functions are line-for-line copies of the originals.

## Engine (`tools/ml-balance/engine.js`)

Frame-exact port of `main.js` `update()`/`triggerBall()`/`endChain()`/refills/rounds/refresh/bank early, plus Spark drift. Timing matches the game exactly: a clock advancing 1000/60 per frame with `dt = now − lastTime` (same float rounding), the 1.2 s round-end timer, and the arena-size lerp every frame including between rounds. Convention: 60 frames pass between opening the store and pressing Continue (`STORE_DWELL_FRAMES`); this decides how far the arena has resized at the next round start, and parity uses the same.

All v2 items from the plan are in: per-color upgrade prices, `relicBucket`/`applyRelicStats`, rarity odds, quota-indexed store prices, duplicate special pricing, √(n/12) arena + Cramped, alternating buy order + Orders (skip colors, ×1.5), Crowd's free balls, Catalyst, Spark drift.

## Parity gate (`npm run ml:parity`)

Plays sim runs with a trace of every action, then replays them in the real game (Vite dev server + headless Chromium via Playwright, fake clock and fake `setTimeout`) through `window.__crTest`. After every action it compares accepted/rejected and coins; at each store it compares the offers; at a failed round it checks the game shows "Run over". Writes `parity-status.json` with the economy fingerprint (`fingerprint.mjs`: hash of `main.js`, `rules.js`, `store.js`, `relics.js`, `rng.js`, `config.js`, `balance.live.json`, `engine.js`).

Result on this commit (fingerprint `bdb7f10d1801c09f`, `parity-status.json`): **150/150 runs exact, 17,231 actions, 1,144 rounds, about 3 min with 14 parallel pages.** No frame errors in the game. Coverage of accepted actions: 6,507 taps, 1,259 refreshes, 985 balls, 4,287 mid-round and 1,244 store upgrades, 362 relics (all 14 relics, 6–41 each), 187 special balls (all 5 types), 33 burns, 123 bank-early, 100 tap upgrades, 994 Continues. Only 6 rejected actions were exercised (refreshes), so the rejection paths are lightly tested. Bots: `patient/none`, `skilled/hint`, `skilled-chaos/random` (random taps and timing a quarter of the time, refreshes mid-chain, random buys, burns, banking early).

Use `--seeds 5 --rounds 4` (~10 s) as the quick gate before a training job.

## Determinism and speed (`npm run ml:bench`)

| | runs/s | rounds/s | note |
|---|---|---|---|
| patient/hint, 1 thread | 20.1 | 153 | rerun identical: yes |
| skilled/hint, 1 thread | 8.6 | 101 | rerun identical: yes |
| planner-lite/hint, 1 thread | 0.09 | 1.4 | rerun identical: yes (plays every candidate out) |
| skilled/hint, 24 processes, seeds from 50000 | 63.5 | 615 | 480 runs in 7.6 s |
| skilled/hint, 24 processes, seeds from 60000 | 5.3 | 52 | one run took 87 s: it reached 3,134 balls |

Throughput scales about 7.5× across 24 processes on normal runs. Runaway runs dominate wall time because the sim's cost per frame grows with the ball count (the scripted aims are O(balls²) per look-ahead step). Step B should cap episodes by wall time or ball count and record the cap as a finding, not drop the run silently.

## Runaway-income check (`npm run ml:bench -- --income --runs 40 --maxRounds 14`)

skilled aim + hint shopper, 40 runs, earned in a round ÷ that round's quota:

| round | quota | runs reaching | p10 | median | p90 | max | from chain bonus |
|---|---|---|---|---|---|---|---|
| 1 | 200 | 40 | 3.9 | 6.7 | 10.7 | 11.6 | 75% |
| 4 | 650 | 38 | 1.1 | 5.7 | 20.8 | 242 | 95% |
| 7 | 1,700 | 34 | 1.2 | 6.7 | 60.9 | 1,623 | 99% |
| 8 | 2,380 | 32 | 0.8 | 7.0 | 67.1 | 6,679 | 100% |
| 10 | 4,665 | 26 | 0.3 | 2.5 | 36.9 | 3,058 | 100% |
| 12 | 9,143 | 16 | 0.4 | 5.2 | 43.7 | 125 | 98% |
| 14 | 23,852 | 7 | 0.1 | 2.1 | 22.5 | 22.5 | 98% |

Rounds cleared: p10 4, median 9, p90 14 (cap). Failures are spread from round 2 to 14.

Reading: the chain table grows ×1.25 per ball past 10, and ball prices also grow ×1.25 per ball. Once a board chains fully, each ball bought raises income by about the same factor as its price, so a run that gets there can keep buying balls with no limit (seed 38181356: 3,134 balls by round 17). Runs that do not get there fall behind the ×1.4 quotas. The outcome is very spread out for the same play, which suggests luck of the board decides a lot. Step B should measure that luck share properly; this is a first look with one bot.

## Possible exploit: bank early pays a clear bonus

`endRoundEarly()` shrinks the remaining balls without setting `_forceShrankBalls`, and the board-clear check then pays the clear bonus (×3–5 of this cycle's pop coins) as if the board had been cleared. A player who taps, then banks, gets that bonus; the normal last tap does not (its forced shrink sets the flag). The sim reproduces this exactly (parity covers it) and records it as `bankBonus` per round. Whether it is intended is Chris's call.

Also allowed by the game and reproduced: refreshing while a chain is still running (the tap circle can then hit the new board in the same chain), and buying an upgrade mid-chain (balls already exploding change size).

## Macro API (`episode.js`, `policies.js`, `aims.js`)

```js
runEpisode({ seed, aim, policy, maxRounds = 25, fps = 60, trace = false })
  → { seed, roundsCleared, perRound[], decisions[], actions?, final }
```
`perRound`: goal, passed, earned and its split (pops / chain bonus / clear bonus / bank bonus), spent mid-round and in store, taps, refreshes, clears, chain lengths, ball count, frames. `decisions`: every decision point with what was bought.

A policy has `mid(sim)` (called before each tap, returns one action or null, repeatedly) and `store(sim)` (in the store). Actions: `ball`, `upgrade {color, stat}`, `tapUp {stat}`, `bank`, `special {idx}`, `relic {idx}`, `burn {color, ballType}`. Engine functions validate every action with the game's own rules (store buys must leave the quota covered; only colors you own can be upgraded; the store has no ball button).

Baselines: aims `patient`, `skilled`, `planner-lite` (superhuman ceiling), `chaos`, `skilled-chaos`; policies `none`, `hint` (follows the in-game hint ring), `builder`, `random`.

## Tap-level env (`tapenv.js`, `tapenv-server.mjs`, `tapenv_client.py`)

For RL on tapping. One env is one fixed board played round after round, **no shop or economy**.

**Board config** (`createBoard`):
```jsonc
{ "seed": 1, "ballCount": 12,                      // or "balls": {"violet": 3, "red": 2, …}
  "specials": {"red": ["spark"]},
  "levels": {"all": {"diameter": 2}, "violet": {"value": 1, "duration": 3, "speed": 1}},
  "relics": ["glass"], "tap": {"radiusLevel": 0, "durationLevel": 0},
  "taps": 6, "refreshes": 3, "goal": null, "round": 1, "fps": 60 }
```
`ballCount` assigns balls in the game's buy order. Relic stat effects apply; Crowd adds no balls here (list the balls you want). `goal: null` disables banking. Each round is a new board from the same seed sequence as a run; `sameBoard: true` replays one board every round.

**Env options:** `rounds` per episode; `limits`:

| limit | default | meaning |
|---|---|---|
| `decisionFrames` | 2 | frames per decision (2 = 30 decisions/s); also the unit of `wait` |
| `reactionFrames` | 0 | a tap lands this many frames after it is chosen (board keeps moving) |
| `tapNoise` | 0 | gaussian σ of tap position, world units (ball radius 2.4, base tap radius 9.6) |
| `autoSettle` | true | skip frames while no tap is possible (refill lock, chain running). With `false` the agent also decides during chains (e.g. refresh mid-chain) |

Taps during the refill lock or a running chain are refused exactly as the game refuses them (`info.invalid`, no tap used, time passes).

**Actions:** `{type:'tap', x, y}` with x, y in 0..1 of the current arena · `{type:'wait', k}` (k × decisionFrames) · `{type:'refresh'}` · `{type:'bank'}`. Server encoding: `[kind, x, y, k]`, kind 0 wait · 1 tap · 2 refresh · 3 bank.

**Reward:** coins earned since the last step. When the taps are used up the round is played out (last chain, clear bonus, round-end timer) inside that step. `info.round` = per-round breakdown `{earned, popCoins, chainBonusCoins, clearBonusCoins, bankBonus, taps, refreshes, clears, pops, chains[], frames, banked}`; `info.episode` = all rounds at done.

**Observation:** `Float32Array(1038)` = 14 globals + 64 ball slots × 16 (slots in board order; unused slots all zero; boards over 64 balls are truncated).

| globals | |
|---|---|
| 0 | taps left / 6 |
| 1 | refreshes left / 3 |
| 2 | coins ÷ goal (capped at 4; 0 when no goal) |
| 3 | log10(1 + coins) / 6 |
| 4 | round / 25 |
| 5–7 | can tap, can refresh, can bank (0/1) |
| 8 | refill lock ms / 700 |
| 9–10 | arena width / 267, height / 150 |
| 11 | tap radius / arena width |
| 12 | tap hold ms / 1000 |
| 13 | current chain length / 32 |

| per ball | |
|---|---|
| 0 | slot used |
| 1–2 | x / arena width, y / arena height |
| 3–4 | velocity in arena widths/heights per second |
| 5 | current blast radius / arena width |
| 6 | max blast radius / arena width |
| 7 | hold ms / 1000 |
| 8 | coin value / 100 |
| 9 | can be triggered now (idle and spawned in) |
| 10 | state: 0 idle, 0.25 growing, 0.5 holding, 0.75 shrinking, 1 gone |
| 11 | progress through the current state 0..1 |
| 12 | color index / 5 (violet, blue, green, yellow, orange, red) |
| 13 | ball type / 5 (normal, dense, nova, anchor, spark, fuse) |
| 14 | grow ms / 1000 |
| 15 | drifting (Spark blast moving) |

**Batching and IPC:** `TapEnvBatch(n, opts)` steps n envs in one process with auto-reset and flat `Float32Array(n × 1038)`. `tapenv-server.mjs` (`npm run ml:tapenv`) exposes it as NDJSON on stdin/stdout (observations as base64 float32). `tapenv_client.py` is a numpy-only client a PyTorch PPO learner can wrap; start one server per core for parallelism.

Measured: deterministic (same seed and actions → identical rewards), reward sum equals the round breakdown. In-process, random agent: 267k env steps/s with 6 balls, 116k with 24, 67k with 48 (one core). Over IPC from Python: 28.7k env steps/s per server with 64 envs (12 balls).

**Fixed-board baselines** (`npm run ml:board -- --balls 6,12,24 --aims patient,skilled --rounds 20`), base levels, no relics:

| balls | aim | mean coins/round | pops | chain bonus | clear bonus | longest chain |
|---|---|---|---|---|---|---|
| 6 | patient | 1,146 | 13% | 63% | 23% | 3.5 |
| 6 | skilled | 1,129 | 14% | 70% | 16% | 3.6 |
| 12 | patient | 1,143 | 14% | 79% | 7% | 3.9 |
| 12 | skilled | 1,631 | 11% | 79% | 10% | 4.3 |
| 24 | patient | 1,543 | 12% | 88% | 0% | 4.5 |
| 24 | skilled | 1,706 | 11% | 89% | 0% | 4.5 |

These are the numbers an RL tapper has to beat.

## Commands

```
npm run ml:parity                     # full gate, ~3 min
npm run ml:parity -- --seeds 5 --rounds 4
npm run ml:bench                      # determinism + single-thread speed
npm run ml:bench -- --procs 24 --runs 20 --aim skilled --policy hint
npm run ml:bench -- --income --runs 40 --maxRounds 14
npm run ml:board -- --balls 6,12,24,48 --aims patient,skilled --rounds 20
npm run ml:tapenv                     # NDJSON server; python tools/ml-balance/tapenv_client.py for a demo
```

## Decisions made in Step A

- Refactor the game (Q3 default) instead of copying rules: one copy of the rules, verified by parity.
- Parity drives the game through a dev-only hook, not screen clicks: screen-coordinate round trips add float error, and DOM store clicks depend on layout. Each hook entry calls the same function its button calls.
- Fake `setTimeout` in the parity browser so the 1.2 s round-end timer runs on the frame clock; the sim uses the same rule (timer fires at the first frame whose clock ≥ due).
- 60 frames in the store before Continue, as a fixed convention (affects only how far the arena has resized).
- Aim noise and reaction delay are options on the scripted aims and limits on the tap env, default 0.
- Did not cap ball counts or runs: the runaway is a finding about the economy. Step B needs a wall-time or ball cap that is reported.
