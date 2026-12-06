#!/usr/bin/env node
// tools/ml-balance/tapenv-server.mjs — TapEnvBatch over stdin/stdout, one JSON object per line.
//
//   node --import ./tools/ml-balance/register.mjs tools/ml-balance/tapenv-server.mjs
//
// Requests → responses (obs is base64 of a little-endian Float32Array, shape [n, obsDim]):
//   {"cmd":"make","n":64,"board":{…createBoard config…},"rounds":1,"limits":{…},"seed0":1}
//        → {"ok":true,"n":64,"obsDim":1038,"maxBalls":64,"ballFeatures":16,"globalFeatures":14}
//   {"cmd":"reset"}  → {"obs":"…"}
//   {"cmd":"step","actions":[[kind,x,y,k],…]}   kind 0 wait(k) · 1 tap(x,y in 0..1) · 2 refresh · 3 bank
//        → {"obs":"…","rewards":[…],"dones":[0/1…],"infos":[{i,round?,episode?,invalid?}…]}
//   {"cmd":"close"}
// For more cores, start one server per core (each is single-threaded).
import { createInterface } from 'node:readline'
import { TapEnvBatch, OBS_DIM, MAX_BALLS, BALL_FEATURES, GLOBAL_FEATURES } from './tapenv.js'

const KIND = ['wait', 'tap', 'refresh', 'bank']
let batch = null
const b64 = f32 => Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString('base64')
const out = o => process.stdout.write(JSON.stringify(o) + '\n')

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
for await (const line of rl) {
  if (!line.trim()) continue
  let m
  try { m = JSON.parse(line) } catch (e) { out({ ok: false, error: 'bad json' }); continue }
  try {
    if (m.cmd === 'make') {
      batch = new TapEnvBatch(m.n ?? 1, { board: m.board, rounds: m.rounds, limits: m.limits, seed0: m.seed0, sameBoard: m.sameBoard })
      out({ ok: true, n: batch.n, obsDim: OBS_DIM, maxBalls: MAX_BALLS, ballFeatures: BALL_FEATURES, globalFeatures: GLOBAL_FEATURES })
    } else if (m.cmd === 'reset') out({ obs: b64(batch.reset()) })
    else if (m.cmd === 'step') {
      const acts = m.actions.map(([k, x, y, n]) => ({ type: KIND[k] ?? 'wait', x, y, k: n }))
      const r = batch.step(acts)
      out({ obs: b64(r.obs), rewards: Array.from(r.rewards), dones: Array.from(r.dones), infos: r.infos })
    } else if (m.cmd === 'close') break
    else out({ ok: false, error: 'unknown cmd' })
  } catch (e) { out({ ok: false, error: String(e && e.stack || e) }) }
}
process.exit(0)   // the module-loader hook thread would otherwise keep Node alive
