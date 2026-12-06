#!/usr/bin/env node
// tools/ml-balance/upgrade-costs.mjs — coin cost of Size/Hold/Speed level states, with the game's own price function.
//
//   node --import ./tools/ml-balance/register.mjs tools/ml-balance/upgrade-costs.mjs [levels=0,3,6,9] > costs.json
//
// For every state (S, H, V) where all 6 colors have Size S, Hold H, Speed V: the total coins to buy it
// from zero. Purchases are made cheapest-first (a player buys the cheaper upgrade first), each priced by
// store.js colorUpgradeCost with the current per-color and all-colors levels.

import { colorUpgradeCost } from '../../src/store.js'
import { COLOR_ORDER } from './engine.js'

const levels = (process.argv[2] ?? '0,3,6,9').split(',').map(Number)
const STAT = { diameter: 'diameterLevel', duration: 'durationLevel', speed: 'speedLevel' }

function costTo(target) {
  const st = { colorBuckets: Object.fromEntries(COLOR_ORDER.map(c => [c, { ballsOwned: 1, valueLevel: 0, diameterLevel: 0, durationLevel: 0, speedLevel: 0 }])) }
  let total = 0
  for (;;) {
    let best = null
    for (const c of COLOR_ORDER) for (const [type, f] of Object.entries(STAT)) {
      const b = st.colorBuckets[c]
      if (b[f] >= target[type]) continue
      const p = colorUpgradeCost(type, b[f], 0, c, st)
      if (!best || p < best.p) best = { p, c, f }
    }
    if (!best) return total
    total += best.p
    st.colorBuckets[best.c][best.f]++
  }
}

const out = {}
for (const s of levels) for (const h of levels) for (const v of levels)
  out[`${s},${h},${v}`] = costTo({ diameter: s, duration: h, speed: v })
process.stdout.write(JSON.stringify(out) + '\n')
process.exit(0)
