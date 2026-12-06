#!/usr/bin/env node
// tools/ml-balance/eval-aims.mjs — play one round per job with a scripted aim (tap baselines for the RL eval).
//
//   node --import ./tools/ml-balance/register.mjs tools/ml-balance/eval-aims.mjs <jobs.json> <aim> <out.jsonl> [limits-json]
//
// jobs.json: [{id, board}] (createBoard configs with seed). limits: {reactionFrames, tapNoise, noiseScreen}
// The same human limits as the RL env: the tap lands reactionFrames after the chosen moment, with gaussian
// position noise (scaled by arena size when noiseScreen). Writes one JSON line per job.

import { readFileSync, writeFileSync } from 'node:fs'
import { createBoard, canTap, finishRound, step } from './engine.js'
import { makePatient, makeSkilled, makePlanner } from './aims.js'
import { VIRTUAL_W } from '../../src/rules.js'

const [jobsPath, aimName, outPath, limitsJson] = process.argv.slice(2)
const jobs = JSON.parse(readFileSync(jobsPath, 'utf8'))
const L = { reactionFrames: 6, tapNoise: 2, noiseScreen: true, ...(limitsJson ? JSON.parse(limitsJson) : {}) }
const MAKERS = { patient: makePatient, skilled: makeSkilled, 'planner-lite': makePlanner }

const lines = []
for (const job of jobs) {
  const sim = createBoard(job.board)
  const noise = L.tapNoise * (L.noiseScreen ? sim.arenaW / VIRTUAL_W : 1)
  const aim = MAKERS[aimName]({ noise, delay: L.reactionFrames })
  const t0 = Date.now()
  while (sim.phase === 'round' && sim.st.round.clicksLeft > 0) {
    const before = sim.rs.taps + sim.rs.refreshes
    aim(sim)
    if (sim.rs.taps + sim.rs.refreshes === before && !canTap(sim)) step(sim)
  }
  finishRound(sim)
  const rs = sim.rs
  lines.push(JSON.stringify({
    id: job.id, earned: rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins + rs.bankBonus,
    pop: rs.popCoins, chain: rs.chainBonusCoins, clear: rs.clearBonusCoins, clears: rs.clears, pops: rs.pops,
    taps: rs.taps, refreshes: rs.refreshes, chains: rs.chains, frames: sim.frame - rs.startFrame, ms: Date.now() - t0, trig: rs.trig,
  }))
}
writeFileSync(outPath, lines.join('\n') + '\n')
process.exit(0)
