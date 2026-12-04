// Per-color builds: even vs one focused color, for reach and chain depth.
// node --import ./tools/physics-sim/register.mjs tools/econ/focus.mjs <aim> <rounds>
import { createRun, startRound, step, settle, COLOR_ORDER, CHAIN } from '../physics-sim/engine.js'
import { AIMS } from '../physics-sim/bots.js'
import './aim.js'
const [aim = 'skilled', R = '4', mode = 'carrier'] = process.argv.slice(2)
CHAIN.mode = mode
function run(build) {
  const out = []
  for (let s = 0; s < +R; s++) {
    const sim = createRun({ seed: 9000 + s * 7919, vw: 212, vh: 119 })
    COLOR_ORDER.forEach((c, i) => {
      const b = sim.st.colorBuckets[c], f = build[i === 5 ? 'focus' : 'rest']
      b.ballsOwned = f.n
      b.speedLevel = b.diameterLevel = b.durationLevel = f.L
      b.depth = f.D
    })
    CHAIN.depth = (sim, c) => sim.st.colorBuckets[c].depth
    sim.st.totalBallsPurchased = COLOR_ORDER.reduce((a, c) => a + sim.st.colorBuckets[c].ballsOwned, 0)
    sim.st.round.goal = 0; sim.st.coins = 0
    startRound(sim)
    while (!sim.roundOver) { const t = sim.rs.taps; AIMS[aim](sim); if (sim.rs.taps === t && !sim.roundOver) step(sim); settle(sim) }
    const rs = sim.rs
    out.push({ e: rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins, best: Math.max(0, ...rs.chains.map(c => c.len)) })
  }
  const geo = Math.exp(out.reduce((a, x) => a + Math.log(Math.max(1, x.e)), 0) / out.length)
  return `${Math.round(geo)} (best ${Math.max(...out.map(x => x.best))})`
}
const B = (rest, focus) => ({ rest, focus })
const cases = {
  // 24 balls, total reach levels ~36, total depth ~24
  'even      n4 L6 D4':                 B({ n: 4, L: 6, D: 4 }, { n: 4, L: 6, D: 4 }),
  'reach-focus red L16, rest L4 D4':    B({ n: 4, L: 4, D: 4 }, { n: 4, L: 16, D: 4 }),
  'depth-focus red D9, rest D3 L6':     B({ n: 4, L: 6, D: 3 }, { n: 4, L: 6, D: 9 }),
  'all-in red L16 D9, rest L4 D3':      B({ n: 4, L: 4, D: 3 }, { n: 4, L: 16, D: 9 }),
  'balls-in red n9 L16 D9, rest n3 L4 D3': B({ n: 3, L: 4, D: 3 }, { n: 9, L: 16, D: 9 }),
}
for (const [k, b] of Object.entries(cases)) console.log(k.padEnd(40), run(b))
