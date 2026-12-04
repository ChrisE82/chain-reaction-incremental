// tools/physics-sim/overrides.js — try balance changes without editing the JSON.
//
// Patches the game's live config objects in this process only. Every field is
// optional; anything left out keeps its balance.live.json value.
//
//   ballCostMult     × every ball cost (early table and late base)
//   ballLateMult     late ball cost growth per ball (json: ball.lateMult)
//   upgCostMult      × every color-upgrade base cost
//   upgGrowthAdd     + added to every color-upgrade growthRate
//   tapCostMult      × tap upgrade base costs
//   goalTable        replacement early goal table (array)
//   goalTableMult    × every early goal
//   goalGrowth       growth per round after the table (json: unlimitedGrowth)

import { EconomyConstants, RoundConfig } from '../../src/store.js'

const UPG = ['value', 'speed', 'diameter', 'duration']
const base = structuredClone({
  ball: EconomyConstants.ball,
  upgradeCost: EconomyConstants.upgradeCost,
  goalTable: RoundConfig.goalTable,
  goalGrowth: RoundConfig.unlimitedGrowth,
})

export function applyOverrides(o = {}) {
  const b = EconomyConstants.ball
  const m = o.ballCostMult ?? 1
  for (const k of Object.keys(base.ball.earlyTable)) b.earlyTable[k] = Math.round(base.ball.earlyTable[k] * m)
  b.lateBase = base.ball.lateBase * m
  b.lateMult = o.ballLateMult ?? base.ball.lateMult
  const u = EconomyConstants.upgradeCost
  for (const t of UPG) {
    u[t].baseCost   = base.upgradeCost[t].baseCost * (o.upgCostMult ?? 1)
    u[t].growthRate = base.upgradeCost[t].growthRate + (o.upgGrowthAdd ?? 0)
  }
  u.cycleMult = o.cycleMult ?? base.upgradeCost.cycleMult
  for (const t of ['tapRadius', 'tapDuration']) u[t].baseCost = base.upgradeCost[t].baseCost * (o.tapCostMult ?? 1)
  const table = o.goalTable ?? base.goalTable
  RoundConfig.goalTable = table.map(g => Math.round(g * (o.goalTableMult ?? 1)))
  RoundConfig.unlimitedGrowth = o.goalGrowth ?? base.goalGrowth
}
