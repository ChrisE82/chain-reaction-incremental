// src/runEnd/mode.js — run shape for the hybrid run ending.
//
// A boss every BOSS_EVERY rounds. The FINAL_ROUND boss wins the run; after that
// the run can go on (endless) with a boss every BOSS_EVERY rounds.
// No imports here: config.js reads this module.

export const BOSS_EVERY  = 6
export const FINAL_ROUND = 12

export function isBossRoundForMode(n) {
  return n > 0 && n % BOSS_EVERY === 0
}
