// Measure income per round on fixed builds (no buying): E(N, L).
// node --import ./tools/physics-sim/register.mjs tools/econ/measure.mjs <aim> <rounds> <vw>x<vh> N1,N2.. L1,L2..
import { createRun, startRound, canTap, step, settle, COLOR_ORDER } from '../physics-sim/engine.js'
import { AIMS } from '../physics-sim/bots.js'
import './aim.js'
const main = /measure\.mjs$/.test(process.argv[1] || '') && !process.env.NO_MAIN
const [aimK = 'patient', R = '4', arena = '212x119', Ns = '6,12,18', Ls = '0,4,8'] = main ? process.argv.slice(2) : []
const [vw, vh] = arena.split('x').map(Number)
export function measure(N, L, { rounds = +R, valueLevel = 0, tapLevel = 0, aim = aimK, stat = null, extra = 0, colorOnly = null } = {}) {
  const aimF = AIMS[aim]
  const out = []
  for (let s = 0; s < rounds; s++) {
    const sim = createRun({ seed: 5000 + s * 7919 + N * 31 + L, vw, vh, constDensity: !!process.env.CONST_DENSITY })
    COLOR_ORDER.forEach((c, i) => {
      const b = sim.st.colorBuckets[c]
      b.ballsOwned = Math.floor(N / 6) + (i < N % 6 ? 1 : 0)
      b.speedLevel = b.diameterLevel = b.durationLevel = L
      if (stat && (!colorOnly || colorOnly === c)) {
        if (typeof stat === 'object') for (const k in stat) b[k + 'Level'] += stat[k]
        else b[stat + 'Level'] += extra
      }
      b.valueLevel = valueLevel
    })
    sim.st.totalBallsPurchased = N
    sim.st.clicks.radiusLevel = sim.st.clicks.durationLevel = tapLevel
    sim.st.round.goal = 0
    sim.st.coins = 0
    startRound(sim)
    let best = 0
    while (!sim.roundOver) {
      const before = sim.rs.taps
      aimF(sim)
      if (sim.rs.taps === before && !sim.roundOver) step(sim)
      settle(sim)
    }
    const rs = sim.rs
    out.push({ earned: rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins, best: Math.max(0, ...rs.chains.map(c => c.len)), pops: rs.pops })
  }
  out.sort((a, b) => a.earned - b.earned)
  const mean = out.reduce((a, x) => a + x.earned, 0) / out.length
  const geo = Math.exp(out.reduce((a, x) => a + Math.log(Math.max(1, x.earned)), 0) / out.length)
  return { N, L, mean, geo, med: out[Math.floor(out.length / 2)].earned, best: Math.max(...out.map(x => x.best)), pops: out.reduce((a, x) => a + x.pops, 0) / out.length }
}
if (main) {
  const t0 = Date.now()
  for (const N of Ns.split(',').map(Number)) {
    const row = []
    for (const L of Ls.split(',').map(Number)) {
      const m = measure(N, L)
      row.push(`L${L}:${Math.round(m.geo)}/${Math.round(m.mean)}(b${m.best},p${(m.pops/6).toFixed(1)})`)
    }
    console.log(`N${N} ` + row.join('  '), `[${((Date.now() - t0) / 1000).toFixed(0)}s]`)
  }
}
