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
