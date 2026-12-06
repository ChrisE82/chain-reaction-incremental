#!/usr/bin/env node
// tools/ml-balance/bench.mjs — determinism, throughput and a quick income check.
//
//   npm run ml:bench                                   # determinism + single-thread runs/s per aim
//   npm run ml:bench -- --procs 24 --runs 20 --aim skilled --policy hint   # parallel throughput
//   npm run ml:bench -- --income --runs 40 --aim skilled --policy hint     # earned ÷ quota per round
//
// --child is internal (one parallel worker).

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { runEpisode } from './episode.js'
import { AIMS } from './aims.js'
import { POLICIES } from './policies.js'

const args = {}
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]; if (!a.startsWith('--')) continue
  const n = process.argv[i + 1]
  if (n === undefined || n.startsWith('--')) args[a.slice(2)] = true; else { args[a.slice(2)] = n; i++ }
}
const RUNS = +(args.runs ?? 10), MAXR = +(args.maxRounds ?? 25), SEED0 = +(args.seed0 ?? 50000)
const seedOf = i => (SEED0 + i * 104729) >>> 0
const play = (aim, pol, seed) => runEpisode({ seed, aim: AIMS[aim], policy: POLICIES[pol], maxRounds: MAXR, keepDecisions: false })

if (args.child) {
  const [from, to] = String(args.range).split('-').map(Number)
  let rounds = 0, slowest = 0, slowSeed = 0, balls = 0, maxRound = 0
  const t0 = performance.now()
  for (let i = from; i < to; i++) {
    const t = performance.now()
    const r = play(args.aim, args.policy, seedOf(i))
    rounds += r.perRound.length
    const dt = performance.now() - t
    if (dt > slowest) { slowest = dt; slowSeed = seedOf(i); balls = r.perRound.at(-1).balls; maxRound = r.perRound.length }
  }
  process.stdout.write(JSON.stringify({ runs: to - from, rounds, sec: (performance.now() - t0) / 1000, slowest: slowest / 1000, slowSeed, balls, maxRound }) + '\n')
  process.exit(0)
}

if (args.procs) {
  const P = +args.procs, aim = args.aim ?? 'skilled', pol = args.policy ?? 'hint'
  const t0 = Date.now()
  const per = Math.ceil(RUNS * P / P)
  const outs = await Promise.all(Array.from({ length: P }, (_, k) => new Promise((res, rej) => {
    const c = spawn(process.execPath, ['--import', new URL('./register.mjs', import.meta.url).href, fileURLToPath(import.meta.url),
      '--child', '--aim', aim, '--policy', pol, '--range', `${k * per}-${(k + 1) * per}`, '--maxRounds', String(MAXR), '--seed0', String(SEED0)], { stdio: ['ignore', 'pipe', 'inherit'] })
    let s = ''; c.stdout.on('data', d => s += d); c.on('exit', code => code ? rej(new Error('child ' + code)) : res(JSON.parse(s)))
  })))
  const sec = (Date.now() - t0) / 1000
  const runs = outs.reduce((a, o) => a + o.runs, 0), rounds = outs.reduce((a, o) => a + o.rounds, 0)
  const secs = outs.map(o => o.sec).sort((a, b) => a - b)
  const slow = outs.reduce((a, o) => o.slowest > a.slowest ? o : a)
  console.log(`per-process busy time: min ${secs[0].toFixed(1)} s, median ${secs[P >> 1].toFixed(1)} s, max ${secs.at(-1).toFixed(1)} s; slowest run ${slow.slowest.toFixed(1)} s (seed ${slow.slowSeed}, ${slow.maxRound} rounds, ${slow.balls} balls at the end)`)
  console.log(`${aim}/${pol}, ${P} processes: ${runs} runs (${rounds} rounds) in ${sec.toFixed(1)} s = ${(runs / sec).toFixed(1)} runs/s, ${(rounds / sec).toFixed(0)} rounds/s`)
  process.exit(0)
}

if (args.income) {
  const aim = args.aim ?? 'skilled', pol = args.policy ?? 'hint'
  const res = Array.from({ length: RUNS }, (_, i) => play(aim, pol, seedOf(i)))
  const q = (xs, p) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : NaN }
  const f = x => Number.isNaN(x) ? '—' : x >= 100 ? x.toFixed(0) : x.toFixed(2)
  console.log(`## ${aim}/${pol}: earned in round ÷ round quota (${RUNS} runs, max ${MAXR} rounds)\n`)
  console.log('| round | quota | runs reaching | p10 | median | p90 | max | share from chain bonus | from clear bonus | median balls |')
  console.log('|---|---|---|---|---|---|---|---|---|---|')
  for (let r = 1; r <= MAXR; r++) {
    const rows = res.map(x => x.perRound[r - 1]).filter(Boolean)
    if (!rows.length) break
    const ratio = rows.map(x => x.earned / x.goal)
    const tot = rows.reduce((a, x) => a + x.earned, 0) || 1
    console.log(`| ${r} | ${rows[0].goal} | ${rows.length} | ${f(q(ratio, 0.1))} | ${f(q(ratio, 0.5))} | ${f(q(ratio, 0.9))} | ${f(Math.max(...ratio))} | ${Math.round(100 * rows.reduce((a, x) => a + x.chainBonusCoins, 0) / tot)}% | ${Math.round(100 * rows.reduce((a, x) => a + x.clearBonusCoins, 0) / tot)}% | ${q(rows.map(x => x.balls), 0.5)} |`)
  }
  const cl = res.map(x => x.roundsCleared)
  console.log(`\nrounds cleared: p10 ${q(cl, 0.1)}, median ${q(cl, 0.5)}, p90 ${q(cl, 0.9)}, max ${Math.max(...cl)}`)
  const fails = {}
  for (const x of res) { const last = x.perRound.at(-1); if (!last.passed) fails[last.round] = (fails[last.round] ?? 0) + 1 }
  console.log(`failed at round: ${Object.entries(fails).map(([r, n]) => `R${r}×${n}`).join(', ')}`)
  process.exit(0)
}

// default: determinism + single-thread throughput
const digest = r => createHash('sha256').update(JSON.stringify([r.perRound, r.final])).digest('hex').slice(0, 12)
for (const [aim, pol] of [['patient', 'hint'], ['skilled', 'hint'], ['planner-lite', 'hint']]) {
  const n = aim === 'planner-lite' ? Math.min(RUNS, 2) : RUNS
  const t0 = performance.now()
  const rs = Array.from({ length: n }, (_, i) => play(aim, pol, seedOf(i)))
  const sec = (performance.now() - t0) / 1000
  const again = play(aim, pol, seedOf(0))
  const rounds = rs.reduce((a, r) => a + r.perRound.length, 0)
  console.log(`${aim}/${pol}: ${n} runs, ${rounds} rounds in ${sec.toFixed(1)} s = ${(n / sec).toFixed(2)} runs/s, ${(rounds / sec).toFixed(1)} rounds/s single thread; rerun identical: ${digest(again) === digest(rs[0])}`)
}
