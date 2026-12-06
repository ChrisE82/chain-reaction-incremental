// tools/ml-balance/runenv.js — full runs (shop + economy) with the taps left to an outside agent.
//
// RunEnv plays one complete run: a shopping policy (shop-policy.js or a baseline from
// policies.js) makes every purchase, store pick, burn and bank-early decision, and the agent
// (the learned tapper in Python) chooses every wait, tap and refresh through the same
// observation and action interface as TapEnv. The shopping policy is asked once per tap
// opportunity (the round start and after each tap or refresh), as in episode.js.
//
// A run ends when a quota is missed, after job.maxRounds rounds, or when the board reaches
// job.ballCap balls (the tapper observes at most 64; such runs are reported as 'ballCap',
// never dropped silently).
//
// RunEnvBatch steps n RunEnvs together and pulls jobs from a queue that can be topped up
// while it runs (runenv-server.mjs).

import {
  createRun, step, canTap, tap, refresh, bankEarly, finishRound, continueToNextRound, botRand,
  buyBall, buyUpgrade, buyTap, buySpecial, buyRelic, burn, STORE_DWELL_FRAMES,
} from './engine.js'
import { VIRTUAL_W } from '../../src/rules.js'
import { TapEnv, OBS_DIM, MAX_BALLS, DEFAULT_LIMITS } from './tapenv.js'
import { makeParamPolicy, describeRun } from './shop-policy.js'
import { POLICIES, makeHint, makeBuilder, makeRandom } from './policies.js'

const MAX_ACTIONS_PER_POINT = 200

export function makePolicy(spec = {}) {
  switch (spec.kind) {
    case 'param':   return makeParamPolicy(spec.vec, spec.name ?? 'param')
    case 'hint':    return makeHint(spec.opts)
    case 'builder': return makeBuilder(spec.opts)
    case 'random':  return makeRandom(spec.opts)
    default:        return POLICIES.none
  }
}

function gauss(sim) {
  const u = Math.max(1e-12, botRand(sim)), v = botRand(sim)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function cat(a) {
  if (a.type === 'upgrade') return a.stat
  if (a.type === 'tapUp') return a.stat === 'radius' ? 'tapRadius' : 'tapDuration'
  return a.type
}
function label(a) {
  return a.type === 'upgrade' ? `${a.color}.${a.stat}` : a.type === 'tapUp' ? `tap.${a.stat}`
    : a.type === 'special' || a.type === 'relic' ? `${a.type}:${a.id ?? a.idx}` : a.type === 'burn' ? `burn.${a.color}` : a.type
}

export class RunEnv extends TapEnv {
  constructor(opts = {}) {
    super(opts)
    this.job = null
  }

  /** job: { id, seed, policy: {kind, vec?}, maxRounds = 25, ballCap = 64, trace = false } */
  start(job) {
    this.job = { maxRounds: 25, ballCap: MAX_BALLS, ...job }
    this.sim = createRun({ seed: job.seed })
    this.policy = makePolicy(job.policy)
    this.perRound = []
    this.decisions = job.trace ? [] : null
    this.spend = {}
    this.needMid = true
    this.waited = 0
    this.endReason = null
    this.tapEvents = job.trace ? [] : null
    return this.prepare()
  }

  apply(a) {
    const sim = this.sim, c0 = sim.st.coins
    let ok
    switch (a.type) {
      case 'ball': ok = !!buyBall(sim); break
      case 'upgrade': ok = buyUpgrade(sim, a.color, a.stat); break
      case 'tapUp': ok = buyTap(sim, a.stat); break
      case 'bank': ok = bankEarly(sim); break
      case 'special': {
        const o = sim.offers?.ballOffers?.[a.idx]
        if (o) a.id = `${o.colorKey}.${o.ballType}`
        ok = buySpecial(sim, a.idx); break
      }
      case 'relic': {
        const r = sim.offers?.relicOffers?.[a.idx]
        if (r) a.id = r.id
        ok = buyRelic(sim, a.idx); break
      }
      case 'burn': ok = burn(sim, a.color, a.ballType ?? null); break
      default: ok = false
    }
    if (ok && c0 > sim.st.coins) { const k = cat(a); this.spend[k] = (this.spend[k] ?? 0) + (c0 - sim.st.coins) }
    return ok
  }

  decisionPoint(kind, fn) {
    if (!fn) return
    const sim = this.sim
    const rec = this.decisions ? { r: sim.st.round.number, kind, coins: Math.round(sim.st.coins), goal: sim.st.round.goal, taps: sim.st.round.clicksLeft, acts: [] } : null
    for (let i = 0; i < MAX_ACTIONS_PER_POINT; i++) {
      const a = fn.call(this.policy, sim)
      if (!a) break
      const ok = this.apply(a)
      if (rec) rec.acts.push(ok ? label(a) : '!' + label(a))
      if (!ok || a.type === 'bank') break
    }
    if (rec && rec.acts.length) this.decisions.push(rec)
  }

  recordRound() {
    const sim = this.sim, rd = sim.st.round, rs = sim.rs
    this.perRound.push({
      round: rd.number, goal: rd.goal, passed: !!rs.passed,
      earned: rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins + rs.bankBonus,
      pop: rs.popCoins, chain: rs.chainBonusCoins, clear: rs.clearBonusCoins, bankBonus: rs.bankBonus,
      banked: !!rs.bankedEarly, spentMid: rs.spentMid, spentStore: 0, taps: rs.taps, refreshes: rs.refreshes,
      clears: rs.clears, maxChain: rs.chains.length ? Math.max(...rs.chains) : 0,
      balls: sim.balls.length, frames: rs.endFrame - rs.startFrame, coinsEnd: sim.st.coins,
    })
  }

  /** Run everything that is not the agent's choice. Returns true when the run is over. */
  prepare() {
    const sim = this.sim, job = this.job
    for (let guard = 0; guard < 100000; guard++) {
      if (sim.phase === 'round') {
        for (let i = 0; i < 6000 && sim.phase === 'round' && sim.st.round.clicksLeft > 0 && !canTap(sim); i++) step(sim)
        if (sim.phase !== 'round') continue
        if (sim.st.round.clicksLeft <= 0) { finishRound(sim); continue }
        if (!canTap(sim)) { step(sim); continue }
        if (this.needMid) {
          this.needMid = false
          this.decisionPoint('mid', this.policy.mid)
          continue
        }
        return false            // the agent's turn
      }
      // the round is over (store or run over)
      this.recordRound()
      if (sim.phase === 'over') { this.endReason = 'failed'; return true }
      if (sim.st.round.number >= job.maxRounds) { this.endReason = 'maxRounds'; return true }
      const ballsNext = sim.balls.length
      if (ballsNext >= job.ballCap) { this.endReason = 'ballCap'; return true }
      const before = sim.st.coins
      this.decisionPoint('store', this.policy.store)
      this.perRound[this.perRound.length - 1].spentStore = before - sim.st.coins
      for (let i = 0; i < STORE_DWELL_FRAMES; i++) step(sim)
      continueToNextRound(sim)
      if (sim.balls.length > job.ballCap) { this.endReason = 'ballCap'; return true }
      this.needMid = true
      this.waited = 0
    }
    this.endReason = 'guard'
    return true
  }

  /** Agent action: { type: 'tap', x, y } | { type: 'wait', k } | { type: 'refresh' }. */
  act(action) {
    const sim = this.sim, L = this.limits
    let invalid = false
    if (action.type === 'tap') {
      if (!canTap(sim)) invalid = true
      else {
        for (let i = 0; i < L.reactionFrames; i++) step(sim)
        let x = action.x * sim.arenaW, y = action.y * sim.arenaH
        if (L.tapNoise > 0) {
          const sd = L.tapNoise * (L.noiseScreen ? sim.arenaW / VIRTUAL_W : 1)
          x += gauss(sim) * sd; y += gauss(sim) * sd
        }
        if (!tap(sim, x, y)) invalid = true
        else { this.needMid = true; if (this.tapEvents) this.tapEvents.push(['t', sim.st.round.number, sim.frame - sim.rs.startFrame]) }
      }
      this.advance(L.decisionFrames)
      this.waited = 0
    } else if (action.type === 'refresh') {
      if (!refresh(sim)) invalid = true
      else { this.needMid = true; if (this.tapEvents) this.tapEvents.push(['r', sim.st.round.number, sim.frame - sim.rs.startFrame]) }
      this.advance(L.decisionFrames)
      this.waited = 0
    } else {
      const f = Math.max(1, Math.round(action.k ?? 1)) * L.decisionFrames
      if (canTap(sim)) this.waited += f
      this.advance(f)
    }
    const r0 = this.perRound.length, e0 = this.roundEarned()
    const done = this.prepare()
    // Tapper reward: log(1 + coins earned this round), accrued per step as in train_tap.py.
    // A step that ends the round pays the rest of that round and flags the round boundary.
    let reward, roundDone = 0
    if (this.perRound.length > r0) { reward = Math.log1p(this.perRound[r0].earned) - Math.log1p(e0); roundDone = 1 }
    else reward = Math.log1p(this.roundEarned()) - Math.log1p(e0)
    return { done, invalid, reward, roundDone }
  }

  roundEarned() {
    const rs = this.sim.rs
    return rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins + rs.bankBonus
  }

  /**
   * The tapper's observation. The tapper trained on fixed boards with no quota, coins reset
   * every round and round number 1, so the economy globals are shown the same way here:
   * coins ÷ quota 0, log coins = this round's earnings, round 1, banking off. Banking and
   * buying are the shopping policy's job; the tapper only sees the board.
   */
  observe(out = this.obs, off = 0) {
    super.observe(out, off)
    out[off + 2] = 0
    out[off + 3] = Math.log10(1 + this.roundEarned()) / 6
    out[off + 4] = 1 / 25
    out[off + 7] = 0
    return out
  }

  /** Play the whole run with a scripted aim (aims.js) instead of an outside agent. */
  playScripted(aim) {
    const sim = this.sim
    let done = this.endReason != null || this.prepare()
    while (!done) {
      const before = sim.rs.taps + sim.rs.refreshes
      aim(sim)
      if (sim.rs.taps + sim.rs.refreshes !== before) this.needMid = true
      else step(sim)
      done = this.prepare()
    }
    return this.result()
  }

  result() {
    const pr = this.perRound
    const cleared = pr.filter(r => r.passed).length
    const out = {
      id: this.job.id, seed: this.job.seed, roundsCleared: cleared, endReason: this.endReason,
      perRound: pr, desc: describeRun(this.sim.st, this.spend),
    }
    if (this.decisions) out.decisions = this.decisions
    if (this.tapEvents) out.tapEvents = this.tapEvents
    if (this.job.policy?.kind === 'param') out.policyName = this.policy.name
    return out
  }
}

export class RunEnvBatch {
  constructor(n, opts = {}) {
    this.n = n
    this.limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) }
    this.envs = Array.from({ length: n }, () => new RunEnv({ limits: this.limits }))
    this.obs = new Float32Array(n * OBS_DIM)
    this.rewards = new Float32Array(n)
    this.roundDone = new Uint8Array(n)
    this.idle = new Uint8Array(n).fill(1)
    this.queue = []
  }
  /** Start the next queued job on env i; returns finished results of jobs that ended at once. */
  fill(i, done) {
    const e = this.envs[i]
    while (this.queue.length) {
      const j = this.queue.shift()
      if (e.start(j)) { done.push(e.result()); continue }
      this.idle[i] = 0
      e.observe(this.obs, i * OBS_DIM)
      return
    }
    this.idle[i] = 1
    this.obs.fill(0, i * OBS_DIM, (i + 1) * OBS_DIM)
  }
  add(jobs) {
    this.queue.push(...jobs)
    const done = []
    for (let i = 0; i < this.n && this.queue.length; i++) if (this.idle[i]) this.fill(i, done)
    return done
  }
  step(actions) {
    const done = []
    this.rewards.fill(0); this.roundDone.fill(0)
    for (let i = 0; i < this.n; i++) {
      if (this.idle[i]) continue
      const e = this.envs[i]
      const r = e.act(actions[i])
      this.rewards[i] = r.reward; this.roundDone[i] = r.roundDone
      if (r.done) { done.push(e.result()); this.fill(i, done) }
      else e.observe(this.obs, i * OBS_DIM)
    }
    return done
  }
}
