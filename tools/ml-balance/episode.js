// tools/ml-balance/episode.js — the macro decision API and full-run driver.
//
//   runEpisode({ seed, aim, policy, maxRounds }) → { roundsCleared, perRound[], decisions[], actions? }
//
// A policy makes the shopping decisions. It has two methods, each called
// repeatedly at a decision point until it returns null:
//   mid(sim)   before each tap while the round is live. Returns
//              { type: 'ball' } | { type: 'upgrade', color, stat } | { type: 'tapUp', stat } | { type: 'bank' } | null
//   store(sim) after a cleared round, in the between-round store. Returns
//              { type: 'special', idx } | { type: 'relic', idx } | { type: 'burn', color, ballType }
//              | { type: 'upgrade', color, stat } | { type: 'tapUp', stat } | null
// Illegal actions are rejected (recorded with ok:false) and end that decision point.
// The aim (aims.js) takes the taps and refreshes.

import {
  createRun, step, canTap, waitUntilTappable, finishRound, continueToNextRound, STORE_DWELL_FRAMES,
  buyBall, buyUpgrade, buyTap, bankEarly, buySpecial, buyRelic, burn,
} from './engine.js'

const MAX_ACTIONS_PER_POINT = 200

function apply(sim, a) {
  switch (a.type) {
    case 'ball':    return !!buyBall(sim)
    case 'upgrade': return buyUpgrade(sim, a.color, a.stat)
    case 'tapUp':   return buyTap(sim, a.stat)
    case 'bank':    return bankEarly(sim)
    case 'special': return buySpecial(sim, a.idx)
    case 'relic':   return buyRelic(sim, a.idx)
    case 'burn':    return burn(sim, a.color, a.ballType ?? null)
    default: return false
  }
}
const label = a => a.type === 'upgrade' ? `${a.color}.${a.stat}` : a.type === 'tapUp' ? `tap.${a.stat}`
  : a.type === 'special' || a.type === 'relic' ? `${a.type}#${a.idx}` : a.type === 'burn' ? `burn.${a.color}${a.ballType ? '.' + a.ballType : ''}` : a.type

function decisionPoint(sim, kind, fn, decisions) {
  if (!fn) return
  const rec = { round: sim.st.round.number, frame: sim.frame, kind, coins: sim.st.coins, goal: sim.st.round.goal, taps: sim.st.round.clicksLeft, actions: [] }
  for (let i = 0; i < MAX_ACTIONS_PER_POINT; i++) {
    const a = fn(sim)
    if (!a) break
    const ok = apply(sim, a)
    rec.actions.push(ok ? label(a) : '!' + label(a))
    if (!ok || a.type === 'bank') break
  }
  if (rec.actions.length && decisions) decisions.push(rec)
}

/** Play one full run. aim: function(sim); policy: { name, mid?, store? }. */
export function runEpisode({ seed, aim, policy = {}, maxRounds = 25, fps = 60, trace = false, keepDecisions = true, storeDwellFrames = STORE_DWELL_FRAMES }) {
  const sim = createRun({ seed, fps, trace })
  const perRound = [], decisions = keepDecisions ? [] : null
  while (true) {
    // ── round ──
    while (sim.phase === 'round') {
      waitUntilTappable(sim)
      if (sim.phase !== 'round') break
      if (!canTap(sim)) { finishRound(sim); break }
      decisionPoint(sim, 'mid', policy.mid, decisions)
      if (!canTap(sim)) continue   // banked (or bought nothing tappable): let the round wind down
      const before = sim.rs.taps + sim.rs.refreshes
      aim(sim)
      if (sim.rs.taps + sim.rs.refreshes === before) step(sim)
    }
    const rd = sim.st.round, rs = sim.rs
    const earned = rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins + rs.bankBonus
    perRound.push({
      round: rd.number, goal: rd.goal, passed: rs.passed, startCoins: rs.startCoins, earned,
      endCoins: sim.st.coins, popCoins: rs.popCoins, chainBonusCoins: rs.chainBonusCoins,
      clearBonusCoins: rs.clearBonusCoins, bankBonus: rs.bankBonus, bankedEarly: rs.bankedEarly,
      spentMid: rs.spentMid, taps: rs.taps, refreshes: rs.refreshes, clears: rs.clears, pops: rs.pops,
      chains: rs.chains, balls: sim.balls.length, frames: rs.endFrame - rs.startFrame,
    })
    if (sim.phase !== 'store' || rd.number >= maxRounds) break
    // ── store ──
    decisionPoint(sim, 'store', policy.store, decisions)
    perRound[perRound.length - 1].spentStore = sim.rs.spentStore
    for (let i = 0; i < storeDwellFrames; i++) step(sim)
    continueToNextRound(sim)
  }
  const cleared = perRound.filter(r => r.passed).length
  return { seed, policy: policy.name, roundsCleared: cleared, perRound, decisions, actions: sim.trace?.actions, final: sim.st }
}
