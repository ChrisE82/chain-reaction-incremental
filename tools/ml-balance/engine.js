// tools/ml-balance/engine.js — headless, frame-exact port of the game's round loop.
//
// Rules and numbers come from the game's own modules: src/rules.js (arena,
// ball stats, chain/clear bonus, store offers and prices, the hint),
// src/store.js (prices, buy order, stat curves), src/relics.js, src/rng.js.
// The frame logic of src/main.js (update(), triggerBall(), endChain(), refills,
// startRound(), endRound(), refresh, bank early) is tied to the canvas, so it is
// mirrored here. tools/ml-balance/parity.mjs replays sim runs in the real game
// and checks coins after every action; run it after any change to main.js.
//
// Timing matches main.js exactly: a clock that advances 1000/fps per frame,
// dt = now - lastTime (so float rounding is identical), the 1.2 s round-end
// timer, and the arena-size lerp every frame (also between rounds).
//
// All sim state is plain data; cloneSim() forks it for look-ahead.

import {
  COLOR_ORDER, BUY_ORDER, clickStats, colorUpgradeCost, nextBallCost, nextPurchaseIndex,
  tapUpgradeCost, getRoundGoal, isBossRound, RoundConfig, SpecialBallDefs, getRelicEffects,
  getColorOrderProgress, statsFromBucket,
} from '../../src/store.js'
import { burnBallCost } from '../../src/balance/config.js'
import { deriveRoundSeed, deriveRefreshSeed } from '../../src/rng.js'
import {
  VIRTUAL_W, VIRTUAL_H, BALL_RADIUS, BALL_COLLISION_RADIUS,
  effectiveBallCount, arenaScaleFor, liveBallStats, chainEndBonusFor, clearBonusFor,
  generateStoreOffers, relicStoreCost, specialStoreCost, upgradeableColors,
} from '../../src/rules.js'

export { COLOR_ORDER, SpecialBallDefs }
export const UPGRADE_TYPES = ['value', 'diameter', 'duration', 'speed']
export const TAP_STATS = ['radius', 'duration']

const REFILL_START_DELAY    = 150
const SPAWN_STAGGER_MAX     = 250
const SPAWN_GROW_DURATION   = 220
const SPAWN_SETTLE_DURATION = 160
const TAP_GROW_MS           = 180
const TAP_SHRINK_MS         = 140
const MAX_TAP_CLICKS        = 1
const ROUND_END_DELAY_MS    = 1200   // main.js: setTimeout(endRound, 1200)
export const STORE_DWELL_FRAMES = 60 // frames between opening the store and pressing Continue (convention)

// ─── RNG (Mulberry32, same as src/rng.js, state kept in plain data) ──────
function mulberry(o, k) {
  o[k] = (o[k] + 0x6D2B79F5) >>> 0
  let t = Math.imul(o[k] ^ (o[k] >>> 15), 1 | o[k])
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const rand = sim => mulberry(sim, 'rng')
/** Bot-side randomness (aim noise, random policies). Never touches the board RNG. */
export const botRand = sim => mulberry(sim, 'botRng')

// ─── Run state (store.js defaultState / startNewRun) ─────────────────────
function newRunState(runSeed) {
  const colorBuckets = {}
  for (const c of COLOR_ORDER)
    colorBuckets[c] = { ballsOwned: 1, valueLevel: 0, speedLevel: 0, diameterLevel: 0, durationLevel: 0, specialBalls: [] }
  return {
    runSeed: runSeed >>> 0, coins: 0, totalCoins: 0, colorBuckets,
    totalBallsPurchased: 6, clicks: { radiusLevel: 0, durationLevel: 0 },
    relics: [], burnCount: 0, round: newRound(1),
  }
}
function newRound(n) {
  return {
    number: n, actNumber: Math.ceil(n / RoundConfig.bossRoundInterval), isBoss: isBossRound(n),
    clicksLeft: RoundConfig.clicksPerRound, refreshesLeft: RoundConfig.refreshesPerRound,
    goal: getRoundGoal(n), runOver: false,
  }
}
function emptyRoundStats(sim) {
  return {
    startCoins: sim.st.coins, startFrame: sim.frame, taps: 0, pops: 0, popCoins: 0,
    chainBonusCoins: 0, clearBonusCoins: 0, clears: 0, refreshes: 0, chains: [],
    spentMid: 0, spentStore: 0, bankedEarly: false, bankBonus: 0,
    trig: { tapGrow: 0, tapHold: 0, ballGrow: 0, ballHold: 0 },
  }
}

/**
 * New run at the start of round 1 (same as the game's "New run").
 * opts.seed run seed · opts.fps 60 desktop / 30 mobile · opts.trace record actions for parity
 */
export function createRun(opts = {}) {
  const seed = (opts.seed ?? 1) >>> 0
  const sim = {
    fps: opts.fps ?? 60,
    st: newRunState(seed),
    rng: 0, botRng: (seed ^ 0xA5A5A5A5) >>> 0,
    now: 0, lastTime: 0, frame: 0,
    phase: 'round',                 // round | store | over
    balls: [], nextBallId: 1,
    arenaScale: 0, arenaW: 0, arenaH: 0,
    tapCircles: [], chain: null,
    wasBoardActive: false, cycleStarts: 0, cyclePops: 0, cycleBase: 0,
    refillLock: 0, refreshIndex: 0, roundSeed: 0,
    pendingRoundEnd: false, waitingForRoundEnd: false, forceShrank: false, endRoundDue: null,
    fx: null, offers: null, bought: null,
    rs: null,
    trace: opts.trace ? { actions: [] } : null,
  }
  sim.rs = emptyRoundStats(sim)
  // init(): arena snapped to the starting ball count
  sim.arenaScale = arenaScaleFor(effectiveBallCount(sim.st), sim.st.relics)
  sim.arenaW = VIRTUAL_W * sim.arenaScale
  sim.arenaH = VIRTUAL_H * sim.arenaScale
  startRound(sim)
  return sim
}

/**
 * A fixed board with no economy loop (tap-learning studies). config:
 *   seed        board seed (round boards derive from it as in a run)
 *   ballCount   regular balls, assigned in the game's buy order (violet, red, blue, …), or
 *   balls       { color: n } explicit regular-ball counts (overrides ballCount)
 *   specials    { color: ['spark', …] } special balls
 *   levels      { all?: {value, diameter, duration, speed}, <color>?: {…} } upgrade levels
 *   relics      ['glass', …]  (relic stat effects apply; Crowd adds no balls here)
 *   tap         { radiusLevel, durationLevel }
 *   taps, refreshes   per round (default 6 / 3)
 *   goal        quota for banking early (default: none, banking disabled)
 *   round       first round number (default 1)
 *   fps         60 or 30
 */
export function createBoard(config = {}) {
  const seed = (config.seed ?? 1) >>> 0
  const st = newRunState(seed)
  const counts = Object.fromEntries(COLOR_ORDER.map(c => [c, 0]))
  if (config.balls) Object.assign(counts, config.balls)
  else for (let i = 0; i < (config.ballCount ?? 6); i++) counts[BUY_ORDER[i % BUY_ORDER.length]]++
  for (const c of COLOR_ORDER) {
    const b = st.colorBuckets[c]
    b.ballsOwned = counts[c] ?? 0
    Object.assign(b, levelFields(config.levels?.all), levelFields(config.levels?.[c]))
    b.specialBalls = [...(config.specials?.[c] ?? [])]
  }
  st.totalBallsPurchased = COLOR_ORDER.reduce((n, c) => n + st.colorBuckets[c].ballsOwned, 0)
  st.relics = [...(config.relics ?? [])]
  st.clicks = { radiusLevel: config.tap?.radiusLevel ?? 0, durationLevel: config.tap?.durationLevel ?? 0 }
  const sim = createRun({ seed, fps: config.fps, trace: config.trace })
  sim.st = st
  sim.board = { taps: config.taps ?? RoundConfig.clicksPerRound, refreshes: config.refreshes ?? RoundConfig.refreshesPerRound, goal: config.goal ?? Infinity }
  sim.arenaScale = arenaScaleFor(effectiveBallCount(st), st.relics)   // snapped, like init()
  sim.arenaW = VIRTUAL_W * sim.arenaScale
  sim.arenaH = VIRTUAL_H * sim.arenaScale
  restartRound(sim, config.round ?? 1)
  return sim
}
function levelFields(l) {
  if (!l) return {}
  const o = {}
  for (const [k, f] of [['value', 'valueLevel'], ['diameter', 'diameterLevel'], ['duration', 'durationLevel'], ['speed', 'speedLevel']])
    if (l[k] != null) o[f] = l[k]
  return o
}

/** Fixed-board mode: start round n on the same build with 0 coins (no quota paid, no store). */
export function restartRound(sim, n) {
  sim.st.coins = 0
  sim.st.round = newRound(n)
  if (sim.board) {
    sim.st.round.clicksLeft = sim.board.taps
    sim.st.round.refreshesLeft = sim.board.refreshes
    sim.st.round.goal = sim.board.goal
  }
  startRound(sim)
}

/** Fork for look-ahead (drops the action trace). */
export function cloneSim(sim) {
  const tr = sim.trace
  sim.trace = null
  const c = structuredClone(sim)
  sim.trace = tr
  return c
}

const fxOf = sim => (sim.fx ??= getRelicEffects(sim.st.relics))
const earn = (sim, n) => { sim.st.coins += n; sim.st.totalCoins += n }
function logAction(sim, type, args, ok) {
  if (sim.trace) sim.trace.actions.push({ f: sim.frame, phase: sim.phase, type, args, ok, coins: sim.st.coins })
}

// ─── Balls ───────────────────────────────────────────────────────────────
function makeBall(sim, colorKey, ballType = 'normal') {
  const s = liveBallStats(sim.st, colorKey, ballType, fxOf(sim))
  const r = BALL_RADIUS
  const angle = rand(sim) * Math.PI * 2
  return {
    id: sim.nextBallId++, spawnGen: 1,
    x: r + rand(sim) * (sim.arenaW - r * 2),
    y: r + rand(sim) * (sim.arenaH - r * 2),
    vx: Math.cos(angle) * s.speed, vy: Math.sin(angle) * s.speed,
    colorKey, ballType, state: 'idle', expTimer: 0, curRadius: 0,
    collisionRadius: BALL_COLLISION_RADIUS, spawnInTimer: -1, spawnInDelay: 0,
    value: s.value, maxRadius: s.maxRadius, growMs: s.growMs, holdMs: s.holdMs,
    shrinkMs: s.shrinkMs, respawnMs: s.respawnMs, respawnTimer: 0, drifting: false,
  }
}

function getSpawnScale(b) {
  if (b.spawnInTimer < 0) return 1
  const t = b.spawnInTimer - b.spawnInDelay
  if (t < 0) return 0
  if (t < SPAWN_GROW_DURATION) return (t / SPAWN_GROW_DURATION) * 1.15
  if (t < SPAWN_GROW_DURATION + SPAWN_SETTLE_DURATION)
    return 1.15 - ((t - SPAWN_GROW_DURATION) / SPAWN_SETTLE_DURATION) * 0.15
  return 1
}
export const isTriggerable = b => b.state === 'idle' && getSpawnScale(b) >= 0.8
const isExplosivelyActive = o => o.state === 'expanding' || o.state === 'holding' || o.state === 'shrinking'
const canTrigger = o => o.state === 'expanding' || o.state === 'holding'

function updateExpansion(o, dt) {
  o.expTimer += dt
  if (o.state === 'expanding') {
    const t = Math.min(o.expTimer / o.growMs, 1)
    o.curRadius = (1 - Math.pow(1 - t, 3)) * o.maxRadius
    if (t >= 1) { o.state = 'holding'; o.expTimer = 0 }
  } else if (o.state === 'holding') {
    if (o.expTimer >= o.holdMs) { o.state = 'shrinking'; o.expTimer = 0 }
  } else if (o.state === 'shrinking') {
    const t = Math.min(o.expTimer / o.shrinkMs, 1)
    o.curRadius = o.maxRadius * (1 - t * t * t)
    if (t >= 1) { o.state = 'done'; o.curRadius = 0 }
  }
}

function syncColorBalls(sim, colorKey) {
  const fx = fxOf(sim)
  for (const b of sim.balls) {
    if (b.colorKey !== colorKey) continue
    const s = liveBallStats(sim.st, colorKey, b.ballType, fx)
    b.maxRadius = s.maxRadius; b.growMs = s.growMs; b.holdMs = s.holdMs
    b.shrinkMs = s.shrinkMs; b.respawnMs = s.respawnMs; b.value = s.value
    const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy)
    if (spd > 0) { const k = s.speed / spd; b.vx *= k; b.vy *= k }
    // A stopped ball (triggered, not drifting) gets a random heading in the game
    // (Math.random). It never moves again before a refill resets it, so any value works.
    else { b.vx = s.speed; b.vy = 0 }
  }
}

function refillAllOwnedBalls(sim) {
  const r = BALL_RADIUS
  const cx = sim.arenaW / 2, cy = sim.arenaH / 2
  const sorted = [...sim.balls].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))
  const fx = fxOf(sim)
  sorted.forEach((b, i) => {
    const s = liveBallStats(sim.st, b.colorKey, b.ballType, fx)
    const angle = rand(sim) * Math.PI * 2
    b.x = r + rand(sim) * (sim.arenaW - r * 2)
    b.y = r + rand(sim) * (sim.arenaH - r * 2)
    b.vx = Math.cos(angle) * s.speed; b.vy = Math.sin(angle) * s.speed
    b.maxRadius = s.maxRadius; b.holdMs = s.holdMs; b.respawnMs = s.respawnMs   // not growMs (as main.js)
    b.value = s.value ?? b.value
    b.respawnTimer = 0; b.curRadius = 0
    b.spawnGen++
    b.state = 'idle'
    const waveFrac = sorted.length > 1 ? i / (sorted.length - 1) : 0
    const noise = (rand(sim) - 0.5) * 30
    b.spawnInTimer = 0
    b.spawnInDelay = Math.max(0, REFILL_START_DELAY + waveFrac * SPAWN_STAGGER_MAX + noise)
  })
  sim.refillLock = REFILL_START_DELAY + SPAWN_STAGGER_MAX + SPAWN_GROW_DURATION + 80
}

// ─── Chains ──────────────────────────────────────────────────────────────
function startChain(sim) {
  sim.wasBoardActive = true
  sim.chain = { index: 0, coins: 0, chainContrib: 0, triggered: {} }
}

function endChain(sim) {
  const c = sim.chain
  if (!c) return
  const { bonus } = chainEndBonusFor(sim.st.relics, c.index, c.chainContrib, fxOf(sim))
  if (bonus > 0) { earn(sim, bonus); sim.rs.chainBonusCoins += bonus }
  sim.rs.chains.push(c.index)
  sim.chain = null
  if (sim.pendingRoundEnd) {
    sim.pendingRoundEnd = false
    for (const b of sim.balls) {
      if (b.state === 'idle') {
        b.state = 'shrinking'; b.expTimer = 0; b.curRadius = b.maxRadius
        sim.forceShrank = true
      }
    }
    sim.waitingForRoundEnd = true
  }
}

// how: which kind of blast set the ball off, for the chain-planning diagnostic only
// ('tapGrow'/'tapHold' = the tap circle while growing/at full size, 'ballGrow'/'ballHold' = a ball's blast).
// A trigger by a full-size (holding) blast means the ball moved into it after it stopped growing.
function triggerBall(sim, b, how) {
  if (b.state !== 'idle') return
  if (sim.chain) {
    const key = b.id + ':' + b.spawnGen
    if (sim.chain.triggered[key]) return
    sim.chain.triggered[key] = 1
  }
  if (how) sim.rs.trig[how]++
  sim.wasBoardActive = true
  b.state = 'expanding'; b.expTimer = 0; b.curRadius = 0
  b.drifting = !!SpecialBallDefs[b.ballType]?.drift
  if (!b.drifting) { b.vx = 0; b.vy = 0 }
  const coins = Math.round(b.value * fxOf(sim).coinMult)
  if (sim.chain) {
    sim.chain.index++
    sim.chain.coins += coins
    sim.chain.chainContrib += b.value
  }
  earn(sim, coins)
  sim.rs.popCoins += coins
  sim.rs.pops++
  sim.cyclePops++
  sim.cycleBase += coins
}

function updateTapCircles(sim, dt) {
  const tcs = sim.tapCircles
  for (let i = tcs.length - 1; i >= 0; i--) {
    const tc = tcs[i]
    tc.expTimer += dt
    if (tc.state === 'expanding') {
      const t = Math.min(tc.expTimer / TAP_GROW_MS, 1)
      tc.curRadius = (1 - Math.pow(1 - t, 3)) * tc.maxRadius
      if (t >= 1) { tc.state = 'holding'; tc.expTimer = 0 }
    } else if (tc.state === 'holding') {
      tc.curRadius = tc.maxRadius
      if (tc.expTimer >= tc.holdMs) { tc.state = 'shrinking'; tc.expTimer = 0 }
    } else if (tc.state === 'shrinking') {
      const t = Math.min(tc.expTimer / TAP_SHRINK_MS, 1)
      tc.curRadius = tc.maxRadius * (1 - t * t * t)
      if (t >= 1) { tcs.splice(i, 1); continue }
    }
    if (tc.state === 'expanding' || tc.state === 'holding') {
      for (const b of sim.balls) {
        if (b.state !== 'idle' || getSpawnScale(b) < 0.8) continue
        const dx = b.x - tc.x, dy = b.y - tc.y
        if (Math.sqrt(dx * dx + dy * dy) < tc.curRadius + b.collisionRadius) triggerBall(sim, b, tc.state === 'holding' ? 'tapHold' : 'tapGrow')
      }
    }
  }
}

// ─── Player actions in a round ───────────────────────────────────────────
/** The canvas pointerdown guard. */
export function canTap(sim) {
  return sim.phase === 'round'
    && sim.tapCircles.length < MAX_TAP_CLICKS
    && !sim.balls.some(isExplosivelyActive)
    && !sim.chain
    && sim.refillLock <= 0
    && sim.st.round.clicksLeft > 0
}

/** A tap at world coordinates (playerTap → triggerAtPoint). */
export function tap(sim, x, y) {
  const ok = canTap(sim)
  if (ok) {
    const r = BALL_RADIUS
    x = Math.max(r, Math.min(sim.arenaW - r, x))
    y = Math.max(r, Math.min(sim.arenaH - r, y))
    sim.cycleStarts++
    sim.rs.taps++
    const rd = sim.st.round
    if (rd.clicksLeft > 0) {
      rd.clicksLeft--
      if (rd.clicksLeft <= 0) sim.pendingRoundEnd = true
    }
    startChain(sim)
    const cs = clickStats(sim.st.clicks)
    sim.tapCircles.push({ x, y, maxRadius: cs.tapRadius, curRadius: 0, holdMs: cs.tapDuration, state: 'expanding', expTimer: 0 })
  }
  logAction(sim, 'tap', [x, y], ok)
  return ok
}
export const tapReach = sim => clickStats(sim.st.clicks).tapRadius

/** doManualRefresh() guard: a refresh is allowed only when a tap would be (no chain, no animation, no refill). */
export function canRefresh(sim) {
  return canTap(sim) && sim.st.round.refreshesLeft > 0
}
export function refresh(sim) {
  const ok = canRefresh(sim)
  if (ok) {
    sim.st.round.refreshesLeft--
    sim.rs.refreshes++
    sim.cycleStarts = 0; sim.cyclePops = 0; sim.cycleBase = 0
    sim.wasBoardActive = false
    sim.refreshIndex++
    sim.rng = deriveRefreshSeed(sim.roundSeed, sim.refreshIndex) >>> 0
    refillAllOwnedBalls(sim)
  }
  logAction(sim, 'refresh', [], ok)
  return ok
}

/** endRoundEarly(): bank once the goal is met. */
export function canBank(sim) {
  return sim.phase === 'round' && sim.st.round.clicksLeft > 0 && sim.st.coins >= sim.st.round.goal
}
export function bankEarly(sim) {
  const ok = canBank(sim)
  if (ok) {
    sim.st.round.clicksLeft = 0
    sim.rs.bankedEarly = true
    if (sim.chain) sim.pendingRoundEnd = true
    else {
      // The game does not set _forceShrankBalls here, so if the board was tapped
      // since the last clear, the shrink-out still pays a board-clear bonus.
      for (const b of sim.balls) if (b.state === 'idle') { b.state = 'shrinking'; b.expTimer = 0; b.curRadius = b.maxRadius }
      sim.waitingForRoundEnd = true
    }
  }
  logAction(sim, 'bank', [], ok)
  return ok
}

// ─── Purchases (store.js try* + the buttons' handlers) ───────────────────
export const ballCost = sim => nextBallCost(sim.st)
export const nextBallColor = sim => BUY_ORDER[nextPurchaseIndex(sim.st) % BUY_ORDER.length]
export const upgradeCost = (sim, color, type) =>
  colorUpgradeCost(type, sim.st.colorBuckets[color]?.[type + 'Level'] ?? 0, getColorOrderProgress(sim.st).cycle, color, sim.st)
export const tapCost = (sim, stat) => tapUpgradeCost(stat, sim.st.clicks[stat + 'Level'] ?? 0)
export const upgradableColors = sim => upgradeableColors(sim.st)

// Mid-round (and in-store) budget: mid-round buys spend any coins; store buys
// must leave the round goal covered.
const budget = sim => sim.phase === 'store' ? Math.max(0, sim.st.coins - sim.st.round.goal) : sim.st.coins
const spend = (sim, cost) => { sim.st.coins -= cost; if (sim.phase === 'store') sim.rs.spentStore += cost; else sim.rs.spentMid += cost }

/** Buy the next ball (mid-round only: the between-round store has no ball button). */
export function buyBall(sim) {
  const cost = ballCost(sim)
  const ok = sim.phase === 'round' && sim.st.coins >= cost
  let color = null
  if (ok) {
    spend(sim, cost)
    const idx = nextPurchaseIndex(sim.st)
    color = BUY_ORDER[idx % BUY_ORDER.length]
    sim.st.colorBuckets[color].ballsOwned++
    sim.st.totalBallsPurchased = idx + 1
    sim.balls.push(makeBall(sim, color))
  }
  logAction(sim, 'ball', [], ok)
  return ok ? color : null
}

export function buyUpgrade(sim, color, type) {
  const owned = upgradeableColors(sim.st).includes(color)
  const cost = owned ? upgradeCost(sim, color, type) : Infinity
  const ok = (sim.phase === 'round' || sim.phase === 'store') && owned && budget(sim) >= cost
  if (ok) {
    spend(sim, cost)
    sim.st.colorBuckets[color][type + 'Level']++
    syncColorBalls(sim, color)
  }
  logAction(sim, 'upgrade', [color, type], ok)
  return ok
}

export function buyTap(sim, stat) {
  const cost = tapCost(sim, stat)
  const ok = (sim.phase === 'round' || sim.phase === 'store') && budget(sim) >= cost
  if (ok) { spend(sim, cost); sim.st.clicks[stat + 'Level']++ }
  logAction(sim, 'tapUp', [stat], ok)
  return ok
}

// ─── Between-round store ─────────────────────────────────────────────────
/** Current store offers with live prices. */
export function storeOffers(sim) {
  if (sim.phase !== 'store') return null
  const goal = sim.st.round.goal
  return {
    specials: sim.offers.ballOffers.map((o, idx) => ({ idx, ...o, cost: specialStoreCost(SpecialBallDefs[o.ballType], sim.st, goal), sold: sim.bought.specials.includes(idx) })),
    relics: sim.offers.relicOffers.map((r, idx) => ({ idx, id: r.id, rarity: r.rarity, cost: relicStoreCost(r, goal), sold: sim.bought.relics.includes(idx) })),
    burnCost: burnBallCost(sim.st.burnCount),
    spendable: budget(sim),
  }
}

export function buySpecial(sim, idx) {
  const o = sim.phase === 'store' ? sim.offers.ballOffers[idx] : null
  const cost = o ? specialStoreCost(SpecialBallDefs[o.ballType], sim.st, sim.st.round.goal) : Infinity
  const ok = !!o && !sim.bought.specials.includes(idx) && budget(sim) >= cost
  if (ok) {
    spend(sim, cost)
    sim.st.colorBuckets[o.colorKey].specialBalls.push(o.ballType)
    sim.bought.specials.push(idx); sim.fx = null
  }
  logAction(sim, 'special', [idx], ok)
  return ok
}

export function buyRelic(sim, idx) {
  const r = sim.phase === 'store' ? sim.offers.relicOffers[idx] : null
  const cost = r ? relicStoreCost(r, sim.st.round.goal) : Infinity
  const stack = r ? sim.st.relics.filter(x => x === r.id).length : 0
  const ok = !!r && !sim.bought.relics.includes(idx) && !(r.maxStack && stack >= r.maxStack) && budget(sim) >= cost
  if (ok) {
    spend(sim, cost)
    sim.st.relics.push(r.id)
    if (r.id === 'crowd') for (const c of COLOR_ORDER) sim.st.colorBuckets[c].ballsOwned++
    sim.bought.relics.push(idx); sim.fx = null
  }
  logAction(sim, 'relic', [idx], ok)
  return ok
}

export function burn(sim, colorKey, ballType = null) {
  const st = sim.st
  let total = 0
  for (const c of COLOR_ORDER) total += st.colorBuckets[c].ballsOwned + st.colorBuckets[c].specialBalls.length
  const cost = burnBallCost(st.burnCount)
  const bkt = st.colorBuckets[colorKey]
  let ok = sim.phase === 'store' && total > 1 && budget(sim) >= cost && !!bkt
  if (ok) ok = ballType ? bkt.specialBalls.includes(ballType) : bkt.ballsOwned > 0
  if (ok) {
    if (ballType) bkt.specialBalls.splice(bkt.specialBalls.indexOf(ballType), 1)
    else bkt.ballsOwned--
    spend(sim, cost)
    st.burnCount++; sim.fx = null
  }
  logAction(sim, 'burn', [colorKey, ballType], ok)
  return ok
}

/** Continue → advanceRound(coins − goal) → startRound(). */
export function continueToNextRound(sim) {
  if (sim.phase !== 'store') return false
  sim.st.coins = Math.max(0, sim.st.coins - sim.st.round.goal)
  sim.st.round = newRound(sim.st.round.number + 1)
  logAction(sim, 'continue', [], true)   // phase is still 'store' here, coins are after the quota
  startRound(sim)
  return true
}

// ─── Rounds ──────────────────────────────────────────────────────────────
function startRound(sim) {
  sim.phase = 'round'
  sim.pendingRoundEnd = false; sim.waitingForRoundEnd = false; sim.forceShrank = false
  sim.endRoundDue = null
  sim.cycleStarts = 0; sim.cyclePops = 0; sim.cycleBase = 0
  sim.wasBoardActive = false
  sim.fx = null; sim.offers = null; sim.bought = null
  sim.rs = emptyRoundStats(sim)
  sim.roundSeed = deriveRoundSeed(sim.st.runSeed, sim.st.round.number)
  sim.rng = sim.roundSeed >>> 0
  sim.refreshIndex = 0
  sim.balls = []
  for (const c of COLOR_ORDER) {
    const bkt = sim.st.colorBuckets[c]
    for (let i = 0; i < (bkt?.ballsOwned ?? 0); i++) sim.balls.push(makeBall(sim, c))
    for (const bt of bkt?.specialBalls ?? []) sim.balls.push(makeBall(sim, c, bt))
  }
  refillAllOwnedBalls(sim)
}

function endRound(sim) {
  sim.rs.endFrame = sim.frame
  sim.rs.passed = sim.st.coins >= sim.st.round.goal
  if (sim.rs.passed) {
    sim.phase = 'store'
    sim.offers = generateStoreOffers(sim.st, sim.st.round.number)
    sim.bought = { specials: [], relics: [] }
    if (sim.trace) sim.trace.actions.push({ f: sim.frame, phase: 'store', type: 'storeOpen', coins: sim.st.coins,
      offers: { ballOffers: sim.offers.ballOffers.map(o => `${o.colorKey}.${o.ballType}`), relicOffers: sim.offers.relicOffers.map(r => r.id) } })
  } else {
    sim.phase = 'over'
    sim.st.round.runOver = true
    if (sim.trace) sim.trace.actions.push({ f: sim.frame, phase: 'over', type: 'runOver', coins: sim.st.coins })
  }
}

// ─── One frame: the timer queue, then loop() + update() from main.js ─────
export function step(sim) {
  sim.now += 1000 / sim.fps
  sim.frame++
  if (sim.endRoundDue !== null && sim.now >= sim.endRoundDue) { sim.endRoundDue = null; endRound(sim) }
  const dt = Math.min(sim.now - sim.lastTime, 50)
  sim.lastTime = sim.now

  const target = arenaScaleFor(effectiveBallCount(sim.st), sim.st.relics)
  sim.arenaScale += (target - sim.arenaScale) * Math.min(1, dt * 0.004)
  sim.arenaW = VIRTUAL_W * sim.arenaScale
  sim.arenaH = VIRTUAL_H * sim.arenaScale

  const roundEnding = sim.st.round.clicksLeft <= 0
  const r = BALL_RADIUS
  const dtNorm = dt / (1000 / 60)
  const balls = sim.balls
  const W = sim.arenaW, H = sim.arenaH

  for (const b of balls) {
    if (b.state === 'respawning') {
      if (roundEnding) continue
      b.respawnTimer -= dt
      if (b.respawnTimer <= 0) {
        // getDerivedBallStats(): no relic effects (unreachable in normal play)
        const s = statsFromBucket(sim.st.colorBuckets[b.colorKey])
        const angle = rand(sim) * Math.PI * 2
        b.x = r + rand(sim) * (W - r * 2); b.y = r + rand(sim) * (H - r * 2)
        b.vx = Math.cos(angle) * s.speed; b.vy = Math.sin(angle) * s.speed
        b.maxRadius = s.maxRadius; b.holdMs = s.holdMs; b.respawnMs = s.respawnMs
        b.value = s.value ?? b.value
        b.spawnGen++; b.state = 'idle'
      }
      continue
    }
    if (b.drifting && (b.state === 'expanding' || b.state === 'holding')) {
      b.x += b.vx * dtNorm; b.y += b.vy * dtNorm
      if (b.x - r < 0) { b.x = r;     b.vx *= -1 }
      if (b.x + r > W) { b.x = W - r; b.vx *= -1 }
      if (b.y - r < 0) { b.y = r;     b.vy *= -1 }
      if (b.y + r > H) { b.y = H - r; b.vy *= -1 }
      continue
    }
    if (b.state !== 'idle') continue
    if (b.spawnInTimer >= 0) {
      b.spawnInTimer += dt
      if (b.spawnInTimer >= b.spawnInDelay + SPAWN_GROW_DURATION + SPAWN_SETTLE_DURATION) b.spawnInTimer = -1
    }
    b.x += b.vx * dtNorm; b.y += b.vy * dtNorm
    if (b.x - r < 0) { b.x = r;     b.vx *= -1 }
    if (b.x + r > W) { b.x = W - r; b.vx *= -1 }
    if (b.y - r < 0) { b.y = r;     b.vy *= -1 }
    if (b.y + r > H) { b.y = H - r; b.vy *= -1 }
  }

  for (const b of balls) {
    if (!isExplosivelyActive(b)) continue
    updateExpansion(b, dt)
    if (b.state === 'done') {
      if (roundEnding) continue
      b.state = 'respawning'; b.respawnTimer = b.respawnMs; b.curRadius = 0
    }
  }

  const trig = [], idle = []
  for (const b of balls) {
    if (canTrigger(b)) trig.push(b)
    else if (b.state === 'idle' && getSpawnScale(b) >= 0.8) idle.push(b)
  }
  for (const src of trig) {
    for (const b of idle) {
      const dx = b.x - src.x, dy = b.y - src.y
      if (Math.sqrt(dx * dx + dy * dy) < src.curRadius + b.collisionRadius) triggerBall(sim, b, src.state === 'holding' ? 'ballHold' : 'ballGrow')
    }
  }

  updateTapCircles(sim, dt)

  if (sim.chain && !balls.some(isExplosivelyActive) && !sim.tapCircles.some(canTrigger)) endChain(sim)

  if (sim.waitingForRoundEnd && !balls.some(isExplosivelyActive) && sim.tapCircles.length === 0) {
    sim.waitingForRoundEnd = false
    sim.endRoundDue = sim.now + ROUND_END_DELAY_MS
  }

  if (balls.length > 0 && !balls.some(b => b.state === 'idle' || isExplosivelyActive(b))) {
    if (sim.wasBoardActive) {
      sim.wasBoardActive = false
      const clearBonus = clearBonusFor(sim.cycleBase, sim.cyclePops, sim.cycleStarts, fxOf(sim))
      if (clearBonus > 0 && !sim.forceShrank) {
        earn(sim, clearBonus)
        if (sim.rs.bankedEarly) sim.rs.bankBonus += clearBonus
        else { sim.rs.clearBonusCoins += clearBonus; sim.rs.clears++ }
      }
      sim.cycleStarts = 0; sim.cyclePops = 0; sim.cycleBase = 0
      if (!roundEnding) refillAllOwnedBalls(sim)
    } else if (!roundEnding) {
      // Safety valve from main.js (unreachable in normal play)
      const inactive = balls.filter(b => b.state === 'respawning' || b.state === 'done')
      const soonest = inactive.filter(b => b.state === 'respawning').sort((a, b) => a.respawnTimer - b.respawnTimer)[0] ?? inactive[0]
      soonest.respawnTimer = 0
      if (soonest.state === 'done') soonest.state = 'respawning'
    }
  }

  if (sim.refillLock > 0) sim.refillLock = Math.max(0, sim.refillLock - dt)
}

/** Step until the current tap / chain / round-end shrink has resolved. */
export function settle(sim, maxFrames = 6000) {
  for (let i = 0; i < maxFrames && sim.phase === 'round' && (sim.chain || sim.tapCircles.length || sim.waitingForRoundEnd || sim.pendingRoundEnd); i++) step(sim)
}

/** Step until a tap is allowed, the round's taps are gone, or the round ends. */
export function waitUntilTappable(sim, maxFrames = 3000) {
  for (let i = 0; i < maxFrames && sim.phase === 'round' && !canTap(sim) && sim.st.round.clicksLeft > 0; i++) step(sim)
}

/** Step until endRound() has fired (store or run over). */
export function finishRound(sim, maxFrames = 20000) {
  for (let i = 0; i < maxFrames && sim.phase === 'round'; i++) step(sim)
}
