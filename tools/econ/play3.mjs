// Full runs on the dev-ui-rebuild rules: 3 taps + buyable extra taps, normal balls only
// from 3 random shop offers, plus play2's v2 economy (still blasts, growing board, linear
// stats, shared per-color price curve).
// node --import ./tools/physics-sim/register.mjs tools/econ/play3.mjs [runs] [bots] [json]
// json: table, grow, acc, accFrom, ball0, ballG, kinkAt, kinkG, statBase, taps0, tapK, tapG
import { ECON, CHAIN, COLOR_ORDER, storeOffers, storeBuy, storeSpendable, ballCost } from '../physics-sim/engine.js'
import { installValueCurve, makeSensible } from './v2.js'
import { STORES, MIDS } from '../physics-sim/bots.js'
import { playRun } from '../physics-sim/run.js'
import './aim.js'
const RUNS = +(process.argv[2] ?? 8)
const BOTS = (process.argv[3] ?? 'skilled/sensible/shop3').split(',')
const G = JSON.parse(process.argv[4] ?? '{}')
const TABLE = G.table ?? [200, 300, 450, 650, 900, 1250, 1700]
const GROW = G.grow ?? 1.4, ACC = G.acc ?? 1.1, ACCFROM = G.accFrom ?? 12
const BALL0 = G.ball0 ?? 150, BALLG = G.ballG ?? 1.25, KINK = G.kinkAt ?? 999, KINKG = G.kinkG ?? 2
const TAPS0 = G.taps0 ?? 3, TAPK = G.tapK ?? 0.5, TAPG = G.tapG ?? 1.6
const MAXR = +(process.env.MAXR ?? 16)
CHAIN.drift = 0
installValueCurve(0.25)
const statLv = b => (b.speedLevel ?? 0) + (b.diameterLevel ?? 0) + (b.durationLevel ?? 0)
export const goal = r => { if (r <= TABLE.length) return TABLE[r - 1]; let g = TABLE[TABLE.length - 1]; for (let k = TABLE.length + 1; k <= r; k++) g *= k <= ACCFROM ? GROW : GROW * ACC ** (k - ACCFROM); return Math.round(g) }
const owned = st => { let n = 0; for (const c of COLOR_ORDER) n += st.colorBuckets[c].ballsOwned; return n }
Object.assign(ECON, {
  stats: (st, b) => { st.maxRadius = 8.5 * (1 + 0.12 * (b.diameterLevel || 0)); st.holdMs = Math.round(650 * (1 + 0.2 * (b.durationLevel || 0))); st.speed = 0.45 * (1 + 0.2 * (b.speedLevel || 0)) },
  ballCost: st => { const n = owned(st); return Math.ceil(BALL0 * BALLG ** (Math.min(n, KINK) - 6) * KINKG ** Math.max(0, n - KINK)) },
  upgradeCost: (st, color, type) => {
    if (type === 'value') return Math.ceil(60 * 1.55 ** (st.colorBuckets[color].valueLevel ?? 0))
    const base = G.statBase ?? 25
    let g = 0; for (const c of COLOR_ORDER) g += statLv(st.colorBuckets[c])
    return Math.ceil(base * 1.12 ** statLv(st.colorBuckets[color]) * 1.04 ** g)
  },
  goal,
  storeCost: (st, kind) => Math.max(kind === 'relic' ? 400 : 350, Math.ceil((kind === 'relic' ? 0.35 : 0.45) * goal(st.round.number))),
  clicks: st => TAPS0 + (st.extraClicks ?? 0),
  noMidBalls: true,
  shopBalls: true,
  tapOfferCost: st => Math.ceil(Math.max(150, TAPK * goal(st.round.number)) * TAPG ** (st.extraClicks ?? 0)),
})
// Shop bot: buys offered balls (focus colors first) and extra taps by expected gain per coin,
// then spends the rest on upgrades like the sensible mid-round bot.
const WARM = ['red', 'orange', 'yellow']
function makeShop3({ focus = WARM, ballGain = 0.1, offColor = 0.6 } = {}) {
  const mid = makeSensible({ focus })
  return function storeShop3(sim) {
    const offers = storeOffers(sim)
    const left = [...offers.normals]
    let tapOk = !!offers.tap
    for (let g = 0; g < 20; g++) {
      const spend = storeSpendable(sim)
      const opts = []
      for (const o of left) opts.push({ o, cost: ballCost(sim), gain: ballGain * (focus.includes(o.colorKey) ? 1 : offColor) })
      if (tapOk) opts.push({ o: offers.tap, cost: ECON.tapOfferCost(sim.st), gain: 1 / ECON.clicks(sim.st) })
      const best = opts.filter(x => x.cost <= spend).sort((a, b) => b.gain / b.cost - a.gain / a.cost)[0]
      if (!best) break
      if (!storeBuy(sim, best.o)) break
      if (best.o.kind === 'ball') left.splice(left.indexOf(best.o), 1); else tapOk = false   // game: one tap per visit? no limit; re-offer next loop
      if (best.o.kind === 'tap') tapOk = true
    }
    mid(sim)
  }
}
STORES.shop3 = makeShop3()
STORES['shop3-cool'] = makeShop3({ focus: ['violet', 'blue', 'green'] })
STORES['shop3-notap'] = makeShop3({}) ; { const f = STORES['shop3-notap']; STORES['shop3-notap'] = sim => { const t = ECON.tapOfferCost; ECON.tapOfferCost = null; try { f(sim) } finally { ECON.tapOfferCost = t } } }
const fmt = n => n == null ? '—' : n >= 1e6 ? n.toExponential(1).replace('e+', 'e') : n >= 1e4 ? (n / 1e3).toFixed(0) + 'k' : String(Math.round(n))
const med = xs => { const v = xs.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null }
const q = (xs, p) => { const v = xs.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(p * (v.length - 1))] : null }
for (const b of BOTS) {
  const rs = []
  for (let i = 0; i < RUNS; i++) rs.push(playRun(b, 1000 + i * 7919, { maxRounds: MAXR, knobs: { vw: 212, vh: 119, constDensity: true } }))
  if (process.env.DEBUG) { const r = rs[0]; console.log('LOG', r.log.slice(0, 80).map(l => l.label + '@' + (l.cost ?? '') + 'r' + l.round).join(' ')) }
  console.log(`\n## ${b} ${JSON.stringify(G)} cleared: median ${med(rs.map(r => r.cleared))} [${rs.map(r => r.cleared).sort((a, b) => a - b).join(' ')}]`)
  console.log('rnd  goal   earned  p10  e/goal balls taps best surv')
  for (let i = 0; i < MAXR; i++) {
    const xs = rs.map(r => r.rounds[i]).filter(Boolean); if (!xs.length) break
    const taps = med(rs.filter(r => r.rounds[i]).map(r => 3 + r.log.filter(l => l.label === 'tap' && l.round <= i).length))
    console.log(String(i + 1).padStart(3), fmt(goal(i + 1)).padStart(6), fmt(med(xs.map(x => x.earned))).padStart(8), fmt(q(xs.map(x => x.earned), 0.1)).padStart(6), med(xs.map(x => x.earned / x.goal)).toFixed(2).padStart(6), String(med(xs.map(x => x.balls))).padStart(5), String(taps).padStart(4), String(med(xs.map(x => x.bestChain))).padStart(4), `${xs.filter(x => x.passed).length}/${rs.length}`.padStart(5))
  }
}
