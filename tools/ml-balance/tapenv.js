// tools/ml-balance/tapenv.js — tap-level environment for learning how to tap.
//
// One env = one fixed board (createBoard config) played round after round, no
// shop. An agent observes the board and chooses: tap at (x, y), wait k frames,
// refresh, or bank early. Reward = coins earned. See NOTES-stepA.md for the
// full observation/action spec.
//
//   const env = new TapEnv({ board: { ballCount: 12, levels: { all: { diameter: 2 } } }, rounds: 1 })
//   let obs = env.reset(seed)
//   const { obs, reward, done, info } = env.step({ type: 'tap', x: 0.4, y: 0.6 })
//
// TapEnvBatch runs N envs in one process (flat Float32Array observations,
// auto-reset), which tapenv-server.mjs exposes over stdin/stdout NDJSON.

import {
  createBoard, restartRound, step, canTap, tap, canRefresh, refresh, canBank, bankEarly,
  finishRound, isTriggerable, botRand, COLOR_ORDER,
} from './engine.js'
import { clickStats } from '../../src/store.js'

export const MAX_BALLS = 64
const BALL_TYPES = ['normal', 'dense', 'nova', 'anchor', 'spark', 'fuse']
const STATES = ['idle', 'expanding', 'holding', 'shrinking', 'gone']   // gone = done/respawning
export const BALL_FEATURES = 16
export const GLOBAL_FEATURES = 14
export const OBS_DIM = GLOBAL_FEATURES + MAX_BALLS * BALL_FEATURES

export const DEFAULT_LIMITS = {
  decisionFrames: 2,   // frames between decisions (2 = 30 decisions/s at 60 fps); also the 'wait' unit
  reactionFrames: 0,   // a tap lands this many frames after it is chosen
  tapNoise: 0,         // gaussian σ of tap position, world units (ball radius is 2.4)
  autoSettle: true,    // after a tap, skip frames until the agent can tap again (or the round ends)
}

function gauss(sim) {
  const u = Math.max(1e-12, botRand(sim)), v = botRand(sim)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function roundBreakdown(sim) {
  const rs = sim.rs
  return {
    round: sim.st.round.number, earned: rs.popCoins + rs.chainBonusCoins + rs.clearBonusCoins + rs.bankBonus,
    popCoins: rs.popCoins, chainBonusCoins: rs.chainBonusCoins, clearBonusCoins: rs.clearBonusCoins, bankBonus: rs.bankBonus,
    taps: rs.taps, refreshes: rs.refreshes, clears: rs.clears, pops: rs.pops, chains: [...rs.chains],
    frames: sim.frame - rs.startFrame, banked: rs.bankedEarly,
  }
}

export class TapEnv {
  /** opts: { board: createBoard config, rounds: rounds per episode (default 1), limits, sameBoard } */
  constructor(opts = {}) {
    this.boardConfig = opts.board ?? {}
    this.rounds = opts.rounds ?? 1
    this.limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) }
    this.sameBoard = !!opts.sameBoard        // every round replays the first round's board
    this.obs = new Float32Array(OBS_DIM)
    this.sim = null
  }

  reset(seed = this.boardConfig.seed ?? 1) {
    this.sim = createBoard({ ...this.boardConfig, seed })
    this.firstRound = this.sim.st.round.number
    this.roundsDone = []
    this.settle()
    return this.observe()
  }

  /** Skip frames while nothing can be decided (refill lock, chain running). */
  settle() {
    const sim = this.sim
    if (!this.limits.autoSettle) return
    for (let i = 0; i < 6000 && sim.phase === 'round' && sim.st.round.clicksLeft > 0 && !canTap(sim); i++) step(sim)
  }

  /** action: { type: 'tap', x, y } (x, y in 0..1 of the arena) | { type: 'wait', k } | { type: 'refresh' } | { type: 'bank' } */
  step(action) {
    const sim = this.sim, L = this.limits
    const c0 = sim.st.coins + this.bankedCoins()
    let invalid = false
    switch (action.type) {
      case 'tap': {
        if (!canTap(sim)) { invalid = true; this.advance(L.decisionFrames); break }
        for (let i = 0; i < L.reactionFrames; i++) step(sim)
        let x = action.x * sim.arenaW, y = action.y * sim.arenaH
        if (L.tapNoise > 0) { x += gauss(sim) * L.tapNoise; y += gauss(sim) * L.tapNoise }
        if (!tap(sim, x, y)) invalid = true
        this.advance(L.decisionFrames)
        break
      }
      case 'refresh': if (!refresh(sim)) invalid = true; this.advance(L.decisionFrames); break
      case 'bank':    if (!bankEarly(sim)) invalid = true; this.advance(L.decisionFrames); break
      default:        this.advance(Math.max(1, Math.round(action.k ?? 1)) * L.decisionFrames)
    }
    this.settle()
    let info = { invalid }
    // Taps used up (or banked): nothing is left to decide, so play the round out.
    if (sim.phase === 'round' && sim.st.round.clicksLeft <= 0) finishRound(sim)
    let reward = sim.st.coins + this.bankedCoins() - c0
    let done = false
    if (sim.phase !== 'round') {
      const bd = roundBreakdown(sim)
      this.roundsDone.push(bd)
      info.round = bd
      if (this.roundsDone.length >= this.rounds) done = true
      else {
        this._banked = (this._banked ?? 0) + sim.st.coins
        restartRound(sim, this.sameBoard ? this.firstRound : sim.st.round.number + 1)
        this.settle()
      }
    }
    if (done) { info.episode = this.roundsDone; this._banked = 0 }
    return { obs: this.observe(), reward, done, info }
  }

  bankedCoins() { return this._banked ?? 0 }

  advance(n) {
    const sim = this.sim
    for (let i = 0; i < n && sim.phase === 'round'; i++) step(sim)
  }

  /** Flat Float32Array(OBS_DIM). Globals first, then MAX_BALLS slots of BALL_FEATURES (by ball id). */
  observe(out = this.obs, off = 0) {
    const sim = this.sim, rd = sim.st.round
    out.fill(0, off, off + OBS_DIM)
    const W = sim.arenaW, H = sim.arenaH
    const cs = clickStats(sim.st.clicks)
    const g = [
      rd.clicksLeft / 6, rd.refreshesLeft / 3,
      Number.isFinite(rd.goal) ? Math.min(4, sim.st.coins / Math.max(1, rd.goal)) : 0,
      Math.log10(1 + sim.st.coins) / 6, rd.number / 25,
      canTap(sim) ? 1 : 0, canRefresh(sim) ? 1 : 0, canBank(sim) ? 1 : 0,
      sim.refillLock / 700, W / 267, H / 150,
      cs.tapRadius / W, cs.tapDuration / 1000,
      sim.chain ? sim.chain.index / 32 : 0,
    ]
    for (let i = 0; i < GLOBAL_FEATURES; i++) out[off + i] = g[i]
    let p = off + GLOBAL_FEATURES
    const n = Math.min(MAX_BALLS, sim.balls.length)
    for (let i = 0; i < n; i++, p += BALL_FEATURES) {
      const b = sim.balls[i]
      const gone = b.state === 'done' || b.state === 'respawning'
      const si = gone ? 4 : STATES.indexOf(b.state)
      const phaseLen = b.state === 'expanding' ? b.growMs : b.state === 'holding' ? b.holdMs : b.state === 'shrinking' ? b.shrinkMs : 1
      out[p + 0]  = 1                                  // slot used
      out[p + 1]  = b.x / W
      out[p + 2]  = b.y / H
      out[p + 3]  = b.vx / W * 60                      // arena widths per second
      out[p + 4]  = b.vy / H * 60
      out[p + 5]  = b.curRadius / W
      out[p + 6]  = b.maxRadius / W
      out[p + 7]  = b.holdMs / 1000
      out[p + 8]  = b.value / 100
      out[p + 9]  = isTriggerable(b) ? 1 : 0
      out[p + 10] = si / 4                              // 0 idle … 1 gone
      out[p + 11] = Math.min(1, b.expTimer / phaseLen)
      out[p + 12] = COLOR_ORDER.indexOf(b.colorKey) / 5
      out[p + 13] = BALL_TYPES.indexOf(b.ballType) / 5
      out[p + 14] = b.growMs / 1000
      out[p + 15] = b.drifting ? 1 : 0
    }
    return out
  }
}

/** N independent envs stepped together. Actions: array of {type,…}; auto-reset on done. */
export class TapEnvBatch {
  constructor(n, opts = {}) {
    this.n = n
    this.envs = Array.from({ length: n }, () => new TapEnv(opts))
    this.obs = new Float32Array(n * OBS_DIM)
    this.rewards = new Float32Array(n)
    this.dones = new Uint8Array(n)
    this.nextSeed = (opts.seed0 ?? 1) >>> 0
  }
  reset() {
    this.envs.forEach((e, i) => { e.reset(this.nextSeed++); e.observe(this.obs, i * OBS_DIM) })
    return this.obs
  }
  step(actions) {
    const infos = []
    for (let i = 0; i < this.n; i++) {
      const e = this.envs[i]
      const r = e.step(actions[i])
      this.rewards[i] = r.reward
      this.dones[i] = r.done ? 1 : 0
      if (r.done) { infos.push({ i, episode: r.info.episode }); e.reset(this.nextSeed++) }
      else if (r.info.round || r.info.invalid) infos.push({ i, ...r.info })
      e.observe(this.obs, i * OBS_DIM)
    }
    return { obs: this.obs, rewards: this.rewards, dones: this.dones, infos }
  }
}
