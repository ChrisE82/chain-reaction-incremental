// tools/ml-balance/shop-policy.js — a small, readable, parameterized shopping policy.
//
// The search (rl/search.py) tunes a vector of numbers; this file says what each one means.
// Every number is printed by name in the report, so a learned policy reads as
// "Speed base +1.8, keeps 1.4x quota in reserve, takes Glass over everything".
//
// Mid-round (before each tap) and in the store, every purchasable upgrade option o gets
//   score(o) = base[type(o)] + cost·log(cost/quota) + focus·(color share − 1/colors owned)
//            + hint·[o is the in-game hint] + mix·(color's mean stat level − this stat's level)/5
//            + ballsN·(balls/24)            (ball option only)
// The policy buys the best option with score > 0 that leaves coins ≥ reserve × quota
// (mid-round) or that the store budget covers (store, plus keepStore × quota kept).
// With save > 0 it only ever buys the single best option, waiting until it can afford it.
// Store order: relics (score = relic[id] + relicCost·log(cost/quota)), then specials
// (special[type] + specialCost·log(cost/quota)), then an optional burn, then upgrades.
// bank: banks early once coins ≥ exp(bank) × quota (bank ≥ 3 means never).

import { findSuggestedColorUpgrade } from '../../src/rules.js'
import { getRelicEffects, RelicDefs, SpecialBallDefs } from '../../src/store.js'
import {
  COLOR_ORDER, UPGRADE_TYPES, TAP_STATS, ballCost, upgradeCost, tapCost,
  upgradableColors, storeOffers, canBank,
} from './engine.js'

export const RELIC_IDS = Object.keys(RelicDefs).sort()
export const SPECIAL_IDS = Object.keys(SpecialBallDefs).sort()
const OPT_TYPES = ['ball', 'value', 'diameter', 'duration', 'speed', 'tapRadius', 'tapDuration']
export const STAT_LABEL = { value: 'Value', diameter: 'Size', duration: 'Hold', speed: 'Speed' }

export const PARAMS = [
  ...OPT_TYPES.map(t => ({ name: `base.${t}`, init: t === 'ball' ? 0.5 : t.startsWith('tap') ? -0.5 : 0.3 })),
  { name: 'cost', init: -0.5 },
  { name: 'focus', init: 0 },
  { name: 'hint', init: 0.5 },
  { name: 'mix', init: 0 },
  { name: 'ballsN', init: 0 },
  { name: 'save', init: -1 },
  { name: 'reserve', init: 0 },        // mid-round reserve = exp(reserve) × quota
  { name: 'keepStore', init: 0 },      // store keeps max(0, keepStore) × quota on top of the quota
  ...RELIC_IDS.map(id => ({ name: `relic.${id}`, init: 0.5 })),
  { name: 'relicCost', init: -0.5 },
  ...SPECIAL_IDS.map(id => ({ name: `special.${id}`, init: 0.3 })),
  { name: 'specialCost', init: -0.5 },
  { name: 'burn', init: -1 },
  { name: 'bank', init: 3.5 },
]
export const N_PARAMS = PARAMS.length

export function paramsFromVector(v) {
  const p = {}
  PARAMS.forEach((d, i) => { p[d.name] = v?.[i] ?? d.init })
  return p
}

function colorLevels(b) { return b.valueLevel + b.diameterLevel + b.durationLevel + b.speedLevel }
const STAT_FIELD = { value: 'valueLevel', diameter: 'diameterLevel', duration: 'durationLevel', speed: 'speedLevel' }

/** Every upgrade-type option with its score. allowBall: mid-round only (the store has no ball button). */
function scoredOptions(sim, p, allowBall) {
  const st = sim.st, goal = Math.max(1, st.round.goal)
  const cols = upgradableColors(sim)
  let totalLv = 0
  for (const c of COLOR_ORDER) totalLv += colorLevels(st.colorBuckets[c])
  const hint = findSuggestedColorUpgrade(st, getRelicEffects(st.relics))
  const nBalls = sim.balls.length
  const opts = []
  if (allowBall) {
    const c = ballCost(sim)
    opts.push({ a: { type: 'ball' }, cost: c, cat: 'ball',
      s: p['base.ball'] + p.cost * Math.log(c / goal) + p.ballsN * (nBalls / 24) })
  }
  for (const col of cols) {
    const b = st.colorBuckets[col]
    const lv = colorLevels(b)
    const share = totalLv > 0 ? lv / totalLv : 0
    const meanLv = lv / 4
    for (const t of UPGRADE_TYPES) {
      const c = upgradeCost(sim, col, t)
      const isHint = hint && hint.color === col && hint.upgradeType === t ? 1 : 0
      opts.push({ a: { type: 'upgrade', color: col, stat: t }, cost: c, cat: t,
        s: p[`base.${t}`] + p.cost * Math.log(c / goal) + p.focus * (share - 1 / cols.length)
          + p.hint * isHint + p.mix * (meanLv - b[STAT_FIELD[t]]) / 5 })
    }
  }
  for (const t of TAP_STATS) {
    const c = tapCost(sim, t)
    const key = t === 'radius' ? 'tapRadius' : 'tapDuration'
    opts.push({ a: { type: 'tapUp', stat: t }, cost: c, cat: key, s: p[`base.${key}`] + p.cost * Math.log(c / goal) })
  }
  return opts.filter(o => Number.isFinite(o.cost) && o.s > 0).sort((x, y) => y.s - x.s)
}

function pickUpgrade(sim, p, cash, allowBall) {
  const opts = scoredOptions(sim, p, allowBall)
  if (!opts.length) return null
  if (p.save > 0) return opts[0].cost <= cash ? opts[0] : null
  return opts.find(o => o.cost <= cash) ?? null
}

/**
 * A policy object for episode.js / runenv.js: mid(sim), store(sim).
 */
export function makeParamPolicy(vec, name = 'param') {
  const p = paramsFromVector(vec)
  const pol = {
    name, params: p, burnedThisStore: -1,
    mid(sim) {
      const goal = sim.st.round.goal
      if (p.bank < 3 && canBank(sim) && sim.st.coins >= Math.exp(p.bank) * goal && sim.rs.taps > 0) return { type: 'bank' }
      const cash = sim.st.coins - Math.exp(p.reserve) * goal
      const o = pickUpgrade(sim, p, cash, true)
      if (!o) return null
      return o.a
    },
    store(sim) {
      const of = storeOffers(sim)
      const goal = Math.max(1, sim.st.round.goal)
      const cash = of.spendable - Math.max(0, p.keepStore) * goal
      const rel = of.relics.filter(r => !r.sold && r.cost <= cash)
        .map(r => ({ r, s: p[`relic.${r.id}`] + p.relicCost * Math.log(r.cost / goal) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s)
      if (rel.length) return { type: 'relic', idx: rel[0].r.idx }
      const sp = of.specials.filter(s => !s.sold && s.cost <= cash)
        .map(s => ({ o: s, s: p[`special.${s.ballType}`] + p.specialCost * Math.log(s.cost / goal) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s)
      if (sp.length) return { type: 'special', idx: sp[0].o.idx }
      if (p.burn > 0 && this.burnedThisStore !== sim.st.round.number && of.burnCost <= cash) {
        // burn a plain ball from the color with the fewest upgrade levels (that still has one)
        let best = null
        for (const c of COLOR_ORDER) {
          const b = sim.st.colorBuckets[c]
          if (b.ballsOwned > 0 && (!best || colorLevels(b) < colorLevels(sim.st.colorBuckets[best]))) best = c
        }
        this.burnedThisStore = sim.st.round.number
        if (best) return { type: 'burn', color: best, ballType: null }
      }
      const o = pickUpgrade(sim, p, cash, false)
      if (!o) return null
      return o.a
    },
  }
  return pol
}

/**
 * Playstyle descriptors of a finished run (end state + spend record).
 *   focus      top color's share of all upgrade levels (1/6 spread … 1 one color)
 *   statShare  share of levels per stat {value, diameter, duration, speed}
 *   ballShare  share of coins spent on balls
 *   relics     relics owned
 */
export function describeRun(st, spend) {
  let tot = 0, top = 0
  const stat = { value: 0, diameter: 0, duration: 0, speed: 0 }
  for (const c of COLOR_ORDER) {
    const b = st.colorBuckets[c]
    const l = colorLevels(b)
    tot += l; top = Math.max(top, l)
    for (const t of UPGRADE_TYPES) stat[t] += b[STAT_FIELD[t]]
  }
  const spent = Object.values(spend).reduce((a, b) => a + b, 0)
  const statShare = Object.fromEntries(UPGRADE_TYPES.map(t => [t, tot ? stat[t] / tot : 0]))
  return {
    focus: tot ? top / tot : 0, statShare, levels: tot,
    ballShare: spent ? (spend.ball ?? 0) / spent : 0,
    relics: st.relics.length, relicIds: [...st.relics],
    specials: COLOR_ORDER.reduce((n, c) => n + st.colorBuckets[c].specialBalls.length, 0),
    spend: { ...spend },
  }
}
