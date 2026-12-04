# Economy v2 experiments

Cost, quota and value formulas for the "economy from first principles" design,
run in the physics sim through hooks in `tools/physics-sim/engine.js` (`ECON`).
The game's own code and `balance.live.json` are not changed.

```sh
R=--import ./tools/physics-sim/register.mjs
node $R tools/econ/measure.mjs patient 10 212x119 6,12,18,24,30,40 0,4,9,18   # income table E(N, L)
node $R tools/econ/spread.mjs patient                                         # per-round luck (CV)
node $R tools/econ/play.mjs 20 patient/builder-safe/priority "$(cat tools/econ/chosen2.json)"
node $R tools/econ/search.mjs '{"goalG0":[4,5],"goalAccel":[1.25,1.35]}'      # grid search
SEED=1000 node $R tools/econ/log.mjs patient/builder-safe/priority "$(cat tools/econ/chosen2.json)"
```

`chosen2.json` is the proposal in the design doc. New bot buying policies:
`builder` (cheapest weighted option, spends all surplus) and `builder-safe`
(same, keeps 1.6x the quota).

## Aims added (tools/econ/aim.js)

- `skilled` — hold-aware: for each ball, counts balls whose straight-line path
  passes inside its explosion while it grows and holds; waits up to 6 s for the
  best moment. Stand-in for a good human. Reference bot for `chosen3.json`.
- `planner` / `planner-lite` — plays every candidate tap (each ball and close
  pair, every 0.2 s / 0.4 s for 6 s) to the end of its chain, including the
  clear bonus, and takes the biggest total. A ceiling no human reaches.

`statvalue.mjs` measures what +dL of Hold, Size or Speed is worth per aim.
`chosen3.json` is the current proposal (retuned for `skilled`).

`run.js` fix: bots now wait for a refill to finish before mid-round shopping;
before, a bot whose taps cleared the board never shopped mid-round.
