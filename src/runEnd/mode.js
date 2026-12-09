// src/runEnd/mode.js — which run-ending prototype this build plays.
//
// 'boss'     : 12-round run, round 12 is a boss with a rule twist you see coming
//              from round 1. Beat it: new run or keep going (endless, a boss
//              every 4 rounds).
// 'prestige' : no bosses. Bank Fallout in the shop with coins; cash out from the
//              shop to keep it all, or fail a quota and keep only part. Fallout
//              buys permanent head starts in the Lab between runs.
//
// The branch sets DEFAULT_MODE; ?runend=boss or ?runend=prestige overrides it.
// No imports here: config.js reads this module.

const DEFAULT_MODE = 'prestige'

const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('runend') : null
export const RUN_END_MODE = q === 'boss' || q === 'prestige' ? q : DEFAULT_MODE

export const FINAL_ROUND = 12
export const ENDLESS_BOSS_EVERY = 4

export function isBossRoundForMode(n) {
  if (RUN_END_MODE !== 'boss') return false
  return n === FINAL_ROUND || (n > FINAL_ROUND && (n - FINAL_ROUND) % ENDLESS_BOSS_EVERY === 0)
}
