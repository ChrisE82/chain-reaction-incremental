#!/usr/bin/env node
// tools/ml-balance/runenv-server.mjs — RunEnvBatch over stdin/stdout (same framing as tapenv-server.mjs).
//
//   {"cmd":"make","n":32,"limits":{…}}         → {"ok":true,"n":32,"obsDim":…}
//   {"cmd":"add","jobs":[{id,seed,policy,maxRounds?,ballCap?,trace?},…]}
//        → {"obs":…,"idle":[…],"results":[…]}   (jobs are queued; idle envs start them at once)
//   {"cmd":"step","actions":[[kind,x,y,k],…]}   kind 0 wait(k) · 1 tap · 2 refresh
//        → {"obs":…,"idle":[…],"results":[…],"rewards":[…],"roundDone":[…]}   results = runs that finished this step;
//          rewards = tapper reward (log coins this round, accrued), roundDone = the step ended a round
//   {"cmd":"spec"} → {"params":[{name,init}…],"relics":[…],"specials":[…]}
//   {"cmd":"close"}
// obs follow each JSON line as raw little-endian float32 bytes (obsBytes), shape [n, obsDim].
import { createInterface } from 'node:readline'
import { RunEnvBatch } from './runenv.js'
import { OBS_DIM } from './tapenv.js'
import { PARAMS, RELIC_IDS, SPECIAL_IDS } from './shop-policy.js'

const KIND = ['wait', 'tap', 'refresh', 'wait']
let batch = null
const out = o => {
  if (o.obs instanceof Float32Array) {
    const buf = Buffer.from(o.obs.buffer, o.obs.byteOffset, o.obs.byteLength)
    const { obs, ...rest } = o
    process.stdout.write(JSON.stringify({ ...rest, obsBytes: buf.length }) + '\n')
    process.stdout.write(buf)
  } else process.stdout.write(JSON.stringify(o) + '\n')
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
for await (const line of rl) {
  if (!line.trim()) continue
  let m
  try { m = JSON.parse(line) } catch { out({ ok: false, error: 'bad json' }); continue }
  try {
    if (m.cmd === 'make') {
      batch = new RunEnvBatch(m.n ?? 1, { limits: m.limits })
      out({ ok: true, n: batch.n, obsDim: OBS_DIM })
    } else if (m.cmd === 'spec') out({ params: PARAMS, relics: RELIC_IDS, specials: SPECIAL_IDS })
    else if (m.cmd === 'add') {
      const results = batch.add(m.jobs)
      out({ obs: batch.obs, idle: Array.from(batch.idle), results, queued: batch.queue.length })
    } else if (m.cmd === 'step') {
      const acts = m.actions.map(([k, x, y, n]) => ({ type: KIND[k] ?? 'wait', x, y, k: n }))
      const results = batch.step(acts)
      out({ obs: batch.obs, idle: Array.from(batch.idle), results, queued: batch.queue.length,
        rewards: Array.from(batch.rewards, x => Math.round(x * 1e6) / 1e6), roundDone: Array.from(batch.roundDone) })
    } else if (m.cmd === 'close') break
    else out({ ok: false, error: 'unknown cmd' })
  } catch (e) { out({ ok: false, error: String(e && e.stack || e) }) }
}
process.exit(0)
