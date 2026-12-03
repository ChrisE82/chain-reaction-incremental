# Physics balance sim

Plays full roguelite runs headlessly with bot players, using the game's real
rules: ball movement, expansion, chain spread, tap circles, chain and
board-clear bonuses, 6 taps + 3 refreshes per round, round goals, carry-over,
mid-round buying and the between-round store.

All numbers come from the game's own modules (`src/store.js`,
`src/balance/config.js`, `src/balance/balance.live.json`, `src/rng.js`), so
edit `balance.live.json` and re-run to see the effect of a tuning change.

This is different from `tools/balance-sim/sim.mjs`, which estimates chains
with formulas instead of simulating the board.

## Commands

```sh
npm run balance:physics                       # 6 bots × 12 runs, report to stdout
npm run balance:physics -- --runs 40 --out tools/physics-sim/out
npm run balance:physics -- --bots patient/roi/roi,oracle/roi/roi --runs 20
npm run balance:physics -- --fps 30           # mobile frame cap
npm run balance:parity                        # check sim == real game (needs npm install)
```

`--out` writes `report.md`, `rounds.csv` (one row per round per run, good for
a spreadsheet) and `runs.json` (everything, including every purchase).

## Bots

A bot is `aim/mid/store`.

| part | options |
|---|---|
| aim | `random` taps anywhere · `greedy` taps the densest cluster right away · `patient` waits up to 6 s for the densest cluster and refreshes hopeless boards · `oracle` tries many (time, spot) pairs and plays each chain out, takes the best (no human plays this well) |
| mid | `none` · `quickbar` presses +BALL / BUY whenever affordable · `quickbar-surplus` same, but only with coins above the round goal · `roi` tests every option by playing it out and buys the best payback, from surplus only |
| store | `none` · `priority` fixed relic preference order · `roi` tests each offer by playing a round with it |

## Keeping it honest

`engine.js` re-implements the frame logic of `src/main.js` (which is tied to
the canvas). `parity.mjs` replays a sim run's exact taps in the real game in
headless Chromium with a fake clock and compares coins after every round. If
you change `update()`, `triggerBall()`, `endChain()`, refills, rounds or the
store in `main.js`, mirror it in `engine.js` and run `npm run balance:parity`.

Parity covers taps, refreshes, chains, clears and rounds. Mid-round and store
purchases are not replayed in the browser; their code mirrors `store.js`.
