import { installEcon, installValueCurve, DEFAULTS } from '/home/user/chain-reaction-incremental/tools/econ/v2.js'
import { playRun } from '/home/user/chain-reaction-incremental/tools/physics-sim/run.js'
import './aim.js'
const P = { ...DEFAULTS, ...JSON.parse(process.argv[3] ?? '{}') }
installEcon(P); if (P.valuePerLevel) installValueCurve(P.valuePerLevel)
const r = playRun(process.argv[2] ?? 'patient/roi/roi', +(process.env.SEED ?? 1000), { maxRounds: 14, knobs: { vw: 212, vh: 119 } })
const by = {}
for (const l of r.log) (by[l.round] ??= []).push(l.label.replace(/^(\w+)\.(\w+)$/, (m, c, t) => c.slice(0,2)+'.'+t.slice(0,3)) + '@' + l.cost)
for (const x of r.rounds) console.log(x.round, x.goal, x.earned, 'balls', x.balls, 'best', x.bestChain, '|', (by[x.round] ?? []).join(' '))
