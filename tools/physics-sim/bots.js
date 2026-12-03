// tools/physics-sim/bots.js — bot players for the physics sim.
//
// A bot has three parts:
//   aim    — when and where to tap (time is free in a round; taps are not)
//   mid    — what to buy from the in-round upgrade panel / quick-buy bar
//   store  — what to buy in the between-round store
//
// Aim policies, roughly weakest to strongest:
//   random   taps a random spot as soon as tapping is allowed
//   greedy   taps the densest visible cluster right away
//   patient  looks up to 6 s ahead for the moment the densest cluster forms,
//            and refreshes a board where it can only hit one ball
//   oracle   like patient, but plays every promising (time, spot) out to the
//            end of the chain and takes the best payout. Also tries refreshes.
//            Upper bound on skill; no human plays this well.

import {
  COLOR_ORDER, UPGRADE_TYPES, TAP_STATS, botRand, cloneSim, step, tap, canTap,
  canRefresh, refresh, settle, isTriggerable, tapReach, ballCost, upgradeCost,
  tapCost, buyBall, buyUpgrade, buyTap, storeOffers, storeBuy, storeSpendable,
  startRound,
} from './engine.js'
import { statsFromBucket } from '../../src/store.js'

const COLLIDE = 2.76

// ═══ Aim helpers ══════════════════════════════════════════════════════════

// Candidate tap points: every triggerable ball and the midpoint of close pairs,
// scored by how many balls sit inside the tap circle's reach.
function bestCluster(sim) {
  const R = tapReach(sim) + COLLIDE
  const pos = []
  for (const b of sim.balls) if (isTriggerable(b)) pos.push([b.x + b.vx * 6, b.y + b.vy * 6])
  if (!pos.length) return { n: 0, p: [sim.arenaW / 2, sim.arenaH / 2], all: [] }
  const pts = []
  for (let i = 0; i < pos.length; i++) {
    pts.push(pos[i])
    for (let j = i + 1; j < pos.length; j++) {
      const dx = pos[i][0] - pos[j][0], dy = pos[i][1] - pos[j][1]
      if (dx * dx + dy * dy < 4 * R * R) pts.push([(pos[i][0] + pos[j][0]) / 2, (pos[i][1] + pos[j][1]) / 2])
    }
  }
  const all = pts.map(p => {
    let n = 0
    for (const q of pos) { const dx = q[0] - p[0], dy = q[1] - p[1]; if (dx * dx + dy * dy < R * R) n++ }
    return { n, p }
  }).sort((a, b) => b.n - a.n)
  return { n: all[0].n, p: all[0].p, all }
}

function waitUntilTappable(sim, maxMs = 20000) {
  const end = sim.t + maxMs
  while (!canTap(sim) && !sim.roundOver && sim.t < end) step(sim)
}

// Play one tap at p and resolve it; returns coins gained (incl. chain + clear bonus).
function payoutOf(sim, p) {
  const f = cloneSim(sim)
  const c0 = f.st.coins
  tap(f, p[0], p[1])
  settle(f)
  // a board clear can land a frame after the chain ends
  for (let i = 0; i < 2; i++) step(f)
  return f.st.coins - c0
}

// ═══ Aim policies — each takes one tap (or a refresh) on the real sim ═════

export function aimRandom(sim) {
  waitUntilTappable(sim)
  if (!canTap(sim)) return
  tap(sim, botRand(sim) * sim.arenaW, botRand(sim) * sim.arenaH)
}

export function aimGreedy(sim) {
  waitUntilTappable(sim)
  if (!canTap(sim)) return
  const { p } = bestCluster(sim)
  tap(sim, p[0], p[1])
}

const SCAN_MS = 6000, SCAN_STEP_MS = 250

export function aimPatient(sim) {
  waitUntilTappable(sim)
  if (!canTap(sim)) return
  // Scan ahead on a fork (motion is deterministic, so the fork sees the future board)
  const f = cloneSim(sim)
  let best = { n: -1, t: f.t }
  const end = f.t + SCAN_MS
  while (f.t <= end) {
    const c = bestCluster(f)
    if (c.n > best.n) best = { n: c.n, t: f.t }
    const stop = f.t + SCAN_STEP_MS
    while (f.t < stop) step(f)
  }
  if (best.n <= 1 && sim.balls.length >= 4 && canRefresh(sim)) { refresh(sim); return aimPatient(sim) }
  while (sim.t < best.t) step(sim)
  const { p } = bestCluster(sim)
  tap(sim, p[0], p[1])
}

export function aimOracle(sim, { topK = 3, tryRefresh = true } = {}) {
  waitUntilTappable(sim)
  if (!canTap(sim)) return
  const plan = oraclePlan(sim, topK)
  if (tryRefresh && canRefresh(sim)) {
    const f = cloneSim(sim)
    refresh(f); waitUntilTappable(f)
    const alt = oraclePlan(f, topK)
    if (alt.gain > plan.gain * 1.25) { refresh(sim); return aimOracle(sim, { topK, tryRefresh }) }
  }
  while (sim.t < plan.t) step(sim)
  tap(sim, plan.p[0], plan.p[1])
}

function oraclePlan(sim, topK) {
  const f = cloneSim(sim)
  let best = { gain: -1, t: f.t, p: [f.arenaW / 2, f.arenaH / 2] }
  const end = f.t + SCAN_MS
  while (f.t <= end) {
    const c = bestCluster(f)
    for (const cand of c.all.slice(0, topK)) {
      const g = payoutOf(f, cand.p)
      if (g > best.gain) best = { gain: g, t: f.t, p: cand.p }
    }
    const stop = f.t + SCAN_STEP_MS
    while (f.t < stop) step(f)
  }
  return best
}

export const AIMS = { random: aimRandom, greedy: aimGreedy, patient: aimPatient, oracle: aimOracle }

// ═══ Value of a purchase, measured by playing it out ══════════════════════
// Fork the run, apply the purchase, start a fresh board, play `taps` taps with
// the greedy aim; compare coins earned against the same fork without it.
// Averaged over a few board seeds.
function testEarnings(sim, apply, { taps = 6, seeds = 3 } = {}) {
  let total = 0
  for (let s = 0; s < seeds; s++) {
    const f = cloneSim(sim)
    f.chain = null; f.tapCircles = []
    if (apply) apply(f)
    f.st.round.clicksLeft = taps + 1          // keep the fork's round from ending
    f.st.round.refreshesLeft = 0
    f.st.runSeed = (sim.st.runSeed ^ (0x9E3779B9 * (s + 11))) >>> 0
    const clicks = f.st.round.clicksLeft
    startRound(f)                             // fresh, seeded board with the new stats
    f.st.round.clicksLeft = clicks
    const c0 = f.st.coins
    for (let i = 0; i < taps; i++) { aimGreedy(f); settle(f) }
    for (let i = 0; i < 2; i++) step(f)
    total += f.st.coins - c0
  }
  return total / seeds
}

// ═══ Mid-round buying ═════════════════════════════════════════════════════

function ownedColors(sim) { return COLOR_ORDER.filter(c => sim.st.colorBuckets[c].ballsOwned > 0) }

export function midOptions(sim) {
  const opts = [{ label: 'ball', cost: ballCost(sim), apply: f => { f.st.coins += ballCost(f); buyBall(f) }, buy: s => buyBall(s) }]
  for (const c of ownedColors(sim))
    for (const t of UPGRADE_TYPES)
      opts.push({ label: `${c}.${t}`, cost: upgradeCost(sim, c, t), apply: f => { f.st.coins += upgradeCost(f, c, t); buyUpgrade(f, c, t) }, buy: s => buyUpgrade(s, c, t) })
  for (const t of TAP_STATS)
    opts.push({ label: `tap.${t}`, cost: tapCost(sim, t), apply: f => { f.st.coins += tapCost(f, t); buyTap(f, t) }, buy: s => buyTap(s, t) })
  return opts
}

// findSuggestedColorUpgrade() from main.js — the quick-buy BUY button.
const SUG_WEIGHT = { speed: 1.20, diameter: 1.15, duration: 1.10, value: 0.80 }
const SUG_ORDER  = ['speed', 'diameter', 'duration', 'value']
function sugStat(type, bkt) {
  const s = statsFromBucket(bkt)
  return { value: s.value, speed: s.speed, diameter: s.maxRadius, duration: s.holdMs }[type]
}
export function suggestedUpgrade(sim) {
  let aff = null, any = null
  for (const c of ownedColors(sim)) {
    const bkt = sim.st.colorBuckets[c]
    const infra = (bkt.speedLevel ?? 0) + (bkt.diameterLevel ?? 0) + (bkt.durationLevel ?? 0)
    for (const t of SUG_ORDER) {
      if (infra < 4 && t === 'value') continue
      const lvl = bkt[t + 'Level'] ?? 0
      const cost = upgradeCost(sim, c, t)
      const cur = sugStat(t, bkt), nxt = sugStat(t, { ...bkt, [t + 'Level']: lvl + 1 })
      if (cur <= 0) continue
      const score = SUG_WEIGHT[t] * ((nxt - cur) / cur) / Math.pow(cost, 0.65)
      const cand = { color: c, type: t, cost, score }
      if (cost <= sim.st.coins && (!aff || score > aff.score)) aff = cand
      if (!any || score > any.score) any = cand
    }
  }
  return aff ?? any
}

// Spending budget: 'all' coins, or only the 'surplus' above this round's goal.
const budget = (sim, reserve) => reserve === 'surplus' ? sim.st.coins - sim.st.round.goal : sim.st.coins

function makeQuickbar(reserve) {
  return function midQuickbar(sim) {
    for (let g = 0; g < 100; g++) {
      const bc = ballCost(sim)
      if (budget(sim, reserve) >= bc) { buyBall(sim); continue }
      const up = suggestedUpgrade(sim)
      if (up && up.cost <= budget(sim, reserve)) { buyUpgrade(sim, up.color, up.type); continue }
      break
    }
  }
}

// Buys the option with the best measured gain/cost from surplus coins, when it
// pays for itself within `horizonRounds` rounds of 6 taps.
function makeMidRoi({ horizonRounds = 2, reserve = 'surplus' } = {}) {
  return function midRoi(sim) {
    for (let g = 0; g < 20; g++) {
      const cash = budget(sim, reserve)
      const opts = midOptions(sim).filter(o => o.cost <= cash)
      if (!opts.length) return
      const base = testEarnings(sim, null)
      let best = null
      for (const o of opts) {
        const gain = testEarnings(sim, o.apply) - base
        const score = gain / o.cost
        if (gain * horizonRounds >= o.cost && (!best || score > best.score)) best = { o, score }
      }
      if (!best) return
      best.o.buy(sim)
    }
  }
}

export const MIDS = {
  none: () => {},
  quickbar: makeQuickbar('all'),
  'quickbar-surplus': makeQuickbar('surplus'),
  roi: makeMidRoi(),
}

// ═══ Between-round store ══════════════════════════════════════════════════
const PRIORITY = ['chain_catalyst', 'clear_surge', 'amp_value', 'amp_radius', 'amp_duration', 'cool_fusion', 'warm_fusion', 'amp_speed']

function storePriority(sim) {
  const { balls, relics } = storeOffers(sim)
  const offers = [...relics.sort((a, b) => PRIORITY.indexOf(a.id) - PRIORITY.indexOf(b.id)), ...balls]
  for (const o of offers) storeBuy(sim, o)
}

// Measures each offer by playing a fresh round with it and buys every offer
// whose gain over one round of taps beats its cost, best first.
function storeRoi(sim) {
  const { balls, relics } = storeOffers(sim)
  const offers = [...balls, ...relics]
  const applyOffer = o => f => {
    if (o.kind === 'special') f.st.colorBuckets[o.colorKey].specialBalls.push(o.ballType)
    else f.st.relics.push(o.id)
    f.fx = null
  }
  const base = testEarnings(sim, null)
  const scored = offers.map(o => ({ o, gain: testEarnings(sim, applyOffer(o)) - base }))
    .filter(x => x.gain * 2 >= x.o.cost)
    .sort((a, b) => b.gain / b.o.cost - a.gain / a.o.cost)
  for (const x of scored) storeBuy(sim, x.o)
}

export const STORES = { none: () => {}, priority: storePriority, roi: storeRoi }
