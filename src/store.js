// store.js — Chain Reaction: Idle  (state, config, persistence)

import {
  EconomyConstants, GameConfig, RoundConfig, getRoundGoal, isBossRound,
  SpecialBallDefs, RelicDefs, StoreConfig, burnBallCost as _burnBallCost,
  getRelicEffects, WARM_COLORS, COOL_COLORS, resolvedBucket,
} from './balance/config.js'
export {
  EconomyConstants, GameConfig, RoundConfig, getRoundGoal, isBossRound,
  SpecialBallDefs, RelicDefs, StoreConfig, getRelicEffects,
  WARM_COLORS, COOL_COLORS, resolvedBucket,
}

import { makeSeed } from './rng.js'

const STORAGE_KEY = 'cr_v3'
const LEGACY_KEY  = 'cr_v2'   // read once on first launch for migration

// ─── Color system ─────────────────────────────────────────────────────────
//
// COLOR_ORDER is the rigid purchase sequence. Players buy balls in this order,
// cycling back to Violet after Red. Prestige / relic systems may override this
// later — all purchase logic goes through getNextPurchaseColor() so nothing
// else needs to change.

export const COLOR_ORDER = ['violet', 'blue', 'green', 'yellow', 'orange', 'red']
// Order new balls are bought in. Cool and warm alternate so neither group
// gets more balls (and so more value from its relics) early in a run.
export const BUY_ORDER = ['violet', 'red', 'blue', 'orange', 'green', 'yellow']

export const COLOR_HEX = {
  violet: '#9900ff',   // deep neon purple
  blue:   '#00c8ff',   // electric blue
  green:  '#39ff14',   // neon green
  yellow: '#ffe500',   // electric yellow
  orange: '#ff6200',   // neon orange
  red:    '#ff3399',   // hot pink
}

// ─── Config ───────────────────────────────────────────────────────────────
//
// GameConfig and EconomyConstants are loaded from src/balance/balance.live.json
// via src/balance/config.js and re-exported above.  Edit the JSON to tune
// balance — do NOT add hardcoded values back here.
//
// Design mantra: "Logarithmic growth, exponential cost."
//   - All player-power stats use plateau (diminishing-return) formulas.
//   - All costs grow exponentially, creating a natural prestige wall.
//
// Plateau formula: multiplier = 1 + maxBonus * (1 - exp(-level / curve))
//   At lv0 → 1.0 (no bonus)
//   At lv≈curve → ~63% of maxBonus added
//   At lv→∞ → approaches 1 + maxBonus (hard ceiling)

// Legacy alias — kept so any code importing EconomyConfig still works.
export const EconomyConfig = {
  baseCoinValue:  EconomyConstants.baseCoinValue,
}

// ─── Chain multiplier ─────────────────────────────────────────────────────

const { table: _CHAIN_TABLE, lateRate: _CHAIN_LATE } = EconomyConstants.chain

export function getChainMultiplier(chainLength) {
  if (chainLength <= 1) return 0
  const idx = chainLength - 1
  if (idx < _CHAIN_TABLE.length) return _CHAIN_TABLE[idx]
  return Math.floor(
    _CHAIN_TABLE[_CHAIN_TABLE.length - 1]
    * Math.pow(_CHAIN_LATE, chainLength - _CHAIN_TABLE.length)
  )
}

export function chainEndBonus(chainLength, chainBaseValue) {
  // Static bonus — scales with chain length via the fixed table.
  // The multiplier is NOT upgradeable in the base game; that requires the
  // Chain Breaker prestige relic (which will multiply the table values).
  const mult = getChainMultiplier(chainLength)
  if (mult <= 0) return 0
  return Math.floor(chainBaseValue * mult)
}

// ─── Upgrade costs ────────────────────────────────────────────────────────
// Pure exponential: cost = ceil(baseCost × growthRate^level × cycleMult^cycle)
// cycle = completed color cycles (0 on first run, 1 after going through all 6, …)

// Economy v2: Size/Hold/Speed share one price curve per color AND one across all
// colors, so pouring levels into one color gets expensive (forces choices) while
// equal spend buys equal levels in any stat (no single best stat).
//   cost = base × 1.12^(this color's Size+Hold+Speed levels) × 1.04^(all colors' levels)
// Value keeps its own per-color curve. `level`/`cycle` kept for call-site compatibility.
const V2_STAT_BASE   = { speed: 25, diameter: 25, duration: 25 }
const V2_COLOR_GROWTH  = 1.12
const V2_GLOBAL_GROWTH = 1.04
const _statLv = b => (b?.speedLevel ?? 0) + (b?.diameterLevel ?? 0) + (b?.durationLevel ?? 0)

export function colorUpgradeCost(upgradeType, level, cycle = 0, colorKey = null) {
  if (upgradeType === 'value') return Math.ceil(60 * Math.pow(1.55, level))
  const base = V2_STAT_BASE[upgradeType]
  if (base === undefined) return Infinity
  const buckets = state?.colorBuckets ?? {}
  const colorLv = colorKey ? _statLv(buckets[colorKey]) : level * 3
  let globalLv = 0
  for (const c of COLOR_ORDER) globalLv += _statLv(buckets[c])
  return Math.ceil(base * Math.pow(V2_COLOR_GROWTH, colorLv) * Math.pow(V2_GLOBAL_GROWTH, globalLv))
}

// ─── Ball purchase costs ──────────────────────────────────────────────────

// Economy v2 (sim-fitted with a sensible-shopping bot): each ball ×1.25
// to a fully chaining board now that the arena keeps growing with ball count.
// Priced on balls you OWN now (burning a ball drops the price back), not on how
// many you've ever bought. Order relics (Warm/Cool Order) make balls x1.5.
export function ownedBallCount(st) {
  if (!st.colorBuckets) return st.totalBallsPurchased
  let n = 0
  for (const c of COLOR_ORDER) n += st.colorBuckets[c]?.ballsOwned ?? 0
  if ((st.relics ?? []).includes('crowd')) n -= COLOR_ORDER.length   // Crowd's free balls don't raise prices
  return n
}
export function nextBallCost(state) {
  const n = ownedBallCount(state)
  const orderMult = (state.relics ?? []).some(r => r === 'warm_order' || r === 'cool_order') ? 1.5 : 1
  // ×1.25 a ball up to 20 balls, then ×1.6 (the doc's cost kink: a soft ceiling on balls)
  return Math.ceil(150 * Math.pow(1.25, Math.min(n, 20) - 6) * Math.pow(1.6, Math.max(0, n - 20)) * orderMult)
}

// ─── Tap upgrade costs ────────────────────────────────────────────────────

export function tapUpgradeCost(stat, level) {
  const key = stat === 'radius' ? 'tapRadius' : 'tapDuration'
  const cfg  = EconomyConstants.upgradeCost[key]
  if (!cfg) return Infinity
  return Math.ceil(cfg.baseCost * Math.pow(cfg.growthRate, level))
}

// ─── Derived stat formulas (plateau / diminishing-return) ─────────────────
//
// All player-power stats use the same plateau pattern:
//   multiplier = 1 + maxBonus * (1 - exp(-level / curve))
// This gives fast early gains that slow to a near-ceiling at high levels,
// matching the "logarithmic growth" design mantra.

function plateau(level, maxBonus, curve) {
  return 1 + maxBonus * (1 - Math.exp(-level / curve))
}

// Economy v2: Size/Hold/Speed grow linearly and never cap, so every level matters
// Speed +20%/level (sim with still blasts: Size/Hold/Speed builds land within ~2x).
function holdMs(level) {
  return Math.round(EconomyConstants.duration.baseMs * (1 + 0.20 * level))
}

function speedMult(level) {
  return 1 + 0.20 * level
}

function getExpansionRadius(level) {
  return EconomyConstants.diameter.baseR * (1 + 0.12 * level)
}

function getBallValue(level) {
  return Math.round(EconomyConstants.baseCoinValue * (1 + 0.25 * level))
}

export function clickStats(cl) {
  const rt = EconomyConstants.tap.radius
  const dt = EconomyConstants.tap.duration
  return {
    tapRadius:   rt.baseR   * plateau(cl.radiusLevel   ?? 0, rt.maxBonus, rt.curve),
    tapDuration: dt.baseMs  * plateau(cl.durationLevel ?? 0, dt.maxBonus, dt.curve),
  }
}
// tapRadius:   lv0→9.6  lv5→13.5  lv10→16.5  max→19.2
// tapDuration: lv0→220  lv5→413   lv10→491   max→550 ms

// Compute stats from a raw bucket object (no state reference needed).
// Exported for use in suggested-upgrade calculations in main.js.
export function statsFromBucket(bkt) {
  return {
    speed:     EconomyConstants.speed.base * speedMult(bkt.speedLevel    ?? 0),
    maxRadius: getExpansionRadius(bkt.diameterLevel                       ?? 0),
    growMs:    GameConfig.growDuration,
    holdMs:    holdMs(bkt.durationLevel                                   ?? 0),
    shrinkMs:  GameConfig.shrinkDuration,
    respawnMs: 999999999,   // board-clear refill handles respawn
    value:     getBallValue(bkt.valueLevel                                ?? 0),
    // chainPowerMult removed — chain bonus is a prestige relic, not a base stat
  }
}

export function getDerivedBallStats(state, colorKey) {
  return statsFromBucket(getColorBucket(state, colorKey))
}

// ─── Color-bucket helpers ─────────────────────────────────────────────────

function newColorBucket() {
  return {
    ballsOwned:    0,
    valueLevel:    0,
    speedLevel:    0,
    diameterLevel: 0,
    durationLevel: 0,
    specialBalls:  [],  // string[] of owned special ball types, e.g. ['dense', 'nova']
    // chainPowerLevel intentionally omitted — prestige relic unlock only
  }
}

export function getColorBucket(state, color) {
  return state.colorBuckets?.[color] ?? newColorBucket()
}

// Returns the color that will be purchased next.
// Hook for future relic overrides: change this function only.
// Warm Order / Cool Order relics skip the other group's colors in the buy order.
const _WARM_SET = new Set(['red', 'orange', 'yellow'])
function _colorAllowed(state, c) {
  const r = state.relics ?? []
  if (r.includes('warm_order') && !_WARM_SET.has(c)) return false
  if (r.includes('cool_order') && _WARM_SET.has(c)) return false
  return true
}
/** Index into the endless buy order of the next ball (skipping disallowed colors). */
export function nextPurchaseIndex(state) {
  let i = state.totalBallsPurchased
  for (let k = 0; k < BUY_ORDER.length; k++, i++) if (_colorAllowed(state, BUY_ORDER[i % BUY_ORDER.length])) return i
  return state.totalBallsPurchased
}
export function getNextPurchaseColor(state) {
  return BUY_ORDER[nextPurchaseIndex(state) % BUY_ORDER.length]
}

// Returns progress through the current 7-color cycle.
// ownedInCycle: Set of colors already bought this cycle (positions < position).
export function getColorOrderProgress(state) {
  const total         = nextPurchaseIndex(state)
  const cycle         = Math.floor(total / BUY_ORDER.length)
  const position      = total % BUY_ORDER.length
  const nextColor     = BUY_ORDER[position]
  const ownedInCycle  = new Set(BUY_ORDER.slice(0, position))
  return { cycle, position, nextColor, ownedInCycle }
}

// ─── Stats helpers ────────────────────────────────────────────────────────

function defaultCurrentStats() {
  return {
    totalEarned:        0,
    ballsPopped:        0,
    manualClicks:       0,
    chainsTriggered:    0,
    biggestChain:       0,
    bestChainPayout:    0,
    chainPointsEarned:  0,
    manualPointsEarned: 0,
    ballsPurchased:     0,
    upgradesPurchased:  0,
    startedAt:          Date.now(),
  }
}

function defaultAllTimeStats() {
  return {
    totalEarned:        0,
    ballsPopped:        0,
    manualClicks:       0,
    chainsTriggered:    0,
    biggestChain:       0,
    bestChainPayout:    0,
    chainPointsEarned:  0,
    manualPointsEarned: 0,
    ballsPurchased:     0,
    upgradesPurchased:  0,
    totalPrestiges:     0,
    highestCurrency:    0,
    bestRunCoins:       0,   // highest totalEarned in any single prestige cycle
  }
}

function defaultColorStats() {
  return { ballsPopped: 0, ballsPurchased: 0, upgradesPurchased: 0, totalEarned: 0 }
}

// Ensures all nested stats fields exist on a loaded/merged state.
// Safe to call on any state object — only adds missing keys, never overwrites.
function ensureStatsFields(st) {
  const s = st.stats
  if (!s.current)        s.current        = defaultCurrentStats()
  if (!s.allTime)        s.allTime        = defaultAllTimeStats()
  if (!s.byColor)        s.byColor        = {}
  if (!s.chainsByLength) s.chainsByLength = {}
  // Merge missing keys into existing nested objects
  s.current = { ...defaultCurrentStats(),  ...s.current }
  s.allTime  = { ...defaultAllTimeStats(),  ...s.allTime  }
  for (const c of COLOR_ORDER)
    s.byColor[c] = { ...defaultColorStats(), ...(s.byColor[c] ?? {}) }
}

// ─── Round state ──────────────────────────────────────────────────────────

function defaultRound() {
  return {
    number:        1,
    actNumber:     1,
    isBoss:        isBossRound(1),
    clicksLeft:    RoundConfig.clicksPerRound,
    refreshesLeft: RoundConfig.refreshesPerRound,
    goal:          getRoundGoal(1),
    runOver:       false,
  }
}

// ─── State ────────────────────────────────────────────────────────────────

function defaultRunColorBuckets() {
  const colorBuckets = {}
  for (const c of COLOR_ORDER) {
    colorBuckets[c] = { ...newColorBucket(), ballsOwned: 1 }
  }
  return colorBuckets
}

function defaultState() {
  return {
    runSeed:             makeSeed(),   // generated fresh; overwritten by saved value or startNewRun()
    coins:               0,
    totalCoins:          0,
    colorBuckets:        defaultRunColorBuckets(),
    totalBallsPurchased: 6,   // all 6 basic balls given at run start
    clicks:              { radiusLevel: 0, durationLevel: 0 },
    extraClicks:         0,    // taps per round bought in the shop (on top of clicksPerRound)
    relics:              [],   // string[] — relic IDs, duplicates = stacks
    burnCount:           0,    // # of Burn uses this run
    prestigeCount:       0,
    autoUpgradeEnabled:  false,
    round:               defaultRound(),
    stats: {
      // Legacy flat fields (kept for backward compat + debug overlay)
      bestChainLength:    0,
      lastChainLength:    0,
      lastChainCoins:     0,
      totalChains:        0,
      lastKickstartBonus: 0,
      // Nested tracking (new)
      current:        defaultCurrentStats(),
      allTime:        defaultAllTimeStats(),
      byColor:        Object.fromEntries(COLOR_ORDER.map(c => [c, defaultColorStats()])),
      chainsByLength: {},
    },
  }
}

// Merge a saved cr_v3 object with defaults (handles partial / future saves).
function mergeState(saved) {
  const def = defaultState()
  const merged = { ...def, ...saved }
  merged.clicks    = { ...def.clicks, ...(saved.clicks ?? {}) }
  merged.round     = { ...def.round,  ...(saved.round  ?? {}) }
  merged.stats     = { ...def.stats,  ...(saved.stats  ?? {}) }
  merged.relics    = Array.isArray(saved.relics)   ? saved.relics   : []
  merged.burnCount = typeof saved.burnCount === 'number' ? saved.burnCount : 0

  if (!saved.round) {
    // Pre-roguelite save: reset run state to a clean round-1 start.
    merged.coins               = 0
    merged.totalCoins          = 0
    merged.colorBuckets        = defaultRunColorBuckets()
    merged.totalBallsPurchased = 6
    merged.clicks              = { radiusLevel: 0, durationLevel: 0 }
    merged.relics              = []
    merged.burnCount           = 0
    merged.round               = defaultRound()
  } else {
    const mergedBuckets = {}
    for (const c of COLOR_ORDER) {
      const saved_bkt = saved.colorBuckets?.[c] ?? {}
      mergedBuckets[c] = {
        ...newColorBucket(),
        ...saved_bkt,
        specialBalls: Array.isArray(saved_bkt.specialBalls) ? saved_bkt.specialBalls : [],
      }
    }
    merged.colorBuckets = mergedBuckets
  }

  // Ensure all nested stat fields exist (handles saves from before nested stats)
  ensureStatsFields(merged)
  return merged
}

// Migrate a cr_v2 save (individual-ball model) into the new color-bucket model.
// Coins, prestige, and stats are preserved.
// Old balls are distributed into COLOR_ORDER by position and their upgrade levels
// are converted to the nearest color-bucket equivalent.
function migrateV2State(old) {
  const st          = defaultState()
  st.coins          = old.coins          ?? 0
  st.totalCoins     = old.totalCoins     ?? 0
  st.prestigeCount  = old.prestigeCount  ?? 0
  st.autoUpgradeEnabled = old.autoUpgradeEnabled ?? false
  st.stats          = { ...st.stats, ...(old.stats ?? {}) }

  const oldCount = old.unlockedSlots ?? 1
  const oldBalls = old.balls ?? []
  st.totalBallsPurchased = oldCount

  st.relics    = []
  st.burnCount = 0

  // Reset buckets, then distribute owned balls across COLOR_ORDER.
  for (const c of COLOR_ORDER) st.colorBuckets[c] = newColorBucket()
  for (let i = 0; i < oldCount; i++) {
    const colorKey = BUY_ORDER[i % BUY_ORDER.length]
    st.colorBuckets[colorKey].ballsOwned++
  }

  // Convert old per-ball upgrade levels to color bucket levels.
  // For each color, take the max across all old balls that mapped to that slot.
  for (let i = 0; i < oldBalls.length; i++) {
    const ob  = oldBalls[i]
    if (!ob) continue
    const key = COLOR_ORDER[i % COLOR_ORDER.length]
    const bkt = st.colorBuckets[key]
    bkt.speedLevel    = Math.max(bkt.speedLevel,    ob.speedLevel    ?? 0)
    bkt.diameterLevel = Math.max(bkt.diameterLevel, ob.radiusLevel   ?? 0)
    bkt.durationLevel = Math.max(bkt.durationLevel, ob.durationLevel ?? 0)
    // respawnLevel dropped — no equivalent in new model
    // valueLevel / chainPowerLevel start at 0 (no old equivalent)
  }

  return st
}

function loadState() {
  try {
    // Try the current version key first
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return mergeState(JSON.parse(raw))

    // Fall back to cr_v2 for migration
    const legacyRaw = localStorage.getItem(LEGACY_KEY)
    if (legacyRaw) {
      const migrated = migrateV2State(JSON.parse(legacyRaw))
      saveState(migrated)   // write to cr_v3 immediately
      return migrated
    }
  } catch (_) {}
  return defaultState()
}

// ─── Save throttling ─────────────────────────────────────────────────────
// Synchronous localStorage writes block the main thread.  Coin gains and
// stat tracking are debounced (write happens 4 s after the last dirty mark).
// Purchases and structural mutations (prestige, intro flags, etc.) flush
// immediately so nothing important is lost on a crash or forced close.

let _saveDirty = false
let _saveTimer = null
const SAVE_DEBOUNCE_MS = 4000

// Optional hook called after every immediate (purchase-level) local save.
// Register via setCloudSaveHook(fn) from main.js after PlayFab login.
// Receives the current state object — fire-and-forget async is fine.
let _cloudSaveHook = null
export function setCloudSaveHook(fn) { _cloudSaveHook = fn }

function _flushNow() {
  if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null }
  if (!_saveDirty) return
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  _saveDirty = false
}

// immediate=false → debounced (coins, stats)
// immediate=true  → flush right away (purchases, prestige) + cloud sync
function saveState(st, immediate = false) {   // eslint-disable-line no-unused-vars
  _saveDirty = true
  if (immediate) {
    _flushNow()
    if (_cloudSaveHook) _cloudSaveHook(state)
    return
  }
  if (_saveTimer) clearTimeout(_saveTimer)
  _saveTimer = setTimeout(_flushNow, SAVE_DEBOUNCE_MS)
}

// Exported so main.js can flush on pagehide / blur.
export function flushSave() { _flushNow() }
/** Mark state dirty and write it now (run-end prototypes mutate state directly). */
export function saveNow() { saveState(state, true) }

let state = loadState()
export function getState() { return state }

// ─── Mutations ────────────────────────────────────────────────────────────

// trackStats=false for dev cheats so they don't inflate earned totals.
export function addCoins(n, trackStats = true) {
  state.coins      += n
  state.totalCoins += n
  if (trackStats) {
    state.stats.current.totalEarned += n
    state.stats.allTime.totalEarned += n
    if (state.stats.current.totalEarned > state.stats.allTime.bestRunCoins)
      state.stats.allTime.bestRunCoins = state.stats.current.totalEarned
  }
  if (state.coins > state.stats.allTime.highestCurrency)
    state.stats.allTime.highestCurrency = state.coins
  saveState(state)            // debounced — safe to call every pop
}

export function recordKickstart(bonus) {
  state.stats.lastKickstartBonus = bonus
  saveState(state)            // debounced
}

// chainCoins = per-pop coins earned during chain; chainBonus = chain-end multiplier bonus.
export function recordChainEnd(chainLength, chainCoins, chainBonus = 0) {
  if (chainLength === 0) return
  const total = chainCoins + chainBonus
  state.stats.lastChainLength = chainLength
  state.stats.lastChainCoins  = total
  state.stats.totalChains++
  if (chainLength > state.stats.bestChainLength)
    state.stats.bestChainLength = chainLength

  const s = state.stats
  s.current.chainsTriggered++
  s.allTime.chainsTriggered++
  if (chainLength > s.current.biggestChain)  s.current.biggestChain  = chainLength
  if (chainLength > s.allTime.biggestChain)   s.allTime.biggestChain  = chainLength
  if (total > s.current.bestChainPayout)     s.current.bestChainPayout = total
  if (total > s.allTime.bestChainPayout)      s.allTime.bestChainPayout = total
  if (chainBonus > 0) {
    s.current.chainPointsEarned += chainBonus
    s.allTime.chainPointsEarned += chainBonus
  }
  const key = String(chainLength)
  s.chainsByLength[key] = (s.chainsByLength[key] ?? 0) + 1
  saveState(state)            // debounced
}

export function recordBallPopped(colorKey, coins, isManual) {
  const s = state.stats
  s.current.ballsPopped++
  s.allTime.ballsPopped++
  const cs = s.byColor[colorKey]
  if (cs) { cs.ballsPopped++; cs.totalEarned += coins }
  if (isManual) {
    s.current.manualPointsEarned += coins
    s.allTime.manualPointsEarned += coins
  } else {
    s.current.chainPointsEarned += coins
    s.allTime.chainPointsEarned += coins
  }
  // No saveState here — addCoins() already debounced the write
}

export function recordManualClick() {
  state.stats.current.manualClicks++
  state.stats.allTime.manualClicks++
  // debounced via next addCoins call
}

export function resetCurrentStatsForPrestige() {
  state.stats.current = defaultCurrentStats()
  state.stats.allTime.totalPrestiges++
  saveState(state, true)      // immediate — structural change
}

// Returns the purchased colorKey on success, or null on failure.
export function tryPurchaseNextBall() {
  const cost = nextBallCost(state)
  if (state.coins < cost) return null
  state.coins -= cost
  const idx = nextPurchaseIndex(state)
  const colorKey = BUY_ORDER[idx % BUY_ORDER.length]
  state.colorBuckets[colorKey].ballsOwned++
  state.totalBallsPurchased = idx + 1
  state.stats.current.ballsPurchased++
  state.stats.allTime.ballsPurchased++
  const cs = state.stats.byColor[colorKey]
  if (cs) cs.ballsPurchased++
  saveState(state, true)      // immediate — purchase must persist
  return colorKey
}

// Shop test (2026-12-07): normal balls are bought from random shop offers, not in order.
// Returns true on success. Price is nextBallCost (balls owned), set by the caller.
export function tryPurchaseBall(colorKey, cost) {
  const bkt = state.colorBuckets[colorKey]
  if (!bkt || state.coins < cost) return false
  state.coins -= cost
  bkt.ballsOwned++
  state.totalBallsPurchased++
  state.stats.current.ballsPurchased++
  state.stats.allTime.ballsPurchased++
  const cs = state.stats.byColor[colorKey]
  if (cs) cs.ballsPurchased++
  saveState(state, true)
  return true
}
/** Colors a shop ball offer may roll (Warm/Cool Order relics limit it to one group). */
export function shopBallColors(st) { return COLOR_ORDER.filter(c => _colorAllowed(st, c)) }

// Taps per round: a small base plus taps bought in the shop.
export function roundClicks(st) {
  const oc = (st.relics ?? []).filter(r => r === 'overcharge').length   // Overcharge: −1 tap each
  return Math.max(1, RoundConfig.clicksPerRound + (st.extraClicks ?? 0) - oc)
}
/** Price of the next extra tap: half the current goal (min 150), ×1.6 per tap already bought. */
export function extraClickCost(st, goal) {
  return Math.ceil(Math.max(150, 0.5 * (goal || 300)) * Math.pow(1.6, st.extraClicks ?? 0))
}
export function tryBuyExtraClick(cost) {
  if (state.coins < cost) return false
  state.coins -= cost
  state.extraClicks = (state.extraClicks ?? 0) + 1
  saveState(state, true)
  return true
}

// Returns true if the upgrade was purchased.
export function tryPurchaseColorUpgrade(color, upgradeType) {
  const bkt = state.colorBuckets[color]
  if (!bkt) return false
  const level = bkt[upgradeType + 'Level'] ?? 0
  const cycle = Math.floor(state.totalBallsPurchased / COLOR_ORDER.length)
  const cost  = colorUpgradeCost(upgradeType, level, cycle, color)
  if (state.coins < cost) return false
  state.coins -= cost
  bkt[upgradeType + 'Level']++
  state.stats.current.upgradesPurchased++
  state.stats.allTime.upgradesPurchased++
  const cs = state.stats.byColor[color]
  if (cs) cs.upgradesPurchased++
  saveState(state, true)      // immediate — purchase must persist
  return true
}

export function tryUpgradeClick(stat) {
  const key  = stat + 'Level'
  const cost = tapUpgradeCost(stat, state.clicks[key])
  if (state.coins < cost) return false
  state.coins -= cost
  state.clicks[key]++
  saveState(state, true)      // immediate — purchase must persist
  return true
}

export function setAutoUpgrade(enabled) {
  state.autoUpgradeEnabled = state.prestigeCount > 0 ? enabled : false
  saveState(state, true)
}

export function devAddPrestige() {
  state.prestigeCount++
  saveState(state, true)
}

export function devAddCoins(n) { addCoins(n, false) }

// ─── Round / run mutations ────────────────────────────────────────────────

export function getRoundState() { return state.round }

export function setRoundState(partial) {
  state.round = { ...state.round, ...partial }
  saveState(state, true)   // immediate — round state must survive page reload
}

/**
 * Advance to the next round after paying the goal.
 * Sets coins to the carry-over amount and resets per-round resources.
 */
export function advanceRound(coinsCarried) {
  const nextNum  = state.round.number + 1
  const nextGoal = getRoundGoal(nextNum)
  const nextAct  = Math.ceil(nextNum / RoundConfig.bossRoundInterval)
  state.coins        = coinsCarried
  state.round = {
    number:        nextNum,
    actNumber:     nextAct,
    isBoss:        isBossRound(nextNum),
    clicksLeft:    roundClicks(state),
    refreshesLeft: RoundConfig.refreshesPerRound,
    goal:          nextGoal,
    runOver:       false,
  }
  saveState(state, true)
}

/**
 * Reset everything for a fresh roguelite run.
 * Upgrade levels and ball counts all go back to zero/1.
 */
export function startNewRun() {
  const freshBuckets = defaultRunColorBuckets()
  state.runSeed             = makeSeed()   // fresh seed for every new run
  state.coins               = 0
  state.totalCoins          = 0
  state.colorBuckets        = freshBuckets
  state.totalBallsPurchased = 6
  state.clicks              = { radiusLevel: 0, durationLevel: 0 }
  state.extraClicks         = 0
  state.relics              = []
  state.burnCount           = 0
  state.prestigeCount       = 0
  state.autoUpgradeEnabled  = false
  state.round               = defaultRound()
  state.stats               = {
    bestChainLength:    0,
    lastChainLength:    0,
    lastChainCoins:     0,
    totalChains:        0,
    lastKickstartBonus: 0,
    current:        defaultCurrentStats(),
    allTime:        defaultAllTimeStats(),
    byColor:        Object.fromEntries(COLOR_ORDER.map(c => [c, defaultColorStats()])),
    chainsByLength: {},
  }
  saveState(state, true)
}

export function devFreeColorUpgrade(color, upgradeType) {
  const bkt = state.colorBuckets[color]
  if (!bkt) return false
  bkt[upgradeType + 'Level'] = (bkt[upgradeType + 'Level'] ?? 0) + 1
  saveState(state, true)
  return true
}

export function devFreeUpgradeClick(stat) {
  state.clicks[stat + 'Level']++
  saveState(state, true)
  return true
}

export function devFreeUnlockNextBall() {
  const idx = nextPurchaseIndex(state)
  const colorKey = BUY_ORDER[idx % BUY_ORDER.length]
  state.colorBuckets[colorKey].ballsOwned++
  state.totalBallsPurchased = idx + 1
  saveState(state, true)
  return colorKey
}

// ─── Store purchases ──────────────────────────────────────────────────────

/** Get the player's current relic array. */
export function getRelics() { return state.relics }

/** Buy a relic and deduct its cost. Returns true on success. */
export function buyRelic(id, cost) {
  if (state.coins < cost) return false
  state.coins -= cost
  state.relics.push(id)
  // Crowd: one extra ball of every color
  if (id === 'crowd') for (const c of COLOR_ORDER) if (state.colorBuckets[c]) state.colorBuckets[c].ballsOwned++
  saveState(state, true)
  return true
}

/** Buy a special ball for a color. Returns true on success. */
export function buySpecialBall(colorKey, ballType, cost) {
  const bkt = state.colorBuckets[colorKey]
  if (!bkt) return false
  if (state.coins < cost) return false
  state.coins -= cost
  if (!Array.isArray(bkt.specialBalls)) bkt.specialBalls = []
  bkt.specialBalls.push(ballType)
  saveState(state, true)
  return true
}

/**
 * Burn (remove) one ball from the roster.
 * If ballType is provided, removes that special ball type from colorKey's specialBalls.
 * Otherwise decrements ballsOwned for colorKey (regular ball).
 * Guards: total ball count must stay >= 1.
 */
export function burnBall(colorKey, ballType = null) {
  // Count total ball objects
  let totalBalls = 0
  for (const c of COLOR_ORDER) {
    const b = state.colorBuckets[c]
    if (!b) continue
    totalBalls += b.ballsOwned
    totalBalls += (b.specialBalls ?? []).length
  }
  if (totalBalls <= 1) return false

  const cost = _burnBallCost(state.burnCount)
  if (state.coins < cost) return false

  const bkt = state.colorBuckets[colorKey]
  if (!bkt) return false

  if (ballType) {
    const idx = (bkt.specialBalls ?? []).indexOf(ballType)
    if (idx === -1) return false
    bkt.specialBalls.splice(idx, 1)
  } else {
    if (bkt.ballsOwned <= 0) return false
    bkt.ballsOwned--
  }

  state.coins -= cost
  state.burnCount++
  saveState(state, true)
  return true
}

/** Cost of the next burn action. */
export function getBurnCost() {
  return _burnBallCost(state.burnCount)
}

export function devReset() {
  state = defaultState()
  saveState(state, true)
  return state
}
