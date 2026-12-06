#!/usr/bin/env node
// tools/ml-balance/board.mjs — scripted aims on a fixed board, no shop (tap baselines).
//
//   npm run ml:board -- --balls 6,12,24,48 --aims patient,skilled --rounds 20
//   npm run ml:board -- --config '{"ballCount":12,"levels":{"all":{"diameter":2}},"relics":["glass"]}'
//
// For each ball count and aim: plays --rounds rounds (different boards, same build)
// and prints the earnings breakdown per round (mean, p10, p90) and where coins come from.

import { createBoard, restartRound, canTap, finishRound, step } from './engine.js'
import { AIMS } from './aims.js'

const args = {}
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]; if (!a.startsWith('--')) continue
  const n = process.argv[i + 1]
  if (n === undefined || n.startsWith('--')) args[a.slice(2)] = true; else { args[a.slice(2)] = n; i++ }
}
const base = args.config ? JSON.parse(args.config) : {}
const counts = String(args.balls ?? base.ballCount ?? 12).split(',').map(Number)
const aims = String(args.aims ?? 'patient,skilled').split(',')
const ROUNDS = +(args.rounds ?? 20), SEED = +(args.seed ?? 1)

/** Play `rounds` rounds of one board with an aim; returns per-round breakdowns. */
export function playBoard(config, aim, rounds) {
  const sim = createBoard(config)
  const out = []
  for (let r = 0; r < rounds; r++) {
    while (sim.phase === 'round' && sim.st.round.clicksLeft > 0) {
      const before = sim.rs.taps + sim.rs.refreshes
      aim(sim)
      if (sim.rs.taps + sim.rs.refreshes === before && !canTap(sim)) step(sim)
    }
    finishRound(sim)
    const rs = sim.rs
    out.push({ earned: rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins + rs.bankBonus, pop: rs.popCoins, chain: rs.chainBonusCoins, clear: rs.clearBonusCoins, clears: rs.clears, longest: Math.max(0, ...rs.chains) })
    restartRound(sim, sim.st.round.number + 1)
  }
  return out
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('ml-balance/board.mjs')
if (isMain) {
  const q = (xs, p) => { const v = [...xs].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(p * v.length))] }
  console.log('| balls | aim | mean earned/round | p10 | p90 | pops | chain bonus | clear bonus | clears/round | mean longest chain |')
  console.log('|---|---|---|---|---|---|---|---|---|---|')
  for (const n of counts) for (const a of aims) {
    const rows = playBoard({ ...base, ballCount: n, seed: SEED }, AIMS[a], ROUNDS)
    const tot = rows.reduce((s, x) => s + x.earned, 0) || 1, sum = k => rows.reduce((s, x) => s + x[k], 0)
    const e = rows.map(x => x.earned)
    console.log(`| ${n} | ${a} | ${Math.round(tot / ROUNDS)} | ${q(e, 0.1)} | ${q(e, 0.9)} | ${Math.round(100 * sum('pop') / tot)}% | ${Math.round(100 * sum('chain') / tot)}% | ${Math.round(100 * sum('clear') / tot)}% | ${(sum('clears') / ROUNDS).toFixed(2)} | ${(sum('longest') / ROUNDS).toFixed(1)} |`)
  }
}
