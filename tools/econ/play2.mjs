// Full runs on the dev-economy-v2 game rules (still blasts, growing board, linear stats,
// shared per-color price curve, ball price on balls owned, goal-indexed store).
// node --import ./tools/physics-sim/register.mjs tools/econ/play2.mjs [runs] [bots] [goalsJSON]
import { ECON, CHAIN, COLOR_ORDER } from '../physics-sim/engine.js'
import { installValueCurve } from './v2.js'
import { playRun } from '../physics-sim/run.js'
import './aim.js'
const RUNS = +(process.argv[2] ?? 8)
const BOTS = (process.argv[3] ?? 'skilled/builder-safe').split(',')
const G = JSON.parse(process.argv[4] ?? '{}')
const TABLE = G.table ?? [300, 450, 700, 1000, 1500, 2300, 3400]
const GROW = G.grow ?? 1.8, ACC = G.acc ?? 1.1, ACCFROM = G.accFrom ?? 12
const BALL0 = G.ball0 ?? 250, BALLG = G.ballG ?? 1.3
const MAXR = +(process.env.MAXR ?? 16)
CHAIN.drift = 0
installValueCurve(0.25)
const statLv = b => (b.speedLevel ?? 0) + (b.diameterLevel ?? 0) + (b.durationLevel ?? 0)
const goal = r => { if (r <= TABLE.length) return TABLE[r - 1]; let g = TABLE[TABLE.length - 1]; for (let k = TABLE.length + 1; k <= r; k++) g *= k <= ACCFROM ? GROW : GROW * ACC ** (k - ACCFROM); return Math.round(g) }
Object.assign(ECON, {
  stats: (st, b) => { st.maxRadius = 8.5 * (1 + 0.12 * (b.diameterLevel || 0)); st.holdMs = Math.round(650 * (1 + 0.2 * (b.durationLevel || 0))); st.speed = 0.45 * (1 + 0.2 * (b.speedLevel || 0)) },
  ballCost: st => { let n = 0; for (const c of COLOR_ORDER) n += st.colorBuckets[c].ballsOwned; return Math.ceil(BALL0 * BALLG ** (n - 6)) },
  upgradeCost: (st, color, type) => {
    if (type === 'value') return Math.ceil(60 * 1.55 ** (st.colorBuckets[color].valueLevel ?? 0))
    const base = G.statBase ?? 40
    let g = 0; for (const c of COLOR_ORDER) g += statLv(st.colorBuckets[c])
    return Math.ceil(base * 1.12 ** statLv(st.colorBuckets[color]) * 1.04 ** g)
  },
  goal,
  storeCost: (st, kind) => Math.max(kind === 'relic' ? 400 : 350, Math.ceil((kind === 'relic' ? 0.35 : 0.45) * goal(st.round.number))),
})
const fmt = n => n == null ? '—' : n >= 1e6 ? n.toExponential(1).replace('e+', 'e') : n >= 1e4 ? (n / 1e3).toFixed(0) + 'k' : String(Math.round(n))
const med = xs => { const v = xs.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null }
for (const b of BOTS) {
  const rs = []
  for (let i = 0; i < RUNS; i++) rs.push(playRun(b, 1000 + i * 7919, { maxRounds: MAXR, knobs: { vw: 212, vh: 119, constDensity: true } }))
  if (process.env.DEBUG) { const r = rs[0]; console.log('LOG', r.log.slice(0, 60).map(l => l.label + '@' + (l.cost ?? '')).join(' ')); console.log('FINAL', JSON.stringify(Object.fromEntries(Object.entries(r.final.colorBuckets).map(([c, x]) => [c, [x.ballsOwned, x.speedLevel, x.diameterLevel, x.durationLevel, x.valueLevel]]))), 'coins', r.final.coins) }
  console.log(`\n## ${b} ${JSON.stringify(G)} cleared: median ${med(rs.map(r => r.cleared))} [${rs.map(r => r.cleared).sort((a, b) => a - b).join(' ')}]`)
  console.log('rnd  goal   earned  e/goal balls best surv')
  for (let i = 0; i < MAXR; i++) {
    const xs = rs.map(r => r.rounds[i]).filter(Boolean); if (!xs.length) break
    console.log(String(i + 1).padStart(3), fmt(goal(i + 1)).padStart(6), fmt(med(xs.map(x => x.earned))).padStart(8), med(xs.map(x => x.earned / x.goal)).toFixed(2).padStart(6), String(med(xs.map(x => x.balls))).padStart(5), String(med(xs.map(x => x.bestChain))).padStart(4), `${xs.filter(x => x.passed).length}/${rs.length}`.padStart(5))
  }
}
