#!/usr/bin/env node
// tools/physics-sim/run.js — play full roguelite runs with bots and report.
//
//   npm run balance:physics
//   npm run balance:physics -- --bots patient/none/priority,oracle/roi/roi --runs 20
//   npm run balance:physics -- --runs 30 --out tools/physics-sim/out
//
// A bot is aim/mid/store:
//   aim    random | greedy | patient | oracle
//   mid    none | quickbar | quickbar-surplus | roi     (in-round buying)
//   store  none | priority | roi                         (between-round store)
//
// Options
//   --bots       comma-separated aim/mid/store list (default: a spread of skill levels)
//   --runs       runs per bot (different run seeds)       (12)
//   --maxRounds  stop a run after this many rounds        (25)
//   --fps        60 desktop, 30 mobile (main.js caps)     (60)
//   --out        write report.md, rounds.csv, runs.json here

import { mkdirSync, writeFileSync } from 'node:fs'
import { createRun, canTap, settle, step, roundPassed, advanceRound, storeSpendable } from './engine.js'
import { AIMS, MIDS, STORES } from './bots.js'
import { getRoundGoal } from '../../src/store.js'

const args = {}
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]
  if (!a.startsWith('--')) continue
  const n = process.argv[i + 1]
  if (n === undefined || n.startsWith('--')) args[a.slice(2)] = true
  else { args[a.slice(2)] = n; i++ }
}
const RUNS = +(args.runs ?? 12)
const MAX_ROUNDS = +(args.maxRounds ?? 25)
const FPS = +(args.fps ?? 60)
// Experiment knobs (defaults = current game): --vw/--vh arena size, --radiusMult, --extraBalls
const KNOBS = { vw: args.vw && +args.vw, vh: args.vh && +args.vh, radiusMult: args.radiusMult && +args.radiusMult, extraBalls: args.extraBalls && +args.extraBalls }
const DEFAULT_BOTS = [
  'random/none/none',
  'greedy/quickbar/none',
  'greedy/quickbar-surplus/priority',
  'patient/quickbar-surplus/priority',
  'patient/roi/roi',
  'oracle/roi/roi',
]
const BOTS = args.bots ? String(args.bots).split(',') : DEFAULT_BOTS

export function playRun(botSpec, seed, { maxRounds = MAX_ROUNDS, fps = FPS, knobs = KNOBS } = {}) {
  const [aimK, midK, storeK] = botSpec.split('/')
  const aim = AIMS[aimK], mid = MIDS[midK ?? 'none'], store = STORES[storeK ?? 'none']
  if (!aim || !mid || !store) throw new Error(`unknown bot ${botSpec}`)
  const sim = createRun({ seed, fps, ...Object.fromEntries(Object.entries(knobs ?? {}).filter(([, v]) => v)) })
  const rounds = []
  while (sim.st.round.number <= maxRounds) {
    while (!sim.roundOver) {
      // Let a refill or chain finish first, so a bot whose taps clear the board
      // still gets to shop mid-round (otherwise mid() never sees canTap()).
      for (let i = 0; i < 3000 && !canTap(sim) && !sim.roundOver && sim.st.round.clicksLeft > 0; i++) step(sim)
      if (canTap(sim)) mid(sim)
      const before = sim.rs.taps
      aim(sim)
      if (sim.rs.taps === before && !sim.roundOver) step(sim)   // refresh or waiting
      settle(sim)
    }
    const rd = sim.st.round, rs = sim.rs
    const earned = rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins
    const passed = roundPassed(sim)
    const rec = {
      round: rd.number, goal: rd.goal, boss: rd.isBoss, passed,
      startCoins: rs.startCoins, earned, endCoins: sim.st.coins,
      popCoins: rs.popCoins, chainBonusCoins: rs.chainBonusCoins, clearBonusCoins: rs.clearBonusCoins,
      spentMid: rs.spentMidRound, clears: rs.clears, refreshes: rs.refreshes, pops: rs.pops,
      chains: rs.chains.map(c => c.len), bestChain: Math.max(0, ...rs.chains.map(c => c.len)),
      balls: sim.balls.length, seconds: +(rs.ms / 1000).toFixed(1),
    }
    rounds.push(rec)
    if (!passed) break
    const before = sim.log.length
    store(sim)
    rec.storeBuys = sim.log.slice(before).map(l => l.label)
    advanceRound(sim)
  }
  return { bot: botSpec, seed, rounds, reached: rounds.length, cleared: rounds.filter(r => r.passed).length, log: sim.log, final: sim.st }
}

// ─── report ───────────────────────────────────────────────────────────────
const fmt = n => n === undefined || n === null || Number.isNaN(n) ? '—' : Math.abs(n) >= 1e6 ? n.toExponential(1).replace('e+', 'e') : Math.abs(n) >= 1e4 ? `${(n / 1e3).toFixed(0)}k` : Math.abs(n) >= 100 ? String(Math.round(n)) : String(+n.toFixed(2))
const quant = (xs, q) => { const v = xs.filter(x => x !== undefined).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : undefined }
const median = xs => quant(xs, 0.5)
const table = (h, rows) => ['| ' + h.join(' | ') + ' |', '|' + h.map(() => '---').join('|') + '|', ...rows.map(r => '| ' + r.join(' | ') + ' |')].join('\n')

function report(all) {
  const out = []
  const maxR = Math.min(MAX_ROUNDS, Math.max(...Object.values(all).flat().map(r => r.reached)))
  out.push(`# Physics sim: ${RUNS} runs per bot, ${FPS} fps, max ${MAX_ROUNDS} rounds\n`)

  out.push('## How far runs get (rounds cleared)\n')
  out.push(table(['bot', 'median', 'worst 10%', 'best 10%', 'cleared all'], Object.entries(all).map(([b, runs]) => {
    const c = runs.map(r => r.cleared)
    return [b, median(c), quant(c, 0.1), quant(c, 0.9), `${runs.filter(r => r.cleared >= MAX_ROUNDS).length}/${runs.length}`]
  })))

  out.push('\n## Survival: share of runs that clear each round\n')
  out.push(table(['bot', ...Array.from({ length: maxR }, (_, i) => `R${i + 1}`)], Object.entries(all).map(([b, runs]) =>
    [b, ...Array.from({ length: maxR }, (_, i) => Math.round(100 * runs.filter(r => r.cleared > i).length / runs.length) + '%')])))

  out.push('\n## Coins earned in the round ÷ that round\'s goal (median of runs that reached it)\n')
  out.push('Below 1.0 means the round only passes on carried-over coins. Much above 1 means the goal stopped mattering.\n')
  out.push(table(['bot', ...Array.from({ length: maxR }, (_, i) => `R${i + 1}`)], Object.entries(all).map(([b, runs]) =>
    [b, ...Array.from({ length: maxR }, (_, i) => fmt(median(runs.map(r => r.rounds[i]).filter(Boolean).map(x => x.earned / x.goal))))])))

  out.push('\n## Goal per round vs median coins earned\n')
  out.push(table(['round', 'goal', ...Object.keys(all)], Array.from({ length: maxR }, (_, i) =>
    [i + 1, fmt(getRoundGoal(i + 1)), ...Object.values(all).map(runs => fmt(median(runs.map(r => r.rounds[i]).filter(Boolean).map(x => x.earned))))])))

  out.push('\n## Where the coins come from, and how chains look (all rounds pooled)\n')
  out.push(table(['bot', 'pops', 'chain bonus', 'clear bonus', 'avg chain', 'chains ≥10', 'board clears / round', 'mid-round spend share'], Object.entries(all).map(([b, runs]) => {
    const rs = runs.flatMap(r => r.rounds)
    const sum = k => rs.reduce((a, x) => a + x[k], 0)
    const tot = Math.max(1, sum('popCoins') + sum('chainBonusCoins') + sum('clearBonusCoins'))
    const chains = rs.flatMap(x => x.chains)
    const pct = v => Math.round(100 * v / tot) + '%'
    return [b, pct(sum('popCoins')), pct(sum('chainBonusCoins')), pct(sum('clearBonusCoins')),
      (chains.reduce((a, x) => a + x, 0) / Math.max(1, chains.length)).toFixed(1),
      Math.round(100 * chains.filter(x => x >= 10).length / Math.max(1, chains.length)) + '%',
      (sum('clears') / Math.max(1, rs.length)).toFixed(2),
      Math.round(100 * sum('spentMid') / Math.max(1, sum('earned'))) + '%']
  })))

  out.push('\n## What the bots bought (top 8 labels, all runs)\n')
  for (const [b, runs] of Object.entries(all)) {
    const counts = {}
    for (const r of runs) for (const l of r.log) { const k = l.where + ':' + l.label.replace(/^(violet|blue|green|yellow|orange|red)\./, '*.'); counts[k] = (counts[k] ?? 0) + 1 }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ×${(n / runs.length).toFixed(1)}`)
    out.push(`- **${b}**: ${top.join(', ') || 'nothing'}`)
  }
  return out.join('\n')
}

function roundsCsv(all) {
  const rows = ['bot,seed,round,goal,passed,startCoins,earned,endCoins,popCoins,chainBonus,clearBonus,spentMid,clears,refreshes,balls,bestChain,chains']
  for (const [b, runs] of Object.entries(all)) for (const r of runs) for (const x of r.rounds)
    rows.push([b, r.seed, x.round, x.goal, x.passed, x.startCoins, x.earned, x.endCoins, x.popCoins, x.chainBonusCoins, x.clearBonusCoins, x.spentMid, x.clears, x.refreshes, x.balls, x.bestChain, x.chains.join(' ')].join(','))
  return rows.join('\n')
}

const isMain = process.argv[1]?.endsWith('run.js')
if (isMain) {
  const all = {}
  const t0 = Date.now()
  for (const b of BOTS) {
    all[b] = []
    const t1 = Date.now()
    for (let i = 0; i < RUNS; i++) all[b].push(playRun(b, 1000 + i * 7919))
    process.stderr.write(`  ${b}: ${RUNS} runs in ${((Date.now() - t1) / 1000).toFixed(1)}s\n`)
  }
  const md = report(all)
  console.log(md)
  process.stderr.write(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s\n`)
  if (args.out) {
    mkdirSync(args.out, { recursive: true })
    writeFileSync(`${args.out}/report.md`, md + '\n')
    writeFileSync(`${args.out}/rounds.csv`, roundsCsv(all) + '\n')
    writeFileSync(`${args.out}/runs.json`, JSON.stringify(all))
    process.stderr.write(`wrote ${args.out}/report.md, rounds.csv, runs.json\n`)
  }
}
