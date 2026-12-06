// src/rules.js — pure game rules shared by the game (main.js) and the balance tools.
//
// Everything here is a function of the run state passed in: no DOM, no module
// state. main.js calls these with getState(); tools/ml-balance calls them with
// its own simulated state, so both run the same rules.

import { relicBucket, applyRelicStats, relicChainBonus, relicBoardMult } from './relics.js'
import {
  COLOR_ORDER, statsFromBucket, colorUpgradeCost, getChainMultiplier,
  getColorOrderProgress, SpecialBallDefs, RelicDefs,
} from './store.js'
import { seededRng, deriveRoundSeed } from './rng.js'

// ─── Board geometry ──────────────────────────────────────────────────────
export const VIRTUAL_W = 267
export const VIRTUAL_H = 150
export const BALL_RADIUS = 2.4
export const BALL_COLLISION_RADIUS = BALL_RADIUS * 1.15

/** Balls on the board: regular balls owned + special balls. Drives arena size. */
export function effectiveBallCount(st) {
  let n = 0
  for (const c of COLOR_ORDER) n += (st.colorBuckets[c]?.ballsOwned ?? 0) + (st.colorBuckets[c]?.specialBalls?.length ?? 0)
  return n
}

// Economy v2: past 12 balls the world keeps growing (√(n/12)) so crowding stays
// constant. ×0.794 = 212/267 restores the pre-widescreen density.
export const V2_DENSITY_SCALE = 0.794
export function arenaScaleFor(n, relics) {
  let s
  if (n <= 3)       s = 0.55
  else if (n <= 6)  s = 0.70
  else if (n <= 9)  s = 0.85
  else if (n <= 12) s = 1.00
  else              s = Math.sqrt(n / 12)
  return s * V2_DENSITY_SCALE * relicBoardMult(relics)
}

// ─── Ball stats ──────────────────────────────────────────────────────────
/**
 * Stats of a live ball on the board (makeBall / syncColorBalls / refill):
 * relic-adjusted levels, relic stat effects, global amplifiers, special-ball mults.
 */
export function liveBallStats(st, colorKey, ballType, fx) {
  const bkt   = relicBucket(st, colorKey)
  const stats = applyRelicStats(statsFromBucket(bkt), colorKey, st, bkt)
  stats.speed     *= fx.speedMult
  stats.maxRadius *= fx.radiusMult
  stats.holdMs     = Math.round(stats.holdMs * fx.durationMult)
  if (ballType && ballType !== 'normal') {
    const def = SpecialBallDefs[ballType]
    if (def) {
      if (def.speedMult)    stats.speed     *= def.speedMult
      if (def.radiusMult)   stats.maxRadius *= def.radiusMult
      if (def.durationMult) stats.holdMs     = Math.round(stats.holdMs * def.durationMult)
      if (def.growMs)       stats.growMs     = def.growMs
    }
  }
  return stats
}

// ─── Payouts ─────────────────────────────────────────────────────────────
/** Chain-end bonus (endChain). chainBase = sum of b.value over the chain. */
export function chainEndBonusFor(relics, chainLen, chainBase, fx) {
  const baseMult  = getChainMultiplier(chainLen)
  const catFactor = 1 + 0.5 * fx.chainCatalyst
  const mult      = Math.floor(baseMult * catFactor)
  return { mult, bonus: relicChainBonus(relics, chainLen, mult > 0 ? Math.floor(chainBase * mult) : 0) }
}

/**
 * Board-clear bonus: base ×3, +1 per doubling of pops per tap, cap ×5.
 * cycleBase = coins from pops this cycle, pops = pops this cycle, starts = taps this cycle.
 */
export function clearBonusFor(cycleBase, pops, starts, fx) {
  const popsPerTap = pops / Math.max(1, starts)
  const cs         = fx.clearSurge
  const effMult    = Math.min(5.0 + cs, (3.0 + cs) + Math.max(0, Math.log2(popsPerTap)))
  return Math.floor(cycleBase * effMult)
}

// ─── Between-round store ─────────────────────────────────────────────────
// Per store slot, by round: legendary 0.04% in round 1, 2.6% round 8, 5.8% round 12,
// 6% cap; rare 4% → 18% cap.
export const RELIC_TIERS = ['legendary', 'rare', 'uncommon', 'common']
export function relicTierOdds(round) {
  const legendary = Math.min(0.06, 0.0004 * round * round)
  const rare      = Math.min(0.18, 0.03 + 0.008 * round)
  const uncommon  = 0.30
  return { legendary, rare, uncommon, common: 1 - legendary - rare - uncommon }
}

/** The seeded store offers for a round: 2 special balls, 2 relics (by rarity). */
export function generateStoreOffers(st, roundNumber) {
  // Store-specific sub-RNG so board layout RNG is unaffected.
  const storeRng = seededRng(deriveRoundSeed(st.runSeed, roundNumber + 0x8000))

  // Economy v2: duplicates allowed; each extra copy of a type costs more
  const allBallCombos = []
  for (const colorKey of COLOR_ORDER)
    for (const bt of Object.keys(SpecialBallDefs)) allBallCombos.push({ colorKey, ballType: bt })
  for (let i = allBallCombos.length - 1; i > 0; i--) {
    const j = Math.floor(storeRng() * (i + 1));
    [allBallCombos[i], allBallCombos[j]] = [allBallCombos[j], allBallCombos[i]]
  }
  const ballOffers = allBallCombos.slice(0, 2)

  // Available relics (exclude sold-out non-stackables)
  const currentRelics = st.relics ?? []
  const availRelics = Object.values(RelicDefs).filter(rd2 => {
    const stackCount = currentRelics.filter(r => r === rd2.id).length
    if (!rd2.stackable && stackCount >= 1) return false
    if (rd2.maxStack && stackCount >= rd2.maxStack) return false
    return true
  })
  // Roll a tier per slot, then a relic of that tier; if none is left in that
  // tier, fall back to the next lower one.
  const relicOffers = []
  const _pool = [...availRelics]
  for (let slot = 0; slot < 2 && _pool.length; slot++) {
    const odds = relicTierOdds(roundNumber)
    let roll = storeRng(), tierIdx = 0
    for (; tierIdx < RELIC_TIERS.length - 1; tierIdx++) { roll -= odds[RELIC_TIERS[tierIdx]]; if (roll < 0) break }
    let pick = null
    for (let t = tierIdx; t < RELIC_TIERS.length && !pick; t++) {
      const inTier = _pool.filter(r => (r.rarity ?? 'common') === RELIC_TIERS[t])
      if (inTier.length) pick = inTier[Math.floor(storeRng() * inTier.length)]
    }
    if (!pick) pick = _pool[Math.floor(storeRng() * _pool.length)]
    relicOffers.push(pick); _pool.splice(_pool.indexOf(pick), 1)
  }
  return { ballOffers, relicOffers }
}

// Economy v2 store prices: indexed to the round goal so the shop keeps pace with
// the run; special balls ×1.6 per copy of that type already owned.
export function relicStoreCost(relic, goal) {
  return Math.ceil(Math.max(relic.cost, 0.35 * (goal || 300)))
}
export function specialStoreCost(def, st, goal) {
  let copies = 0
  for (const c of COLOR_ORDER) copies += (st.colorBuckets[c]?.specialBalls ?? []).filter(t => t === def.id).length
  return Math.ceil(Math.max(def.cost, 0.45 * (goal || 300)) * Math.pow(1.6, copies))
}

// ─── Suggested upgrade (the in-game hint ring) ───────────────────────────
// Scores every color × stat buy by how much it raises the expected payout of
// one tap for this build, per coin.
//  - A held blast catches balls in its own area plus balls that run into it
//    while held: swept area ≈ π(r+b)² + 2(r+b)·v̄·hold.
//  - Branching R = density × mean catch area. Expected chain length is the
//    subcritical 1/(1−R) or the percolating share of the board, whichever is larger.
//  - Payout ≈ length × mean ball value × (1 + chain multiplier), with relic chain bonuses.
export function hintBallStats(st, colorKey, ballType, fx) {
  const bkt   = relicBucket(st, colorKey)
  const stats = applyRelicStats(statsFromBucket(bkt), colorKey, st, bkt)
  stats.speed *= fx.speedMult; stats.maxRadius *= fx.radiusMult; stats.holdMs *= fx.durationMult
  const def = ballType !== 'normal' ? SpecialBallDefs[ballType] : null
  if (def) {
    if (def.speedMult)    stats.speed     *= def.speedMult
    if (def.radiusMult)   stats.maxRadius *= def.radiusMult
    if (def.durationMult) stats.holdMs    *= def.durationMult
    if (def.growMs)       stats.growMs     = def.growMs
  }
  return stats
}

export function expectedTapPayout(st, fx) {
  const balls = []
  for (const c of COLOR_ORDER) {
    const bkt = st.colorBuckets[c]
    if (!bkt) continue
    const n = bkt.ballsOwned ?? 0
    if (n > 0) { const s = hintBallStats(st, c, 'normal', fx); for (let i = 0; i < n; i++) balls.push(s) }
    for (const t of bkt.specialBalls ?? []) balls.push(hintBallStats(st, c, t, fx))
  }
  const N = balls.length
  if (N < 2) return 0
  // NB: uses the live state's relics for Cramped, like the game's getArenaScale()
  const scale = arenaScaleFor(N, st.relics)
  const area  = VIRTUAL_W * VIRTUAL_H * scale * scale
  const vBar  = balls.reduce((a, b) => a + b.speed, 0) / N * 0.06   // world units per ms
  let catchSum = 0, valueSum = 0
  for (const b of balls) {
    const r = b.maxRadius + BALL_RADIUS
    const live = b.holdMs + 0.5 * (b.growMs + b.shrinkMs)
    catchSum += Math.PI * r * r + 2 * r * vBar * live
    valueSum += b.value
  }
  const R = (N - 1) / area * (catchSum / N)
  let x = 0
  if (R > 1) { x = 0.5; for (let i = 0; i < 30; i++) x = 1 - Math.exp(-R * x) }
  const sub = R < 1 ? 1 / (1 - R) : N
  const L   = Math.max(1, Math.min(N, Math.max(sub, N * x)))
  const base  = L * (valueSum / N)
  const Lr    = Math.round(L)
  const mult  = getChainMultiplier(Lr)
  const bonus = relicChainBonus(st.relics, Lr, mult > 0 ? base * mult : 0)
  return base + bonus
}

// How strongly the ring prefers the most-invested color (2 = up to 3× score).
export const SUGGEST_COMMIT_BONUS = 2.0

/** { color, upgradeType, cost, score, marginalGain } for the best upgrade; best affordable first. */
export function findSuggestedColorUpgrade(st, fx) {
  const cycle = getColorOrderProgress(st).cycle
  const now   = expectedTapPayout(st, fx)
  let bestAffordable = null, bestAny = null
  const invest = c => {
    const b = st.colorBuckets[c] ?? {}
    return (b.ballsOwned ?? 0) + (b.specialBalls?.length ?? 0)
      + 1.5 * ((b.valueLevel ?? 0) + (b.diameterLevel ?? 0) + (b.durationLevel ?? 0) + (b.speedLevel ?? 0))
  }
  const topInvest = Math.max(1, ...COLOR_ORDER.map(invest))
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    if (!bkt || ((bkt.ballsOwned ?? 0) === 0 && !(bkt.specialBalls?.length))) continue
    const commit = 1 + SUGGEST_COMMIT_BONUS * (invest(colorKey) / topInvest) ** 2
    for (const upgradeType of ['value', 'diameter', 'duration', 'speed']) {
      const level = bkt[upgradeType + 'Level'] ?? 0
      const cost  = colorUpgradeCost(upgradeType, level, cycle, colorKey, st)
      const next  = { ...st, colorBuckets: { ...st.colorBuckets, [colorKey]: { ...bkt, [upgradeType + 'Level']: level + 1 } } }
      const gain  = expectedTapPayout(next, fx) - now
      const score = commit * gain / Math.max(1, cost)
      const cand  = { color: colorKey, upgradeType, cost, score, marginalGain: now > 0 ? gain / now : 0 }
      if (cost <= st.coins && (!bestAffordable || score > bestAffordable.score)) bestAffordable = cand
      if (!bestAny || score > bestAny.score) bestAny = cand
    }
  }
  return bestAffordable ?? bestAny
}

/** Colors whose upgrades the UI shows (shopGrid ownedColors): owns a ball or a special ball. */
export function upgradeableColors(st) {
  return COLOR_ORDER.filter(c => {
    const b = st.colorBuckets[c]
    return b && ((b.ballsOwned ?? 0) > 0 || (b.specialBalls?.length ?? 0) > 0)
  })
}
