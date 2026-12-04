// Relic combo test: builds × relic sets on a growing board with drifting blasts and linear stats.
// CONST_DENSITY=1 node --import ./tools/physics-sim/register.mjs tools/econ/relics.mjs <worker> <workers> <rounds> [sets]
// Prints JSON lines {build, set, geo}.
import { ECON, CHAIN } from '../physics-sim/engine.js'
import { measure } from './measure.mjs'
const [W = '0', NW = '1', R = '6', SETS = 'pairs'] = process.argv.slice(2)
CHAIN.drift = 1
export const RELICS = {
  fuse:   { name: 'Long Fuse',   fx: (st, b) => { st.holdMs *= 1.6; st.maxRadius *= 0.85 } },
  burner: { name: 'Afterburner', fx: (st, b) => { st.speed *= 1.5; st.holdMs *= 0.75 } },
  bang:   { name: 'Big Bang',    fx: (st, b) => { st.maxRadius *= 1.3; st.speed *= 0.6 } },
  echo:   { name: 'Echo',        fx: (st, b) => { st.holdMs *= 1 + 0.06 * (b.speedLevel || 0) } },
  lens:   { name: 'Lens',        fx: (st, b) => { st.maxRadius *= 1 + 0.04 * (b.durationLevel || 0) } },
  glass:  { name: 'Glass',       fx: (st, b) => { st.value *= 2; st.maxRadius *= 0.75 } },
}
let active = []
ECON.stats = (st, b) => {
  st.maxRadius = 8.5 * (1 + 0.12 * (b.diameterLevel || 0))
  st.holdMs = 650 * (1 + 0.15 * (b.durationLevel || 0))
  st.speed = 0.45 * (1 + 0.12 * (b.speedLevel || 0))
  for (const k of active) RELICS[k].fx(st, b)
  st.holdMs = Math.round(st.holdMs)
}
const BUILDS = { size: { diameter: 12 }, hold: { duration: 12 }, speed: { speed: 12 }, mix: { diameter: 4, duration: 4, speed: 4 } }
const keys = Object.keys(RELICS)
let sets = [[]]
if (SETS === 'pairs') { sets.push(...keys.map(k => [k])); for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) sets.push([keys[i], keys[j]]) }
else sets = SETS.split(';').map(s => s ? s.split(',') : [])
const jobs = []
for (const b of Object.keys(BUILDS)) for (const s of sets) jobs.push([b, s])
jobs.forEach(([b, s], i) => {
  if (i % +NW !== +W) return
  active = s
  const m = measure(24, 4, { rounds: +R, aim: 'skilled', stat: BUILDS[b] })
  console.log(JSON.stringify({ build: b, set: s.join('+') || 'none', geo: Math.round(m.geo), pops: +m.pops.toFixed(1) }))
})
