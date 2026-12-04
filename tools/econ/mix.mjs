// Mixed vs single-stat builds at equal levels added. ONE=red to add to one color only.
// CONST_DENSITY=1 CURVE=compound node --import ./tools/physics-sim/register.mjs tools/econ/mix.mjs <aim> <rounds> N L X
import { ECON, CHAIN } from '../physics-sim/engine.js'
import { measure } from './measure.mjs'
const [aim = 'skilled', R = '8', N = '24', L = '4', X = '12'] = process.argv.slice(2)
const G = { r: +(process.env.GR || 1.10), h: +(process.env.GH || 1.15), s: +(process.env.GS || 1.12) }
if (process.env.CURVE === 'compound') ECON.stats = (st, b) => {
  st.maxRadius = 8.5 * G.r ** (b.diameterLevel || 0)
  st.holdMs = Math.round(650 * G.h ** (b.durationLevel || 0))
  st.speed = 0.45 * G.s ** (b.speedLevel || 0)
}
const K = { r: +(process.env.KR || 0.12), h: +(process.env.KH || 0.15), s: +(process.env.KS || 0.12) }
// Linear, uncapped: each stat alone gives shrinking % gains, but they multiply in the catch area, so mixing wins.
if (process.env.CURVE === 'linear') ECON.stats = (st, b) => {
  st.maxRadius = 8.5 * (1 + K.r * (b.diameterLevel || 0))
  st.holdMs = Math.round(650 * (1 + K.h * (b.durationLevel || 0)))
  st.speed = 0.45 * (1 + K.s * (b.speedLevel || 0))
}
CHAIN.drift = +(process.env.DRIFT || 0)
const x = +X, t = x / 3, h = x / 2
const builds = {
  'size only': { diameter: x }, 'hold only': { duration: x }, 'speed only': { speed: x },
  'size+hold': { diameter: h, duration: h }, 'speed+hold': { speed: h, duration: h }, 'size+speed': { diameter: h, speed: h },
  'all three': { diameter: t, duration: t, speed: t },
  ...(process.env.MIXL ? { ['mix +' + process.env.MIXL + ' each']: { diameter: +process.env.MIXL, duration: +process.env.MIXL, speed: +process.env.MIXL } } : {}),
}
const colorOnly = process.env.ONE || null
const base = measure(+N, +L, { rounds: +R, aim })
const out = [`drift${CHAIN.drift} ${process.env.CURVE || 'plateau'}${colorOnly ? ' [' + colorOnly + ']' : ''} N${N} L${L} +${X} base ${Math.round(base.geo)}`]
for (const [k, st] of Object.entries(builds)) out.push(`${k}: x${(measure(+N, +L, { rounds: +R, aim, stat: st, colorOnly }).geo / base.geo).toFixed(2)}`)
console.log(out.join(' | '))
