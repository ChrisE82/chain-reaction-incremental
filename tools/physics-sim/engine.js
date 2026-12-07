// tools/physics-sim/engine.js — headless port of the real round loop.
//
// Unlike tools/balance-sim/sim.mjs (a statistical model), this runs the actual
// ball physics: positions, velocities, expansion radii, chain spread, tap
// circles, board-clear bonus, rounds, quotas and the between-round store.
//
// Formulas and numbers come straight from the game's own modules
// (src/store.js, src/balance/config.js, src/rng.js, balance.live.json), so a
// tuning change there shows up here with no edits.
//
// The frame logic in src/main.js is tied to the canvas and DOM, so it is
// re-implemented here to match (update(), triggerBall(), endChain(),
// refillAllOwnedBalls(), startRound(), doManualRefresh(), buildBetweenStore()).
// Pure visuals (particles, wiggle, squash, shake, audio, labels) are left out
// because they never touch coins. If you change those rules in main.js, mirror
// the change here.
//
// All sim state is plain data, so bots can fork it with structuredClone().

import {
  COLOR_ORDER, statsFromBucket, getChainMultiplier, colorUpgradeCost,
  nextBallCost, tapUpgradeCost, clickStats, getRoundGoal, isBossRound,
  RoundConfig, SpecialBallDefs, RelicDefs, getRelicEffects, resolvedBucket,
} from '../../src/store.js'
import { burnBallCost } from '../../src/balance/config.js'
import { deriveRoundSeed, deriveRefreshSeed } from '../../src/rng.js'

export { COLOR_ORDER, SpecialBallDefs, RelicDefs }
export const UPGRADE_TYPES = ['value', 'speed', 'diameter', 'duration']
export const TAP_STATS     = ['radius', 'duration']

// ─── Constants copied from main.js ────────────────────────────────────────
export const VIRTUAL_W = 267
export const VIRTUAL_H = 150
// Economy experiment hooks (tools/econ). null = use the game's own formulas.
// ballCost(st) · upgradeCost(st, color, type) · tapCost(st, stat) · goal(round) · storeCost(st, kind, id)
// Chain depth prototype: a ball of wave >= its color's depth pops but doesn't spread.
// CHAIN.depth is a number (all colors) or (sim, colorKey) => number.
export const CHAIN = { depth: Infinity, mode: 'carrier', drift: 0 } // drift: blasts keep this fraction of their speed while expanding/holding // mode 'root': depth from the color of the wave-1 ball the wave came from
const depthOf = (sim, c) => typeof CHAIN.depth === 'function' ? CHAIN.depth(sim, c) : CHAIN.depth
export const ECON = { chainBonus: null, stats: null, ballCost: null, upgradeCost: null, tapCost: null, goal: null, storeCost: null }
const BALL_RADIUS           = 2.4
const BALL_COLLISION_RADIUS = BALL_RADIUS * 1.15
const REFILL_START_DELAY    = 150
const SPAWN_STAGGER_MAX     = 250
const SPAWN_GROW_DURATION   = 220
const SPAWN_SETTLE_DURATION = 160
const TAP_GROW_MS           = 180
const TAP_SHRINK_MS         = 140
const MAX_TAP_CLICKS        = 1

// opts.constDensity: experiment — past 12 balls the arena keeps growing so
// ball density stays constant (scale = sqrt(n / 12)) instead of capping at 1.2.
function arenaScaleFor(sim, n) {
  return sim.opts.constDensity && n > 12 ? Math.sqrt(n / 12) * (ECON.boardMult || 1) : getArenaScale(n)
}

export function getArenaScale(n) {
  if (n <= 3)  return 0.55
  if (n <= 6)  return 0.70
  if (n <= 9)  return 0.85
  if (n <= 12) return 1.00
  return Math.min(1.20, 1.0 + Math.log1p(n - 13) * 0.07)
}

// ─── Seeded RNG (same Mulberry32 as src/rng.js, state kept in the sim) ────
function seed(sim, s) { sim.rng = s >>> 0 }
export function rand(sim) {
  sim.rng = (sim.rng + 0x6D2B79F5) >>> 0
  let t = Math.imul(sim.rng ^ (sim.rng >>> 15), 1 | sim.rng)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
// A second stream for bots (aim noise, fork perturbation) so bot choices never
// shift the board RNG the game itself would use.
export function botRand(sim) {
  sim.botRng = (sim.botRng + 0x6D2B79F5) >>> 0
  let t = Math.imul(sim.botRng ^ (sim.botRng >>> 15), 1 | sim.botRng)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// ─── Run state: same shape as store.js defaultState()/startNewRun() ───────
function newRunState(runSeed) {
  const colorBuckets = {}
  for (const c of COLOR_ORDER)
    colorBuckets[c] = { ballsOwned: 1, valueLevel: 0, speedLevel: 0, diameterLevel: 0, durationLevel: 0, specialBalls: [] }
  return {
    runSeed: runSeed >>> 0,
    coins: 0,
    colorBuckets,
    totalBallsPurchased: 6,
    clicks: { radiusLevel: 0, durationLevel: 0 },
    relics: [],
    burnCount: 0,
    round: newRound(1),
  }
}

function newRound(n) {
  return {
    number: n,
    actNumber: Math.ceil(n / RoundConfig.bossRoundInterval),
    isBoss: isBossRound(n),
    clicksLeft: RoundConfig.clicksPerRound,   // ECON.clicks(st) overrides in startRound
    refreshesLeft: RoundConfig.refreshesPerRound,
    goal: ECON.goal ? ECON.goal(n) : getRoundGoal(n),
    runOver: false,
  }
}

function emptyRoundStats() {
  return {
    taps: 0, pops: 0, popCoins: 0, chainBonusCoins: 0, clearBonusCoins: 0,
    clears: 0, refreshes: 0, chains: [], spentMidRound: 0, ms: 0,
  }
}

// opts.fps  frame rate (main.js caps at 60 on desktop, 30 on touch devices)
export function createRun(opts = {}) {
  const sim = {
    // vw/vh: virtual arena size (main.js VIRTUAL_W/H). radiusMult scales ball
    // expansion and tap radius. extraBalls adds free regular balls per color.
    // These are experiment knobs; defaults match the current game.
    opts: {
      fps: opts.fps ?? 60,
      vw: opts.vw ?? VIRTUAL_W, vh: opts.vh ?? VIRTUAL_H,
      radiusMult: opts.radiusMult ?? 1, extraBalls: opts.extraBalls ?? 0,
      constDensity: opts.constDensity ?? false,
    },
    st: newRunState(opts.seed ?? 1),
    rng: 0,
    botRng: ((opts.seed ?? 1) ^ 0xA5A5A5A5) >>> 0,
    t: 0,
    balls: [], nextBallId: 1,
    arenaScale: 1, arenaW: 0, arenaH: 0,
    tapCircles: [],
    chain: null,
    wasBoardActive: false,
    cycleStarts: 0, cyclePops: 0, cycleBase: 0,
    refillLock: 0,
    refreshIndex: 0, roundSeed: 0,
    pendingRoundEnd: false, waitingForRoundEnd: false, forceShrank: false,
    roundOver: false,
    fx: null,
    rs: emptyRoundStats(),
    log: [],          // purchases: { round, where, label, cost }
    tapLog: [],       // { round, frame (since round start), x, y } or { refresh: true }
    frames: 0,
  }
  for (const c of COLOR_ORDER) sim.st.colorBuckets[c].ballsOwned += sim.opts.extraBalls
  sim.arenaScale = arenaScaleFor(sim, effectiveBallCount(sim.st))
  sim.arenaW = sim.opts.vw * sim.arenaScale
  sim.arenaH = sim.opts.vh * sim.arenaScale
  if (ECON.clicks) sim.st.round.clicksLeft = ECON.clicks(sim.st)
  startRound(sim)
  return sim
}

export function cloneSim(sim) { return structuredClone(sim) }

function relicFx(sim) { return (sim.fx ??= getRelicEffects(sim.st.relics)) }

export function effectiveBallCount(st) {
  let n = st.totalBallsPurchased
  for (const c of COLOR_ORDER) n += st.colorBuckets[c]?.specialBalls?.length ?? 0
  return n
}

function earn(sim, n) { sim.st.coins += n }

// makeBall()/syncColorBalls()/refillAllOwnedBalls() stat derivation
function ballStats(sim, colorKey, ballType) {
  const fx = relicFx(sim)
  const bkt = resolvedBucket(sim.st, colorKey, fx)
  const stats = statsFromBucket(bkt)
  if (ECON.stats) ECON.stats(stats, bkt, colorKey, sim)
  stats.speed     *= fx.speedMult
  stats.maxRadius *= fx.radiusMult * sim.opts.radiusMult
  stats.holdMs     = Math.round(stats.holdMs * fx.durationMult)
  if (ballType && ballType !== 'normal') {
    const def = SpecialBallDefs[ballType]
    if (def) {
      if (def.speedMult)    stats.speed     *= def.speedMult
      if (def.radiusMult)   stats.maxRadius *= def.radiusMult
      if (def.durationMult) stats.holdMs     = Math.round(stats.holdMs * def.durationMult)
      if (def.growMs)       stats.growMs     = def.growMs
    }
  }
  return stats
}

function makeBall(sim, colorKey, ballType = 'normal') {
  const stats = ballStats(sim, colorKey, ballType)
  const r = BALL_RADIUS
  const angle = rand(sim) * Math.PI * 2
  return {
    id: sim.nextBallId++, spawnGen: 1,
    x: r + rand(sim) * (sim.arenaW - r * 2),
    y: r + rand(sim) * (sim.arenaH - r * 2),
    vx: Math.cos(angle) * stats.speed, vy: Math.sin(angle) * stats.speed,
    colorKey, ballType, state: 'idle', expTimer: 0, curRadius: 0,
    collisionRadius: BALL_COLLISION_RADIUS,
    spawnInTimer: -1, spawnInDelay: 0,
    value: stats.value, maxRadius: stats.maxRadius, growMs: stats.growMs,
    holdMs: stats.holdMs, shrinkMs: stats.shrinkMs, respawnMs: stats.respawnMs, respawnTimer: 0,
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
export function isTriggerable(b) { return b.state === 'idle' && getSpawnScale(b) >= 0.8 }

const isExplosivelyActive = o => o.state === 'expanding' || o.state === 'holding' || o.state === 'shrinking'
const canTrigger          = o => o.state === 'expanding' || o.state === 'holding'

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

// ─── Chains ───────────────────────────────────────────────────────────────
function startChain(sim) {
  sim.wasBoardActive = true
  sim.chain = { index: 0, coins: 0, chainContrib: 0, triggered: {} }
}

function endChain(sim) {
  const c = sim.chain
  if (!c) return
  const baseMult = getChainMultiplier(c.index)
  const mult = Math.floor(baseMult * (1 + 0.5 * relicFx(sim).chainCatalyst))
  let bonus = mult > 0 ? Math.floor(c.chainContrib * mult) : 0
  if (ECON.chainBonus) bonus = Math.floor(ECON.chainBonus(sim, c, bonus))
  if (bonus > 0) { earn(sim, bonus); sim.rs.chainBonusCoins += bonus }
  sim.rs.chains.push({ len: c.index, coins: c.coins, bonus, balls: sim.balls.length })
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

function triggerBall(sim, b, gen = 1, root = null) {
  if (b.state !== 'idle') return
  if (sim.chain) {
    const key = b.id + ':' + b.spawnGen
    if (sim.chain.triggered[key]) return
    sim.chain.triggered[key] = 1
  }
  sim.wasBoardActive = true
  b.state = 'expanding'; b.expTimer = 0; b.curRadius = 0
  b.gen = gen
  b.root = root || b.colorKey
  if (CHAIN.drift) { b.vx *= CHAIN.drift; b.vy *= CHAIN.drift } else { b.vx = 0; b.vy = 0 }
  const coins = Math.round(b.value * relicFx(sim).coinMult)
  if (sim.chain) {
    sim.chain.index++
    sim.chain.coins        += coins
    sim.chain.chainContrib += b.value
  }
  earn(sim, coins)
  sim.rs.popCoins += coins
  sim.rs.pops++
  sim.cyclePops++
  sim.cycleBase += coins
}

// ─── Player input ─────────────────────────────────────────────────────────
// pointerdown guard in main.js
export function canTap(sim) {
  return !sim.roundOver
    && sim.tapCircles.length < MAX_TAP_CLICKS
    && !sim.balls.some(isExplosivelyActive)
    && !sim.chain
    && sim.refillLock <= 0
    && sim.st.round.clicksLeft > 0
}

export function tap(sim, x, y) {
  if (!canTap(sim)) return false
  const r = BALL_RADIUS
  x = Math.max(r, Math.min(sim.arenaW - r, x))
  y = Math.max(r, Math.min(sim.arenaH - r, y))
  sim.cycleStarts++
  sim.rs.taps++
  sim.tapLog?.push({ round: sim.st.round.number, frame: sim.frames - sim.roundStartFrame, x, y })
  const rd = sim.st.round
  if (rd.clicksLeft > 0) {
    rd.clicksLeft--
    if (rd.clicksLeft <= 0) sim.pendingRoundEnd = true
  }
  startChain(sim)
  const cs = clickStats(sim.st.clicks)
  sim.tapCircles.push({ x, y, maxRadius: cs.tapRadius * sim.opts.radiusMult, curRadius: 0, holdMs: cs.tapDuration, state: 'expanding', expTimer: 0 })
  return true
}

export function tapReach(sim) { return clickStats(sim.st.clicks).tapRadius * sim.opts.radiusMult }

// doManualRefresh()
export function canRefresh(sim) {
  const rd = sim.st.round
  return !sim.roundOver && rd.clicksLeft > 0 && rd.refreshesLeft > 0 && sim.refillLock <= 0
}
export function refresh(sim) {
  if (!canRefresh(sim)) return false
  sim.st.round.refreshesLeft--
  sim.rs.refreshes++
  sim.tapLog?.push({ round: sim.st.round.number, frame: sim.frames - sim.roundStartFrame, refresh: true })
  sim.cycleStarts = 0; sim.cyclePops = 0; sim.cycleBase = 0
  sim.wasBoardActive = false
  sim.refreshIndex++
  seed(sim, deriveRefreshSeed(sim.roundSeed, sim.refreshIndex))
  refillAllOwnedBalls(sim)
  return true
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
        if (Math.sqrt(dx * dx + dy * dy) < tc.curRadius + b.collisionRadius) triggerBall(sim, b)
      }
    }
  }
}

// ─── Mid-round purchases (store.js try* + main.js button handlers) ────────
const upgradeCycle = sim => Math.floor(sim.st.totalBallsPurchased / COLOR_ORDER.length)
export function ballCost(sim) { return ECON.ballCost ? ECON.ballCost(sim.st) : nextBallCost(sim.st) }
// Buy order. Game (dev-ui-rebuild) alternates cool/warm; BUY_ORDER=old gives the old cool-then-warm order.
export const BUY_ORDER = process.env.BUY_ORDER === 'old' ? COLOR_ORDER : ['violet', 'red', 'blue', 'orange', 'green', 'yellow']
export function nextBallColor(sim) { return BUY_ORDER[sim.st.totalBallsPurchased % BUY_ORDER.length] }
export function upgradeCost(sim, color, type) {
  if (ECON.upgradeCost) return ECON.upgradeCost(sim.st, color, type)
  return colorUpgradeCost(type, sim.st.colorBuckets[color][type + 'Level'] ?? 0, upgradeCycle(sim))
}
export function tapCost(sim, stat) { return ECON.tapCost ? ECON.tapCost(sim.st, stat) : tapUpgradeCost(stat, sim.st.clicks[stat + 'Level']) }

function logBuy(sim, where, label, cost) {
  sim.log.push({ round: sim.st.round.number, where, label, cost })
  if (where === 'mid') sim.rs.spentMidRound += cost
}

export function buyBall(sim, color = null, where = 'mid') {
  if (where === 'mid' && ECON.noMidBalls) return null
  const cost = ballCost(sim)
  if (sim.st.coins < cost) return null
  sim.st.coins -= cost
  color = color ?? nextBallColor(sim)
  sim.st.colorBuckets[color].ballsOwned++
  sim.st.totalBallsPurchased++
  sim.balls.push(makeBall(sim, color))
  logBuy(sim, where, 'ball', cost)
  return color
}

export function buyUpgrade(sim, color, type) {
  const cost = upgradeCost(sim, color, type)
  if (sim.st.coins < cost) return false
  sim.st.coins -= cost
  sim.st.colorBuckets[color][type + 'Level']++
  syncColorBalls(sim, color)
  logBuy(sim, 'mid', `${color}.${type}`, cost)
  return true
}

export function buyTap(sim, stat) {
  const cost = tapCost(sim, stat)
  if (sim.st.coins < cost) return false
  sim.st.coins -= cost
  sim.st.clicks[stat + 'Level']++
  logBuy(sim, 'mid', `tap.${stat}`, cost)
  return true
}

function syncColorBalls(sim, colorKey) {
  for (const b of sim.balls) {
    if (b.colorKey !== colorKey) continue
    const s = ballStats(sim, colorKey, b.ballType)
    b.maxRadius = s.maxRadius; b.growMs = s.growMs; b.holdMs = s.holdMs
    b.shrinkMs = s.shrinkMs; b.respawnMs = s.respawnMs; b.value = s.value
    const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy)
    if (spd > 0) { const k = s.speed / spd; b.vx *= k; b.vy *= k }
    else { const a = botRand(sim) * Math.PI * 2; b.vx = Math.cos(a) * s.speed; b.vy = Math.sin(a) * s.speed }  // game uses Math.random here
  }
}

function refillAllOwnedBalls(sim) {
  const r = BALL_RADIUS
  const cx = sim.arenaW / 2, cy = sim.arenaH / 2
  const sorted = [...sim.balls].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))
  sorted.forEach((b, i) => {
    const s = ballStats(sim, b.colorKey, b.ballType)
    const angle = rand(sim) * Math.PI * 2
    b.x = r + rand(sim) * (sim.arenaW - r * 2)
    b.y = r + rand(sim) * (sim.arenaH - r * 2)
    b.vx = Math.cos(angle) * s.speed; b.vy = Math.sin(angle) * s.speed
    // NB: like main.js, refill updates radius/hold/value but not growMs
    b.maxRadius = s.maxRadius; b.holdMs = s.holdMs; b.respawnMs = s.respawnMs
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

// ─── Rounds ───────────────────────────────────────────────────────────────
export function startRound(sim) {
  sim.pendingRoundEnd = false; sim.waitingForRoundEnd = false; sim.forceShrank = false
  sim.roundOver = false
  sim.cycleStarts = 0; sim.cyclePops = 0; sim.cycleBase = 0
  sim.wasBoardActive = false
  sim.fx = null
  sim.chain = null; sim.tapCircles = []
  sim.rs = emptyRoundStats()
  sim.rs.startCoins = sim.st.coins
  sim.roundStartT = sim.t
  sim.roundStartFrame = sim.frames ?? 0
  sim.roundSeed = deriveRoundSeed(sim.st.runSeed, sim.st.round.number)
  seed(sim, sim.roundSeed)
  sim.refreshIndex = 0
  // Game snaps the board to its size at round start (main.js startRound)
  sim.arenaScale = arenaScaleFor(sim, effectiveBallCount(sim.st))
  sim.balls = []
  for (const c of COLOR_ORDER) {
    const bkt = sim.st.colorBuckets[c]
    for (let i = 0; i < (bkt?.ballsOwned ?? 0); i++) sim.balls.push(makeBall(sim, c))
    for (const bt of bkt?.specialBalls ?? []) sim.balls.push(makeBall(sim, c, bt))
  }
  refillAllOwnedBalls(sim)
}

// endRound() pass/fail. Returns true if the run continues.
export function roundPassed(sim) { return sim.st.coins >= sim.st.round.goal }

// The store's "spendable" coins: everything above this round's goal.
export function storeSpendable(sim) { return Math.max(0, sim.st.coins - sim.st.round.goal) }

// buildBetweenStore(): the seeded offers for this round's store.
export function storeOffers(sim) {
  const st = sim.st
  const s = { rng: deriveRoundSeed(st.runSeed, st.round.number + 0x8000) }
  const r = () => rand(s)
  const combos = []
  for (const c of COLOR_ORDER) {
    const owned = new Set(st.colorBuckets[c].specialBalls ?? [])
    for (const bt of Object.keys(SpecialBallDefs)) if (!owned.has(bt)) combos.push({ colorKey: c, ballType: bt })
  }
  for (let i = combos.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [combos[i], combos[j]] = [combos[j], combos[i]] }
  const relics = Object.values(RelicDefs).filter(d => {
    const n = st.relics.filter(x => x === d.id).length
    if (!d.stackable && n >= 1) return false
    if (d.maxStack && n >= d.maxStack) return false
    return true
  })
  for (let i = relics.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [relics[i], relics[j]] = [relics[j], relics[i]] }
  // Shop-ball test (game dev-ui-rebuild): 3 normal balls of distinct random colors + extra tap
  let normals = [], tap = null
  if (ECON.shopBalls) {
    const cols = [...COLOR_ORDER]
    for (let i = cols.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [cols[i], cols[j]] = [cols[j], cols[i]] }
    normals = cols.slice(0, 3).map(c => ({ kind: 'ball', colorKey: c, label: `ball.${c}` }))
  }
  if (ECON.tapOfferCost) tap = { kind: 'tap', label: 'tap' }
  return {
    normals, tap,
    balls:  combos.slice(0, 2).map(o => ({ kind: 'special', ...o, cost: ECON.storeCost ? ECON.storeCost(st, 'special', o.ballType) : SpecialBallDefs[o.ballType].cost, label: `${o.colorKey}.${o.ballType}` })),
    relics: relics.slice(0, 2).map(d => ({ kind: 'relic', id: d.id, cost: ECON.storeCost ? ECON.storeCost(st, 'relic', d.id) : d.cost, label: d.id })),
  }
}

// Store buys spend from coins but must leave the goal covered (spendable gate).
export function storeBuy(sim, offer) {
  if (offer.kind === 'ball') {
    if (storeSpendable(sim) < ballCost(sim)) return false
    return !!buyBall(sim, offer.colorKey, 'store')
  }
  if (offer.kind === 'tap') {
    const c = ECON.tapOfferCost(sim.st)
    if (storeSpendable(sim) < c) return false
    sim.st.coins -= c; sim.st.extraClicks = (sim.st.extraClicks ?? 0) + 1
    logBuy(sim, 'store', 'tap', c)
    return true
  }
  if (storeSpendable(sim) < offer.cost) return false
  sim.st.coins -= offer.cost
  if (offer.kind === 'special') sim.st.colorBuckets[offer.colorKey].specialBalls.push(offer.ballType)
  else sim.st.relics.push(offer.id)
  sim.fx = null
  logBuy(sim, 'store', offer.label, offer.cost)
  return true
}

export function burnCost(sim) { return burnBallCost(sim.st.burnCount) }
export function storeBurn(sim, colorKey, ballType = null) {
  const st = sim.st
  let total = 0
  for (const c of COLOR_ORDER) total += st.colorBuckets[c].ballsOwned + st.colorBuckets[c].specialBalls.length
  const cost = burnCost(sim)
  if (total <= 1 || storeSpendable(sim) < cost) return false
  const bkt = st.colorBuckets[colorKey]
  if (ballType) {
    const i = bkt.specialBalls.indexOf(ballType)
    if (i < 0) return false
    bkt.specialBalls.splice(i, 1)
  } else {
    if (bkt.ballsOwned <= 0) return false
    bkt.ballsOwned--
  }
  st.coins -= cost
  st.burnCount++
  logBuy(sim, 'store', `burn.${colorKey}${ballType ? '.' + ballType : ''}`, cost)
  return true
}

// Continue → advanceRound(coins - goal) → startRound()
export function advanceRound(sim) {
  const carried = Math.max(0, sim.st.coins - sim.st.round.goal)
  sim.st.coins = carried
  sim.st.round = newRound(sim.st.round.number + 1)
  if (ECON.clicks) sim.st.round.clicksLeft = ECON.clicks(sim.st)
  startRound(sim)
}

// ─── One frame: loop() + update() from main.js ────────────────────────────
export function step(sim) {
  const dt = Math.min(1000 / sim.opts.fps, 50)
  sim.t += dt
  sim.frames = (sim.frames ?? 0) + 1
  sim.rs.ms += dt

  const target = arenaScaleFor(sim, effectiveBallCount(sim.st))
  sim.arenaScale += (target - sim.arenaScale) * Math.min(1, dt * 0.004)
  sim.arenaW = sim.opts.vw * sim.arenaScale
  sim.arenaH = sim.opts.vh * sim.arenaScale

  const roundEnding = sim.st.round.clicksLeft <= 0
  const r = BALL_RADIUS
  const dtNorm = dt / (1000 / 60)
  const balls = sim.balls

  for (const b of balls) {
    if (b.state === 'respawning') continue   // respawnMs is effectively infinite in this build
    if (b.state !== 'idle' && !(CHAIN.drift && (b.state === 'expanding' || b.state === 'holding'))) continue
    if (b.spawnInTimer >= 0) {
      b.spawnInTimer += dt
      if (b.spawnInTimer >= b.spawnInDelay + SPAWN_GROW_DURATION + SPAWN_SETTLE_DURATION) b.spawnInTimer = -1
    }
    b.x += b.vx * dtNorm; b.y += b.vy * dtNorm
    if (b.x - r < 0)          { b.x = r;              b.vx *= -1 }
    if (b.x + r > sim.arenaW) { b.x = sim.arenaW - r; b.vx *= -1 }
    if (b.y - r < 0)          { b.y = r;              b.vy *= -1 }
    if (b.y + r > sim.arenaH) { b.y = sim.arenaH - r; b.vy *= -1 }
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
    if ((src.gen || 1) >= depthOf(sim, CHAIN.mode === 'root' ? (src.root || src.colorKey) : src.colorKey)) continue
    for (const b of idle) {
      const dx = b.x - src.x, dy = b.y - src.y
      if (Math.sqrt(dx * dx + dy * dy) < src.curRadius + b.collisionRadius) triggerBall(sim, b, (src.gen || 1) + 1, src.root)
    }
  }

  updateTapCircles(sim, dt)

  if (sim.chain && !balls.some(isExplosivelyActive) && !sim.tapCircles.some(canTrigger)) endChain(sim)

  if (sim.waitingForRoundEnd && !balls.some(isExplosivelyActive) && sim.tapCircles.length === 0) {
    sim.waitingForRoundEnd = false
    sim.roundOver = true
  }

  if (balls.length > 0 && !balls.some(b => b.state === 'idle' || isExplosivelyActive(b))) {
    if (sim.wasBoardActive) {
      sim.wasBoardActive = false
      const popsPerTap = sim.cyclePops / Math.max(1, sim.cycleStarts)
      const cs = relicFx(sim).clearSurge
      const effMult = Math.min(5.0 + cs, (3.0 + cs) + Math.max(0, Math.log2(popsPerTap)))
      const clearBonus = Math.floor(sim.cycleBase * effMult)
      if (clearBonus > 0 && !sim.forceShrank) {
        earn(sim, clearBonus)
        sim.rs.clearBonusCoins += clearBonus
        sim.rs.clears++
      }
      sim.cycleStarts = 0; sim.cyclePops = 0; sim.cycleBase = 0
      if (!roundEnding) refillAllOwnedBalls(sim)
    } else if (!roundEnding) {
      // Safety valve from main.js. Unreachable in normal round play (startRound
      // refills, and wasBoardActive is set by every tap), kept for parity.
      const b = balls.find(x => x.state === 'respawning' || x.state === 'done')
      if (b) { b.state = 'respawning'; b.respawnTimer = 0 }
    }
  }

  if (sim.refillLock > 0) sim.refillLock = Math.max(0, sim.refillLock - dt)
}

// Advance frames until the tap (and any round-end shrink) has fully resolved.
export function settle(sim, maxMs = 60000) {
  const end = sim.t + maxMs
  while ((sim.chain || sim.tapCircles.length || sim.waitingForRoundEnd || sim.pendingRoundEnd) && sim.t < end) step(sim)
}
