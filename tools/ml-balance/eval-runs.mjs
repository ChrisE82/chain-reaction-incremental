#!/usr/bin/env node
// tools/ml-balance/eval-runs.mjs — full runs with a scripted aim (baseline for the learned tapper).
//
//   node --import ./tools/ml-balance/register.mjs tools/ml-balance/eval-runs.mjs <jobs.json> <aim> <out.jsonl> [limits-json]
//
// jobs.json: RunEnv jobs [{id, seed, policy, maxRounds?, ballCap?}]. aim: patient | skilled | planner-lite.
// The aim gets the same human limits as the learned tapper: reaction delay and gaussian tap noise
// in screen units (scaled by the current arena size, which grows with the ball count).
import { readFileSync, writeFileSync } from 'node:fs'
import { RunEnv } from './runenv.js'
import { makePatient, makeSkilled, makePlanner } from './aims.js'
import { VIRTUAL_W } from '../../src/rules.js'

const [jobsPath, aimName, outPath, limitsJson] = process.argv.slice(2)
const jobs = JSON.parse(readFileSync(jobsPath, 'utf8'))
const L = { reactionFrames: 6, tapNoise: 2, noiseScreen: true, ...(limitsJson ? JSON.parse(limitsJson) : {}) }
const MAKERS = { patient: makePatient, skilled: makeSkilled, 'planner-lite': makePlanner }
const lines = []
for (const job of jobs) {
  const env = new RunEnv({})
  env.start(job)
  const h = { noise: 0, delay: L.reactionFrames }
  const base = MAKERS[aimName](h)
  const aim = sim => { h.noise = L.tapNoise * (L.noiseScreen ? sim.arenaW / VIRTUAL_W : 1); return base(sim) }
  const t0 = Date.now()
  const r = env.playScripted(aim)
  r.ms = Date.now() - t0
  lines.push(JSON.stringify(r))
}
writeFileSync(outPath, lines.join('\n') + '\n')
process.exit(0)
