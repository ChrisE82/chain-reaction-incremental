// Grid search over economy v2 knobs against pacing targets.
import { installEcon, installValueCurve, DEFAULTS } from './v2.js'
import { playRun } from '../physics-sim/run.js'
import './aim.js'
const RUNS = +(process.env.RUNS ?? 12)
const med = xs => { const v = [...xs].sort((a, b) => a - b); return v[Math.floor((v.length - 1) / 2)] }
const q = (xs, p) => { const v = [...xs].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(p * v.length))] }
const r5 = x => Math.round(x / 50) * 50
export function evalP(over) {
  const P = { ...DEFAULTS, ...JSON.parse(process.env.BASE ?? '{}'), ...over }
  if (over.g1) P.goalTable = Array.from({ length: 8 }, (_, i) => r5(over.g1 * Math.pow(over.ge, i)))
  if (over.reachScale) P.reachBase = { speed: 28 * over.reachScale, diameter: 17.5 * over.reachScale, duration: 14 * over.reachScale }
  installEcon(P); installValueCurve(P.valuePerLevel)
  const out = {}
  for (const [k, bot] of (process.env.BOTS ? JSON.parse(process.env.BOTS) : [['casual', 'patient/builder-safe/priority'], ['decent', 'skilled/builder-safe/priority'], ['idle', 'skilled/none/none']])) {
    const rs = []
    for (let i = 0; i < RUNS; i++) rs.push(playRun(bot, 1000 + i * 7919, { maxRounds: 22, knobs: { vw: 212, vh: 119 } }))
    const c = rs.map(r => r.cleared)
    const bt = rs.map(r => { const x = r.rounds.find(x => x.bestChain >= 20); return x ? x.round : 99 })
    out[k] = { med: med(c), p10: q(c, 0.1), p90: q(c, 0.9), reach9: rs.filter(r => r.cleared >= 8).length / RUNS, bt: med(bt) }
  }
  const T = { casual: 8, decentMed: 14, decentP90: 16, reach9: 0.85, idle: 4, bt: 7 }
  const score = Math.abs(out.casual.med - T.casual) * 0.5 + Math.abs(out.decent.med - T.decentMed) * 0.5
    + Math.abs(out.decent.p90 - T.decentP90) * 0.3 + Math.max(0, T.reach9 - out.decent.reach9) * 10
    + Math.abs(out.idle.med - T.idle) * 0.5 + Math.abs(Math.min(out.decent.bt, 14) - T.bt) * 0.4
  return { over, ...out, score }
}
if (process.argv[1].endsWith('search.mjs')) {
  const GRID = JSON.parse(process.argv[2])
  let combos = [{}]
  for (const k of Object.keys(GRID)) combos = combos.flatMap(c => GRID[k].map(v => ({ ...c, [k]: v })))
  const res = []
  const t0 = Date.now()
  for (const c of combos) {
    const r = evalP(c); res.push(r)
    process.stderr.write(`${JSON.stringify(c)} casual ${r.casual.med} | decent ${r.decent.med} (${r.decent.p10}-${r.decent.p90}) r9 ${r.decent.reach9.toFixed(2)} bt ${r.decent.bt} | idle ${r.idle.med} | ${r.score.toFixed(2)} [${((Date.now() - t0) / 1000).toFixed(0)}s]\n`)
  }
  res.sort((a, b) => a.score - b.score)
  for (const r of res.slice(0, 10)) console.log(JSON.stringify(r))
}
