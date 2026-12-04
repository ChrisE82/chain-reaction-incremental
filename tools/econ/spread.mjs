// Income spread per round on fixed builds: p10 / median / p90 and CV.
import { createRun, startRound, step, settle, COLOR_ORDER } from '../physics-sim/engine.js'
import { AIMS } from '../physics-sim/bots.js'
const aim = AIMS[process.argv[2] ?? 'patient']
for (const [N, L] of [[6, 0], [6, 4], [9, 6], [12, 6], [12, 9], [18, 9], [24, 13], [30, 13]]) {
  const xs = []
  for (let s = 0; s < 40; s++) {
    const sim = createRun({ seed: 9000 + s * 7919, vw: 212, vh: 119 })
    COLOR_ORDER.forEach((c, i) => { const b = sim.st.colorBuckets[c]; b.ballsOwned = Math.floor(N / 6) + (i < N % 6 ? 1 : 0); b.speedLevel = b.diameterLevel = b.durationLevel = L })
    sim.st.totalBallsPurchased = N; sim.st.round.goal = 0
    startRound(sim)
    while (!sim.roundOver) { const t = sim.rs.taps; aim(sim); if (sim.rs.taps === t && !sim.roundOver) step(sim); settle(sim) }
    xs.push(sim.rs.popCoins + sim.rs.chainBonusCoins + sim.rs.clearBonusCoins)
  }
  xs.sort((a, b) => a - b)
  const m = xs.reduce((a, x) => a + x, 0) / xs.length, sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length)
  console.log(`N${N} L${L}: p10 ${xs[4]} med ${xs[20]} p90 ${xs[36]} mean ${Math.round(m)} CV ${(sd / m).toFixed(2)}`)
}
