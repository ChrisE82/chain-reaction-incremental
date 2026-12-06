// tools/ml-balance/policies.js — scripted shopping policies (baselines).
//
//   none     buys nothing
//   hint     a player who follows the game: buys the next ball when the surplus
//            above the quota covers it, otherwise the in-game suggested upgrade
//            (the hint ring); in the store, takes relic then special offers it
//            can afford from surplus, then keeps following the hint
//   builder  cheapest weighted option first from surplus (balls and Size/Hold/
//            Speed at full weight, Value at 0.5, tap at 0.4), store like hint
//   random   random legal actions incl. burns and banking early (parity coverage)

import { findSuggestedColorUpgrade } from '../../src/rules.js'
import { getRelicEffects } from '../../src/store.js'
import {
  COLOR_ORDER, UPGRADE_TYPES, TAP_STATS, botRand, ballCost, upgradeCost, tapCost,
  upgradableColors, storeOffers, canBank,
} from './engine.js'

const surplus = (sim, reserve = 1) => sim.st.coins - reserve * sim.st.round.goal
const hintFor = sim => findSuggestedColorUpgrade(sim.st, getRelicEffects(sim.st.relics))

function storeTakeOffers(sim) {
  const o = storeOffers(sim)
  for (const r of o.relics) if (!r.sold && r.cost <= o.spendable) return { type: 'relic', idx: r.idx }
  for (const s of o.specials) if (!s.sold && s.cost <= o.spendable) return { type: 'special', idx: s.idx }
  return null
}

export function makeHint({ reserve = 1 } = {}) {
  const hintBuy = (sim, cash) => {
    const h = hintFor(sim)
    return h && h.cost <= cash ? { type: 'upgrade', color: h.color, stat: h.upgradeType } : null
  }
  return {
    name: `hint(r${reserve})`,
    mid(sim) {
      const cash = surplus(sim, reserve)
      if (ballCost(sim) <= cash) return { type: 'ball' }
      return hintBuy(sim, cash)
    },
    store(sim) {
      return storeTakeOffers(sim) ?? hintBuy(sim, storeOffers(sim).spendable)
    },
  }
}

export function makeBuilder({ ballW = 1, reachW = 1, valueW = 0.5, tapW = 0.4, reserve = 1 } = {}) {
  const pick = (sim, cash, allowBall) => {
    const opts = []
    if (allowBall) opts.push({ s: ballCost(sim) / ballW, c: ballCost(sim), a: { type: 'ball' } })
    for (const c of upgradableColors(sim))
      for (const t of UPGRADE_TYPES) {
        const cost = upgradeCost(sim, c, t)
        opts.push({ s: cost / (t === 'value' ? valueW : reachW), c: cost, a: { type: 'upgrade', color: c, stat: t } })
      }
    for (const t of TAP_STATS) { const cost = tapCost(sim, t); opts.push({ s: cost / tapW, c: cost, a: { type: 'tapUp', stat: t } }) }
    opts.sort((a, b) => a.s - b.s)
    return opts[0] && opts[0].c <= cash ? opts[0].a : null
  }
  return {
    name: `builder(r${reserve})`,
    mid: sim => pick(sim, surplus(sim, reserve), true),
    store: sim => storeTakeOffers(sim) ?? pick(sim, storeOffers(sim).spendable, false),
  }
}

export function makeRandom({ pBuy = 0.5, pBank = 0.15 } = {}) {
  const legalMid = sim => {
    const out = []
    if (ballCost(sim) <= sim.st.coins) out.push({ type: 'ball' })
    for (const c of upgradableColors(sim)) for (const t of UPGRADE_TYPES) if (upgradeCost(sim, c, t) <= sim.st.coins) out.push({ type: 'upgrade', color: c, stat: t })
    for (const t of TAP_STATS) if (tapCost(sim, t) <= sim.st.coins) out.push({ type: 'tapUp', stat: t })
    return out
  }
  return {
    name: 'random',
    mid(sim) {
      if (canBank(sim) && botRand(sim) < pBank) return { type: 'bank' }
      if (botRand(sim) > pBuy) return null
      const L = legalMid(sim)
      return L.length ? L[Math.floor(botRand(sim) * L.length)] : null
    },
    store(sim) {
      if (botRand(sim) > 0.8) return null
      const o = storeOffers(sim)
      const out = []
      for (const r of o.relics) if (!r.sold && r.cost <= o.spendable) out.push({ type: 'relic', idx: r.idx })
      for (const s of o.specials) if (!s.sold && s.cost <= o.spendable) out.push({ type: 'special', idx: s.idx })
      if (o.burnCost <= o.spendable) for (const c of COLOR_ORDER) {
        const b = sim.st.colorBuckets[c]
        if (b.ballsOwned > 0) out.push({ type: 'burn', color: c, ballType: null })
        for (const t of b.specialBalls) out.push({ type: 'burn', color: c, ballType: t })
      }
      for (const c of upgradableColors(sim)) for (const t of UPGRADE_TYPES) if (upgradeCost(sim, c, t) <= o.spendable) out.push({ type: 'upgrade', color: c, stat: t })
      for (const t of TAP_STATS) if (tapCost(sim, t) <= o.spendable) out.push({ type: 'tapUp', stat: t })
      return out.length ? out[Math.floor(botRand(sim) * out.length)] : null
    },
  }
}

export const POLICIES = {
  none: { name: 'none' },
  hint: makeHint(),
  builder: makeBuilder(),
  random: makeRandom(),
}
