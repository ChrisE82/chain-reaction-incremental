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
import { VIRTUAL_W, BALL_RADIUS } from '../../src/rules.js'

export const MAX_BALLS = 64
const BALL_TYPES = ['normal', 'dense', 'nova', 'anchor', 'spark', 'fuse']
const STATES = ['idle', 'expanding', 'holding', 'shrinking', 'gone']   // gone = done/respawning
export const BALL_FEATURES = 24
export const GLOBAL_FEATURES = 17
export const OBS_DIM = GLOBAL_FEATURES + MAX_BALLS * BALL_FEATURES
const LOOKAHEAD_FRAMES = [30, 60, 120, 240]

export const DEFAULT_LIMITS = {
  decisionFrames: 2,   // frames between decisions (2 = 30 decisions/s at 60 fps); also the 'wait' unit
  reactionFrames: 0,   // a tap lands this many frames after it is chosen
  tapNoise: 0,         // gaussian σ of tap position, world units (ball radius is 2.4)
  autoSettle: true,    // after a tap, skip frames until the agent can tap again (or the round ends)
  noiseScreen: false,  // true: tapNoise is in screen units (scaled by arena size, as a finger on a phone)
  maxRoundFrames: 0,   // >0: a round that runs this many frames is cut off (remaining taps lost)
  maxWaitFrames: 0,    // >0: patience per tap; observation global 15 reaches 1 when used up (learner must then act)
}

/** Where an idle ball will be after t seconds on its straight path with wall bounces (no collisions). */
function foldPos(p, v, lo, hi) {
  const span = hi - lo
  if (span <= 0) return lo
  let q = (p - lo) % (2 * span)
  if (q < 0) q += 2 * span
  return lo + (q > span ? 2 * span - q : q)
}

// ─── Random board mixes for training one tapper over many builds ──────────
const STATS = ['diameter', 'duration', 'speed']
function mrand(state) {           // mulberry32 on a one-element Uint32Array
  let t = (state[0] = (state[0] + 0x6D2B79F5) >>> 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
/** sampler: { minBalls 6, maxBalls 48, maxLevel 10, pUniform .4, pPerColor .4 (rest: specialized),
 *            pEarly 0, earlyMaxBalls 14, earlyMaxLevel 3 } */
export function sampleBoard(sampler, state, seed) {
  const r = () => mrand(state), ri = (a, b) => a + Math.floor(r() * (b - a + 1))
  let minB = sampler.minBalls ?? 6, maxB = sampler.maxBalls ?? 48, maxL = sampler.maxLevel ?? 10
  // pEarly: share of early-game boards (few balls, low levels), where full runs are decided
  const early = (sampler.pEarly ?? 0) > 0 && r() < sampler.pEarly
  if (early) { maxB = sampler.earlyMaxBalls ?? 14; maxL = sampler.earlyMaxLevel ?? 3 }
  const ballCount = ri(minB, maxB)
  const pU = sampler.pUniform ?? 0.4, pC = sampler.pPerColor ?? 0.4
  const u = r(), levels = {}
  let mode
  if (u < pU) { mode = 'uniform'; levels.all = Object.fromEntries(STATS.map(k => [k, ri(0, maxL)])) }
  else if (u < pU + pC) {
    mode = 'per-color'
    for (const c of COLOR_ORDER) levels[c] = Object.fromEntries(STATS.map(k => [k, ri(0, maxL)]))
  } else {
    mode = 'specialized'
    levels.all = Object.fromEntries(STATS.map(k => [k, ri(0, 2)]))
    const c = COLOR_ORDER[ri(0, COLOR_ORDER.length - 1)]
    levels[c] = Object.fromEntries(STATS.map(k => [k, r() < 0.6 ? ri(4, maxL) : levels.all[k]]))
  }
  return { ...(sampler.base ?? {}), seed, ballCount, levels, _mode: early ? 'early-' + mode : mode }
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
    frames: sim.frame - rs.startFrame, banked: rs.bankedEarly, trig: { ...rs.trig },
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

  reset(seed = this.boardConfig.seed ?? 1, board = null) {
    this.curBoard = board ?? { ...this.boardConfig, seed }
    this.sim = createBoard(this.curBoard)
    this.firstRound = this.sim.st.round.number
    this.roundsDone = []
    this.waited = 0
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
        if (L.tapNoise > 0) {
          const sd = L.tapNoise * (L.noiseScreen ? sim.arenaW / VIRTUAL_W : 1)
          x += gauss(sim) * sd; y += gauss(sim) * sd
        }
        if (!tap(sim, x, y)) invalid = true
        this.advance(L.decisionFrames)
        break
      }
      case 'refresh': if (!refresh(sim)) invalid = true; this.advance(L.decisionFrames); break
      case 'bank':    if (!bankEarly(sim)) invalid = true; this.advance(L.decisionFrames); break
      default: {
        const f = Math.max(1, Math.round(action.k ?? 1)) * L.decisionFrames
        if (canTap(sim)) this.waited += f
        this.advance(f)
      }
    }
    if (action.type === 'tap' || action.type === 'refresh') this.waited = 0
    this.settle()
    let info = { invalid }
    // Taps used up (or banked): nothing is left to decide, so play the round out.
    if (sim.phase === 'round' && sim.st.round.clicksLeft <= 0) finishRound(sim)
    // Time cap: a round that runs too long is cut off where it is (remaining taps are lost).
    let truncated = false
    if (L.maxRoundFrames > 0 && sim.phase === 'round' && sim.frame - sim.rs.startFrame >= L.maxRoundFrames) truncated = true
    let reward = sim.st.coins + this.bankedCoins() - c0
    let done = false
    if (sim.phase !== 'round' || truncated) {
      const bd = roundBreakdown(sim)
      bd.truncated = truncated
      this.roundsDone.push(bd)
      info.round = bd
      if (this.roundsDone.length >= this.rounds) done = true
      else {
        this._banked = (this._banked ?? 0) + sim.st.coins
        restartRound(sim, this.sameBoard ? this.firstRound : sim.st.round.number + 1)
        this.settle()
      }
    }
    if (done) { info.episode = this.roundsDone; info.board = this.curBoard; this._banked = 0 }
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
      (sim.frame - sim.rs.startFrame) / (this.limits.maxRoundFrames > 0 ? this.limits.maxRoundFrames : 3600),
      this.limits.maxWaitFrames > 0 ? Math.min(1, this.waited / this.limits.maxWaitFrames) : 0,
      // 16: elapsed round time, log scale (global 14 is kept as-is for older policies; it grows past 1 after 60 s)
      Math.log1p((sim.frame - sim.rs.startFrame) / 60) / Math.log1p(600),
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
      // straight-line look-ahead with wall bounces: position in 0.5, 1, 2 and 4 s
      // (2 s and 4 s cover a blast's grow + hold time, so the policy can see which
      // balls will drift into a blast while it holds)
      const moving = b.state === 'idle' || b.drifting
      const r = BALL_RADIUS
      for (let k = 0; k < LOOKAHEAD_FRAMES.length; k++) {
        const t = moving ? LOOKAHEAD_FRAMES[k] : 0  // frames (vx, vy are per 60 fps frame)
        out[p + 16 + 2 * k] = foldPos(b.x + b.vx * t, 0, r, W - r) / W
        out[p + 17 + 2 * k] = foldPos(b.y + b.vy * t, 0, r, H - r) / H
      }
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
    this.sampler = opts.sampler ?? null                 // random board mix per episode
    this.samplerState = new Uint32Array([((opts.samplerSeed ?? opts.seed0 ?? 1) * 2654435761) >>> 0])
    this.jobs = null                                    // [{id, board}] queue (evaluation mode)
    this.jobOf = new Array(n).fill(null)
    this.idle = new Uint8Array(n)
  }
  resetEnv(i) {
    const e = this.envs[i]
    if (this.jobs) {
      const j = this.jobs.shift()
      if (!j) { this.idle[i] = 1; this.jobOf[i] = null; return }
      this.idle[i] = 0; this.jobOf[i] = j.id
      e.reset(j.board.seed ?? 1, j.board)
    } else if (this.sampler) {
      const seed = this.nextSeed++
      e.reset(seed, sampleBoard(this.sampler, this.samplerState, seed))
    } else e.reset(this.nextSeed++)
  }
  /** Evaluation mode: each env takes the next job; envs with no job left go idle. */
  setJobs(jobs) {
    this.jobs = [...jobs]
    for (let i = 0; i < this.n; i++) { this.resetEnv(i); this.observeEnv(i) }
    return this.obs
  }
  observeEnv(i) {
    if (this.idle[i]) this.obs.fill(0, i * OBS_DIM, (i + 1) * OBS_DIM)
    else this.envs[i].observe(this.obs, i * OBS_DIM)
  }
  reset() {
    for (let i = 0; i < this.n; i++) { this.resetEnv(i); this.observeEnv(i) }
    return this.obs
  }
  step(actions) {
    const infos = []
    for (let i = 0; i < this.n; i++) {
      if (this.idle[i]) { this.rewards[i] = 0; this.dones[i] = 0; continue }
      const e = this.envs[i]
      const r = e.step(actions[i])
      this.rewards[i] = r.reward
      this.dones[i] = r.done ? 1 : 0
      if (r.done) {
        const { _mode, ...board } = r.info.board
        infos.push({ i, episode: r.info.episode, board, mode: _mode, job: this.jobOf[i] })
        this.resetEnv(i)
      } else if (r.info.round || r.info.invalid) infos.push({ i, ...r.info })
      this.observeEnv(i)
    }
    return { obs: this.obs, rewards: this.rewards, dones: this.dones, infos, idle: this.idle }
  }
}
