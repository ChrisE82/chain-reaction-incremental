// Per-stat value: base build at L, then +X in one stat (all colors, or ONE=red for one color).
// CONST_DENSITY=1 CURVE=compound node --import ./tools/physics-sim/register.mjs tools/econ/stat3.mjs <aim> <rounds> N L X
import { ECON } from '../physics-sim/engine.js'
import { measure } from './measure.mjs'
const [aim = 'skilled', R = '6', N = '24', L = '4', X = '4'] = process.argv.slice(2)
// Compounding, uncapped stat curves (proposal): every level is worth the same factor.
const G = { r: +(process.env.GR || 1.10), h: +(process.env.GH || 1.15), s: +(process.env.GS || 1.12) }
if (process.env.CURVE === 'compound') ECON.stats = (st, b) => {
  st.maxRadius = 8.5 * G.r ** (b.diameterLevel || 0)
  st.holdMs = Math.round(650 * G.h ** (b.durationLevel || 0))
  st.speed = 0.45 * G.s ** (b.speedLevel || 0)
}
const colorOnly = process.env.ONE || null
const base = measure(+N, +L, { rounds: +R, aim })
const row = [`N${N} L${L} base ${Math.round(base.geo)} p${base.pops.toFixed(0)}`]
for (const st of ['speed', 'diameter', 'duration']) {
  const m = measure(+N, +L, { rounds: +R, aim, stat: st, extra: +X, colorOnly })
  row.push(`${st === 'diameter' ? 'size' : st === 'duration' ? 'hold' : st}+${X}: x${(m.geo / base.geo).toFixed(2)} p${m.pops.toFixed(0)}`)
}
console.log((colorOnly ? `[${colorOnly} only] ` : '') + (process.env.CURVE || 'plateau') + ' ' + row.join(' | '))
