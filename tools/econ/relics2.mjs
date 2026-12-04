// Relic pool v2: per-color builds × relic sets (singles, pairs, trios).
// Growing board, drifting blasts, linear uncapped stats, shared price counter (equal spend = equal total levels).
// NO_MAIN=1 CONST_DENSITY=1 node --import ./tools/physics-sim/register.mjs tools/econ/relics2.mjs <worker> <workers> <rounds> <mode> [sets]
//   mode: pairs | trios | list (sets = "a,b;c,d")
import { ECON, CHAIN, createRun, startRound, step, settle, COLOR_ORDER, SpecialBallDefs } from '../physics-sim/engine.js'
// Chris: Anchor = slow, large, long hold.
Object.assign(SpecialBallDefs.anchor, { speedMult: 0.3, radiusMult: 1.5, durationMult: 2.0 })
import { AIMS } from '../physics-sim/bots.js'
import './aim.js'
const [W = '0', NW = '1', R = '6', MODE = 'pairs', SETS = ''] = process.argv.slice(2)
CHAIN.drift = +(process.env.DRIFT ?? 1)
const WARM = ['red', 'orange', 'yellow'], COOL = ['violet', 'blue', 'green']
const LV = (b, k) => b[k + 'Level'] || 0
const STATS = ['diameter', 'duration', 'speed']
const KS = { diameter: 0.12, duration: +(process.env.KH || 0.2), speed: +(process.env.KS || 0.12) }
const BASE = { diameter: ['maxRadius', 8.5], duration: ['holdMs', 650], speed: ['speed', 0.45] }
// Re-derive a stat as if this color's level were `lv`.
const setLv = (st, b, k, lv) => { const [f] = BASE[k]; st[f] *= (1 + KS[k] * lv) / (1 + KS[k] * LV(b, k)) }
function fuse(st, b, c, sim, group, other) {
  if (other.includes(c)) { st.maxRadius *= 0.6; st.holdMs *= 0.6; st.speed *= 0.6; return }
  for (const k of STATS) setLv(st, b, k, Math.max(...group.map(x => LV(sim.st.colorBuckets[x], k))))
}
const topColor = sim => COLOR_ORDER.reduce((a, c) => { const t = x => STATS.reduce((s, k) => s + LV(sim.st.colorBuckets[x], k), 0); return t(c) > t(a) ? c : a })
// Each relic: stat fx (st, bucket, color, sim), or run setup (dev relic id / extra balls / board).
export const RELICS = {
  // stat-shape relics (toned: Hold relics no longer scale with Speed level)
  fuse:     { name: 'Long Fuse',     desc: 'Hold +40%, Size -15%',               fx: st => { st.holdMs *= 1.4; st.maxRadius *= 0.85 } },
  burner:   { name: 'Afterburner',   desc: 'Speed +50%, Hold -25%',              fx: st => { st.speed *= 1.5; st.holdMs *= 0.75 } },
  bang:     { name: 'Big Bang',      desc: 'Size +30%, Speed -40%',              fx: st => { st.maxRadius *= 1.3; st.speed *= 0.6 } },
  echo:     { name: 'Echo',          desc: 'Hold +3% per Speed level (max +40%); Size -15%', fx: (st, b) => { st.holdMs *= 1 + Math.min(0.4, 0.03 * LV(b, 'speed')); st.maxRadius *= 0.85 } },
  lens:     { name: 'Lens',          desc: 'Size +4% per Hold level; Speed -30%', fx: (st, b) => { st.maxRadius *= 1 + 0.04 * LV(b, 'duration'); st.speed *= 0.7 } },
  glass:    { name: 'Glass',         desc: 'Coins x2, Size -25%',                fx: st => { st.value *= 2; st.maxRadius *= 0.75 } },
  anchor:   { name: 'Anchor',        desc: 'Blasts stop dead (no drift); Hold +60%', setup: () => { CHAIN.drift = 0 }, fx: st => { st.holdMs *= 1.6 } },
  // color relics
  // dev's Fusion copied the group's best level to all three colors (x51 on a one-color build); now closes half the gap
  // Chris: powerful relics carry a real downside. Fusion = full share within the group, the other group takes a big hit.
  warmfus:  { name: 'Warm Fusion',   desc: 'Warm colors all use the group\'s best level; cool colors -40% Size/Hold/Speed', fx: (st, b, c, sim) => fuse(st, b, c, sim, WARM, COOL) },
  coolfus:  { name: 'Cool Fusion',   desc: 'Cool colors all use the group\'s best level; warm colors -40% Size/Hold/Speed', fx: (st, b, c, sim) => fuse(st, b, c, sim, COOL, WARM) },
  spill:    { name: 'Spillover',     desc: 'Every other color gets 1/4 of your top color\'s levels; top color loses half of its own', fx: (st, b, c, sim) => {
    const tc = topColor(sim), t = sim.st.colorBuckets[tc]
    for (const k of STATS) setLv(st, b, k, c === tc ? LV(b, k) / 2 : LV(b, k) + LV(t, k) / 4) } },
  heat:     { name: 'Heatwave',      desc: 'Warm Size +30%, cool Size -20%',     fx: (st, b, c) => { st.maxRadius *= WARM.includes(c) ? 1.3 : 0.8 } },
  chill:    { name: 'Deep Freeze',   desc: 'Cool Hold +50%, warm Hold -20%',     fx: (st, b, c) => { st.holdMs *= COOL.includes(c) ? 1.5 : 0.8 } },
  mono:     { name: 'Monochrome',    desc: 'Top color Size/Hold/Speed +30%, all others -30%', fx: (st, b, c, sim) => { const m = c === topColor(sim) ? 1.3 : 0.7; st.maxRadius *= m; st.holdMs *= m; st.speed *= m } },
  // economy / ball-count relics
  catalyst: { name: 'Chain Catalyst', desc: 'Chains of 10+ pay x2.5 bonus; shorter chains pay no bonus', chainBonus: (sim, c, bonus) => c.index >= 10 ? bonus * 2.5 : 0 },
  crowd:    { name: 'Crowd',         desc: '+1 ball per color, Size -10%', setup: (sim) => { for (const c of COLOR_ORDER) sim.st.colorBuckets[c].ballsOwned++; sim.st.totalBallsPurchased += 6 }, fx: st => { st.maxRadius *= 0.9 } },
  // Cramped: tried coins -40%, Size -25% (both 'always take'), Hold -40%; Speed -40% splits builds best.
  cramped:  { name: 'Cramped',       desc: 'Board 20% smaller; Speed -40%', board: 0.8, fx: st => { st.speed *= 0.6 } },
}
let active = []
// BALLS env: per-color ball counts, e.g. 'violet:2,blue:2,green:2' (burned builds)
const BALLS = Object.fromEntries((process.env.BALLS || '').split(',').filter(Boolean).map(x => { const [c, n] = x.split(':'); return [c, +n] }))
ECON.chainBonus = (sim, c, bonus) => { for (const k of active) if (RELICS[k].chainBonus) bonus = RELICS[k].chainBonus(sim, c, bonus); return bonus }
ECON.stats = (st, b, c, sim) => {
  for (const k of STATS) { const [f, v] = BASE[k]; st[f] = v * (1 + KS[k] * LV(b, k)) }
  for (const k of active) RELICS[k].fx?.(st, b, c, sim)
  st.holdMs = Math.round(st.holdMs)
}
// Builds: 24 balls (4/color), base L4 everywhere, +36 levels placed by the build.
const add = (cols, lv) => Object.fromEntries(cols.map(c => [c, lv]))
export const BUILDS = {
  'size-warm':  add(WARM, { diameter: 12 }),
  'hold-cool':  add(COOL, { duration: 12 }),
  'speed-warm': add(WARM, { speed: 12 }),
  'mix-warm':   add(WARM, { diameter: 4, duration: 4, speed: 4 }),
  'red-allin':  { red: { diameter: 12, duration: 12, speed: 12 } },
  'red-7':      { red: { diameter: 7, duration: 7, speed: 7 } },
  'red-9':      { red: { diameter: 9, duration: 9, speed: 9 } },
  'blue-7':     { blue: { diameter: 7, duration: 7, speed: 7 } },
  'red-size':   { red: { diameter: 14 } },
  'warm-size+red-mix': { ...add(WARM, { diameter: 6 }), red: { diameter: 6, duration: 6, speed: 6 } },
  'even':       add(COLOR_ORDER, { diameter: 2, duration: 2, speed: 2 }),
}
function runOnce(build, set, seed, specials = []) {
  active = set; CHAIN.drift = +(process.env.DRIFT ?? 1); ECON.boardMult = 1
  const sim = createRun({ seed, vw: 212, vh: 119, constDensity: true })
  for (const c of COLOR_ORDER) {
    const b = sim.st.colorBuckets[c]
    b.ballsOwned = BALLS[c] ?? 4
    b.speedLevel = b.diameterLevel = b.durationLevel = 4
    for (const [k, v] of Object.entries(BUILDS[build][c] || {})) b[k + 'Level'] += v
  }
  sim.st.totalBallsPurchased = COLOR_ORDER.reduce((a, c) => a + (BALLS[c] ?? 4), 0)
  for (const sp of specials) { const [c, t] = sp.split(':'); if (t === 'ball') { sim.st.colorBuckets[c].ballsOwned++; sim.st.totalBallsPurchased++ } else sim.st.colorBuckets[c].specialBalls.push(t) }
  sim.st.relics = set.flatMap(k => RELICS[k].relics || (RELICS[k].relic ? [RELICS[k].relic] : []))
  sim.fx = null
  for (const k of set) { RELICS[k].setup?.(sim); if (RELICS[k].board) ECON.boardMult *= RELICS[k].board }
  sim.st.round.goal = 0; sim.st.coins = 0
  startRound(sim)
  while (!sim.roundOver) { const t = sim.rs.taps; AIMS.skilled(sim); if (sim.rs.taps === t && !sim.roundOver) step(sim); settle(sim) }
  const rs = sim.rs
  return rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins
}
const keys = Object.keys(RELICS)
let sets = [[]]
if (MODE === 'pairs') { sets.push(...keys.map(k => [k])); for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) sets.push([keys[i], keys[j]]) }
else if (MODE === 'trios') { sets = []; for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) for (let k = j + 1; k < keys.length; k++) sets.push([keys[i], keys[j], keys[k]]) }
else sets = SETS.split(';').map(s => s ? s.split(',') : [])
const SPECIALS = process.env.SPECIALS ? process.env.SPECIALS.split('|').map(x => x ? x.split(',') : []) : [[]]
const builds = process.env.BUILDS ? process.env.BUILDS.split(',') : Object.keys(BUILDS)
let i = 0
for (const b of builds) for (const s of sets) for (const sp of SPECIALS) {
  if (i++ % +NW !== +W) continue
  // FOCUS: put specials in the build's focus color (red for warm builds, blue for cool)
  const fc = b.includes('cool') ? 'blue' : 'red'
  const spc = sp.map(x => x.includes(':') ? x : fc + ':' + x)
  const out = []
  for (let r = 0; r < +R; r++) out.push(runOnce(b, s, 7000 + r * 7919, spc))
  const geo = Math.exp(out.reduce((a, x) => a + Math.log(Math.max(1, x)), 0) / out.length)
  console.log(JSON.stringify({ build: b, set: s.join('+') || 'none', sp: sp.join(',') || '-', geo: Math.round(geo) }))
}
