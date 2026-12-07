// src/relics.js — Economy v2 relic effects.
//
// Every relic has an upside and a downside, so none is "always take this".
// Numbers come from the physics sim (tools/econ/relics2.mjs) and are first guesses.
//
//  relicBucket(st, colorKey)            levels after Fusion / Spillover
//  applyRelicStats(stats, colorKey, st) per-ball stat multipliers
//  relicChainBonus(relics, len, bonus)  chain-end bonus after Chain Catalyst
//  relicBoardMult(relics)               arena size multiplier (Cramped)

export const WARM = ['red', 'orange', 'yellow']
export const COOL = ['violet', 'blue', 'green']
const STATS = ['diameterLevel', 'durationLevel', 'speedLevel']

const has = (st, id) => (st.relics ?? []).includes(id)

/** Color with the most Size+Hold+Speed levels (ties: earliest in list). */
export function topColor(st) {
  let best = null, bestN = -1
  for (const [c, b] of Object.entries(st.colorBuckets ?? {})) {
    const n = STATS.reduce((a, k) => a + (b?.[k] ?? 0), 0)
    if (n > bestN) { best = c; bestN = n }
  }
  return best
}

/** Upgrade levels for a color after level-changing relics (Fusion, Spillover). */
export function relicBucket(st, colorKey) {
  const bkt = st.colorBuckets?.[colorKey] ?? {}
  const out = { ...bkt }
  for (const [id, group] of [['warm_fusion', WARM], ['cool_fusion', COOL]]) {
    if (!has(st, id) || !group.includes(colorKey)) continue
    for (const k of [...STATS, 'valueLevel']) out[k] = Math.max(...group.map(c => st.colorBuckets?.[c]?.[k] ?? 0))
  }
  if (has(st, 'spillover')) {
    const tc = topColor(st)
    const t  = st.colorBuckets?.[tc] ?? {}
    for (const k of STATS) {
      out[k] = colorKey === tc ? (out[k] ?? 0) / 2 : (out[k] ?? 0) + (t[k] ?? 0) / 4
    }
  }
  return out
}

/** Multiply a color's derived stats (speed, maxRadius, holdMs, value) by relic effects. */
export function applyRelicStats(stats, colorKey, st, bkt = st.colorBuckets?.[colorKey] ?? {}) {
  const warm = WARM.includes(colorKey), cool = COOL.includes(colorKey)
  const all = m => { stats.maxRadius *= m; stats.holdMs *= m; stats.speed *= m }
  if (has(st, 'echo'))        { stats.holdMs *= 1 + Math.min(0.4, 0.03 * (bkt.speedLevel ?? 0)); stats.maxRadius *= 0.85 }
  if (has(st, 'lens'))        { stats.maxRadius *= 1 + 0.04 * (bkt.durationLevel ?? 0); stats.speed *= 0.7 }
  if (has(st, 'glass'))       { stats.value *= 2; stats.maxRadius *= 0.75 }
  if (has(st, 'warm_fusion') && cool) all(0.6)
  if (has(st, 'cool_fusion') && warm) all(0.6)
  if (has(st, 'heatwave'))    stats.maxRadius *= warm ? 1.3 : 0.8
  if (has(st, 'deep_freeze')) stats.holdMs *= cool ? 1.5 : 0.8
  if (has(st, 'monochrome'))  all(colorKey === topColor(st) ? 1.3 : 0.7)
  if (has(st, 'crowd'))       stats.maxRadius *= 0.9
  if (has(st, 'cramped'))     stats.holdMs *= 0.6
  const oc = (st.relics ?? []).filter(r => r === 'overcharge').length
  if (oc)                     stats.value *= Math.pow(1.6, oc)   // −1 tap per round each: see store.js roundClicks
  stats.holdMs = Math.round(stats.holdMs)
  stats.value  = Math.round(stats.value)
  return stats
}

/** Chain-end bonus after relics. */
export function relicChainBonus(relics, chainLen, bonus) {
  if ((relics ?? []).includes('chain_catalyst')) return chainLen >= 10 ? Math.floor(bonus * 2.5) : 0
  return bonus
}

/** Arena size multiplier from relics. */
export function relicBoardMult(relics) {
  return (relics ?? []).includes('cramped') ? 0.8 : 1
}
