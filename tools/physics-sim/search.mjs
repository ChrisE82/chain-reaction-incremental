#!/usr/bin/env node
// tools/physics-sim/search.mjs — grid-search cost/goal overrides against pacing targets.
//
//   node --import ./tools/physics-sim/register.mjs tools/physics-sim/search.mjs [runs] [arena]
//
// Chain payouts are never touched. Edit GRID and TARGET below.

import { playRun } from './run.js'
import { applyOverrides } from './overrides.js'

const RUNS = +(process.argv[2] ?? 20)
const [VW, VH] = (process.argv[3] ?? '212x119').split('x').map(Number)
const KNOBS = { vw: VW, vh: VH }
const MAX_ROUNDS = 16

// Targets (proposal): greedy tapper dies around round 4-5; careful player around
// round 8 (end of act 2) with the best runs near 12; first 10+ chain around round 4-6.
const TARGET = { greedy: 4.5, patient: 8, patientBest: 12, firstBig: 5 }

const GRID = {
  ballCostMult: [0.5, 1, 2, 4],
  ballLateMult: [1.5, 2, 2.5],
  upgCostMult: [1, 2, 4],
  goalGrowth: [2, 2.5, 3.5],
  goalTableMult: [0.6, 1],
}

const med = xs => { const v = xs.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null }
const q = (xs, p) => { const v = [...xs].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(p * v.length))] }

export function evaluate(over, runs = RUNS) {
  applyOverrides(over)
  const res = {}
  for (const [k, bot] of [['greedy', 'greedy/quickbar-surplus/priority'], ['patient', 'patient/quickbar-surplus/priority']]) {
    const rs = []
    for (let i = 0; i < runs; i++) rs.push(playRun(bot, 1000 + i * 7919, { knobs: KNOBS, maxRounds: MAX_ROUNDS }))
    const firstBig = rs.map(r => { const x = r.rounds.find(x => x.bestChain >= 10); return x ? x.round : null })
    res[k] = { med: med(rs.map(r => r.cleared)), p90: q(rs.map(r => r.cleared), 0.9), p10: q(rs.map(r => r.cleared), 0.1), firstBig: med(firstBig) }
  }
  const score = Math.abs(res.greedy.med - TARGET.greedy) * 0.5 + Math.abs(res.patient.med - TARGET.patient)
    + Math.abs(res.patient.p90 - TARGET.patientBest) * 0.3 + Math.abs((res.patient.firstBig ?? 16) - TARGET.firstBig) * 0.3
  return { over, ...res, score }
}

if (process.argv[1]?.endsWith('search.mjs')) {
  const keys = Object.keys(GRID)
  let combos = [{}]
  for (const k of keys) combos = combos.flatMap(c => GRID[k].map(v => ({ ...c, [k]: v })))
  const out = []
  const t0 = Date.now()
  for (const c of combos) {
    const r = evaluate(c)
    out.push(r)
    process.stderr.write(`${JSON.stringify(c)} greedy ${r.greedy.med} patient ${r.patient.med} (${r.patient.p10}-${r.patient.p90}) big@${r.patient.firstBig} score ${r.score.toFixed(2)}  [${((Date.now() - t0) / 1000).toFixed(0)}s]\n`)
  }
  out.sort((a, b) => a.score - b.score)
  console.log(JSON.stringify(out.slice(0, 15), null, 1))
}
