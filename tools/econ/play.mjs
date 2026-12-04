// node --import ./tools/physics-sim/register.mjs tools/econ/play.mjs [runs] [bots] [paramsJSON]
import { installEcon, installValueCurve, DEFAULTS } from './v2.js'
import { playRun } from '../physics-sim/run.js'
import './aim.js'
const RUNS = +(process.argv[2] ?? 8)
const BOTS = (process.argv[3] ?? 'greedy/quickbar-surplus/priority,patient/roi/roi').split(',')
const P = { ...DEFAULTS, ...JSON.parse(process.argv[4] ?? '{}') }
const econ = installEcon(P); if (P.valuePerLevel) installValueCurve(P.valuePerLevel)
const MAXR = +(process.env.MAXR ?? 20)
const fmt = n => n == null ? '—' : n >= 1e6 ? n.toExponential(1).replace('e+', 'e') : n >= 1e4 ? (n / 1e3).toFixed(0) + 'k' : String(Math.round(n))
const med = xs => { const v = xs.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null }
export function runBots(bots = BOTS, runs = RUNS) {
  const res = {}
  for (const b of bots) {
    const rs = []
    for (let i = 0; i < runs; i++) rs.push(playRun(b, 1000 + i * 7919, { maxRounds: MAXR, knobs: { vw: 212, vh: 119 } }))
    res[b] = rs
  }
  return res
}
if (process.argv[1].endsWith('play.mjs')) {
  const t0 = Date.now()
  const res = runBots()
  for (const [b, rs] of Object.entries(res)) {
    console.log(`\n## ${b}  cleared: median ${med(rs.map(r => r.cleared))}  [${rs.map(r => r.cleared).sort((a, b) => a - b).join(' ')}]`)
    console.log('rnd  goal     earned   e/goal  balls bestCh  surv')
    for (let i = 0; i < MAXR; i++) {
      const xs = rs.map(r => r.rounds[i]).filter(Boolean)
      if (!xs.length) break
      console.log(String(i + 1).padStart(3), fmt(econ.goal(i + 1)).padStart(7), fmt(med(xs.map(x => x.earned))).padStart(9),
        (med(xs.map(x => x.earned / x.goal))).toFixed(2).padStart(7), String(med(xs.map(x => x.balls))).padStart(5),
        String(med(xs.map(x => x.bestChain))).padStart(6), `${xs.filter(x => x.passed).length}/${rs.length}`.padStart(6))
    }
  }
  console.error(`${((Date.now() - t0) / 1000).toFixed(0)}s`)
}
