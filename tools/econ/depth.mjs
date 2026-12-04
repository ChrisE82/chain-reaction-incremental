// Chain-depth prototype: income and best chain vs depth cap.
// node --import ./tools/physics-sim/register.mjs tools/econ/depth.mjs <aim> <rounds> N1,N2 L1,L2 D1,D2
import { CHAIN } from '../physics-sim/engine.js'
import { measure } from './measure.mjs'
const [aim = 'skilled', R = '4', Ns = '12,24', Ls = '4,9', Ds = '2,3,4,6,99'] = process.argv.slice(2)
for (const N of Ns.split(',').map(Number)) for (const L of Ls.split(',').map(Number)) {
  const row = []
  for (const D of Ds.split(',').map(Number)) {
    CHAIN.depth = D
    const m = measure(N, L, { rounds: +R, aim })
    row.push(`D${D}:${Math.round(m.geo)}(b${m.best})`)
  }
  console.log(`N${N} L${L}  ` + row.join('  '))
}
