// tools/econ/v2.js — economy v2 ("from first principles"), as hooks for the physics sim.
// Every formula takes a params object P so the search can vary it.
import { ECON } from '../physics-sim/engine.js'
import { COLOR_ORDER } from '../../src/store.js'

export const DEFAULTS = {
  // Balls: gentle ×ballEarly per ball up to the kink, then ×ballLate. Kink = the cost breakthrough.
  ball0: 250, ballEarly: 1.2, ballKink: 12, ballLate: 1.45,
  // Reach upgrades (speed/diameter/duration) per color track: c_t × reachGrowth^L
  reachBase: { speed: 40, diameter: 25, duration: 20 }, reachGrowth: 1.4,
  // Value per color track
  valueBase: 40, valueGrowth: 1.5,
  // Tap upgrades
  tapBase: { radius: 150, duration: 120 }, tapGrowth: 1.5,
  // Store relics and special balls: priced as a share of the current round's quota
  storeShare: { relic: 0.35, special: 0.45 }, storeFloor: 200,
  // Goals: hand-set table, then ratio G0 growing ×accel per round (log-quadratic, Balatro-style)
  goalTable: [300, 600, 1000, 1800, 3000, 5000, 8000, 14000],
  goalG0: 2.5, goalAccel: 1.15,
}

const pow = Math.pow
export function makeEcon(P = DEFAULTS) {
  const ballCost = n => {
    const early = Math.min(n, P.ballKink) - 6
    const late = Math.max(0, n - P.ballKink)
    return Math.ceil(P.ball0 * pow(P.ballEarly, early) * pow(P.ballLate, late))
  }
  const goal = r => {
    const t = P.goalTable
    if (r <= t.length) return t[r - 1]
    let g = t[t.length - 1]
    for (let k = 1; k <= r - t.length; k++) g *= P.goalG0 * pow(P.goalAccel, k - 1)
    return Math.round(g)
  }
  return {
    ballCost: st => ballCost(st.totalBallsPurchased),
    upgradeCost: (st, color, type) => {
      const L = st.colorBuckets[color][type + 'Level'] ?? 0
      if (type === 'value') return Math.ceil(P.valueBase * pow(P.valueGrowth, L))
      return Math.ceil(P.reachBase[type] * pow(P.reachGrowth, L))
    },
    tapCost: (st, stat) => Math.ceil(P.tapBase[stat] * pow(P.tapGrowth, st.clicks[stat + 'Level'] ?? 0)),
    goal,
    storeCost: (st, kind) => Math.max(P.storeFloor, Math.ceil(P.storeShare[kind] * goal(st.round.number))),
    _ballCostN: ballCost,
  }
}

export function installEcon(P = DEFAULTS) {
  const e = makeEcon(P)
  Object.assign(ECON, { ballCost: e.ballCost, upgradeCost: e.upgradeCost, tapCost: e.tapCost, goal: e.goal, storeCost: e.storeCost })
  return e
}
export function uninstallEcon() { for (const k of Object.keys(ECON)) ECON[k] = null }

// Value: near-linear, 10 × (1 + 0.25 L) for L ≲ 40 (plateau with a huge curve).
import { EconomyConstants } from '../../src/store.js'
export function installValueCurve(perLevel = 0.25) {
  EconomyConstants.value.maxBonus = perLevel * 1000
  EconomyConstants.value.curve = 1000
}

// "builder" mid-round policy: a player who knows chains are the point.
// Buys from surplus, cheapest weighted option first: balls and reach at full
// weight, value at valueW, tap at tapW.
import { MIDS } from '../physics-sim/bots.js'
import { ballCost, upgradeCost, tapCost, buyBall, buyUpgrade, buyTap, UPGRADE_TYPES, TAP_STATS } from '../physics-sim/engine.js'
export function makeBuilder({ ballW = 1, reachW = 1, valueW = 0.5, tapW = 0.4, reserve = 1.0 } = {}) {
  return function midBuilder(sim) {
    for (let g = 0; g < 400; g++) {
      const cash = sim.st.coins - reserve * sim.st.round.goal
      const opts = [{ s: ballCost(sim) / ballW, c: ballCost(sim), buy: () => buyBall(sim) }]
      for (const c of COLOR_ORDER) {
        if (!sim.st.colorBuckets[c].ballsOwned) continue
        for (const t of UPGRADE_TYPES) {
          const cost = upgradeCost(sim, c, t)
          opts.push({ s: cost / (t === 'value' ? valueW : reachW), c: cost, buy: () => buyUpgrade(sim, c, t) })
        }
      }
      for (const t of TAP_STATS) { const cost = tapCost(sim, t); opts.push({ s: cost / tapW, c: cost, buy: () => buyTap(sim, t) }) }
      opts.sort((a, b) => a.s - b.s)
      const o = opts[0]
      if (o.c > cash) return
      o.buy()
    }
  }
}
MIDS.builder = makeBuilder()
MIDS['builder-value'] = makeBuilder({ valueW: 1.5, reachW: 0.7, ballW: 0.7 })
MIDS['builder-safe'] = makeBuilder({ reserve: 1.6 })

// A "sensible player" shop: commits to a focus group of colors, rotates Size/Hold/Speed
// within them (equal-ish spend), adds Value once a color has some reach, and buys a ball
// whenever it costs no more than ballW x the cheapest focus upgrade. Spends only coins
// above reserve x goal.
const WARM = ['red', 'orange', 'yellow'], COOL = ['violet', 'blue', 'green']
export function makeSensible({ focus = WARM, ballW = 2.5, valueAt = 6, reserve = 1.0 } = {}) {
  return function midSensible(sim) {
    for (let g = 0; g < 400; g++) {
      const cash = sim.st.coins - reserve * sim.st.round.goal
      const opts = []
      for (const c of focus) {
        const b = sim.st.colorBuckets[c]
        if (!b.ballsOwned) continue
        const lv = (b.speedLevel ?? 0) + (b.diameterLevel ?? 0) + (b.durationLevel ?? 0)
        // rotate: prefer the stat with the fewest levels in this color
        const stats = ['diameter', 'duration', 'speed'].sort((x, y) => (b[x + 'Level'] ?? 0) - (b[y + 'Level'] ?? 0))
        opts.push({ c: upgradeCost(sim, c, stats[0]), buy: () => buyUpgrade(sim, c, stats[0]) })
        if (lv >= valueAt) opts.push({ c: upgradeCost(sim, c, 'value') * 1.5, real: upgradeCost(sim, c, 'value'), buy: () => buyUpgrade(sim, c, 'value') })
      }
      opts.sort((a, b) => a.c - b.c)
      const cheapest = opts[0]
      const bc = ballCost(sim)
      let o = cheapest
      if (!o || bc <= ballW * o.c) o = { c: bc, buy: () => buyBall(sim) }
      const price = o.real ?? o.c
      if (price > cash) return
      o.buy()
    }
  }
}
MIDS.sensible = makeSensible()
MIDS['sensible-cool'] = makeSensible({ focus: COOL })
MIDS['sensible-all'] = makeSensible({ focus: [...WARM, ...COOL] })
