// main.js — Chain Reaction: Idle  (game loop, input, rendering)

import { relicBucket, applyRelicStats, relicChainBonus, relicBoardMult } from './relics.js'
import {
  getState, addCoins, recordChainEnd, recordKickstart,
  recordBallPopped, recordManualClick, resetCurrentStatsForPrestige,
  tryPurchaseNextBall, tryPurchaseColorUpgrade,
  getDerivedBallStats, statsFromBucket, colorUpgradeCost, nextBallCost,
  COLOR_ORDER, COLOR_HEX, EconomyConfig, EconomyConstants, GameConfig,
  clickStats, tapUpgradeCost, tryUpgradeClick,
  chainEndBonus, getChainMultiplier,
  getNextPurchaseColor, getColorOrderProgress, getColorBucket,
  setAutoUpgrade, flushSave, setCloudSaveHook,
  setIntroComplete, devResetIntro, setFirstBallCueShown,
  devAddCoins, devAddPrestige, devReset,
  devFreeColorUpgrade, devFreeUpgradeClick, devFreeUnlockNextBall,
  // ── Round/run system ──
  getRoundState, setRoundState, startNewRun, advanceRound,
  getRoundGoal, isBossRound, RoundConfig,
  // ── Store system ──
  getRelics, buyRelic, buySpecialBall, burnBall, getBurnCost,
  SpecialBallDefs, RelicDefs, StoreConfig,
  getRelicEffects, WARM_COLORS, COOL_COLORS, resolvedBucket,
} from './store.js'

import { seededRng, deriveRoundSeed, deriveRefreshSeed, formatSeed } from './rng.js'

import { attachArmedHold, cancelAll as cancelArmedHold } from './armedHold.js'
import { onTapStart, onChainEnd, onBallPurchased, onColorUpgrade, onTapUpgrade,
         analyticsOptOut, analyticsOptIn, analyticsIsOptedOut,
         isLocalhost as analyticsIsLocalhost } from './telemetry.js'
import { getBallSprite, setSpriteRes } from './gfxCache.js'
import { initGamepad, updateGamepad, getAimCursor, setOverlayZone } from './gamepad.js'
import * as PlayFab from './playfab.js'
import { fmt, fmtMult, fmtBonus } from './ui/fmt.js'
import '@fontsource/chakra-petch/500.css'
import '@fontsource/chakra-petch/600.css'
import '@fontsource/chakra-petch/700.css'
import '@fontsource/orbitron/500.css'
import '@fontsource/orbitron/700.css'
import '@fontsource/orbitron/900.css'
import { renderUpgradeGrid, renderTapGrid, refreshAffordability, renderRelicStrip, hideTip,
         relicParts, relicSvg, rarityOf, colorName, STAT_LABEL, markSuggestion } from './ui/shopGrid.js'
import { getAudio, playTrigger, playIntroBuildup, playRumble, playBirthPop } from './engine/audio.js'
import { rs } from './engine/renderState.js'
import {
  spawnPopRing, updatePopRings, drawPopRings,
  spawnParticles, updateParticles, drawParticles,
  spawnCoinLabel, spawnChainBonusLabel, spawnClearLabel,
  particles, popRings,
} from './engine/particles.js'

// Flush save and cancel any held repeat on page hide/blur.
// The PlayFab cloud push is best-effort on pagehide — keepalive fetch ensures
// it fires even as the page is being torn down (supported on all modern browsers).
window.addEventListener('pagehide', flushSave)
window.addEventListener('pagehide', cancelArmedHold)
window.addEventListener('pagehide', () => PlayFab.flushSync())
window.addEventListener('blur', flushSave)
window.addEventListener('blur', cancelArmedHold)

// ─── DOM refs ─────────────────────────────────────────────────────────────
const canvas     = document.getElementById('c')
const ctx        = canvas.getContext('2d')
const topBarEl        = document.getElementById('top-bar')
const hudEl           = topBarEl                                   // compat alias
const hudCoins        = document.getElementById('hud-coins')
const hudChain        = document.getElementById('hud-chain')
const hudCoinsBtn     = document.getElementById('hud-coins-btn')
const hudMeter        = document.getElementById('hud-meter')
const hudTapsEl       = document.getElementById('hud-taps')
const dockCoinsEl     = document.getElementById('dock-coins')
const shopScrim       = document.getElementById('shop-scrim')
const statsMini       = document.getElementById('stats-mini')
const smtPopped       = document.getElementById('smt-popped')
const smtChain        = document.getElementById('smt-chain')
const smtPayout       = document.getElementById('smt-payout')
const smtEarned       = document.getElementById('smt-earned')
const statsFullBtn    = document.getElementById('stats-full-btn')
const statsScreen     = document.getElementById('stats-screen')
const statsScreenClose = document.getElementById('stats-screen-close')
const statsTabBody    = document.getElementById('stats-tab-body')
const shopPanel  = document.getElementById('shop-panel')
const shopBody   = document.getElementById('shop-body')
const shopClose  = document.getElementById('shop-close')
const devPanel   = document.getElementById('dev-panel')
const devToggle  = document.getElementById('dev-toggle')
const devClose   = document.getElementById('dev-close')
const devAddCoinsBtn  = document.getElementById('dev-add-coins')
const devResetBtn     = document.getElementById('dev-reset')
const devPrestigeBtn  = document.getElementById('dev-prestige')
const debugOverlay    = document.getElementById('debug-overlay')

// ── Intro ──
const devResetIntroBtn    = document.getElementById('dev-reset-intro')
const devFreeUpgradesBtn  = document.getElementById('dev-free-upgrades')

// ── Dev feel-tuning sliders ──
const devFeelHdr      = document.getElementById('dev-feel-hdr')
const devFeelBody     = document.getElementById('dev-feel-body')
const devGrowSlider   = document.getElementById('dev-grow')
const devHoldSlider   = document.getElementById('dev-hold')
const devShrinkSlider = document.getElementById('dev-shrink')
const devSpeedSlider  = document.getElementById('dev-speed')
const devGrowVal      = document.getElementById('dev-grow-val')
const devHoldVal      = document.getElementById('dev-hold-val')
const devShrinkVal    = document.getElementById('dev-shrink-val')
const devSpeedVal     = document.getElementById('dev-speed-val')
const devFeelResetBtn    = document.getElementById('dev-feel-reset')
const devIgnoreDeviceBtn = document.getElementById('dev-ignore-device')

// ── Round HUD ──
const hudRefreshesEl = document.getElementById('hud-refreshes')
const hudGoalMaxEl   = document.getElementById('hud-goal-max')
const hudRoundNumEl  = document.getElementById('hud-round-num')
const btnRefresh      = document.getElementById('btn-refresh')
const btnEndRound     = document.getElementById('btn-end-round')
const tbUpgradesBtn   = document.getElementById('tb-upgrades-btn')

// ── Round-end / store overlays ──
const roundEndOverlay   = document.getElementById('round-end-overlay')
const reoTitle          = document.getElementById('reo-title')
const reoBody           = document.getElementById('reo-body')
const reoActions        = document.getElementById('reo-actions')
const bossRewardOverlay = document.getElementById('boss-reward-overlay')
const bossRewardBody    = document.getElementById('boss-reward-body')
const bossRewardContinue = document.getElementById('boss-reward-continue')
const betweenStore      = document.getElementById('between-store')
const bstoreTitle       = document.getElementById('bstore-title')
const bstoreContinue    = document.getElementById('bstore-continue')
const bstoreGrid        = document.getElementById('bstore-grid')
const bstoreCoinVal     = document.getElementById('bstore-coin-val')
const bstoreBuild       = document.getElementById('bstore-build')
const bstoreRoundEl     = document.getElementById('bstore-round')
const bstoreNextGoalEl  = document.getElementById('bstore-next-goal')

// ── Round state (in-memory complements persisted round state) ──
let _pendingRoundEnd    = false   // set when clicks hit 0; defers endRound() until chain resolves
let _waitingForRoundEnd = false   // set after chain resolves; fires endRound() once all shrinks+tap circles finish
let _roundEndTimer      = null    // setTimeout handle for the post-clear pause before the overlay
let _forceShrankBalls   = false   // true when endChain() force-shrank idle balls — suppresses spurious clear bonus

// ── Relic effect cache ─────────────────────────────────────────────────────
// Recomputed lazily; invalidated at round start and after any store purchase.
let _relicFx = null
function relicFx() { return (_relicFx ??= getRelicEffects(getState().relics)) }

// ── Seeded RNG ─────────────────────────────────────────────────────────────
// All board-layout randomness (spawn positions, velocities, respawn positions)
// runs through this seeded RNG. It is reseeded at each round start and at each
// manual refresh so the same run seed always produces the same board layouts.
let rng                = Math.random   // fallback until first startRound()
let _currentRoundSeed  = 0             // stored so doManualRefresh() can derive refresh seeds
let _refreshIndex      = 0             // 0 = initial board, 1+ = each manual refresh

// ── Dev free-upgrades flag ──
let devFreeUpgradesEnabled = false

// ── Stats mini panel state ──
let statsMiniOpen  = false
let statsActiveTab = 'run'

// ── Chain escalation ──────────────────────────────────────────────────────
// Set to a positive value on each ball trigger; decays to 0 within a few frames.
// Applied as a random world-space translate each frame for a physical "thump" feel.
let chainShakeAmt = 0

// ── Quick-buy bar ──
const qbBar         = document.getElementById('quick-buy-bar')
const qbBallBtn     = document.getElementById('qb-ball')
const qbBallIconEl  = document.getElementById('qb-ball-icon')
const qbBallLabelEl = document.getElementById('qb-ball-label')
const qbBallCostEl  = document.getElementById('qb-ball-cost')
// qb-store button removed — panel toggle replaces it

// ─── Virtual resolution ───────────────────────────────────────────────────
// 16:9 landscape arena. VIRTUAL_W is fixed (not dynamic) so the game always
// uses the same coordinate space regardless of screen size — the arena
// letterboxes/pillarboxes to maintain aspect ratio.
const VIRTUAL_W = 267   // 16:9 with VIRTUAL_H=150 → 267/150 ≈ 1.78
const VIRTUAL_H = 150

// ─── Canvas / scale ───────────────────────────────────────────────────────
const _isMobile = window.matchMedia('(pointer: coarse)').matches
let _dpr = 1

let W, H, gameScale, gameOffsetX, gameOffsetY
let boardRotated = false, boardScreenW = 0, boardScreenH = 0
const ALLOW_PORTRAIT_BOARD = true
const _dockMQ = window.matchMedia('(min-width: 1000px) and (min-aspect-ratio: 5/4)')
function isDocked() { return _dockMQ.matches }
// Virtual units (0..VIRTUAL_W × 0..VIRTUAL_H) → screen pixels.
function virtToScreen(vx, vy) {
  return boardRotated
    ? [gameOffsetX + (VIRTUAL_H - vy) * gameScale, gameOffsetY + vx * gameScale]
    : [gameOffsetX + vx * gameScale, gameOffsetY + vy * gameScale]
}
// Effective play-area height in virtual units. Shrunk from VIRTUAL_H so that
// balls bounce above the quick-buy bar instead of sliding behind it.
let gamePlayH = VIRTUAL_H

function calcUnits() {
  W = window.innerWidth
  H = window.innerHeight
  _dpr = Math.min(window.devicePixelRatio || 1, _isMobile ? 1.5 : 2)

  // Size the canvas bitmap to full physical pixels.
  const cW = Math.round(W * _dpr)
  const cH = Math.round(H * _dpr)
  if (canvas.width  !== cW) canvas.width  = cW
  if (canvas.height !== cH) canvas.height = cH
  canvas.style.width  = W + 'px'
  canvas.style.height = H + 'px'

  // Available area: between the HUD, the docked upgrades panel (wide screens)
  // or the phone action bar (narrow screens).
  const topH   = topBarEl.getBoundingClientRect().height
  const docked = isDocked()
  const botH   = !docked && qbBar ? qbBar.getBoundingClientRect().height : 0
  const rightW = docked && !document.body.classList.contains('intro-active') ? shopPanel.getBoundingClientRect().width : 0
  document.documentElement.style.setProperty('--hud-top', topH + 'px')
  const pad    = Math.round(Math.min(W, H) * 0.012)
  const availW = Math.max(50, W - rightW - pad * 2)
  const availH = Math.max(50, H - topH - botH - pad * 2)

  // Fit the 16:9 arena. On tall screens, turn it 90° when that makes it clearly bigger
  // (same world and physics, just drawn rotated).
  const sLand = Math.min(availW / VIRTUAL_W, availH / VIRTUAL_H)
  const sPort = Math.min(availW / VIRTUAL_H, availH / VIRTUAL_W)
  boardRotated = ALLOW_PORTRAIT_BOARD && sPort > sLand * 1.15
  gameScale    = boardRotated ? sPort : sLand
  boardScreenW = (boardRotated ? VIRTUAL_H : VIRTUAL_W) * gameScale
  boardScreenH = (boardRotated ? VIRTUAL_W : VIRTUAL_H) * gameScale
  gameOffsetX  = pad + (availW - boardScreenW) / 2
  gameOffsetY  = topH + pad + (availH - boardScreenH) / 2
  gamePlayH    = VIRTUAL_H

  // Sync shared render state.
  rs.gameScale   = gameScale
  rs.gameOffsetX = gameOffsetX
  rs.gameOffsetY = gameOffsetY
  rs.gamePlayH   = gamePlayH
  rs.boardCX     = gameOffsetX + boardScreenW / 2
  rs.boardCY     = gameOffsetY + boardScreenH / 2
  rs.virtToScreen = virtToScreen
  rs.W           = W
  rs.H           = H
  rs.dpr         = _dpr

  setSpriteRes(gameScale * _dpr)
}
calcUnits()

// Prevent browser scroll / zoom gestures on the canvas
canvas.style.touchAction = 'none'

// ─── Physics constants ────────────────────────────────────────────────────
const BALL_RADIUS = 2.4    // virtual units — visual size and wall-bounce boundary
// Collision/trigger radius is slightly larger than visual for fair-feeling chains.
// Using center-to-center distance: trigger fires when dist < expansionR + BALL_COLLISION_RADIUS,
// i.e. the edge of the expansion visually overlaps the edge of the target ball.
const BALL_COLLISION_RADIUS = BALL_RADIUS * 1.15   // = 2.76 u

const REFILL_START_DELAY    = 150   // ms before any ball pops in after board clear
const SPAWN_STAGGER_MAX     = 250   // ms of additional spread across the wave
const SPAWN_GROW_DURATION   = 220   // ms: scale 0 → 1.15 (overshoot)
const SPAWN_SETTLE_DURATION = 160   // ms: scale 1.15 → 1.0

// ─── Dynamic arena ────────────────────────────────────────────────────────
/**
 * Total ball count for arena-scale purposes: regular balls + special balls.
 * Kept separate from totalBallsPurchased (which drives buy-order and cost curves).
 */
function effectiveBallCount(st) {
  // Balls actually owned (so burning shrinks the board back) + special balls.
  let n = 0
  for (const c of COLOR_ORDER) n += (st.colorBuckets[c]?.ballsOwned ?? 0) + (st.colorBuckets[c]?.specialBalls?.length ?? 0)
  return n
}

// World size scales with owned ball count so 1–2 balls get a tight arena
// (chains are easy to discover) while 9+ balls gradually expand the space.
// Economy v2: past 12 balls the world keeps growing (√(n/12)) so crowding stays
// constant and buying balls no longer causes a sudden whole-board tipping point.
// ×0.794 = 212/267 restores the pre-widescreen density the sim was tuned on.
const V2_DENSITY_SCALE = 0.794
function getArenaScale(n) {
  let s
  if (n <= 3)       s = 0.55
  else if (n <= 6)  s = 0.70
  else if (n <= 9)  s = 0.85
  else if (n <= 12) s = 1.00
  else              s = Math.sqrt(n / 12)
  return s * V2_DENSITY_SCALE * relicBoardMult(getState()?.relics)
}

let currentArenaScale = 1   // lerps toward target each frame; snapped on init & intro-end
let arenaW = VIRTUAL_W      // world width in virtual units  (updated every frame)
let arenaH = VIRTUAL_H      // world height in virtual units (updated every frame)

// Expansion phase durations live on each ball object (growMs / holdMs / shrinkMs)
// and are derived from GameConfig + upgrade level in getDerivedBallStats(). No global
// EXPAND_DURATION / SHRINK_DURATION constants — those have been removed.
const WIGGLE_FREQ = 0.016  // rad/ms
const WIGGLE_DUR  = 380    // ms

// ─── Game state ───────────────────────────────────────────────────────────
let balls       = []
let nextBallId  = 1     // monotonic ID assigned to each ball on creation
let lastTime    = 0
let debugVisible = false

// ─── Economy debug: rolling earnings tracker ──────────────────────────────
// Tracks totalCoins delta each frame; getEPM() sums the last 60 s of entries.
const EPM_WINDOW_MS   = 60_000
let   _epmLastTotal   = 0     // totalCoins seen last frame
const _epmLog         = []    // [{t: DOMHighResTimeStamp, d: coins}]

function _epmRecord(now, totalCoins) {
  const delta = totalCoins - _epmLastTotal
  _epmLastTotal = totalCoins
  if (delta > 0) _epmLog.push({ t: now, d: delta })
  // Trim entries older than the window
  const cutoff = now - EPM_WINDOW_MS
  while (_epmLog.length > 0 && _epmLog[0].t < cutoff) _epmLog.shift()
}

function getEPM() {
  if (_epmLog.length < 2) return 0
  const now    = performance.now()
  const cutoff = now - EPM_WINDOW_MS
  const recent = _epmLog.filter(e => e.t >= cutoff)
  if (recent.length === 0) return 0
  const total   = recent.reduce((s, e) => s + e.d, 0)
  const elapsed = now - recent[0].t   // ms of actual data
  return elapsed > 0 ? total / (elapsed / 60_000) : 0
}

// ─── Board-clear cycle ────────────────────────────────────────────────────
// When the board fully empties we award an efficiency-based clear bonus, then
// immediately refill every owned ball so the next cycle can start at once.
//
// wasBoardActiveSinceLastKickstart: true once any ball has been triggered this
// cycle; prevents the clear from re-firing every frame while the board is empty.
let wasBoardActiveSinceLastKickstart = false

// Per-cycle stats — reset to 0 after each clear fires.
let cyclePlayerStarts       = 0   // valid player taps (not UI, not auto, not refill)
let cycleTriggerOccurrences = 0   // every ball pop, including re-triggers after respawn
let cycleBaseEarned         = 0   // coins from b.value only (no chain-end bonuses)

// ─── Intro mode ───────────────────────────────────────────────────────────
// Separate from real-game state. Intro balls, intro coins, and intro chains
// never touch the persistent save. introComplete is the only flag that saves.

const INTRO_BALL_COUNT      = 20
const INTRO_RUMBLE_DURATION = 900    // ms — balls glow/shake before pulling inward
const INTRO_SUCK_DURATION   = 2400   // ms — balls spiral into bright central attractor
const INTRO_BIRTH_DURATION  = 2200   // ms — proto-sphere settles into the real ball

// Slow, readable expansion so players can clearly watch every chain reaction.
// Active cycle = growMs + holdMs + shrinkMs = 520+1300+320 = 2140 ms.
// respawnMs 3200 >> 2140, so no ball can re-enter while another still holds.
const INTRO_STATS = {
  speed:     0.44,   // vs base 0.30 — noticeably faster but not frantic
  maxRadius: 18,     // vs base 15 — bigger expansion area
  growMs:    520,    // slow, visible grow
  holdMs:    1300,   // very long hold — the expansion is the whole show
  shrinkMs:  320,    // slow shrink too
  respawnMs: 3200,   // safely > active cycle to prevent infinite chains
}

let introMode            = false  // true while power-preview is active
let introCoins           = 0      // visual-only coin counter; discarded on finish
let introReadyToComplete = false  // a chain of 5+ was achieved
let introCompleting      = false  // transition animation is running
let introTweening        = false  // post-intro zoom tween: ball pinned to world centre
let introTransTimer      = 0      // ms elapsed in transition
let introTransScale      = 1      // [1→0] scales all ball radii during animation
let introBirthPopPlayed  = false  // ensures the collapse-pop fires exactly once

// ─── Auto-upgrade ─────────────────────────────────────────────────────────
// Only active when prestigeCount > 0 AND autoUpgradeEnabled === true.
// Finds the cheapest affordable ball upgrade once per interval and buys it.
// Never starts chains, never spawns tap circles, never triggers balls.

const AUTO_UPGRADE_INTERVAL = 1000   // ms between upgrade attempts
let   autoUpgradeTimer      = 0

function runAutoUpgrade(dt) {
  const st = getState()
  if (st.prestigeCount <= 0 || !st.autoUpgradeEnabled) return

  autoUpgradeTimer += dt
  if (autoUpgradeTimer < AUTO_UPGRADE_INTERVAL) return
  autoUpgradeTimer = 0

  // Find the cheapest affordable upgrade across all color buckets that own balls
  let bestCost  = Infinity
  let bestColor = null
  let bestType  = null

  const autoCycle = getColorOrderProgress(st).cycle
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    if (!bkt || bkt.ballsOwned === 0) continue
    for (const upgradeType of ['value', 'speed', 'diameter', 'duration']) {
      const level = bkt[upgradeType + 'Level'] ?? 0
      const cost  = colorUpgradeCost(upgradeType, level, autoCycle, colorKey)
      if (cost <= st.coins && cost < bestCost) {
        bestCost  = cost
        bestColor = colorKey
        bestType  = upgradeType
      }
    }
  }

  if (bestColor && tryPurchaseColorUpgrade(bestColor, bestType)) {
    syncColorBalls(bestColor)
    if (isShopOpen()) buildShop()
    updateHUD()
  }
}

// ─── Chain tracking ───────────────────────────────────────────────────────
// currentChain is null when no chain is active.
// triggered: Set of "ballId:spawnGen" strings — prevents the same spawn
//   from being counted twice, while still allowing a respawned ball (new
//   spawnGen) to be caught by a still-active expansion.
let currentChain = null

// ─── First-ball attention cue ─────────────────────────────────────────────
// Fires once (per fresh save) after coins first reach Ball 2's cost (10).
// Guides the eye from the playfield down to the +BALL quick-buy button.
// All canvas drawing happens in screen-space after ctx.restore().
let fbCueState     = 'idle'          // idle | waiting | active | done
let fbCueTimer     = 0
let fbCuePhase     = 0               // 0=ring, 1=coins+trail, 2=trail-fade, 3=persist
let fbCuePhaseT    = 0
let fbLastPopVX    = VIRTUAL_W / 2   // virtual coords of last triggered ball
let fbLastPopVY    = VIRTUAL_H * 0.4
let fbCueParticles = []              // screen-space coin particles

const FB_WAIT_MS  = 250
const FB_PULSE_MS = 500
const FB_FLY_MS   = 900
const FB_TRAIL_MS = 2200

function startChain() {
  wasBoardActiveSinceLastKickstart = true
  currentChain = {
    index:        0,       // number of balls triggered so far
    coins:        0,       // per-pop coins earned this chain
    chainContrib: 0,       // sum of b.value — kept for when chain-breaker relic is implemented
    triggered:    new Set(),
  }
}

function endChain() {
  if (!currentChain) return
  // Intro: skip saving chain stats and tutorial hooks
  if (!introMode) {
    const chainLen   = currentChain.index
    const chainCoins = currentChain.coins
    const chainBase  = currentChain.chainContrib   // weighted sum for bonus calc
    const baseMult   = getChainMultiplier(chainLen)
    const catFactor  = 1 + 0.5 * relicFx().chainCatalyst
    const mult       = Math.floor(baseMult * catFactor)
    const bonus      = relicChainBonus(getState().relics, chainLen, mult > 0 ? Math.floor(chainBase * mult) : 0)
    if (bonus > 0) {
      addCoins(bonus)
      spawnChainBonusLabel(chainLen, mult, bonus)
    }
    invalidateUpgradeSuggestion()
    recordChainEnd(chainLen, chainCoins, bonus)
    onChainEnd(chainLen, chainCoins + bonus, getState().coins, balls.length)
  }
  currentChain = null
  if (!introMode) checkFirstBallCue()

  // Fire deferred round-end once the last chain fully resolves.
  // Force-shrink any idle balls still on the board so the overlay never
  // appears over full-sized balls. _waitingForRoundEnd (checked in update())
  // then calls endRound() once every shrink + tap-circle visual finishes.
  if (_pendingRoundEnd) {  // !introMode redundant: _pendingRoundEnd is only ever set inside !introMode
    _pendingRoundEnd = false
    for (const b of balls) {
      if (b.state === 'idle') {
        b.state     = 'shrinking'
        b.expTimer  = 0
        b.curRadius = b.maxRadius
        _forceShrankBalls = true   // board wasn't genuinely cleared — suppress clear bonus
      }
    }
    _waitingForRoundEnd = true
    return
  }

  // Intro: start the black-hole transition once the qualifying chain is done
  if (introMode && introReadyToComplete && !introCompleting) {
    startIntroTransition()
  }
}

// ─── Tap circles ──────────────────────────────────────────────────────────
// Tap circles behave like ball expansions: they expand, hold, then shrink.
// Any idle ball touched during expand or hold is triggered into the chain.

const tapCircles = []

// Raise MAX_TAP_CLICKS via relic unlock — don't change manually
const MAX_TAP_CLICKS = 1

const TAP_GROW_MS   = 180   // ms — matches ball base grow time
const TAP_HOLD_MS   = 220   // ms — hold window where balls can still be caught
const TAP_SHRINK_MS = 140   // ms — visual-only, same as ball shrink

function isTapActive(tc) {
  return tc.state === 'expanding' || tc.state === 'holding'
}

function updateTapCircles(dt) {
  for (let i = tapCircles.length - 1; i >= 0; i--) {
    const tc = tapCircles[i]
    tc.expTimer += dt

    if (tc.state === 'expanding') {
      const t = Math.min(tc.expTimer / TAP_GROW_MS, 1)
      tc.curRadius = (1 - Math.pow(1 - t, 3)) * tc.maxRadius
      if (t >= 1) { tc.state = 'holding'; tc.expTimer = 0 }
    } else if (tc.state === 'holding') {
      tc.curRadius = tc.maxRadius
      if (tc.expTimer >= (tc.holdMs ?? TAP_HOLD_MS)) { tc.state = 'shrinking'; tc.expTimer = 0 }
    } else if (tc.state === 'shrinking') {
      const t = Math.min(tc.expTimer / TAP_SHRINK_MS, 1)
      tc.curRadius = tc.maxRadius * (1 - t * t * t)
      if (t >= 1) { tapCircles.splice(i, 1); continue }
    }

    // Collision — trigger any idle ball whose edge overlaps the active circle
    if (isTapActive(tc)) {
      for (const b of balls) {
        if (b.state !== 'idle' || getSpawnScale(b) < 0.8) continue
        const dx = b.x - tc.x, dy = b.y - tc.y
        if (Math.sqrt(dx * dx + dy * dy) < tc.curRadius + b.collisionRadius) {
          triggerBall(b, { x: tc.x, y: tc.y })
        }
      }
    }
  }
}

function drawTapCircles() {
  for (const tc of tapCircles) {
    if (tc.curRadius <= 0) continue
    const shrinkT  = tc.state === 'shrinking' ? tc.expTimer / TAP_SHRINK_MS : 0
    const alpha    = 1 - shrinkT * shrinkT   // snappy fade on shrink

    ctx.save()
    ctx.globalAlpha = alpha
    ctx.shadowColor = 'rgba(255,255,255,0.8)'
    ctx.shadowBlur  = 4 * gameScale

    const grad = ctx.createRadialGradient(
      tc.x - tc.curRadius * 0.3, tc.y - tc.curRadius * 0.3, 0,
      tc.x, tc.y, tc.curRadius)
    grad.addColorStop(0, 'rgba(255,255,255,0.55)')
    grad.addColorStop(1, 'rgba(180,230,255,0.20)')

    ctx.beginPath(); ctx.arc(tc.x, tc.y, tc.curRadius, 0, Math.PI * 2)
    ctx.fillStyle = grad; ctx.fill()

    // Crisp ring at the edge
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'
    ctx.lineWidth   = 0.6
    ctx.stroke()

    ctx.restore()
  }
}

// ─── Radius upgrade ghost rings ───────────────────────────────────────────
// Brief visual feedback on radius purchase: old circle fades out (dashed),
// new circle pulses in (cyan glow), so the size jump is immediately obvious.
const radiusGhosts     = []
const RADIUS_GHOST_DUR = 750  // ms

// Spawns diameter-change ghost on every ball of that color.
function spawnRadiusGhost(colorKey, oldMaxR) {
  const newMaxR = getDerivedBallStats(getState(), colorKey).maxRadius
  for (const b of balls) {
    if (b.colorKey === colorKey)
      radiusGhosts.push({ x: b.x, y: b.y, oldR: oldMaxR, newR: newMaxR, timer: 0 })
  }
}

function updateRadiusGhosts(dt) {
  for (let i = radiusGhosts.length - 1; i >= 0; i--) {
    radiusGhosts[i].timer += dt
    if (radiusGhosts[i].timer >= RADIUS_GHOST_DUR) radiusGhosts.splice(i, 1)
  }
}

function drawRadiusGhosts() {
  for (const g of radiusGhosts) {
    const t = g.timer / RADIUS_GHOST_DUR   // 0→1

    // Old radius — dashed white ring fades out quickly
    const oldAlpha = Math.max(0, 1 - t * 2.8) * 0.55
    if (oldAlpha > 0.01) {
      ctx.save()
      ctx.globalAlpha = oldAlpha
      ctx.strokeStyle = 'rgba(200,0,255,0.60)'
      ctx.lineWidth   = 0.6
      ctx.setLineDash([2, 2])
      ctx.beginPath(); ctx.arc(g.x, g.y, g.oldR, 0, Math.PI * 2); ctx.stroke()
      ctx.setLineDash([])
      ctx.restore()
    }

    // New radius — cyan ring expands slightly then fades
    const tIn    = Math.min(t * 4, 1)
    const tOut   = Math.max(0, (t - 0.20) / 0.80)
    const newAlpha = tIn * (1 - tOut * tOut) * 0.90
    const expand   = 1 + Math.max(0, 1 - tOut * 2) * 0.10   // brief outward pulse
    if (newAlpha > 0.01) {
      ctx.save()
      ctx.globalAlpha  = newAlpha
      ctx.strokeStyle  = 'rgba(0, 200, 255, 0.95)'
      ctx.lineWidth    = 0.9
      ctx.shadowColor  = 'rgba(0, 200, 255, 0.9)'
      ctx.shadowBlur   = 10 * gameScale
      ctx.beginPath(); ctx.arc(g.x, g.y, g.newR * expand, 0, Math.PI * 2); ctx.stroke()
      ctx.restore()
    }
  }
}

// ─── Color utils ─────────────────────────────────────────────────────────
// Memoised: each hex string is parsed once, result cached for all future calls.
const _lightenCache = new Map()
function lighten(hex) {
  if (_lightenCache.has(hex)) return _lightenCache.get(hex)
  const r   = Math.min(255, parseInt(hex.slice(1, 3), 16) + 80)
  const g   = Math.min(255, parseInt(hex.slice(3, 5), 16) + 80)
  const b   = Math.min(255, parseInt(hex.slice(5, 7), 16) + 80)
  const out = `rgb(${r},${g},${b})`
  _lightenCache.set(hex, out)
  return out
}

// ─── Ball factory ─────────────────────────────────────────────────────────
function makeBall(colorKey, ballType = 'normal') {
  const st    = getState()
  const fx    = relicFx()
  // Use fusion-aware bucket for stat derivation
  const bkt   = relicBucket(st, colorKey)
  const stats = applyRelicStats(statsFromBucket(bkt), colorKey, st, bkt)

  // Apply global relic amplifiers
  stats.speed     *= fx.speedMult
  stats.maxRadius *= fx.radiusMult
  stats.holdMs     = Math.round(stats.holdMs * fx.durationMult)

  // Apply special ball type multipliers on top
  if (ballType !== 'normal') {
    const def = SpecialBallDefs[ballType]
    if (def) {
      if (def.speedMult)    stats.speed     *= def.speedMult
      if (def.radiusMult)   stats.maxRadius *= def.radiusMult
      if (def.durationMult) stats.holdMs     = Math.round(stats.holdMs * def.durationMult)
      if (def.growMs)       stats.growMs     = def.growMs
    }
  }

  const r     = BALL_RADIUS
  const angle = rng() * Math.PI * 2
  return {
    id:       nextBallId++,
    spawnGen: 1,           // increments each time ball respawns
    x:        r + rng() * (arenaW - r * 2),
    y:        r + rng() * (arenaH - r * 2),
    vx:       Math.cos(angle) * stats.speed,
    vy:       Math.sin(angle) * stats.speed,
    color:      COLOR_HEX[colorKey],
    lightColor: lighten(COLOR_HEX[colorKey]),   // precomputed — avoids per-frame hex parse
    colorKey,
    ballType,
    ballIcon:  ballType !== 'normal' ? (SpecialBallDefs[ballType]?.icon ?? null)      : null,
    glowColor: ballType !== 'normal' ? (SpecialBallDefs[ballType]?.glowColor ?? null) : null,
    state:    'idle',
    expTimer:  0,
    curRadius: 0,
    baseRadius:      r,
    collisionRadius: BALL_COLLISION_RADIUS,
    flash: 0, sqx: 1, sqy: 1,
    wigAmp: 0, wigTimer: 0, wigAngle: 0,
    spawnInTimer: -1, spawnInDelay: 0,
    value:     stats.value,
    maxRadius: stats.maxRadius,
    growMs:         stats.growMs,
    holdMs:         stats.holdMs,
    shrinkMs:       stats.shrinkMs,
    respawnMs:      stats.respawnMs,
    respawnTimer:   0,
  }
}

// ─── Intro ball factory ───────────────────────────────────────────────────
function makeIntroBall(i) {
  const colorKey = COLOR_ORDER[i % COLOR_ORDER.length]
  const r        = BALL_RADIUS
  const angle    = Math.random() * Math.PI * 2
  return {
    id:          nextBallId++,
    spawnGen:    1,
    x:           r + Math.random() * (arenaW - r * 2),
    y:           r + Math.random() * (arenaH - r * 2),
    vx:          Math.cos(angle) * INTRO_STATS.speed,
    vy:          Math.sin(angle) * INTRO_STATS.speed,
    color:       COLOR_HEX[colorKey],
    lightColor:  lighten(COLOR_HEX[colorKey]),   // precomputed — avoids per-frame hex parse
    colorKey,
    state:       'idle',
    expTimer:    0,
    curRadius:   0,
    baseRadius:      r,
    collisionRadius: BALL_COLLISION_RADIUS,
    flash: 0, sqx: 1, sqy: 1,
    wigAmp: 0, wigTimer: 0, wigAngle: 0,
    spawnInTimer: -1, spawnInDelay: 0,
    value:     EconomyConfig.baseCoinValue,
    maxRadius: INTRO_STATS.maxRadius,
    growMs:      INTRO_STATS.growMs,
    holdMs:      INTRO_STATS.holdMs,
    shrinkMs:    INTRO_STATS.shrinkMs,
    respawnMs:   INTRO_STATS.respawnMs,
    respawnTimer: 0,
    isIntro:     true,
  }
}

// ─── Wiggle ───────────────────────────────────────────────────────────────
function applyWiggle(obj, angle, amp) {
  obj.wigAmp   = amp
  obj.wigTimer = 0
  obj.wigAngle = angle
}

// ─── Expansion state machine ──────────────────────────────────────────────
function updateExpansion(obj, dt) {
  obj.expTimer += dt
  if (obj.state === 'expanding') {
    const t = Math.min(obj.expTimer / obj.growMs, 1)
    obj.curRadius = (1 - Math.pow(1 - t, 3)) * obj.maxRadius
    if (t >= 1) { obj.state = 'holding'; obj.expTimer = 0 }
  } else if (obj.state === 'holding') {
    if (obj.expTimer >= obj.holdMs) { obj.state = 'shrinking'; obj.expTimer = 0 }
  } else if (obj.state === 'shrinking') {
    const t = Math.min(obj.expTimer / obj.shrinkMs, 1)
    obj.curRadius = obj.maxRadius * (1 - t * t * t)
    if (t >= 1) { obj.state = 'done'; obj.curRadius = 0 }
  }
}

// Expanding + holding + shrinking: used for animation ticks, chain-end detection,
// and the click gate (player can't tap while any ball is still animated).
function isExplosivelyActive(obj) {
  return obj.state === 'expanding' || obj.state === 'holding' || obj.state === 'shrinking'
}

// Expanding + holding only: the window in which a ball can trigger idle neighbours.
// Shrink is visual-only — it no longer spreads the chain.
function canTrigger(obj) {
  return obj.state === 'expanding' || obj.state === 'holding'
}

// ─── Trigger a ball ───────────────────────────────────────────────────────
function triggerBall(b, src) {
  if (b.state !== 'idle') return

  // Prevent the same spawn generation being triggered twice in one chain.
  // A respawned ball (incremented spawnGen) is a fresh target and can be caught again.
  if (currentChain) {
    const key = `${b.id}:${b.spawnGen}`
    if (currentChain.triggered.has(key)) return
    currentChain.triggered.add(key)
  }

  wasBoardActiveSinceLastKickstart = true
  if (!introMode) { fbLastPopVX = b.x; fbLastPopVY = b.y }
  b.state     = 'expanding'
  b.expTimer  = 0
  b.curRadius = 0
  // Triggered balls stop, except special balls marked `drift` (e.g. Spark), which
  // keep moving while they grow and hold and sweep a trail across the board.
  b.drifting = !introMode && !!SpecialBallDefs[b.ballType]?.drift
  if (!b.drifting) { b.vx = 0; b.vy = 0 }
  b.flash = 1.0

  const chainIndex = currentChain ? currentChain.index : 0
  b.chainTriggerIdx = chainIndex   // stored so drawBall can scale the glow
  // pct = fraction of the current board being cleared — weights visual punch so
  // popping 3/3 feels as impactful as popping 30/30.
  const _pct = Math.min((chainIndex + 1) / Math.max(balls.length, 1), 1.0)
  spawnPopRing(b.x, b.y, b.color, b.baseRadius * 1.5, b.maxRadius * (2.2 + _pct * 0.8), chainIndex, _pct)
  const coins = introMode ? b.value : Math.round(b.value * relicFx().coinMult)
  if (currentChain) {
    currentChain.index++
    currentChain.coins        += coins
    currentChain.chainContrib += b.value   // chainPowerMult removed (prestige relic)
    // Intro: flag ready-to-complete once any chain reaches length 5
    if (introMode && !introReadyToComplete && currentChain.index >= 5) {
      introReadyToComplete = true
    }
  }
  // Intro: show visual coin labels but don't write to save
  if (introMode) {
    introCoins += coins
  } else {
    addCoins(coins)
    recordBallPopped(b.colorKey, coins, /* isManual: */ !src?.colorKey)
    cycleTriggerOccurrences++   // every pop counts, including re-triggers after respawn
    cycleBaseEarned += coins    // raw earn before chain-end bonuses
    // Screen shake — scales with chain depth, capped so it never feels nauseating
    chainShakeAmt = Math.max(chainShakeAmt, Math.min(0.15 + _pct * 0.65 + chainIndex * 0.04, 1.0))
    // HUD chain number pulse
    hudChain.classList.remove('chain-hud-pulse')
    void hudChain.offsetWidth   // force reflow so animation restarts
    hudChain.classList.add('chain-hud-pulse')
  }
  spawnCoinLabel(b.x, b.y, coins, chainIndex)
  // Particle count and spread scale with chain depth
  const pCount = Math.min(22 + chainIndex * 2, 55)
  const pMaxR  = b.maxRadius * (1 + chainIndex * 0.04)
  spawnParticles(b.x, b.y, b.color, pCount, pMaxR)
  playTrigger(chainIndex + 1)

  if (src) {
    const a = Math.atan2(b.y - src.y, b.x - src.x)
    applyWiggle(b,   a,           1.8)
    applyWiggle(src, a + Math.PI, 0.9)
  }
}

// ─── Player tap ───────────────────────────────────────────────────────────
function triggerAtPoint(vx, vy) {
  const r = BALL_RADIUS
  vx = Math.max(r, Math.min(arenaW - r, vx))
  vy = Math.max(r, Math.min(arenaH - r, vy))

  if (!introMode) {
    cyclePlayerStarts++; recordManualClick(); onTapStart(vx, vy, balls.length)
    // Decrement click counter; queue round-end once clicks are exhausted
    const rd = getRoundState()
    if (rd.clicksLeft > 0) {
      const newLeft = rd.clicksLeft - 1
      setRoundState({ clicksLeft: newLeft })
      updateRoundHUD()
      if (newLeft <= 0) _pendingRoundEnd = true
    }
  }
  startChain()

  const cs = clickStats(getState().clicks)
  tapCircles.push({ x: vx, y: vy, maxRadius: cs.tapRadius, curRadius: 0,
                    holdMs: cs.tapDuration,
                    state: 'expanding', expTimer: 0 })
  spawnParticles(vx, vy, '#ffffff', 14, cs.tapRadius * 1.4)
  playTrigger(0)
}

// ─── Sync live ball stats after upgrade ───────────────────────────────────
// Updates all balls of a given color from their bucket (used after any upgrade).
function syncColorBalls(colorKey) {
  const st  = getState()
  const fx  = relicFx()
  const bkt = relicBucket(st, colorKey)
  const base = applyRelicStats(statsFromBucket(bkt), colorKey, st, bkt)
  // Apply relic amplifiers to base stats
  base.speed     *= fx.speedMult
  base.maxRadius *= fx.radiusMult
  base.holdMs     = Math.round(base.holdMs * fx.durationMult)

  for (const b of balls) {
    if (b.colorKey !== colorKey) continue
    // Re-derive stats for this ball's type (special ball mults applied on top)
    let speed     = base.speed
    let maxRadius = base.maxRadius
    let holdMs    = base.holdMs
    let growMs    = base.growMs
    if (b.ballType && b.ballType !== 'normal') {
      const def = SpecialBallDefs[b.ballType]
      if (def) {
        if (def.speedMult)    speed     *= def.speedMult
        if (def.radiusMult)   maxRadius *= def.radiusMult
        if (def.durationMult) holdMs     = Math.round(holdMs * def.durationMult)
        if (def.growMs)       growMs     = def.growMs
      }
    }
    b.maxRadius = maxRadius
    b.growMs    = growMs
    b.holdMs    = holdMs
    b.shrinkMs  = base.shrinkMs
    b.respawnMs = base.respawnMs
    b.value     = base.value
    const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy)
    if (spd > 0) {
      const ratio = speed / spd
      b.vx *= ratio; b.vy *= ratio
    } else {
      const a = Math.random() * Math.PI * 2
      b.vx = Math.cos(a) * speed
      b.vy = Math.sin(a) * speed
    }
  }
}

function addBallForColor(colorKey) {
  balls.push(makeBall(colorKey))
}

// ─── Main loop ────────────────────────────────────────────────────────────
const _TARGET_FRAME_MS = _isMobile ? 1000 / 30 : 1000 / 60

// ─── Relic rarity ─────────────────────────────────────────────────────────
// Per store slot, by round: legendary 0.04% in round 1, 2.6% round 8, 5.8% round 12,
// 6% cap; rare 4% → 18% cap. Seeing a given Order AND Fusion by round 12 ≈ 15%.
const RELIC_TIERS = ['legendary', 'rare', 'uncommon', 'common']
function relicTierOdds(round) {
  const legendary = Math.min(0.06, 0.0004 * round * round)
  const rare      = Math.min(0.18, 0.03 + 0.008 * round)
  const uncommon  = 0.30
  return { legendary, rare, uncommon, common: 1 - legendary - rare - uncommon }
}

// ─── Fast-forward (hold right mouse button) ──────────────────────────────
const FAST_FORWARD_STEPS = 4
let fastForwardHeld = false
const GAME_SPEEDS = [1, 2, 5, 10]
let gameSpeed = 1
try { const v = +localStorage.getItem('cr_game_speed'); if (GAME_SPEEDS.includes(v)) gameSpeed = v } catch (_) {}
function setGameSpeed(v) {
  gameSpeed = v
  try { localStorage.setItem('cr_game_speed', String(v)) } catch (_) {}
  const btn = document.getElementById('btn-game-speed')
  if (btn) { btn.textContent = v + '×'; btn.classList.toggle('fast', v > 1) }
  for (const b of document.querySelectorAll('#speed-seg [data-speed]')) b.classList.toggle('on', +b.dataset.speed === v)
}
document.getElementById('btn-game-speed')?.addEventListener('click', e => {
  e.stopPropagation()
  setGameSpeed(GAME_SPEEDS[(GAME_SPEEDS.indexOf(gameSpeed) + 1) % GAME_SPEEDS.length])
})
for (const b of document.querySelectorAll('#speed-seg [data-speed]'))
  b.addEventListener('click', e => { e.stopPropagation(); setGameSpeed(+b.dataset.speed) })
setGameSpeed(gameSpeed)
function canFastForward() {
  return !currentChain && tapCircles.length === 0 && !balls.some(isExplosivelyActive)
}

function loop(ts) {
  requestAnimationFrame(loop)
  if (document.hidden) return
  if (ts - lastTime < _TARGET_FRAME_MS - 2) return
  const dt = Math.min(ts - lastTime, 50)
  lastTime = ts

  // Gamepad navigation tick
  updateGamepad(dt)

  // Lerp arena scale toward target (ball-count driven; intro uses INTRO_BALL_COUNT).
  {
    const target = getArenaScale(introMode ? INTRO_BALL_COUNT : effectiveBallCount(getState()))
    currentArenaScale += (target - currentArenaScale) * Math.min(1, dt * 0.004)
    if (introTweening && Math.abs(currentArenaScale - target) < 0.008) introTweening = false
  }
  arenaW = VIRTUAL_W * currentArenaScale
  arenaH = gamePlayH * currentArenaScale
  rs.currentArenaScale = currentArenaScale

  ctx.setTransform(_dpr, 0, 0, _dpr, 0, 0)
  ctx.fillStyle = '#07000d'
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = '#0e0018'
  ctx.fillRect(gameOffsetX, gameOffsetY, boardScreenW, boardScreenH)

  ctx.save()
  if (boardRotated) {
    // Portrait screens: draw the same landscape world turned 90° clockwise.
    ctx.translate(gameOffsetX + boardScreenW, gameOffsetY)
    ctx.rotate(Math.PI / 2)
  } else {
    ctx.translate(gameOffsetX, gameOffsetY)
  }
  ctx.scale(gameScale, gameScale)
  ctx.beginPath(); ctx.rect(0, 0, VIRTUAL_W, VIRTUAL_H); ctx.clip()

  // Game speed: run the normal fixed-size update several times per frame instead of
  // a bigger dt, so physics and collisions are identical to 1× (no tunnelling).
  // Holding right-click adds ×4 on top, but only while lining up a shot.
  update(dt)
  if (!introMode) {
    for (let i = 1; i < gameSpeed; i++) update(dt)
    if (fastForwardHeld) {
      for (let i = gameSpeed; i < gameSpeed * FAST_FORWARD_STEPS && canFastForward(); i++) update(dt)
    }
  }

  // During the intro-to-game zoom tween, pin the first ball to the current world
  // centre. The camera already maps (arenaW/2, arenaH/2) to screen centre, so this
  // makes the zoom look like pure scale — no lateral drift of the ball.
  if (introTweening && balls.length > 0) {
    balls[0].x = arenaW / 2
    balls[0].y = arenaH / 2
    // vx/vy are left untouched so the ball moves naturally once the tween ends
  }

  // Camera: maps world space (0..arenaW × 0..arenaH) into virtual space (0..VIRTUAL_W × 0..gamePlayH).
  // When arenaScale < 1 the camera zooms in, making the tighter world fill the same canvas.
  const cameraS = 1.0 / currentArenaScale
  ctx.save()
  ctx.scale(cameraS, cameraS)
  // Screen shake — random offset in world space, decays within a few frames
  if (chainShakeAmt > 0 && !introCompleting) {
    ctx.translate(
      (Math.random() - 0.5) * 2 * chainShakeAmt,
      (Math.random() - 0.5) * 2 * chainShakeAmt
    )
  }
  drawGrid()
  drawAll()
  drawRadiusGhosts()
  drawTapCircles()
  drawPopRings()
  drawParticles()
  if (introCompleting) drawIntroTransition()

  ctx.restore()   // camera

  ctx.restore()   // virtual

  // Field border — neon purple glow frame.
  // The clip extends by the full shadowBlur (22 px) in every direction so the
  // complete neon halo is visible: in the dark side margins, in the gap between
  // the field and the bar below, and above the top stroke.  The HUD and
  // quick-buy bar are opaque DOM elements stacked above the canvas, so any
  // canvas glow that bleeds into those zones is naturally covered by their
  // backgrounds — no visual artifact.
  const _borderBlur = 22
  ctx.save()
  ctx.beginPath()
  ctx.rect(gameOffsetX  - _borderBlur,
           gameOffsetY  - _borderBlur,
           boardScreenW + _borderBlur * 2,
           boardScreenH + _borderBlur * 2)
  ctx.clip()
  ctx.shadowColor = 'rgba(200,0,255,0.80)'
  ctx.shadowBlur  = _borderBlur
  ctx.strokeStyle = 'rgba(200,0,255,0.55)'
  ctx.lineWidth   = 1
  ctx.strokeRect(gameOffsetX + 0.5, gameOffsetY + 0.5,
                 boardScreenW - 1, boardScreenH - 1)
  ctx.shadowBlur = 0
  ctx.restore()
  drawFirstBallCue()

  runAutoUpgrade(dt)
  updateHUD()
}

// ─── Background grid ──────────────────────────────────────────────────────
// Single batched path instead of one stroke() call per line — one GPU flush total.
function drawGrid() {
  ctx.strokeStyle = 'rgba(180,0,255,0.07)'
  ctx.lineWidth   = 1 / gameScale
  const step = 8
  ctx.beginPath()
  for (let x = 0; x <= arenaW; x += step) { ctx.moveTo(x, 0);     ctx.lineTo(x, arenaH) }
  for (let y = 0; y <= arenaH; y += step) { ctx.moveTo(0, y);     ctx.lineTo(arenaW, y)  }
  ctx.stroke()
}

// ─── Spawn-in animation ───────────────────────────────────────────────────

// Returns the visual scale multiplier for a ball's spawn-in pop.
// < 0 timer  → inactive (scale = 1).
// delay phase → 0 (invisible until pop).
// grow phase  → 0 → 1.12 (overshoot).
// settle phase→ 1.12 → 1.0.
function getSpawnScale(b) {
  if (b.spawnInTimer < 0) return 1
  const t = b.spawnInTimer - b.spawnInDelay
  if (t < 0) return 0
  if (t < SPAWN_GROW_DURATION)
    return (t / SPAWN_GROW_DURATION) * 1.15
  if (t < SPAWN_GROW_DURATION + SPAWN_SETTLE_DURATION)
    return 1.15 - ((t - SPAWN_GROW_DURATION) / SPAWN_SETTLE_DURATION) * 0.15
  return 1
}

let refillInputLock = 0      // ms remaining; blocks player taps during refill wave

// ─── Board-clear refill ───────────────────────────────────────────────────
// Reset EVERY owned ball slot to idle with a fresh random position/velocity.
// Always iterates the full balls array so no ball is ever missed, regardless
// of its current state (respawning, done, or any unexpected intermediate state).
function refillAllOwnedBalls() {
  const st = getState()
  const r  = BALL_RADIUS
  const cx = arenaW / 2
  const cy = arenaH / 2

  // Sort by current distance from arena centre — nearest pops first so the
  // wave reads as expanding outward from the middle.
  const sorted = [...balls].sort((a, b) => {
    const da = Math.hypot(a.x - cx, a.y - cy)
    const db = Math.hypot(b.x - cx, b.y - cy)
    return da - db
  })

  const fx = relicFx()
  sorted.forEach((b, i) => {
    let stats
    if (b.isIntro) {
      stats = INTRO_STATS
    } else {
      const bkt  = relicBucket(st, b.colorKey)
      stats       = applyRelicStats(statsFromBucket(bkt), b.colorKey, st, bkt)
      stats.speed     *= fx.speedMult
      stats.maxRadius *= fx.radiusMult
      stats.holdMs     = Math.round(stats.holdMs * fx.durationMult)
      if (b.ballType && b.ballType !== 'normal') {
        const def = SpecialBallDefs[b.ballType]
        if (def) {
          if (def.speedMult)    stats.speed     *= def.speedMult
          if (def.radiusMult)   stats.maxRadius *= def.radiusMult
          if (def.durationMult) stats.holdMs     = Math.round(stats.holdMs * def.durationMult)
          if (def.growMs)       stats.growMs     = def.growMs
        }
      }
    }
    const angle = rng() * Math.PI * 2
    b.x = r + rng() * (arenaW - r * 2)
    b.y = r + rng() * (arenaH - r * 2)
    b.vx = Math.cos(angle) * stats.speed
    b.vy = Math.sin(angle) * stats.speed
    b.maxRadius = stats.maxRadius
    b.holdMs    = stats.holdMs
    b.respawnMs = stats.respawnMs
    b.value     = stats.value ?? b.value
    b.respawnTimer = 0
    b.curRadius    = 0
    b.sqx = 1; b.sqy = 1
    b.spawnGen++
    b.state = 'idle'
    // Wave stagger: nearest ball at REFILL_START_DELAY, furthest at +SPAWN_STAGGER_MAX.
    // Small noise (±15 ms) breaks up clusters of same-distance balls.
    const waveFrac = sorted.length > 1 ? i / (sorted.length - 1) : 0
    const noise    = (rng() - 0.5) * 30
    b.spawnInTimer = 0
    b.spawnInDelay = Math.max(0, REFILL_START_DELAY + waveFrac * SPAWN_STAGGER_MAX + noise)
  })

  // Keep input locked for the full wave + grow window so the player can't tap
  // into a half-popped board by accident.
  refillInputLock = REFILL_START_DELAY + SPAWN_STAGGER_MAX + SPAWN_GROW_DURATION + 80
}

// ─── Update ───────────────────────────────────────────────────────────────
function update(dt) {
  // Black-hole transition overrides normal physics entirely
  if (introCompleting) {
    updateParticles(dt)   // let existing burst particles fade out
    updateIntroTransition(dt)
    return
  }

  // True for the entire window between "last click used" and "new round starts".
  // Covers _pendingRoundEnd, _waitingForRoundEnd, and the post-clear pause delay.
  const roundEnding = !introMode && getRoundState().clicksLeft <= 0

  const r      = BALL_RADIUS
  const dtNorm = dt / (1000 / 60)           // 1.0 at 60 fps — normalises velocity to per-frame-at-60
  const spring = Math.min(1, dt * 0.018)

  for (const b of balls) b.wigTimer = Math.min(b.wigTimer + dt, WIGGLE_DUR)

  // Move idle balls; run respawn countdown
  for (const b of balls) {
    if (b.state === 'respawning') {
      if (roundEnding) continue
      b.respawnTimer -= dt
      if (b.respawnTimer <= 0) {
        const stats = b.isIntro ? INTRO_STATS : getDerivedBallStats(getState(), b.colorKey)
        const angle = rng() * Math.PI * 2
        b.x  = r + rng() * (arenaW - r * 2)
        b.y  = r + rng() * (arenaH - r * 2)
        b.vx = Math.cos(angle) * stats.speed
        b.vy = Math.sin(angle) * stats.speed
        b.maxRadius = stats.maxRadius
        b.holdMs    = stats.holdMs
        b.respawnMs = stats.respawnMs
        b.value     = stats.value ?? b.value
        b.sqx = 1; b.sqy = 1
        b.spawnGen++        // new spawn generation — can be caught again in active chain
        b.state = 'idle'
        // wasBoardActiveSinceLastKickstart already true from the chain that triggered this ball
      }
      continue
    }

    if (b.drifting && (b.state === 'expanding' || b.state === 'holding')) {
      // Drifting blast (drift special balls only): move and bounce, no squash
      b.x += b.vx * dtNorm; b.y += b.vy * dtNorm
      if (b.x - r < 0)      { b.x = r;          b.vx *= -1 }
      if (b.x + r > arenaW) { b.x = arenaW - r; b.vx *= -1 }
      if (b.y - r < 0)      { b.y = r;          b.vy *= -1 }
      if (b.y + r > arenaH) { b.y = arenaH - r; b.vy *= -1 }
      continue
    }
    if (b.state !== 'idle') continue

    // Advance spawn-in animation; clear when fully settled
    if (b.spawnInTimer >= 0) {
      b.spawnInTimer += dt
      if (b.spawnInTimer >= b.spawnInDelay + SPAWN_GROW_DURATION + SPAWN_SETTLE_DURATION)
        b.spawnInTimer = -1
    }

    b.x += b.vx * dtNorm; b.y += b.vy * dtNorm

    if (b.x - r < 0)        { b.x = r;            b.vx *= -1; b.sqx = 0.62; b.sqy = 1.38 }
    if (b.x + r > arenaW)   { b.x = arenaW - r;   b.vx *= -1; b.sqx = 0.62; b.sqy = 1.38 }
    if (b.y - r < 0)         { b.y = r;             b.vy *= -1; b.sqx = 1.38; b.sqy = 0.62 }
    if (b.y + r > arenaH)    { b.y = arenaH - r;    b.vy *= -1; b.sqx = 1.38; b.sqy = 0.62 }

    b.sqx += (1 - b.sqx) * spring
    b.sqy += (1 - b.sqy) * spring
    if (Math.abs(b.sqx - 1) < 0.01) b.sqx = 1
    if (Math.abs(b.sqy - 1) < 0.01) b.sqy = 1
    if (b.flash > 0) b.flash = Math.max(0, b.flash - dt / 150)
  }

  // Advance expansions; done → respawning
  for (const b of balls) {
    if (!isExplosivelyActive(b)) continue
    updateExpansion(b, dt)
    if (b.state === 'done') {
      // Don't respawn when the round is ending — leave the ball invisible
      // so the board stays clear until the overlay appears.
      if (roundEnding) continue
      b.state        = 'respawning'
      b.respawnTimer = b.respawnMs
      b.curRadius    = 0
    }
  }

  // Chain-reaction collision: expanding/holding balls trigger idle neighbours.
  // Pre-filter into two lists so we only check triggerable × idle pairs,
  // skipping idle-vs-idle and expanding-vs-expanding comparisons entirely.
  const _triggerList = []
  const _idleList    = []
  for (const b of balls) {
    if (canTrigger(b))                                         _triggerList.push(b)
    else if (b.state === 'idle' && getSpawnScale(b) >= 0.8)   _idleList.push(b)
  }
  for (const src of _triggerList) {
    for (const b of _idleList) {
      const dx = b.x - src.x, dy = b.y - src.y
      if (Math.sqrt(dx * dx + dy * dy) < src.curRadius + b.collisionRadius) {
        triggerBall(b, src)
      }
    }
  }

  // Tap circles expand, check ball collisions, and run their own state machine.
  updateTapCircles(dt)

  // End chain only when no balls AND no tap circles are still active.
  // Tap circles in 'shrinking' are visual-only and don't extend the chain.
  if (currentChain && !balls.some(isExplosivelyActive) && !tapCircles.some(isTapActive)) {
    endChain()
  }

  // Deferred round-end: fires once every forced-shrink ball AND every lingering
  // tap-circle visual have finished. Tap circles in 'shrinking' are still in
  // tapCircles[] until fully gone, so tapCircles.length === 0 is the right gate.
  // A short pause after the board goes dark lets score labels finish animating
  // before the overlay covers them.
  if (_waitingForRoundEnd && !balls.some(isExplosivelyActive) && tapCircles.length === 0) {
    _waitingForRoundEnd = false
    _roundEndTimer = setTimeout(endRound, 1200)
  }

  // Board-empty check: no idle or actively exploding balls remain.
  if (balls.length > 0 && !balls.some(b => b.state === 'idle' || isExplosivelyActive(b))) {
    // If the outer condition passed, every ball must be in 'respawning' or 'done'
    // (those are the only two non-idle, non-active states), so no inner length check needed.
    const inactive = balls.filter(b => b.state === 'respawning' || b.state === 'done')
    if (wasBoardActiveSinceLastKickstart && !introMode) {
        // ── Board-clear bonus ─────────────────────────────────────────────
        // We do NOT gate on !currentChain here. The tap circle that started the
        // chain may still be in its hold/shrink phase (400 ms active window) long
        // after all balls have already finished expanding and gone to 'respawning'
        // (≈340 ms cycle). Requiring !currentChain would cause the safety valve to
        // fire instead, waking only one ball — this was the "board cleared but not
        // all balls return" bug. Chain-end coins are still awarded correctly because
        // endChain() fires on the next frame when the tap circle finishes.
        //
        // Clear bonus: base ×3 floor, +1 per doubling of pops-per-tap, cap ×5.
        //   popsPerTap 1 → log₂=0 → ×3.0
        //   popsPerTap 2 → log₂=1 → ×4.0
        //   popsPerTap 4 → log₂=2 → ×5.0 (cap)
        //
        // _forceShrankBalls: endChain() found idle balls and shrunk them by force,
        // meaning the board wasn't genuinely cleared — no clear bonus in that case.
        wasBoardActiveSinceLastKickstart = false

        const popsPerTap = cycleTriggerOccurrences / Math.max(1, cyclePlayerStarts)
        const cs         = relicFx().clearSurge
        const effMult    = Math.min(5.0 + cs, (3.0 + cs) + Math.max(0, Math.log2(popsPerTap)))
        const clearBonus = Math.floor(cycleBaseEarned * effMult)

        if (clearBonus > 0 && !_forceShrankBalls) {
          addCoins(clearBonus)
          recordKickstart(clearBonus)
          spawnClearLabel(clearBonus)
          invalidateUpgradeSuggestion()
        }

        // Reset counters for the next cycle
        cyclePlayerStarts       = 0
        cycleTriggerOccurrences = 0
        cycleBaseEarned         = 0

        // Refill only when the round is still in progress.
        // On the final click the board stays empty until the next round starts.
        if (!roundEnding) refillAllOwnedBalls()
      } else if (!roundEnding) {
        // Safety valve: board emptied before any player interaction this cycle
        // (e.g. very first cycle after intro). Wake the soonest ball so the
        // board never stays permanently empty. Skip when round is ending —
        // the board is supposed to stay empty.
        const soonest = inactive
          .filter(b => b.state === 'respawning')
          .sort((a, b) => a.respawnTimer - b.respawnTimer)[0]
          ?? inactive[0]
        soonest.respawnTimer = 0
        if (soonest.state === 'done') soonest.state = 'respawning'
      }
  }

  if (refillInputLock > 0) refillInputLock = Math.max(0, refillInputLock - dt)

  // Decay screen shake — fast falloff creates a sharp "thump" rather than sustained rattle
  if (chainShakeAmt > 0) {
    chainShakeAmt *= 0.65
    if (chainShakeAmt < 0.01) chainShakeAmt = 0
  }

  updateParticles(dt)
  updatePopRings(dt)
  updateRadiusGhosts(dt)
  updateFirstBallCue(dt)
}

// ─── Draw ─────────────────────────────────────────────────────────────────
function drawAll() {
  for (const b of balls) {
    // 'respawning' is invisible by design; 'done' has curRadius=0 but drawBall
    // falls back to baseRadius for non-active states, so skip it too.
    if (b.state === 'respawning' || b.state === 'done') continue
    drawBall(b)
  }
  // Gamepad aim cursor (shown only when a gamepad is steering)
  const cur = getAimCursor()
  if (cur.active && !introMode) {
    ctx.save()
    const cx = cur.x, cy = cur.y
    const sz = 3.5   // virtual units
    ctx.strokeStyle = 'rgba(255,229,0,0.85)'
    ctx.lineWidth   = 0.5
    ctx.shadowBlur  = 8
    ctx.shadowColor = '#ffe500'
    ctx.beginPath()
    ctx.moveTo(cx - sz, cy); ctx.lineTo(cx + sz, cy)
    ctx.moveTo(cx, cy - sz); ctx.lineTo(cx, cy + sz)
    ctx.stroke()
    ctx.shadowBlur = 0
    ctx.beginPath()
    ctx.arc(cx, cy, sz * 0.6, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(255,229,0,0.55)'
    ctx.lineWidth   = 0.35
    ctx.stroke()
    ctx.restore()
  }
}

function drawBall(b) {
  const isActive = isExplosivelyActive(b)
  const spawnSc  = getSpawnScale(b)

  const r = (isActive ? b.curRadius : b.baseRadius) * introTransScale * spawnSc
  if (r <= 0) return

  ctx.save()

  if (b.wigAmp > 0 && b.wigTimer < WIGGLE_DUR) {
    const t   = b.wigTimer / WIGGLE_DUR
    const off = b.wigAmp * Math.sin(WIGGLE_FREQ * b.wigTimer) * (1 - t * t)
    ctx.translate(Math.cos(b.wigAngle) * off, Math.sin(b.wigAngle) * off)
  }

  if (!isActive && (b.sqx !== 1 || b.sqy !== 1)) {
    ctx.translate(b.x, b.y)
    ctx.scale(b.sqx, b.sqy)
    ctx.translate(-b.x, -b.y)
  }

  // Glow scales proportionally with r so idle and active balls look like
  // the same style at different sizes — not a separate visual treatment.
  ctx.shadowBlur = 0

  const sp = getBallSprite(b.color, b.lightColor, r)
  ctx.drawImage(sp.canvas,
    b.x - sp.halfSize, b.y - sp.halfSize,
    sp.halfSize * 2,   sp.halfSize * 2)

  if (b.flash > 0) {
    ctx.globalAlpha = b.flash * 0.7
    ctx.fillStyle   = '#ffffff'
    ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, Math.PI * 2); ctx.fill()
    ctx.globalAlpha = 1
  }

  // ── Special ball overlays ──────────────────────────────────────────────
  if (b.glowColor) {
    // Second outer glow ring in the ball type's accent color
    ctx.save()
    ctx.shadowBlur  = r * 3.5
    ctx.shadowColor = b.glowColor
    ctx.beginPath()
    ctx.arc(b.x, b.y, r * 0.55, 0, Math.PI * 2)
    ctx.strokeStyle = b.glowColor + '55'  // semi-transparent stroke just to emit shadow
    ctx.lineWidth   = r * 0.18
    ctx.stroke()
    ctx.shadowBlur  = 0
    ctx.restore()
  }
  if (b.ballIcon) {
    // Icon overlaid at ball center
    ctx.save()
    const fontSize = Math.max(0.01, r * 0.95)
    ctx.font        = `${fontSize}px sans-serif`
    ctx.textAlign   = 'center'
    ctx.textBaseline = 'middle'
    ctx.globalAlpha  = 0.92
    ctx.fillStyle    = '#ffffff'
    ctx.fillText(b.ballIcon, b.x, b.y)
    ctx.globalAlpha  = 1
    ctx.restore()
  }

  ctx.restore()
}

// ─── HUD ──────────────────────────────────────────────────────────────────
function updateHUD() {
  const st = getState()
  // During intro show temporary visual coins (discarded on completion)
  hudCoins.textContent = fmt(introMode ? introCoins : st.coins)

  const chainIndex  = currentChain ? currentChain.index : 0
  const baseMult    = getChainMultiplier(chainIndex)
  const catFactor   = introMode ? 1 : (1 + 0.5 * relicFx().chainCatalyst)
  const displayMult = Math.floor(baseMult * catFactor)
  hudChain.textContent = '×' + fmtMult(Math.max(1, displayMult))

  if (!introMode) updateQuickBuy()
  if (!introMode) updateRoundHUD()
  if (statsMiniOpen) updateStatsMini()
  if (debugVisible) {
    _epmRecord(performance.now(), st.totalCoins)
    updateDebug(st)
  }
}

function updateDebug(st) {
  const active     = balls.filter(b => b.state !== 'respawning').length
  const expanding  = balls.filter(isExplosivelyActive).length
  const chainIndex = currentChain ? currentChain.index : 0

  // ── Economy stats ──
  const epm         = getEPM()
  const progress    = getColorOrderProgress(st)
  const cheapUpg    = findCheapestColorUpgrade(st)
  const ballCost    = nextBallCost(st)
  const cheapCost   = cheapUpg?.cost ?? Infinity
  const minsToUpg   = (epm > 0 && isFinite(cheapCost))  ? (cheapCost  / epm).toFixed(1) : '–'
  const minsToBall  = (epm > 0)                          ? (ballCost   / epm).toFixed(1) : '–'
  const s = st.stats

  // Per-ball stat multipliers (use first owned bucket as sample)
  let sampleBkt = null
  for (const c of COLOR_ORDER) {
    const b = st.colorBuckets[c]
    if (b && b.ballsOwned > 0) { sampleBkt = b; break }
  }
  let statLines = ''
  if (sampleBkt) {
    const EC  = EconomyConstants
    const vLv = sampleBkt.valueLevel    ?? 0
    const sLv = sampleBkt.speedLevel    ?? 0
    const dLv = sampleBkt.diameterLevel ?? 0
    const hLv = sampleBkt.durationLevel ?? 0
    const plateau = (lv, mb, cv) => (1 + mb * (1 - Math.exp(-lv / cv))).toFixed(2)
    const pR = (lv) => {
      const { baseR, maxR, curve } = EC.diameter
      return (baseR + (maxR - baseR) * (1 - Math.exp(-lv / curve))).toFixed(1)
    }
    statLines =
      `<b style="color:#ffe500">── Economy (first owned bucket, cycle ${progress.cycle}) ──</b><br>` +
      `Coins: <b>◆${fmt(st.coins)}</b>  |  Total: ◆${fmt(st.totalCoins)}<br>` +
      `EPM: <b>◆${fmt(Math.round(epm))}/min</b>  (${_epmLog.length} samples)<br>` +
      `Cheapest upg: ◆${isFinite(cheapCost) ? fmt(cheapCost) : '–'}  → ${minsToUpg} min<br>` +
      `Next ball:    ◆${fmt(ballCost)}  → ${minsToBall} min<br>` +
      `<span style="color:#9900ff">` +
      `Value ×${plateau(vLv, EC.value.maxBonus, EC.value.curve)}  ` +
      `Speed ×${plateau(sLv, EC.speed.maxBonus, EC.speed.curve)}  ` +
      `Hold ${Math.round(200 * (1 + EC.duration.maxBonus * (1 - Math.exp(-hLv / EC.duration.curve))))}ms  ` +
      `Radius ${pR(dLv)}u</span><br>` +
      `ChainEarnings: ${s.current.chainPointsEarned > 0 ? Math.round(100 * s.current.chainPointsEarned / Math.max(1, s.current.totalEarned)) : 0}% of run total<br>` +
      `Best chain payout: ◆${fmt(s.current.bestChainPayout)}<br>`
  }

  debugOverlay.innerHTML =
    `<b>── DEBUG ──</b><br>` +
    `Balls: ${active} active / ${balls.length} total (${st.totalBallsPurchased} purchased)  |  Expanding: ${expanding}<br>` +
    `Chain now: ${chainIndex} balls<br>` +
    `Last chain: ${st.stats.lastChainLength} balls / ◆${fmt(st.stats.lastChainCoins)}<br>` +
    `Best chain: ${st.stats.bestChainLength} balls<br>` +
    `Total chains: ${st.stats.totalChains}<br>` +
    `Last kickstart: +${st.stats.lastKickstartBonus}<br>` +
    `<span style="color:#39ff14">Ball visual r: ${BALL_RADIUS}  ` +
    `collision r: ${BALL_COLLISION_RADIUS.toFixed(2)}  ` +
    `Lv0 expansion: 6.5 u  trigger dist: ${(6.5 + BALL_COLLISION_RADIUS).toFixed(1)} u</span><br>` +
    statLines
}


// ─── Intro transition ─────────────────────────────────────────────────────

function startIntroTransition() {
  introCompleting = true
  introTransTimer = 0
  introTransScale = 1

  const r = BALL_RADIUS
  for (const b of balls) {
    // Bring any respawning/done balls back as idle so all 20 are visible to shake
    if (b.state === 'respawning' || b.state === 'done') {
      b.state = 'idle'
      b.x = r + Math.random() * (VIRTUAL_W - r * 2)
      b.y = r + Math.random() * (VIRTUAL_H - r * 2)
      b.curRadius = 0; b.expTimer = 0
    } else if (isExplosivelyActive(b)) {
      b.state = 'idle'; b.curRadius = 0; b.expTimer = 0
    }
    // Store the shake origin so Phase 0 can oscillate balls around it
    b.rumbleX = b.x
    b.rumbleY = b.y
  }

  currentChain        = null
  introBirthPopPlayed = false
  document.body.classList.add('intro-completing')
  playRumble()
  playIntroBuildup()
}

function updateIntroTransition(dt) {
  introTransTimer += dt
  const cx = arenaW / 2, cy = arenaH / 2

  if (introTransTimer < INTRO_RUMBLE_DURATION) {
    // ── Phase 0: Rumble — balls shake around their stored origins ──────────
    introTransScale = 1
    const t        = introTransTimer / INTRO_RUMBLE_DURATION
    const shakeAmp = 0.6 + t * 2.2   // grows from subtle to noticeable
    for (const b of balls) {
      const ox = b.rumbleX ?? b.x
      const oy = b.rumbleY ?? b.y
      b.x = ox + Math.sin(introTransTimer * 0.023 + b.id * 1.73) * shakeAmp
      b.y = oy + Math.cos(introTransTimer * 0.019 + b.id * 2.31) * shakeAmp
      b.x = Math.max(BALL_RADIUS, Math.min(arenaW - BALL_RADIUS, b.x))
      b.y = Math.max(BALL_RADIUS, Math.min(arenaH - BALL_RADIUS, b.y))
    }

  } else if (introTransTimer < INTRO_RUMBLE_DURATION + INTRO_SUCK_DURATION) {
    // ── Phase 1: Suck — balls spiral into a growing bright attractor ───────
    // introTransScale stays 1; the attractor drawn on top hides them visually
    introTransScale = 1
    const t = (introTransTimer - INTRO_RUMBLE_DURATION) / INTRO_SUCK_DURATION

    for (const b of balls) {
      b.state = 'idle'; b.curRadius = 0; b.expTimer = 0

      const dx   = cx - b.x
      const dy   = cy - b.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01
      const nx   = dx / dist, ny = dy / dist

      const pull  = (0.06 + t * 0.28) * Math.min(dt, 50) / 16
      const swirl = 0.04  * (1 - t * 0.9) * Math.min(dt, 50) / 16

      b.x += nx * pull * dist + (-ny) * swirl * dist
      b.y += ny * pull * dist +  (nx) * swirl * dist
      b.x = Math.max(0, Math.min(arenaW, b.x))
      b.y = Math.max(0, Math.min(arenaH, b.y))
    }

  } else {
    // ── Phase 2: Birth — intro balls hidden; proto-sphere materialises ─────
    introTransScale = 0
    const elapsed = introTransTimer - INTRO_RUMBLE_DURATION - INTRO_SUCK_DURATION
    // T_SHAKE = 0.52 matches the threshold in drawIntroTransition() where the
    // shaking dot collapses and the explosion ring begins.
    if (!introBirthPopPlayed && elapsed >= 0.52 * INTRO_BIRTH_DURATION) {
      introBirthPopPlayed = true
      playBirthPop()
    }
    const end = INTRO_RUMBLE_DURATION + INTRO_SUCK_DURATION + INTRO_BIRTH_DURATION
    if (introTransTimer >= end) finishIntro()
  }
}

// Called in virtual-coord space (inside ctx.save / ctx.scale block).
// Three phases: rumble (glow auras + shake), suck (bright attractor absorbs balls),
// birth (proto-sphere contracts → dot shakes → burst → ball forms).
function drawIntroTransition() {
  const cx = arenaW / 2, cy = arenaH / 2

  if (introTransTimer < INTRO_RUMBLE_DURATION) {
    // ── Phase 0: Rumble ────────────────────────────────────────────────────
    // White glow aura behind each ball; subtle edge vignette builds up.
    const t = introTransTimer / INTRO_RUMBLE_DURATION

    for (const b of balls) {
      const glowR = b.baseRadius * 4.5
      const alpha = 0.15 + t * 0.55
      const gGrad = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, glowR)
      gGrad.addColorStop(0,    `rgba(255,255,255,${alpha})`)
      gGrad.addColorStop(0.45, `rgba(200,225,255,${alpha * 0.35})`)
      gGrad.addColorStop(1,    'rgba(255,255,255,0)')
      ctx.save()
      ctx.beginPath(); ctx.arc(b.x, b.y, glowR, 0, Math.PI * 2)
      ctx.fillStyle = gGrad; ctx.fill()
      ctx.restore()
    }

    // Edge vignette builds slowly — keeps focus on the shaking field
    const vGrad = ctx.createRadialGradient(cx, cy, arenaW * 0.28, cx, cy, arenaW * 0.9)
    vGrad.addColorStop(0, 'rgba(0,0,0,0)')
    vGrad.addColorStop(1, `rgba(0,0,0,${t * 0.35})`)
    ctx.fillStyle = vGrad
    ctx.fillRect(0, 0, arenaW, arenaH)

  } else if (introTransTimer < INTRO_RUMBLE_DURATION + INTRO_SUCK_DURATION) {
    // ── Phase 1: Suck ──────────────────────────────────────────────────────
    // Bright white attractor at centre grows from r=2 → r=15, drawn ON TOP of
    // balls so they visually "disappear into the light" rather than just shrinking.
    const t = (introTransTimer - INTRO_RUMBLE_DURATION) / INTRO_SUCK_DURATION

    const attractorR = 2 + t * 13          // 2 → 15 virtual units
    const glowR      = attractorR * 3.8

    // Outer soft radial glow
    const aGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowR)
    aGrad.addColorStop(0,    'rgba(255,255,255,1)')
    aGrad.addColorStop(0.18, `rgba(255,255,255,${0.92 - t * 0.25})`)
    aGrad.addColorStop(0.55, `rgba(200,230,255,${0.48 - t * 0.15})`)
    aGrad.addColorStop(1,    'rgba(66,212,255,0)')
    ctx.save()
    ctx.beginPath(); ctx.arc(cx, cy, glowR, 0, Math.PI * 2)
    ctx.fillStyle = aGrad; ctx.fill()

    // Solid bright core disc — hard edge that covers ball positions
    ctx.shadowColor = 'rgba(255,255,255,1)'
    ctx.shadowBlur  = 9 * gameScale
    ctx.beginPath(); ctx.arc(cx, cy, attractorR, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.restore()

    // Edge vignette — keeps the eye on the centre without obscuring ball motion
    const vGrad = ctx.createRadialGradient(cx, cy, arenaW * 0.30, cx, cy, arenaW * 0.88)
    vGrad.addColorStop(0, 'rgba(0,0,0,0)')
    vGrad.addColorStop(1, `rgba(0,0,0,${0.22 + t * 0.52})`)
    ctx.fillStyle = vGrad
    ctx.fillRect(0, 0, arenaW, arenaH)

  } else {
    // ── Phase 2: Birth ─────────────────────────────────────────────────────
    // introTransScale is 0 → intro balls are already invisible.
    // Proto-sphere starts at the attractor's final radius (15), contracts into a
    // tiny shaking dot, then bursts and the real ball grows in its place.
    const elapsed = introTransTimer - INTRO_RUMBLE_DURATION - INTRO_SUCK_DURATION
    const t       = Math.min(elapsed / INTRO_BIRTH_DURATION, 1)

    // Opaque background covers the now-gone intro balls
    ctx.fillStyle = 'rgba(0,0,0,0.96)'
    ctx.fillRect(0, 0, arenaW, arenaH)

    // Sub-phase thresholds (t ∈ 0–1)
    const T_CONTRACT = 0.18   // 0 → 0.18 : attractor (r=15) contracts to r=2.2
    const T_SHAKE    = 0.52   // 0.18 → 0.52 : tiny dot shakes & glows white
    const T_BURST    = 0.68   // 0.52 → 0.68 : explosion ring
                              // 0.68 → 1.0  : ball forms in colour

    if (t < T_CONTRACT) {
      // Sub-phase A: bright disc compresses — reads as "mass collapsing inward"
      const phase  = t / T_CONTRACT
      const eased  = 1 - Math.pow(1 - phase, 2)
      const protoR = 15 - eased * 12.8    // 15 → 2.2

      ctx.save()
      const gGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, protoR * 4.5)
      gGrad.addColorStop(0,    'rgba(255,255,255,1)')
      gGrad.addColorStop(0.28, 'rgba(255,255,255,0.75)')
      gGrad.addColorStop(0.62, 'rgba(180,230,255,0.30)')
      gGrad.addColorStop(1,    'rgba(66,212,255,0)')
      ctx.beginPath(); ctx.arc(cx, cy, protoR * 4.5, 0, Math.PI * 2)
      ctx.fillStyle = gGrad; ctx.fill()

      ctx.shadowColor = 'rgba(255,255,255,1)'
      ctx.shadowBlur  = 11 * gameScale
      ctx.beginPath(); ctx.arc(cx, cy, Math.max(0.5, protoR), 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'; ctx.fill()
      ctx.restore()

    } else if (t < T_SHAKE) {
      // Sub-phase B: tiny glowing dot shakes violently before the burst
      const phase    = (t - T_CONTRACT) / (T_SHAKE - T_CONTRACT)
      const pulseR   = 2.0 + Math.sin(elapsed * 0.078) * 0.85
      const shakeAmp = 1.2 + phase * 3.0
      const sx = cx + Math.sin(elapsed * 0.063) * shakeAmp
                    + Math.sin(elapsed * 0.111) * shakeAmp * 0.6
      const sy = cy + Math.cos(elapsed * 0.079) * shakeAmp
                    + Math.cos(elapsed * 0.137) * shakeAmp * 0.6

      ctx.save()
      // Outer soft aura
      const gGrad = ctx.createRadialGradient(sx, sy, 0, sx, sy, pulseR * 7)
      gGrad.addColorStop(0,    'rgba(255,255,255,0.95)')
      gGrad.addColorStop(0.35, 'rgba(200,230,255,0.45)')
      gGrad.addColorStop(1,    'rgba(66,212,255,0)')
      ctx.beginPath(); ctx.arc(sx, sy, pulseR * 7, 0, Math.PI * 2)
      ctx.fillStyle = gGrad; ctx.fill()

      // Hard bright core
      ctx.shadowColor = 'rgba(255,255,255,1)'
      ctx.shadowBlur  = 9 * gameScale
      ctx.beginPath(); ctx.arc(sx, sy, Math.max(0.4, pulseR), 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'; ctx.fill()
      ctx.restore()

    } else if (t < T_BURST) {
      // Sub-phase C: explosion ring radiates outward
      const phase = (t - T_SHAKE) / (T_BURST - T_SHAKE)
      const ringR = phase * 38
      const alpha = 1 - phase

      ctx.save()
      // Central flash fades
      ctx.fillStyle = `rgba(255,255,255,${alpha * 0.5})`
      ctx.beginPath(); ctx.arc(cx, cy, ringR * 0.42, 0, Math.PI * 2)
      ctx.fill()
      // Expanding ring
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`
      ctx.lineWidth   = (1 - phase) * 4
      ctx.shadowColor = `rgba(255,255,255,${alpha})`
      ctx.shadowBlur  = 8 * gameScale
      ctx.beginPath(); ctx.arc(cx, cy, ringR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()

    } else {
      // Sub-phase D: the real ball grows in at the centre
      const phase = (t - T_BURST) / (1 - T_BURST)
      const eased = 1 - Math.pow(1 - phase, 2)   // ease-out
      const color = COLOR_HEX.violet
      const ballR = BALL_RADIUS * eased

      if (ballR > 0) {
        ctx.save()
        ctx.globalAlpha = Math.min(1, phase * 2)
        ctx.shadowColor = color
        ctx.shadowBlur  = 6 * gameScale
        const bGrad = ctx.createRadialGradient(
          cx - ballR * 0.3, cy - ballR * 0.3, 0, cx, cy, ballR)
        bGrad.addColorStop(0, lighten(color))
        bGrad.addColorStop(1, color)
        ctx.beginPath(); ctx.arc(cx, cy, ballR, 0, Math.PI * 2)
        ctx.fillStyle = bGrad; ctx.fill()
        ctx.restore()
      }
    }
  }
}

function finishIntro() {
  // Lock out any double-call
  if (!introMode && !introCompleting) return

  introMode            = false
  introReadyToComplete = false
  introCompleting      = false
  introTweening        = true   // pin ball to world centre while scale lerps in
  introTransTimer      = 0
  introTransScale      = 1
  introCoins           = 0

  // Persist the completion flag so the intro never replays
  setIntroComplete()

  // Restore UI — remove intro classes and expand the panel.
  document.body.classList.remove('intro-active', 'intro-completing')
  // Panel stays closed at intro end — player opens it when ready
  calcUnits()

  // Let the loop lerp carry currentArenaScale from the intro value down to the
  // game value — no snap so the zoom animates smoothly instead of jumping.
  // Compute the target arena dims so the first ball is placed at the destination
  // centre (safely inside bounds as the world shrinks around it).
  const st = getState()
  const targetScale  = getArenaScale(effectiveBallCount(st))
  const targetArenaW = VIRTUAL_W * targetScale
  const targetArenaH = gamePlayH * targetScale

  // Rebuild the playfield. Place the first ball at the target centre so it
  // appears to emerge from the spiral and stays in bounds during the tween.
  balls = []
  let isFirstBall = true
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    for (let i = 0; i < (bkt?.ballsOwned ?? 0); i++) {
      const b = makeBall(colorKey)
      if (isFirstBall) { b.x = targetArenaW / 2; b.y = targetArenaH / 2; isFirstBall = false }
      balls.push(b)
    }
  }
  currentChain = null
  wasBoardActiveSinceLastKickstart = false
  particles.length  = 0
  tapCircles.length = 0
  refillInputLock   = 0

  buildShop()
  updateHUD()
  updateRoundHUD()
}

// ─── First-ball cue: logic ────────────────────────────────────────────────

function checkFirstBallCue() {
  if (fbCueState !== 'idle') return
  if (introMode) return
  if (isShopOpen()) return  // don't fire while store is open
  const st = getState()
  if (st.firstBallCueShown) return
  if (st.totalBallsPurchased !== 1) return   // only for the very first extra ball
  if (st.coins < 100) return                  // full animation fires only at 100+ coins
  fbCueState = 'waiting'
  fbCueTimer = 0
}

function cancelFirstBallCue() {
  if (fbCueState === 'idle' || fbCueState === 'done') return
  fbCueState     = 'done'
  fbCueParticles = []
  ballBuyTarget().classList.remove('qb-btn-cue-pulse')
  setFirstBallCueShown()
}

function resetFirstBallCue() {
  // Dev-reset only — clears state without marking firstBallCueShown
  fbCueState     = 'idle'
  fbCueTimer     = 0
  fbCuePhase     = 0
  fbCuePhaseT    = 0
  fbCueParticles = []
  ballBuyTarget().classList.remove('qb-btn-cue-pulse')
}

function updateFirstBallCue(dt) {
  if (fbCueState === 'idle' || fbCueState === 'done') return
  fbCueTimer += dt

  if (fbCueState === 'waiting') {
    if (fbCueTimer >= FB_WAIT_MS) {
      fbCueState  = 'active'
      fbCuePhase  = 0
      fbCuePhaseT = 0
      fbCueTimer  = 0
    }
    return
  }

  // ── Active: advance phase timer ───────────────────────────────────────
  fbCuePhaseT += dt
  const dtS = dt / 1000

  // Advance particles
  for (let i = fbCueParticles.length - 1; i >= 0; i--) {
    const p = fbCueParticles[i]
    p.life -= p.decay * dtS
    if (p.life <= 0) { fbCueParticles.splice(i, 1); continue }
    if (p.type === 'coin') {
      // Magnetic pull toward the +BALL button center
      const rect = ballBuyTarget().getBoundingClientRect()
      const tx   = rect.left + rect.width  * 0.5
      const ty   = rect.top  + rect.height * 0.5
      const dx   = tx - p.x, dy = ty - p.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 1
      const pull = 0.18 + (1 - p.life) * 0.35
      p.vx += (dx / dist) * pull
      p.vy += (dy / dist) * pull
      p.vx *= 0.93; p.vy *= 0.93
    } else {
      p.vx *= 0.88; p.vy *= 0.88
    }
    p.x += p.vx; p.y += p.vy
  }

  // Phase 0 → 1: spawn coin particles from playfield center toward button
  if (fbCuePhase === 0 && fbCuePhaseT >= FB_PULSE_MS) {
    fbCuePhase  = 1
    fbCuePhaseT = 0
    const cx   = gameOffsetX + boardScreenW * 0.5
    const cy   = gameOffsetY + boardScreenH * 0.5
    const rect = ballBuyTarget().getBoundingClientRect()
    const tx   = rect.left + rect.width  * 0.5
    const ty   = rect.top  + rect.height * 0.5
    const bdx  = tx - cx, bdy = ty - cy
    const bd   = Math.sqrt(bdx * bdx + bdy * bdy) || 1
    const px   = -bdy / bd, py = bdx / bd   // perpendicular unit vector
    for (let i = 0; i < 8; i++) {
      const scatter = (i - 3.5) * 7
      const spd     = 2.0 + Math.random() * 0.8
      fbCueParticles.push({
        x:     cx + px * scatter * 0.3 + (Math.random() - 0.5) * 10,
        y:     cy + py * scatter * 0.3 + (Math.random() - 0.5) * 10,
        vx:    bdx / bd * spd + px * scatter * 0.04,
        vy:    bdy / bd * spd + py * scatter * 0.04,
        life:  1.0,
        decay: 0.20 + Math.random() * 0.10,
        r:     3.5 + Math.random() * 1.5,
        type:  'coin',
      })
    }
    ballBuyTarget().classList.add('qb-btn-cue-pulse')
  }

  // Phase 1 → 2
  if (fbCuePhase === 1 && fbCuePhaseT >= FB_FLY_MS) {
    fbCuePhase  = 2
    fbCuePhaseT = 0
  }

  // Phase 2 → 3: canvas drawing done, leave only button CSS pulse
  if (fbCuePhase === 2 && fbCuePhaseT >= FB_TRAIL_MS) {
    fbCuePhase     = 3
    fbCuePhaseT    = 0
    fbCueParticles = []
  }
}

// ─── First-ball cue: drawing (screen-space, after ctx.restore()) ──────────

function fbRoundRect(x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.arcTo(x + w, y,     x + w, y + r,     r)
  ctx.lineTo(x + w, y + h - r)
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r)
  ctx.lineTo(x + r, y + h)
  ctx.arcTo(x,     y + h, x,     y + h - r, r)
  ctx.lineTo(x, y + r)
  ctx.arcTo(x,     y,     x + r, y,         r)
  ctx.closePath()
}

function drawFirstBallCue() {
  if (fbCueState !== 'active') return
  const now = performance.now()

  // ── Phase 0: expanding gold ring at last pop position ─────────────────
  if (fbCuePhase === 0) {
    const t  = Math.min(fbCuePhaseT / FB_PULSE_MS, 1)
    const [sx, sy] = virtToScreen(fbLastPopVX / currentArenaScale, fbLastPopVY / currentArenaScale)
    for (let ring = 0; ring < 2; ring++) {
      const rt    = ring === 0 ? t : Math.max(0, t - 0.18)
      const ringR = rt * 52
      const alpha = (1 - rt) * (ring === 0 ? 0.88 : 0.50)
      if (ringR <= 0 || alpha <= 0) continue
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.strokeStyle = '#ffe500'
      ctx.lineWidth   = (1 - rt) * 4 + 0.5
      ctx.shadowColor = 'rgba(255,229,0,0.95)'
      ctx.shadowBlur  = 22
      ctx.beginPath()
      ctx.arc(sx, sy, ringR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
  }

  // ── Coin ◆ particles (phases 1 and 2) ────────────────────────────────
  for (const p of fbCueParticles) {
    const a = Math.max(0, p.life)
    const r = Math.max(0.5, p.r * (0.4 + p.life * 0.6))
    ctx.save()
    ctx.globalAlpha = a
    ctx.fillStyle   = '#ffe500'
    ctx.shadowColor = 'rgba(255,229,0,0.95)'
    ctx.shadowBlur  = r * 3
    ctx.beginPath()
    ctx.moveTo(p.x,         p.y - r * 1.5)
    ctx.lineTo(p.x + r,     p.y)
    ctx.lineTo(p.x,         p.y + r * 1.5)
    ctx.lineTo(p.x - r,     p.y)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  // ── Callout ghost + dashed trail (phases 1 and 2) ─────────────────────
  if (fbCuePhase === 1 || fbCuePhase === 2) {
    const tIn   = fbCuePhase === 1 ? Math.min(1, fbCuePhaseT / 350) : 1
    const tOut  = fbCuePhase === 2 ? fbCuePhaseT / FB_TRAIL_MS : 0
    const alpha = tIn * (1 - tOut * 0.8)
    if (alpha <= 0.01) return

    const rect = ballBuyTarget().getBoundingClientRect()
    const tx   = rect.left + rect.width  * 0.5
    const ty   = rect.top  + rect.height * 0.5
    // Callout appears in the lower-middle of the playfield
    const cx   = gameOffsetX + boardScreenW * 0.5
    const cy   = gameOffsetY + boardScreenH * 0.58
    const pw   = 90, ph = 38, pr = 10

    // ── Callout pill ───────────────────────────────────────────────────
    const pulse = 1 + Math.sin(now * 0.005) * 0.055
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.translate(cx, cy)
    ctx.scale(pulse, pulse)
    ctx.translate(-cx, -cy)
    ctx.shadowColor = 'rgba(255,229,0,0.95)'
    ctx.shadowBlur  = 24
    ctx.fillStyle   = 'rgba(12, 10, 2, 0.92)'
    fbRoundRect(cx - pw * 0.5, cy - ph * 0.5, pw, ph, pr)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,229,102,0.88)'
    ctx.lineWidth   = 1.5
    ctx.stroke()
    ctx.shadowBlur  = 6
    ctx.fillStyle   = '#ffe500'
    ctx.font        = 'bold 12px Orbitron, monospace'
    ctx.textAlign   = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('◆  + BALL', cx, cy)
    ctx.restore()

    // ── Dashed marching trail from callout bottom to button ────────────
    const marchOffset = -(now * 0.08) % 12
    const trailStartY = cy + ph * 0.5 + 6
    // Control point bows the trail inward
    const cpx = cx * 0.6 + tx * 0.4
    const cpy = trailStartY * 0.45 + ty * 0.55

    ctx.save()
    ctx.globalAlpha    = alpha * 0.72
    ctx.strokeStyle    = '#ffe500'
    ctx.lineWidth      = 1.8
    ctx.shadowColor    = 'rgba(255,229,0,0.70)'
    ctx.shadowBlur     = 8
    ctx.setLineDash([7, 5])
    ctx.lineDashOffset = marchOffset
    ctx.beginPath()
    ctx.moveTo(cx, trailStartY)
    ctx.quadraticCurveTo(cpx, cpy, tx, ty - rect.height * 0.5 - 2)
    ctx.stroke()
    ctx.setLineDash([])

    // Arrowhead pointing at button
    const arrAngle = Math.atan2(ty - cpy, tx - cpx)
    ctx.globalAlpha = alpha * 0.92
    ctx.shadowBlur  = 10
    ctx.fillStyle   = '#ffe500'
    ctx.beginPath()
    ctx.moveTo(tx,     ty - rect.height * 0.5 - 2)
    ctx.lineTo(tx - 9 * Math.cos(arrAngle - 0.42), ty - rect.height * 0.5 - 2 - 9 * Math.sin(arrAngle - 0.42))
    ctx.lineTo(tx - 9 * Math.cos(arrAngle + 0.42), ty - rect.height * 0.5 - 2 - 9 * Math.sin(arrAngle + 0.42))
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }
}

// ─── Quick-buy helpers ────────────────────────────────────────────────────

const COLOR_SHORT = {
  violet: 'Vlt', blue: 'Blu',
  green: 'Grn', yellow: 'Ylw', orange: 'Org', red: 'Red',
}

const UPGRADE_TYPE_LABEL = {
  value: 'Value', speed: 'Speed', diameter: 'Size', duration: 'Hold',
  // chainPower omitted — prestige relic unlock only
}

const UPGRADE_TYPE_ICON = {
  value: '✦', speed: '⚡', diameter: '◉', duration: '⏳',
}

// Per-type accent colors for icon squares — distinct from ball colors
const UPGRADE_TYPE_COLOR = {
  value:    '#ffe500',  // gold   — earns more coins
  speed:    '#38bdf8',  // sky    — fast & energetic
  diameter: '#c084fc',  // violet — grows bigger
  duration: '#fb923c',  // orange — burns time
}

// Reason label shown on the Suggested button.
function sugReason(upgradeType, marginalGain) {
  if (marginalGain >= 0.20) return 'Big gain'
  return {
    value:    'More coins',
    speed:    'Reach more',
    diameter: 'Wider catch',
    duration: 'Longer chain',
  }[upgradeType] ?? 'Upgrade'
}

// Returns { color, upgradeType, cost } for the cheapest upgrade across all
// color buckets that own at least one ball.
function findCheapestColorUpgrade(st) {
  const cycle = getColorOrderProgress(st).cycle
  let best = null
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    if (!bkt || bkt.ballsOwned === 0) continue
    for (const upgradeType of ['value', 'speed', 'diameter', 'duration']) {
      const level = bkt[upgradeType + 'Level'] ?? 0
      const cost  = colorUpgradeCost(upgradeType, level, cycle, colorKey)
      if (!best || cost < best.cost) best = { color: colorKey, upgradeType, cost }
    }
  }
  return best
}

// ── Suggested upgrade ────────────────────────────────────────────────────
// Scores every color × stat buy by how much it raises the expected payout of
// one tap for THIS build, per coin. Uses the same stat pipeline as the balls on
// the board (relic-adjusted levels, relic stat effects, special-ball mults).
//
// Chain model (blasts stay where they popped):
//  - A held blast catches balls in its own area, plus balls that run INTO it
//    while it is held: swept area ≈ π(r+b)² + 2(r+b) · v̄ · hold, where v̄ is the
//    average speed of the other balls. So Size, Hold and Speed multiply.
//  - Branching R = density × mean catch area. Expected chain length is the
//    subcritical 1/(1−R) or the percolating share of the board, whichever is larger.
//  - Payout ≈ length × mean ball value × (1 + chain multiplier), with relic chain bonuses.
function ballStatsFor(st, colorKey, ballType, fx) {
  const bkt   = relicBucket(st, colorKey)
  const stats = applyRelicStats(statsFromBucket(bkt), colorKey, st, bkt)
  stats.speed *= fx.speedMult; stats.maxRadius *= fx.radiusMult; stats.holdMs *= fx.durationMult
  const def = ballType !== 'normal' ? SpecialBallDefs[ballType] : null
  if (def) {
    if (def.speedMult)    stats.speed     *= def.speedMult
    if (def.radiusMult)   stats.maxRadius *= def.radiusMult
    if (def.durationMult) stats.holdMs    *= def.durationMult
    if (def.growMs)       stats.growMs     = def.growMs
  }
  return stats
}

function expectedTapPayout(st) {
  const fx = relicFx()
  const balls = []
  for (const c of COLOR_ORDER) {
    const bkt = st.colorBuckets[c]
    if (!bkt) continue
    const n = bkt.ballsOwned ?? 0
    if (n > 0) { const s = ballStatsFor(st, c, 'normal', fx); for (let i = 0; i < n; i++) balls.push(s) }
    for (const t of bkt.specialBalls ?? []) balls.push(ballStatsFor(st, c, t, fx))
  }
  const N = balls.length
  if (N < 2) return 0
  const scale = getArenaScale(N)
  const area  = VIRTUAL_W * VIRTUAL_H * scale * scale
  const vBar  = balls.reduce((a, b) => a + b.speed, 0) / N * 0.06   // world units per ms (speed is per 60 fps frame)
  let catchSum = 0, valueSum = 0
  for (const b of balls) {
    const r = b.maxRadius + BALL_RADIUS
    const live = b.holdMs + 0.5 * (b.growMs + b.shrinkMs)
    catchSum += Math.PI * r * r + 2 * r * vBar * live
    valueSum += b.value
  }
  const R = (N - 1) / area * (catchSum / N)
  // Share of the board a chain reaches once it percolates: x = 1 − e^(−R·x).
  let x = 0
  if (R > 1) { x = 0.5; for (let i = 0; i < 30; i++) x = 1 - Math.exp(-R * x) }
  const sub = R < 1 ? 1 / (1 - R) : N
  const L   = Math.max(1, Math.min(N, Math.max(sub, N * x)))
  const base  = L * (valueSum / N)
  const Lr    = Math.round(L)
  const mult  = getChainMultiplier(Lr)
  const bonus = relicChainBonus(st.relics, Lr, mult > 0 ? base * mult : 0)
  return base + bonus
}

// How strongly the ring prefers the most-invested color (2 = up to 3× score).
const SUGGEST_COMMIT_BONUS = 2.0

// Returns { color, upgradeType, cost, score, marginalGain } for the best upgrade.
// Falls back to the best-scoring one overall when nothing is affordable.
function findSuggestedColorUpgrade(st) {
  const cycle = getColorOrderProgress(st).cycle
  const now   = expectedTapPayout(st)
  let bestAffordable = null, bestAny = null
  // Nudge toward committing: colors with more balls and upgrade levels already in
  // them get a bonus, so the ring builds a main color instead of spreading evenly.
  const invest = c => {
    const b = st.colorBuckets[c] ?? {}
    return (b.ballsOwned ?? 0) + (b.specialBalls?.length ?? 0)
      + 1.5 * ((b.valueLevel ?? 0) + (b.diameterLevel ?? 0) + (b.durationLevel ?? 0) + (b.speedLevel ?? 0))
  }
  const topInvest = Math.max(1, ...COLOR_ORDER.map(invest))
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    if (!bkt || ((bkt.ballsOwned ?? 0) === 0 && !(bkt.specialBalls?.length))) continue
    const commit = 1 + SUGGEST_COMMIT_BONUS * (invest(colorKey) / topInvest) ** 2
    for (const upgradeType of ['value', 'diameter', 'duration', 'speed']) {
      const level = bkt[upgradeType + 'Level'] ?? 0
      const cost  = colorUpgradeCost(upgradeType, level, cycle, colorKey)
      const next  = { ...st, colorBuckets: { ...st.colorBuckets, [colorKey]: { ...bkt, [upgradeType + 'Level']: level + 1 } } }
      const gain  = expectedTapPayout(next) - now
      const score = commit * gain / Math.max(1, cost)
      const cand  = { color: colorKey, upgradeType, cost, score, marginalGain: now > 0 ? gain / now : 0 }
      if (cost <= st.coins && (!bestAffordable || score > bestAffordable.score)) bestAffordable = cand
      if (!bestAny || score > bestAny.score) bestAny = cand
    }
  }
  return bestAffordable ?? bestAny
}

// Short confirmation toast, centred over the board.
function spawnQbToast(text) {
  const el = document.createElement('div')
  el.className   = 'qb-toast'
  el.textContent = text
  el.style.left  = `${Math.round(gameOffsetX + boardScreenW / 2)}px`
  el.style.top   = `${Math.round(gameOffsetY + boardScreenH * 0.12)}px`
  document.body.appendChild(el)
  el.addEventListener('animationend', () => el.remove(), { once: true })
}

// Cache for findSuggestedColorUpgrade.
// Recalculated only when: (a) coins drop — a purchase was made, or
// (b) explicitly dirtied via invalidateUpgradeSuggestion() — called at end
// of each chain/clear after bonuses land so newly-affordable upgrades appear.
let _qbSugCache     = null   // null = must recalculate
let _qbSugCoinCache = -1     // last coin value the cache was computed at

function invalidateUpgradeSuggestion() { _qbSugCache = null }

// Previous rendered state — skip style/text writes when value is unchanged.
let _qbPrevBallColor = ''
let _qbPrevBallCost  = ''
let _qbPrevSugKey    = ''
let _shopCoinsShown  = -1

// The "buy next ball" button the player can see: in the dock on wide screens,
// in the bottom action bar on phones. The first-ball cue points at it.
function ballBuyTarget() {
  return (isDocked() && shopBody.querySelector('.next-ball .vb')) || qbBallBtn
}

// ── Purchases (shared by the dock, the phone sheet and the between-round store) ──
function buyNextBall() {
  const colorKey = devFreeUpgradesEnabled ? devFreeUnlockNextBall() : tryPurchaseNextBall()
  if (!colorKey) return null
  addBallForColor(colorKey)
  cancelFirstBallCue()
  if (!devFreeUpgradesEnabled) { const st = getState(); onBallPurchased(st.totalBallsPurchased, balls.length, st.coins) }
  invalidateUpgradeSuggestion()
  spawnQbToast(`${colorName(colorKey)} ball added`)
  return colorKey
}

function buyColorUpgrade(colorKey, type) {
  const oldR = type === 'diameter' ? getDerivedBallStats(getState(), colorKey).maxRadius : 0
  const ok   = devFreeUpgradesEnabled ? devFreeColorUpgrade(colorKey, type) : tryPurchaseColorUpgrade(colorKey, type)
  if (!ok) return false
  syncColorBalls(colorKey)
  if (type === 'diameter') spawnRadiusGhost(colorKey, oldR)
  if (!devFreeUpgradesEnabled) { const st = getState(); onColorUpgrade(colorKey, type, st.colorBuckets[colorKey]?.[type + 'Level'] ?? 0, balls.length, st.coins) }
  invalidateUpgradeSuggestion()
  return true
}

function buyTapUpgrade(stat) {
  const ok = devFreeUpgradesEnabled ? devFreeUpgradeClick(stat) : tryUpgradeClick(stat)
  if (ok && !devFreeUpgradesEnabled) { const st = getState(); onTapUpgrade(stat, st.clicks[stat + 'Level'] ?? 0, balls.length, st.coins) }
  return ok
}

// Per-frame refresh of everything shop-related that depends on coins.
// Writes to the DOM only when a value changed.
function updateQuickBuy() {
  const st        = getState()
  const nextColor = getNextPurchaseColor(st)
  const ballCost  = nextBallCost(st)
  const free      = devFreeUpgradesEnabled

  // Phone action bar: next ball button
  const hex = COLOR_HEX[nextColor]
  if (hex !== _qbPrevBallColor) {
    qbBallIconEl.style.setProperty('--c', hex)
    qbBallLabelEl.textContent = colorName(nextColor)
    _qbPrevBallColor = hex
  }
  const costText = free ? 'Free' : fmt(ballCost)
  if (costText !== _qbPrevBallCost) { qbBallCostEl.textContent = costText; _qbPrevBallCost = costText }
  const canBall = free || st.coins >= ballCost
  qbBallBtn.disabled = !canBall
  qbBallBtn.classList.toggle('can', canBall)
  const cue = st.totalBallsPurchased === 1 && canBall && !st.firstBallCueShown
  ballBuyTarget().classList.toggle('qb-btn-cue-pulse', cue)

  // Suggested upgrade: recompute after a purchase (coins dropped) or when invalidated.
  if (_qbSugCache === null || st.coins < _qbSugCoinCache) {
    _qbSugCache     = findSuggestedColorUpgrade(st)
    _qbSugCoinCache = st.coins
  }
  const sugKey = _qbSugCache && (free || st.coins >= _qbSugCache.cost) ? `${_qbSugCache.color}-${_qbSugCache.upgradeType}` : ''
  if (sugKey !== _qbPrevSugKey) {
    markSuggestion(shopBody, sugKey ? _qbSugCache : null)
    _qbPrevSugKey = sugKey
  }

  // Dock / sheet: wallet and which rings are lit
  if (st.coins !== _shopCoinsShown) {
    _shopCoinsShown = st.coins
    dockCoinsEl.textContent = fmt(st.coins)
    refreshAffordability(shopBody, free ? Infinity : st.coins)
  }
  if (tbUpgradesBtn) tbUpgradesBtn.classList.toggle('panel-open-active', isShopOpen())
}

// ─── Stats mini panel ─────────────────────────────────────────────────────

function closeStatsMini() {
  if (!statsMiniOpen) return
  statsMiniOpen = false
  statsMini.classList.add('hidden')
}

function toggleStatsMini() {
  if (introMode) return
  statsMiniOpen = !statsMiniOpen
  statsMini.classList.toggle('hidden', !statsMiniOpen)
  hudCoinsBtn.classList.toggle('open', statsMiniOpen)
  if (statsMiniOpen) {
    // Position the panel just below the unified HUD (height varies by device)
    statsMini.style.top = (hudEl.getBoundingClientRect().bottom + 4) + 'px'
    updateStatsMini()
  }
}

function updateStatsMini() {
  const cur = getState().stats.current
  smtPopped.textContent = fmt(cur.ballsPopped)
  smtChain.textContent  = cur.biggestChain || '–'
  smtPayout.textContent = cur.bestChainPayout > 0 ? `◆${fmt(cur.bestChainPayout)}` : '–'
  smtEarned.textContent = `◆${fmt(cur.totalEarned)}`
}

// ─── Full stats screen ────────────────────────────────────────────────────

function openStatsScreen(tab) {
  statsActiveTab = tab ?? statsActiveTab
  statsScreen.classList.remove('hidden')
  closeStatsMini()
  // Close shop if open
  buildStatsScreen()
}

function buildStatsScreen() {
  // Update tab button states
  statsScreen.querySelectorAll('.stats-tab').forEach(t =>
    t.classList.toggle('active', t.dataset.tab === statsActiveTab))
  statsTabBody.innerHTML = ''
  const st = getState()
  if      (statsActiveTab === 'run')     buildStatsRunTab(st)
  else if (statsActiveTab === 'alltime') buildStatsAllTimeTab(st)
  else if (statsActiveTab === 'bycolor') buildStatsByColorTab(st)
}

function makeStatRow(label, value, cls = '') {
  const row  = document.createElement('div')
  row.className = 'stats-row'
  const lbl  = document.createElement('span')
  lbl.className = 'stats-row-lbl'; lbl.textContent = label
  const val  = document.createElement('span')
  val.className = 'stats-row-val' + (cls ? ` ${cls}` : ''); val.textContent = value
  row.appendChild(lbl); row.appendChild(val)
  return row
}

function makeStatsSection(title) {
  const sec   = document.createElement('div')
  sec.className = 'stats-section'

  const body  = document.createElement('div')
  body.className = 'stats-section-body'
  const inner = document.createElement('div')
  inner.className = 'stats-section-inner'
  body.appendChild(inner)

  if (title) {
    const hdr      = document.createElement('button')
    hdr.className  = 'stats-section-hdr'
    const titleEl  = document.createElement('span')
    titleEl.className = 'stats-section-title-text'
    titleEl.textContent = title
    const chevron  = document.createElement('span')
    chevron.className = 'stats-section-chevron'
    chevron.textContent = '▾'
    hdr.appendChild(titleEl)
    hdr.appendChild(chevron)
    hdr.addEventListener('click', () => {
      const collapsed = body.classList.toggle('stats-collapsed')
      chevron.style.transform = collapsed ? 'rotate(-90deg)' : ''
    })
    sec.appendChild(hdr)
  }

  sec.appendChild(body)
  // Proxy: rows appended to sec go into inner, not sec itself.
  // (statsTabBody.appendChild(sec) calls statsTabBody's method — unaffected.)
  sec.appendChild = (child) => inner.appendChild(child)
  return sec
}

function makeColorSection(colorKey) {
  const sec   = document.createElement('div')
  sec.className = 'stats-section'
  const hex   = COLOR_HEX[colorKey]
  const name  = colorKey.charAt(0).toUpperCase() + colorKey.slice(1)

  const body  = document.createElement('div')
  body.className = 'stats-section-body'
  const inner = document.createElement('div')
  inner.className = 'stats-section-inner'
  body.appendChild(inner)

  const hdr = document.createElement('button')
  hdr.className = 'stats-section-hdr stats-color-hdr'
  hdr.style.setProperty('--bc', hex)

  const orb = document.createElement('span')
  orb.className   = 'stats-color-orb'
  orb.style.background = lighten(hex)
  orb.style.border     = `2px solid ${hex}`
  orb.style.boxShadow  = `0 0 6px ${hex}, 0 0 12px ${hex}`

  const nameEl = document.createElement('span')
  nameEl.className  = 'stats-color-name'
  nameEl.textContent = name
  nameEl.style.color = hex

  const chevron = document.createElement('span')
  chevron.className = 'stats-section-chevron'
  chevron.textContent = '▾'

  hdr.appendChild(orb)
  hdr.appendChild(nameEl)
  hdr.appendChild(chevron)
  hdr.addEventListener('click', () => {
    const collapsed = body.classList.toggle('stats-collapsed')
    chevron.style.transform = collapsed ? 'rotate(-90deg)' : ''
  })

  sec.appendChild(hdr)
  sec.appendChild(body)
  sec.appendChild = (child) => inner.appendChild(child)
  return sec
}

function buildStatsRunTab(st) {
  const cur     = st.stats.current
  const elapsed = Date.now() - (cur.startedAt ?? Date.now())
  const mins    = Math.floor(elapsed / 60000)
  const secs    = Math.floor((elapsed % 60000) / 1000)
  const timeStr = `${mins}m ${String(secs).padStart(2, '0')}s`

  const sec1 = makeStatsSection('This Run')
  sec1.appendChild(makeStatRow('Time',          timeStr))
  sec1.appendChild(makeStatRow('Coins Earned',  `◆ ${fmt(cur.totalEarned)}`,  'stats-val-gold'))
  sec1.appendChild(makeStatRow('Balls Popped',  fmt(cur.ballsPopped),          'stats-val-cyan'))
  sec1.appendChild(makeStatRow('Manual Clicks', fmt(cur.manualClicks),         'stats-val-cyan'))
  sec1.appendChild(makeStatRow('Chains',        fmt(cur.chainsTriggered),      'stats-val-cyan'))
  statsTabBody.appendChild(sec1)

  const sec2 = makeStatsSection('Chain Records')
  sec2.appendChild(makeStatRow('Biggest Chain', cur.biggestChain || '–',
                               cur.biggestChain ? 'stats-val-green' : ''))
  sec2.appendChild(makeStatRow('Best Payout',
                               cur.bestChainPayout > 0 ? `◆ ${fmt(cur.bestChainPayout)}` : '–',
                               cur.bestChainPayout > 0 ? 'stats-val-gold' : ''))
  statsTabBody.appendChild(sec2)

  const sec3 = makeStatsSection('Income Split')
  const total      = cur.totalEarned || 1
  const manualPct  = Math.round(cur.manualPointsEarned  / total * 100)
  const chainPct   = Math.round(cur.chainPointsEarned   / total * 100)
  sec3.appendChild(makeStatRow('Manual Points', `◆ ${fmt(cur.manualPointsEarned)} (${manualPct}%)`, 'stats-val-gold'))
  sec3.appendChild(makeStatRow('Chain Points',  `◆ ${fmt(cur.chainPointsEarned)} (${chainPct}%)`,   'stats-val-gold'))
  statsTabBody.appendChild(sec3)

  const sec4 = makeStatsSection('Purchases')
  sec4.appendChild(makeStatRow('Balls Bought',    fmt(cur.ballsPurchased),    'stats-val-cyan'))
  sec4.appendChild(makeStatRow('Upgrades Bought', fmt(cur.upgradesPurchased), 'stats-val-cyan'))
  statsTabBody.appendChild(sec4)
}

function buildStatsAllTimeTab(st) {
  const at = st.stats.allTime

  const sec1 = makeStatsSection('All-Time')
  sec1.appendChild(makeStatRow('Total Earned',  `◆ ${fmt(at.totalEarned)}`,    'stats-val-gold'))
  sec1.appendChild(makeStatRow('Peak Wallet',   `◆ ${fmt(at.highestCurrency)}`, 'stats-val-gold'))
  sec1.appendChild(makeStatRow('Balls Popped',  fmt(at.ballsPopped),            'stats-val-cyan'))
  sec1.appendChild(makeStatRow('Manual Clicks', fmt(at.manualClicks),           'stats-val-cyan'))
  sec1.appendChild(makeStatRow('Chains',        fmt(at.chainsTriggered),        'stats-val-cyan'))
  statsTabBody.appendChild(sec1)

  const sec2 = makeStatsSection('Records')
  sec2.appendChild(makeStatRow('Longest Chain',
                               at.biggestChain || '–',
                               at.biggestChain ? 'stats-val-green' : ''))
  sec2.appendChild(makeStatRow('Best Chain Payout',
                               at.bestChainPayout > 0 ? `◆ ${fmt(at.bestChainPayout)}` : '–',
                               at.bestChainPayout > 0 ? 'stats-val-gold' : ''))
  statsTabBody.appendChild(sec2)

  const sec3 = makeStatsSection('Career')
  sec3.appendChild(makeStatRow('Prestiges',          fmt(at.totalPrestiges),    'stats-val-green'))
  sec3.appendChild(makeStatRow('Balls Purchased',    fmt(at.ballsPurchased),    'stats-val-cyan'))
  sec3.appendChild(makeStatRow('Upgrades Purchased', fmt(at.upgradesPurchased), 'stats-val-cyan'))
  statsTabBody.appendChild(sec3)

  // Chain-length histogram — top entries sorted by length descending
  const byLen   = st.stats.chainsByLength ?? {}
  const entries = Object.entries(byLen)
    .map(([k, v]) => ({ len: parseInt(k), count: v }))
    .filter(e => e.len >= 2)
    .sort((a, b) => b.len - a.len)
    .slice(0, 8)
  if (entries.length > 0) {
    const sec4 = makeStatsSection('Chain Lengths')
    for (const { len, count } of entries)
      sec4.appendChild(makeStatRow(`${len}-chain`, `× ${fmt(count)}`, 'stats-val-green'))
    statsTabBody.appendChild(sec4)
  }
}

function buildStatsByColorTab(st) {
  const byColor = st.stats.byColor ?? {}
  let hadContent = false
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    if (!bkt || bkt.ballsOwned === 0) continue
    hadContent = true
    const cs = { ...{ ballsPopped: 0, ballsPurchased: 0, upgradesPurchased: 0, totalEarned: 0 }, ...(byColor[colorKey] ?? {}) }

    const sec = makeColorSection(colorKey)
    sec.appendChild(makeStatRow('Balls Popped',    fmt(cs.ballsPopped),        'stats-val-cyan'))
    sec.appendChild(makeStatRow('Earned',          `◆ ${fmt(cs.totalEarned)}`, 'stats-val-gold'))
    sec.appendChild(makeStatRow('Balls Bought',    fmt(cs.ballsPurchased),     'stats-val-cyan'))
    sec.appendChild(makeStatRow('Upgrades Bought', fmt(cs.upgradesPurchased),  'stats-val-cyan'))
    statsTabBody.appendChild(sec)
  }
  if (!hadContent) {
    const msg = document.createElement('p')
    msg.className = 'stats-empty-msg'
    msg.textContent = 'No color data yet.'
    statsTabBody.appendChild(msg)
  }
}

// ─── Shop UI ──────────────────────────────────────────────────────────────

// ─── Upgrades dock / phone sheet ─────────────────────────────────────────

function buildShop() {
  hideTip()
  shopBody.innerHTML = ''
  const st   = getState()
  const free = devFreeUpgradesEnabled
  const coinsNow = () => getState().coins
  const rebuild = () => { buildShop(); updateHUD() }

  // Next ball
  {
    const nextColor = getNextPurchaseColor(st)
    const cost      = nextBallCost(st)
    const row = document.createElement('div')
    row.className = 'next-ball brk'
    row.style.setProperty('--k', COLOR_HEX[nextColor])
    row.innerHTML = `<span class="orb" style="--c:${COLOR_HEX[nextColor]}"></span>
      <span class="t"><span class="lbl">Next ball</span><b>${colorName(nextColor)}</b></span>`
    const btn = document.createElement('button')
    btn.className = 'vb brk'
    btn.dataset.cost = free ? 0 : cost
    btn.setAttribute('data-nav', 'true')
    btn.innerHTML = `Buy <span class="money">${free ? 'Free' : fmt(cost)}</span>`
    attachArmedHold(btn, 'ball-buy', () => { if (buyNextBall()) rebuild() },
      () => free || getState().coins >= nextBallCost(getState()))
    row.appendChild(btn)
    shopBody.appendChild(row)
  }

  // Color × stat wires
  if (_qbSugCache === null) { _qbSugCache = findSuggestedColorUpgrade(st); _qbSugCoinCache = st.coins }
  const sug = _qbSugCache && (free || st.coins >= _qbSugCache.cost) ? _qbSugCache : null
  _qbPrevSugKey = sug ? `${sug.color}-${sug.upgradeType}` : ''
  renderUpgradeGrid(shopBody, {
    st, getState, avail: coinsNow, free, suggestion: sug,
    onBuy: (colorKey, type) => { if (buyColorUpgrade(colorKey, type)) rebuild() },
  })

  // Tap upgrades
  renderTapGrid(shopBody, {
    st, getState, avail: coinsNow, free,
    onBuy: stat => { if (buyTapUpgrade(stat)) rebuild() },
  })

  // Relics
  const rh = document.createElement('div')
  rh.className = 'lbl sec'
  rh.textContent = 'Relics'
  shopBody.appendChild(rh)
  renderRelicStrip(shopBody, st.relics ?? [])

  _shopCoinsShown = st.coins
  dockCoinsEl.textContent = fmt(st.coins)
  refreshAffordability(shopBody, free ? Infinity : st.coins)
}

// ─── Input ────────────────────────────────────────────────────────────────
function screenToWorld(sx, sy) {
  // screen → virtual → world (virtual = world / arenaScale, so world = virtual * arenaScale)
  const ux = (sx - gameOffsetX) / gameScale, uy = (sy - gameOffsetY) / gameScale
  // Portrait board: virtual x runs down the screen, virtual y runs right-to-left.
  const vx = boardRotated ? uy : ux
  const vy = boardRotated ? VIRTUAL_H - ux : uy
  return [vx * currentArenaScale, vy * currentArenaScale]
}

canvas.addEventListener('contextmenu', e => e.preventDefault())
canvas.addEventListener('pointerdown', e => {
  if (e.button === 2) { fastForwardHeld = true; e.preventDefault(); return }
}, true)
function _ffRelease(e) {
  if (e.button === 2 || e.buttons === 0) fastForwardHeld = false
}
window.addEventListener('pointerup', _ffRelease)
window.addEventListener('pointercancel', _ffRelease)
window.addEventListener('blur', () => { fastForwardHeld = false })
canvas.addEventListener('pointerdown', e => {
  if (!e.isPrimary) return    // ignore secondary touch points (pinch, etc.)
  if (e.button === 2) return   // right button = fast-forward, never a shot
  e.preventDefault()
  if (introCompleting || introTweening) return // no input during transition or zoom tween

  // Block while a tap circle is active, any ball is still animated, or a chain
  // is open. The currentChain check catches the brief window between the last
  // shrink finishing and endChain() running — prevents a queued tap from
  // counting as a fresh shot before the chain is fully resolved.
  if (tapCircles.length >= MAX_TAP_CLICKS || balls.some(isExplosivelyActive) || currentChain || refillInputLock > 0) return
  // Block taps when round clicks are exhausted (or round is over)
  if (!introMode && getRoundState().clicksLeft <= 0) return
  try { getAudio() } catch (_) {}
  const [vx, vy] = screenToWorld(e.clientX, e.clientY)
  triggerAtPoint(vx, vy)
})

// ─── Shop / Dev panel events ──────────────────────────────────────────────

// isShopOpen: true when the slide-over panel is visible.
// Wide screens: the dock is always open. Phones: a sheet toggled from the action bar.
function isShopOpen() { return isDocked() || shopPanel.classList.contains('panel-open') }

function setSheetOpen(open) {
  shopPanel.classList.toggle('panel-open', open)
  shopScrim.classList.toggle('hidden', !open || isDocked())
  if (tbUpgradesBtn) tbUpgradesBtn.classList.toggle('panel-open-active', open)
}

function toggleShop() {
  if (introMode || isDocked()) return
  const opening = !shopPanel.classList.contains('panel-open')
  setSheetOpen(opening)
  if (opening) {
    buildShop()
    closeStatsMini()
    statsScreen.classList.add('hidden')
  } else {
    cancelArmedHold(); hideTip()
  }
  updateQuickBuy()
}

_dockMQ.addEventListener?.('change', () => {
  setSheetOpen(false)
  calcUnits()
  if (!introMode) buildShop()
})

// ─── Stats panel events ───────────────────────────────────────────────────

hudCoinsBtn.addEventListener('click', () => toggleStatsMini())
statsFullBtn.addEventListener('click', () => openStatsScreen('run'))
statsScreenClose.addEventListener('click', () => statsScreen.classList.add('hidden'))

statsScreen.querySelectorAll('.stats-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    statsActiveTab = tab.dataset.tab
    buildStatsScreen()
  })
})

shopClose.addEventListener('click', () => toggleShop())
shopScrim.addEventListener('click', () => toggleShop())
shopPanel.addEventListener('pointerdown', e => e.stopPropagation())

// Phone action bar
qbBar.addEventListener('pointerdown', e => e.stopPropagation())
attachArmedHold(qbBallBtn, 'qb-ball',
  () => { if (buyNextBall()) { updateHUD(); if (isShopOpen()) buildShop() } },
  () => devFreeUpgradesEnabled || getState().coins >= nextBallCost(getState()))

// (qb-store button removed — panel toggle is #shop-close)

devToggle.addEventListener('click', () => {
  devPanel.classList.toggle('hidden')
  if (!devPanel.classList.contains('hidden')) {
    // Show run seed whenever panel opens so it's easy to copy/share
    const seedEl = document.getElementById('dev-run-seed')
    if (seedEl) seedEl.textContent = formatSeed(getState().runSeed)
  }
})
devClose.addEventListener('click',  () => devPanel.classList.add('hidden'))

devAddCoinsBtn.addEventListener('click', () => {
  devAddCoins(1000)
  updateHUD()
  if (isShopOpen()) buildShop()
})

devPrestigeBtn.addEventListener('click', () => {
  devAddPrestige()
  updateHUD()
  if (isShopOpen()) buildShop()
})

devFreeUpgradesBtn.addEventListener('click', () => {
  devFreeUpgradesEnabled = !devFreeUpgradesEnabled
  devFreeUpgradesBtn.classList.toggle('dev-btn-active', devFreeUpgradesEnabled)
  devFreeUpgradesBtn.textContent = devFreeUpgradesEnabled
    ? '✦ Free Upgrades ON'
    : '✦ Free Upgrades'
  updateHUD()
  if (isShopOpen()) buildShop()
})

devResetBtn.addEventListener('click', () => {
  const st = devReset()
  balls = []
  currentChain  = null
  autoUpgradeTimer = 0
  wasBoardActiveSinceLastKickstart = false
  particles.length  = 0
  tapCircles.length = 0
  resetFirstBallCue()

  // Full reset always restores intro mode (introComplete is false in default state)
  introMode            = !st.introComplete
  introCoins           = 0
  introReadyToComplete = false
  introCompleting      = false
  introTweening        = false
  introTransTimer      = 0
  introTransScale      = 1

  currentArenaScale = getArenaScale(introMode ? INTRO_BALL_COUNT : effectiveBallCount(st))
  arenaW = VIRTUAL_W * currentArenaScale
  arenaH = gamePlayH * currentArenaScale

  if (introMode) {
    for (let i = 0; i < INTRO_BALL_COUNT; i++) balls.push(makeIntroBall(i))
    document.body.classList.add('intro-active')
    // Panel stays closed during intro (it uses transform: translateX default)
  } else {
    for (const colorKey of COLOR_ORDER) {
      const bkt = st.colorBuckets[colorKey]
      for (let i = 0; i < (bkt?.ballsOwned ?? 0); i++) balls.push(makeBall(colorKey))
    }
    document.body.classList.remove('intro-active')
    if (isShopOpen()) buildShop()
  }

  devPanel.classList.add('hidden')
  updateHUD()
  if (!introMode) updateRoundHUD()
})

devResetIntroBtn.addEventListener('click', () => {
  devResetIntro()   // sets introComplete = false in save; real game state unchanged
  balls = []
  currentChain = null
  wasBoardActiveSinceLastKickstart = false
  particles.length  = 0
  tapCircles.length = 0
  refillInputLock   = 0
  introMode            = true
  introCoins           = 0
  introReadyToComplete = false
  introCompleting      = false
  introTweening        = false
  introTransTimer      = 0
  introTransScale      = 1
  currentArenaScale = getArenaScale(INTRO_BALL_COUNT)
  arenaW = VIRTUAL_W * currentArenaScale
  arenaH = gamePlayH * currentArenaScale
  for (let i = 0; i < INTRO_BALL_COUNT; i++) balls.push(makeIntroBall(i))
  document.body.classList.add('intro-active')
  setSheetOpen(false)
  devPanel.classList.add('hidden')
  updateHUD()
})

document.getElementById('dev-export-telemetry')?.addEventListener('click', () => {
  window.__crTelemetry?.download()
})

const _devAnalyticsStatus = document.getElementById('dev-analytics-status')

function _updateAnalyticsStatus() {
  const optedOut = analyticsIsOptedOut()
  if (analyticsIsLocalhost) {
    _devAnalyticsStatus.textContent = '📊 Analytics: localhost — OFF'
    _devAnalyticsStatus.style.color = 'rgba(255,255,255,0.3)'
    devIgnoreDeviceBtn.disabled = true
    devIgnoreDeviceBtn.textContent = '🚫 Ignore Device'
  } else if (optedOut) {
    _devAnalyticsStatus.textContent = '📊 Analytics: opted out'
    _devAnalyticsStatus.style.color = 'rgba(255,120,100,0.85)'
    devIgnoreDeviceBtn.disabled = false
    devIgnoreDeviceBtn.textContent = '✓ Device Ignored'
    devIgnoreDeviceBtn.classList.add('dev-btn-active')
  } else {
    _devAnalyticsStatus.textContent = '📊 Analytics: active'
    _devAnalyticsStatus.style.color = 'rgba(100,220,140,0.85)'
    devIgnoreDeviceBtn.disabled = false
    devIgnoreDeviceBtn.textContent = '🚫 Ignore Device'
    devIgnoreDeviceBtn.classList.remove('dev-btn-active')
  }
}
_updateAnalyticsStatus()

devIgnoreDeviceBtn.addEventListener('click', () => {
  if (analyticsIsOptedOut()) {
    analyticsOptIn()
  } else {
    analyticsOptOut()
  }
  _updateAnalyticsStatus()
  // Persist preference to PlayFab so it survives localStorage clears
  PlayFab.saveAnalyticsOptOut(analyticsIsOptedOut()).catch(() => {})
})

// ─── Dev feel-tuning sliders ──────────────────────────────────────────────
// Sliders read GameConfig / EconomyConstants at open time, then mutate them
// live so every new ball and every existing ball reflects the change immediately.
// _feelDefaults captures the balance.live.json values before any slider touch.

const _feelDefaults = {
  growDuration:  GameConfig.growDuration,
  holdDuration:  EconomyConstants.duration.baseMs,
  shrinkDuration: GameConfig.shrinkDuration,
  baseSpeed:     EconomyConstants.speed.base,
}

function _syncFeelSliders() {
  devGrowSlider.value     = GameConfig.growDuration
  devGrowVal.textContent  = GameConfig.growDuration
  devHoldSlider.value     = EconomyConstants.duration.baseMs
  devHoldVal.textContent  = EconomyConstants.duration.baseMs
  devShrinkSlider.value   = GameConfig.shrinkDuration
  devShrinkVal.textContent = GameConfig.shrinkDuration
  devSpeedSlider.value    = EconomyConstants.speed.base
  devSpeedVal.textContent = EconomyConstants.speed.base.toFixed(2)
}
_syncFeelSliders()

devFeelHdr.addEventListener('click', () => {
  const nowHidden = devFeelBody.classList.toggle('hidden')
  devFeelHdr.innerHTML = nowHidden
    ? '&#9881; Feel &#9658;'
    : '&#9881; Feel &#9660;'
  if (!nowHidden) _syncFeelSliders()   // re-read values each open
})

devGrowSlider.addEventListener('input', () => {
  const v = +devGrowSlider.value
  devGrowVal.textContent = v
  GameConfig.growDuration = v
  for (const b of balls) b.growMs = v
})

devHoldSlider.addEventListener('input', () => {
  const v = +devHoldSlider.value
  devHoldVal.textContent = v
  EconomyConstants.duration.baseMs = v
  const st = getState()
  for (const b of balls) {
    if (b.colorKey) b.holdMs = getDerivedBallStats(st, b.colorKey).holdMs
  }
})

devShrinkSlider.addEventListener('input', () => {
  const v = +devShrinkSlider.value
  devShrinkVal.textContent = v
  GameConfig.shrinkDuration = v
  for (const b of balls) b.shrinkMs = v
})

devSpeedSlider.addEventListener('input', () => {
  const v = +devSpeedSlider.value
  devSpeedVal.textContent = v.toFixed(2)
  const oldBase = EconomyConstants.speed.base
  const ratio   = oldBase > 0 ? v / oldBase : 1
  EconomyConstants.speed.base = v
  GameConfig.baseSpeed = v
  for (const b of balls) { b.vx *= ratio; b.vy *= ratio }
})

devFeelResetBtn.addEventListener('click', () => {
  // Restore grow
  GameConfig.growDuration = _feelDefaults.growDuration
  for (const b of balls) b.growMs = _feelDefaults.growDuration
  // Restore shrink
  GameConfig.shrinkDuration = _feelDefaults.shrinkDuration
  for (const b of balls) b.shrinkMs = _feelDefaults.shrinkDuration
  // Restore hold
  EconomyConstants.duration.baseMs = _feelDefaults.holdDuration
  const st = getState()
  for (const b of balls) {
    if (b.colorKey) b.holdMs = getDerivedBallStats(st, b.colorKey).holdMs
  }
  // Restore speed
  const ratio = EconomyConstants.speed.base > 0
    ? _feelDefaults.baseSpeed / EconomyConstants.speed.base : 1
  EconomyConstants.speed.base = _feelDefaults.baseSpeed
  GameConfig.baseSpeed = _feelDefaults.baseSpeed
  for (const b of balls) { b.vx *= ratio; b.vy *= ratio }
  // Re-sync slider UI
  _syncFeelSliders()
})

// ─── Round / run system ───────────────────────────────────────────────────

// Cached values — skip DOM writes when nothing changed (called every frame).
let _prevClicks = -1, _prevRefreshes = -1, _prevGoal = -1, _prevRoundNum = -1
let _prevGoalMet = null

function updateRoundHUD() {
  const rd = getRoundState()
  const st = getState()

  if (rd.clicksLeft !== _prevClicks) {
    const total = Math.max(RoundConfig.clicksPerRound, rd.clicksLeft)
    hudTapsEl.innerHTML = Array.from({ length: total }, (_, i) => `<i${i < rd.clicksLeft ? '' : ' class="used"'}></i>`).join('')
    hudTapsEl.classList.toggle('last-one', rd.clicksLeft === 1)
    hudTapsEl.setAttribute('aria-label', `${rd.clicksLeft} taps left`)
    _prevClicks = rd.clicksLeft
  }
  if (rd.refreshesLeft !== _prevRefreshes) {
    hudRefreshesEl.textContent = rd.refreshesLeft
    btnRefresh.classList.toggle('last-one', rd.refreshesLeft === 1)
    btnRefresh.disabled = rd.refreshesLeft <= 0
    _prevRefreshes = rd.refreshesLeft
  }
  if (rd.goal   !== _prevGoal)     { hudGoalMaxEl.textContent  = fmt(rd.goal); _prevGoal = rd.goal }
  if (rd.number !== _prevRoundNum) { hudRoundNumEl.textContent = rd.number;    _prevRoundNum = rd.number }

  const goalMet = st.coins >= rd.goal
  if (goalMet !== _prevGoalMet) {
    hudCoinsBtn.classList.toggle('goal-met', goalMet)
    btnEndRound.classList.toggle('goal-met', goalMet)
    btnEndRound.disabled = !goalMet
    _prevGoalMet = goalMet
  }
  const pct = rd.goal > 0 ? Math.min(100, st.coins / rd.goal * 100) : 0
  hudMeter.style.width = pct.toFixed(1) + '%'
}

function doManualRefresh() {
  if (introMode) return                          // button must not fire during intro
  if (getRoundState().clicksLeft <= 0) return    // round is ending; board must stay empty
  const rd = getRoundState()
  if (rd.refreshesLeft <= 0) return
  if (refillInputLock > 0) return
  setRoundState({ refreshesLeft: rd.refreshesLeft - 1 })
  cyclePlayerStarts       = 0
  cycleTriggerOccurrences = 0
  cycleBaseEarned         = 0
  wasBoardActiveSinceLastKickstart = false
  // Re-seed the RNG so each refresh board is deterministic for this (round, refreshIndex) pair.
  _refreshIndex++
  rng = seededRng(deriveRefreshSeed(_currentRoundSeed, _refreshIndex))
  refillAllOwnedBalls()
  updateRoundHUD()
}

function endRoundEarly() {
  // Guard: only callable when goal is met and round is still live.
  if (introMode) return
  const rd = getRoundState()
  if (rd.clicksLeft <= 0) return      // already ending
  const st = getState()
  if (st.coins < rd.goal) return      // goal not yet met — shouldn't happen via button but defensive

  // Zero out remaining clicks so no further taps register.
  setRoundState({ clicksLeft: 0 })
  updateRoundHUD()

  if (currentChain) {
    // A chain is still resolving — let endChain() do the force-shrink when it fires.
    _pendingRoundEnd = true
  } else {
    // No active chain — force-shrink any idle balls now and proceed to the
    // same deferred-end path as the regular "clicks exhausted" flow.
    // _forceShrankBalls stays false: the player chose to bank early, not clear
    // the board, so there's no spurious clear bonus to suppress.
    for (const b of balls) {
      if (b.state === 'idle') {
        b.state     = 'shrinking'
        b.expTimer  = 0
        b.curRadius = b.maxRadius
      }
    }
    _waitingForRoundEnd = true
  }
}

// ─── Between-round store ──────────────────────────────────────────────────

/**
 * Build and show the roguelite between-round store.
 * Generates seeded card selection and renders the grid of buy options.
 */
function buildBetweenStore() {
  const st = getState()
  const rd = getRoundState()

  // ── Generate seeded card selection ────────────────────────────────────
  // Use a store-specific sub-RNG derived from the round seed so board layout RNG is unaffected.
  const storeRng = seededRng(deriveRoundSeed(st.runSeed, rd.number + 0x8000))

  // Build list of unowned (color, ballType) combinations for ball offers
  const allBallCombos = []
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey] ?? {}
    // Economy v2: duplicates allowed; each extra copy of a type costs more (see v2SpecialCost)
    for (const bt of Object.keys(SpecialBallDefs)) allBallCombos.push({ colorKey, ballType: bt })
  }
  // Shuffle and pick 2 ball offers
  for (let i = allBallCombos.length - 1; i > 0; i--) {
    const j = Math.floor(storeRng() * (i + 1));
    [allBallCombos[i], allBallCombos[j]] = [allBallCombos[j], allBallCombos[i]]
  }
  const ballOffers = allBallCombos.slice(0, 2)

  // Build list of available relic offers (exclude sold-out non-stackables)
  const currentRelics = st.relics ?? []
  const availRelics = Object.values(RelicDefs).filter(rd2 => {
    const stackCount = currentRelics.filter(r => r === rd2.id).length
    if (!rd2.stackable && stackCount >= 1) return false
    if (rd2.maxStack && stackCount >= rd2.maxStack) return false
    return true
  })
  // Pick 2 relic offers by rarity (see relicTierOdds): roll a tier per slot, then a
  // relic of that tier; if none is left in that tier, fall back to the next lower one.
  const relicOffers = []
  const _pool = [...availRelics]
  for (let slot = 0; slot < 2 && _pool.length; slot++) {
    const odds = relicTierOdds(rd.number)
    let roll = storeRng(), tierIdx = 0
    for (; tierIdx < RELIC_TIERS.length - 1; tierIdx++) { roll -= odds[RELIC_TIERS[tierIdx]]; if (roll < 0) break }
    let pick = null
    for (let t = tierIdx; t < RELIC_TIERS.length && !pick; t++) {
      const inTier = _pool.filter(r => (r.rarity ?? 'common') === RELIC_TIERS[t])
      if (inTier.length) pick = inTier[Math.floor(storeRng() * inTier.length)]
    }
    if (!pick) pick = _pool[Math.floor(storeRng() * _pool.length)]
    relicOffers.push(pick); _pool.splice(_pool.indexOf(pick), 1)
  }

  // Economy v2 store prices: indexed to the round goal so the shop keeps pace with
  // the run (one currency); special balls ×1.6 per copy of that type already owned.
  const v2Goal = () => getRoundState().goal || 300
  const v2RelicCost = relic => Math.ceil(Math.max(relic.cost, 0.35 * v2Goal()))
  const v2SpecialCost = (def) => {
    let copies = 0
    for (const c of COLOR_ORDER) copies += (getState().colorBuckets[c]?.specialBalls ?? []).filter(t => t === def.id).length
    return Math.ceil(Math.max(def.cost, 0.45 * v2Goal()) * Math.pow(1.6, copies))
  }

  // Track purchased items this visit (so cards can go to sold state)
  const purchasedBalls  = new Set()
  const purchasedRelics = new Set()  // index-based for stackables

  // ── Render the store ──────────────────────────────────────────────────
  const esc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
  const RARITY_K = { common: 'var(--steel)', uncommon: 'var(--white)', rare: '#b44dff', legendary: 'var(--gold)' }

  function offerCard({ k, art, name, sub, up, down, cost, spendable, status, onBuy }) {
    const card = document.createElement('div')
    card.className = 'card brk' + (status ? ' sold' : '')
    card.style.setProperty('--k', k)
    const can = !status && spendable >= cost
    card.innerHTML = `<div class="art">${art}</div><div class="nm">${esc(name)}</div><div class="sub">${sub}</div>
      <div class="ds">${up ? `<span class="up">${esc(up)}</span>` : ''}${down ? `<span class="dn">${esc(down)}</span>` : ''}</div>
      <div class="foot"><span class="num money">${fmt(cost)}</span></div>`
    const btn = document.createElement('button')
    btn.className = 'vb brk' + (can ? ' can' : '')
    btn.disabled = !can
    btn.setAttribute('data-nav', 'true')
    btn.textContent = status ?? (can ? 'Buy' : 'Need ◆' + fmt(cost - spendable))
    if (can) btn.addEventListener('click', onBuy)
    card.querySelector('.foot').appendChild(btn)
    return card
  }

  function renderStore() {
    hideTip()
    const goalAmt   = getRoundState().goal
    const spendable = Math.max(0, getState().coins - goalAmt)
    bstoreCoinVal.textContent = fmt(spendable)
    bstoreGrid.innerHTML = ''

    const cards = document.createElement('div')
    cards.className = 'cards'

    // Special balls
    ballOffers.forEach((offer, idx) => {
      const { colorKey, ballType } = offer
      const def  = SpecialBallDefs[ballType]
      const hex  = COLOR_HEX[colorKey]
      const up = [], down = []
      const stat = (label, m) => { if (m == null || m === 1) return; (m > 1 ? up : down).push(`${label} ×${m}`) }
      stat('Size', def.radiusMult); stat('Hold', def.durationMult); stat('Speed', def.speedMult)
      if (def.growMs) up.push(`pops open in ${def.growMs} ms`)
      if (def.drift)  up.push('keeps moving after it pops')
      cards.appendChild(offerCard({
        k: hex,
        art: `<span class="orb orb--big" style="--c:${hex}"></span><span class="art-icon">${esc(def.icon)}</span>`,
        name: def.name,
        sub: `<span class="lbl" style="color:${hex}">${colorName(colorKey)}</span>`,
        up: up.join(' · '), down: down.join(' · '),
        cost: v2SpecialCost(def), spendable,
        status: purchasedBalls.has(idx) ? 'Bought' : null,
        onBuy: () => { if (buySpecialBall(colorKey, ballType, v2SpecialCost(def))) { purchasedBalls.add(idx); _relicFx = null; renderStore() } },
      }))
    })

    // Relics
    relicOffers.forEach((relic, idx) => {
      const r = rarityOf(relic)
      const stackCount = (getState().relics ?? []).filter(x => x === relic.id).length
      const atMax = !!(relic.maxStack && stackCount >= relic.maxStack)
      const { up, down } = relicParts(relic.desc)
      cards.appendChild(offerCard({
        k: RARITY_K[r],
        art: `<span class="spin3d">${relicSvg(relic, 96)}</span>`,
        name: relic.name,
        sub: `<span class="rar ${r}">[ ${r} ]</span>${stackCount > 0 ? ` <span class="lbl">owned ${stackCount}${relic.maxStack ? '/' + relic.maxStack : ''}</span>` : ''}`,
        up, down,
        cost: v2RelicCost(relic), spendable,
        status: purchasedRelics.has(idx) ? 'Bought' : atMax ? 'Max' : null,
        onBuy: () => { if (buyRelic(relic.id, v2RelicCost(relic))) { purchasedRelics.add(idx); _relicFx = null; renderStore() } },
      }))
    })
    bstoreGrid.appendChild(cards)

    // Burn a ball
    {
      const burnCost      = getBurnCost()
      const canAffordBurn = spendable >= burnCost
      const targets = []
      for (const colorKey of COLOR_ORDER) {
        const bkt = getState().colorBuckets[colorKey] ?? {}
        if ((bkt.ballsOwned ?? 0) > 0) targets.push({ colorKey, ballType: null })
        for (const bt of (bkt.specialBalls ?? [])) targets.push({ colorKey, ballType: bt })
      }
      const row = document.createElement('div')
      row.className = 'burn brk'
      row.style.setProperty('--k', 'var(--bad)')
      row.innerHTML = `<div class="what"><b class="o">Burn a ball</b><span>Remove one. The next ball gets cheaper.</span></div><div class="targets"></div>`
      const tWrap = row.querySelector('.targets')
      const confirm = document.createElement('button')
      confirm.className = 'vb brk danger'
      confirm.disabled = true
      confirm.setAttribute('data-nav', 'true')
      confirm.innerHTML = `Pick a ball <span class="money">${fmt(burnCost)}</span>`
      let sel = -1
      targets.forEach((t, i) => {
        const b = document.createElement('button')
        b.className = 'tg'
        b.setAttribute('data-nav', 'true')
        const special = t.ballType ? ` ${esc(SpecialBallDefs[t.ballType]?.icon ?? '')} ${esc(SpecialBallDefs[t.ballType]?.name ?? t.ballType)}` : ''
        b.innerHTML = `<span class="orb" style="--c:${COLOR_HEX[t.colorKey]}"></span>${colorName(t.colorKey)}${special}`
        b.addEventListener('click', () => {
          tWrap.querySelectorAll('.tg').forEach(x => x.classList.remove('selected', 'brk'))
          b.classList.add('selected', 'brk')
          sel = i
          confirm.disabled = !canAffordBurn
          confirm.classList.toggle('can', canAffordBurn)
          confirm.innerHTML = canAffordBurn
            ? `Burn ${colorName(t.colorKey)}${special} <span class="money">${fmt(burnCost)}</span>`
            : `Need <span class="money">${fmt(burnCost - spendable)}</span>`
        })
        tWrap.appendChild(b)
      })
      confirm.addEventListener('click', () => {
        if (sel < 0) return
        const { colorKey, ballType } = targets[sel]
        if (burnBall(colorKey, ballType)) { _relicFx = null; renderStore() }
      })
      row.appendChild(confirm)
      bstoreGrid.appendChild(row)
    }

    // Your build: same wires as in the round; spending here comes out of "to spend".
    bstoreBuild.innerHTML = ''
    const st = getState()
    const nBalls = COLOR_ORDER.reduce((n, c) => n + (st.colorBuckets[c]?.ballsOwned ?? 0) + (st.colorBuckets[c]?.specialBalls?.length ?? 0), 0)
    const head = document.createElement('div')
    head.className = 'dock-head'
    head.innerHTML = `<h2 class="o">Your build</h2><span class="lbl">${nBalls} balls</span>`
    bstoreBuild.appendChild(head)
    const avail = () => Math.max(0, getState().coins - goalAmt)
    renderUpgradeGrid(bstoreBuild, {
      st, getState, avail, free: devFreeUpgradesEnabled, keyPrefix: 'store-',
      onBuy: (colorKey, type) => { if (avail() >= colorUpgradeCost(type, getState().colorBuckets[colorKey]?.[type + 'Level'] ?? 0, getColorOrderProgress(getState()).cycle, colorKey) && buyColorUpgrade(colorKey, type)) renderStore() },
    })
    renderTapGrid(bstoreBuild, {
      st, getState, avail, free: devFreeUpgradesEnabled, keyPrefix: 'store-',
      onBuy: stat => { if (avail() >= tapUpgradeCost(stat, getState().clicks[stat + 'Level'] ?? 0) && buyTapUpgrade(stat)) renderStore() },
    })
    const rl = document.createElement('div')
    rl.className = 'lbl sec'
    rl.textContent = 'Relics'
    bstoreBuild.appendChild(rl)
    renderRelicStrip(bstoreBuild, st.relics ?? [])
  }

  renderStore()
}

function openBetweenStore(rd, title) {
  const goalAmt = rd.goal
  bstoreTitle.textContent = title
  bstoreRoundEl.textContent = rd.isBoss ? `Act ${rd.actNumber}` : `Round ${rd.number}`
  bstoreNextGoalEl.textContent = fmt(getRoundGoal(rd.number + 1))
  bstoreContinue.innerHTML = `Start round ${rd.number + 1} &#8250;`
  setSheetOpen(false)
  betweenStore.classList.remove('hidden')
  setOverlayZone(betweenStore)
  buildBetweenStore()
  bstoreContinue.onclick = () => {
    hideTip()
    betweenStore.classList.add('hidden')
    setOverlayZone(null)
    advanceRound(Math.max(0, getState().coins - goalAmt))
    startRound()
  }
}

function showRoundModal({ title, kind, rows, button, onClick }) {
  const card = roundEndOverlay.querySelector('.reo-card')
  card.classList.toggle('reo-fail', kind === 'fail')
  card.classList.toggle('reo-win', kind !== 'fail')
  reoTitle.textContent = title
  reoBody.innerHTML = `<div class="ledger">${rows.map(([label, value, cls]) =>
    `<span class="lbl">${label}</span><span class="dots"></span><span class="${cls}">${value}</span>`).join('')}</div>`
  reoActions.innerHTML = ''
  const btn = document.createElement('button')
  btn.className = 'vb brk can'
  btn.setAttribute('data-nav', 'true')
  btn.innerHTML = button
  btn.onclick = onClick
  reoActions.appendChild(btn)
  roundEndOverlay.classList.remove('hidden')
  setOverlayZone(roundEndOverlay)
}

function endRound() {
  const st = getState()
  const rd = getRoundState()
  const passed = st.coins >= rd.goal
  setSheetOpen(false)
  hideTip()
  if (passed) {
    const carried = st.coins - rd.goal
    if (rd.isBoss) {
      bossRewardBody.innerHTML = `<div class="ledger"><span class="lbl">To spend</span><span class="dots"></span><span class="num money">${fmt(carried)}</span></div>`
      bossRewardOverlay.classList.remove('hidden')
      setOverlayZone(bossRewardOverlay)
      bossRewardContinue.onclick = () => {
        bossRewardOverlay.classList.add('hidden')
        openBetweenStore(rd, 'Act cleared')
      }
    } else {
      showRoundModal({
        title: `Round ${rd.number} cleared`, kind: 'win',
        rows: [
          ['Earned',     fmt(st.coins),        'v money'],
          ['Quota paid', '−' + fmt(rd.goal),   'v bad'],
          ['To spend',   fmt(carried),         'num money big'],
        ],
        button: 'Open shop &#8250;',
        onClick: () => { roundEndOverlay.classList.add('hidden'); openBetweenStore(rd, 'Cleared') },
      })
    }
  } else {
    setRoundState({ runOver: true })
    showRoundModal({
      title: 'Run over', kind: 'fail',
      rows: [
        ['Quota',    fmt(rd.goal),            'v money'],
        ['You had',  fmt(st.coins),           'v money'],
        ['Short by', fmt(rd.goal - st.coins), 'v bad'],
        ['Reached',  `Round ${rd.number}`,    'v'],
      ],
      button: '&#9654; New run',
      onClick: () => { roundEndOverlay.classList.add('hidden'); setOverlayZone(null); startNewRun(); startRound() },
    })
  }
}

function startRound() {
  // Hide all overlays
  roundEndOverlay.classList.add('hidden')
  bossRewardOverlay.classList.add('hidden')
  betweenStore.classList.add('hidden')

  // Reset "End Round" button to its hidden/spacer state.
  // Also invalidate the cached goalMet value so updateRoundHUD() re-evaluates
  // on the first frame of the new round (coins start at 0 or carry-over, never
  // already >= goal, so the button stays hidden on a normal round start).
  btnEndRound.classList.remove('goal-met')
  btnEndRound.disabled = true
  _prevGoalMet = null

  // Reset in-memory round counters
  _pendingRoundEnd            = false
  _waitingForRoundEnd         = false
  _forceShrankBalls           = false
  clearTimeout(_roundEndTimer); _roundEndTimer = null
  cyclePlayerStarts           = 0
  cycleTriggerOccurrences     = 0
  cycleBaseEarned             = 0
  chainShakeAmt               = 0
  wasBoardActiveSinceLastKickstart = false

  // Invalidate relic effect cache — relics may have changed in the store
  _relicFx = null

  // Seed the RNG for this round — all board layout randomness (spawn positions,
  // velocities, respawn positions) flows through rng() from here on.
  const st = getState()
  const rd = getRoundState()
  _currentRoundSeed = deriveRoundSeed(st.runSeed, rd.number)
  rng               = seededRng(_currentRoundSeed)
  _refreshIndex     = 0
  balls = []
  for (const colorKey of COLOR_ORDER) {
    const bkt = st.colorBuckets[colorKey]
    // Regular balls
    for (let i = 0; i < (bkt?.ballsOwned ?? 0); i++) balls.push(makeBall(colorKey))
    // Special balls
    for (const bt of (bkt?.specialBalls ?? [])) balls.push(makeBall(colorKey, bt))
  }
  refillAllOwnedBalls()

  buildShop()
  updateRoundHUD()
  updateHUD()
}

// Wire the refresh button
if (btnRefresh)  btnRefresh.addEventListener('click', doManualRefresh)
if (btnEndRound) btnEndRound.addEventListener('click', endRoundEarly)

// Wire the dev "New Run" button
const devNewRunBtn = document.getElementById('dev-new-run')
if (devNewRunBtn) devNewRunBtn.addEventListener('click', () => {
  startNewRun()
  startRound()
  devPanel.classList.add('hidden')
})

// ─── Keyboard shortcuts (dev) ─────────────────────────────────────────────
window.addEventListener('keydown', e => {
  if (e.target !== document.body && e.target !== canvas) return
  switch (e.key.toLowerCase()) {
    case 'd':                               // toggle debug overlay
      debugVisible = !debugVisible
      debugOverlay.classList.toggle('hidden', !debugVisible)
      break
    case ']':                               // add coins
      devAddCoins(500)
      updateHUD()
      if (isShopOpen()) buildShop()
      break
  }
})

// ─── Resize / layout re-measure ──────────────────────────────────────────
window.addEventListener('resize', () => calcUnits())

// On mobile, visualViewport fires when the address bar shows/hides or the
// soft keyboard appears — window.resize often doesn't cover these cases.
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => calcUnits())
}

// Re-measure once fonts are ready. calcUnits() runs at module load and
// inside init() before Orbitron has loaded (Google Fonts uses display=swap,
// so the browser lays out with a fallback font first). When Orbitron swaps
// in the HUD height changes, so we need a fresh measurement.
document.fonts.ready.then(() => calcUnits())

// Whenever the HUD or bar actually resize (font swap, content changes, etc.)
// recalculate immediately so the game field never overlaps either element.
// ResizeObserver is supported in all target browsers.
if (tbUpgradesBtn) tbUpgradesBtn.addEventListener('click', () => { toggleShop() })

if (typeof ResizeObserver !== 'undefined') {
  const _layoutObserver = new ResizeObserver(() => calcUnits())
  _layoutObserver.observe(topBarEl)
  if (qbBar) _layoutObserver.observe(qbBar)
  _layoutObserver.observe(shopPanel)
}

// ─── Boot ─────────────────────────────────────────────────────────────────
function init() {
  // Wire up the shared render state for particle/label modules.
  rs.ctx    = ctx
  rs.canvas = canvas
  rs.dpr    = _dpr

  const st = getState()
  introMode = !st.introComplete

  // Snap arena scale to the correct starting value (no lerp on fresh load)
  currentArenaScale = getArenaScale(introMode ? INTRO_BALL_COUNT : effectiveBallCount(st))
  arenaW = VIRTUAL_W * currentArenaScale
  arenaH = gamePlayH * currentArenaScale

  balls = []
  if (introMode) {
    // Power-preview: 20 fast balls, store hidden, no real-state mutation
    for (let i = 0; i < INTRO_BALL_COUNT; i++) balls.push(makeIntroBall(i))
    document.body.classList.add('intro-active')
  } else {
    for (const colorKey of COLOR_ORDER) {
      const bkt = st.colorBuckets[colorKey]
      for (let i = 0; i < (bkt?.ballsOwned ?? 0); i++) balls.push(makeBall(colorKey))
    }
  }

  // Re-run calcUnits now that round-hud is in the DOM so its height is
  // included in the top-reserved area calculation.
  calcUnits()
  if (!introMode) buildShop()
  updateHUD()
  updateRoundHUD()

  // If a previous run was left in a failed state, show the "New Run" screen.
  if (!introMode && getState().round?.runOver) {
    endRound()
  }

  // ── Gamepad ────────────────────────────────────────────────────────────
  initGamepad({
    virtualW:       VIRTUAL_W,
    virtualH:       VIRTUAL_H,
    onTap:          (x, y) => triggerAtPoint(x, y),
    onEndRound:     () => endRoundEarly(),
    onTogglePanel:  () => toggleShop(),
    onCloseOverlay: () => {
      // Close whatever top-level overlay is open
      if (!roundEndOverlay.classList.contains('hidden'))   roundEndOverlay.classList.add('hidden')
      if (!statsScreen.classList.contains('hidden'))       statsScreen.classList.add('hidden')
      if (!betweenStore.classList.contains('hidden'))      { /* handled by bstoreContinue click */ }
      closeStatsMini()
    },
  })

  lastTime = performance.now()
  requestAnimationFrame(loop)

  // ── Economy balance report (console only) ─────────────────────────────
  logBalanceReport()
}

function logBalanceReport() {
  const EC = EconomyConstants
  const p  = (lv, mb, cv) => +(1 + mb * (1 - Math.exp(-lv / cv))).toFixed(3)
  const lvs = [0, 1, 2, 5, 10, 20, 50]

  const statTable = (name, fn) =>
    lvs.map(lv => `  lv${lv.toString().padStart(2)}: ${fn(lv)}`).join('\n')

  const costTable = (baseCost, rate, cycle = 0) =>
    lvs.map(lv => `  lv${lv.toString().padStart(2)}: ◆${
      Math.ceil(baseCost * Math.pow(rate, lv) * Math.pow(EC.upgradeCost.cycleMult, cycle))
        .toLocaleString()}`).join('\n')

  console.groupCollapsed('⚡ Poppenheimer — Balance Report')

  console.log('── STAT MULTIPLIERS ──────────────────────────────────────')
  console.log('Value (coin/pop):')
  console.log(statTable('value', lv => `×${p(lv, EC.value.maxBonus, EC.value.curve)} → ◆${Math.round(EC.baseCoinValue * p(lv, EC.value.maxBonus, EC.value.curve))}`))
  console.log('Speed mult:')
  console.log(statTable('speed', lv => `×${p(lv, EC.speed.maxBonus, EC.speed.curve)}`))
  console.log('Hold duration (ms):')
  console.log(statTable('duration', lv => `${Math.round(EC.duration.baseMs * p(lv, EC.duration.maxBonus, EC.duration.curve))} ms`))
  console.log('Expansion radius (virtual units):')
  console.log(statTable('diameter', lv => {
    const { baseR, maxR, curve } = EC.diameter
    return `${(baseR + (maxR - baseR) * (1 - Math.exp(-lv / curve))).toFixed(1)} u`
  }))
  // chainPower removed from base game (prestige relic)

  console.log('── UPGRADE COSTS (cycle 0) ───────────────────────────────')
  for (const [type, cfg] of Object.entries(EC.upgradeCost)) {
    if (!cfg.baseCost) continue
    console.log(`${type} (base=${cfg.baseCost}, rate=${cfg.growthRate}):`)
    console.log(costTable(cfg.baseCost, cfg.growthRate, 0))
  }
  console.log('── UPGRADE COSTS (cycle 1, ×2.2) ────────────────────────')
  for (const [type, cfg] of Object.entries(EC.upgradeCost)) {
    if (!cfg.baseCost || type.startsWith('tap')) continue
    console.log(`${type}: ${lvs.map(lv => `lv${lv}=◆${Math.ceil(cfg.baseCost * Math.pow(cfg.growthRate, lv) * EC.upgradeCost.cycleMult).toLocaleString()}`).join('  ')}`)
  }

  console.log('── BALL COSTS ───────────────────────────────────────────')
  for (const n of [1,2,3,4,5,6,7,8,9,10,12,15,18]) {
    const cost = nextBallCost({ totalBallsPurchased: n })
    console.log(`  ball #${(n+1).toString().padStart(2)} (n=${n}): ◆${cost.toLocaleString()}`)
  }

  console.log('── CHAIN MULTIPLIERS ────────────────────────────────────')
  for (const len of [2,3,4,5,6,7,8,9,10,12,15,20]) {
    console.log(`  ${len}-chain: ×${getChainMultiplier(len)}`)
  }

  console.groupEnd()
}

init()

// ─── PlayFab: login + cloud restore ───────────────────────────────────────
//
// Runs entirely async after the game is already running on local state.
// If the cloud save is more advanced than local (more balls purchased), we
// reload the page so init() re-runs with the merged localStorage data.
;(async function initPlayFab() {
  try {
    await PlayFab.login()

    // Register the hook: throttled cloud sync on every immediate (purchase-level) local save.
    setCloudSaveHook(st => PlayFab.scheduleSync(st))

    // Attempt cloud restore — only if cloud is strictly more advanced.
    const cloud = await PlayFab.loadGame()
    if (cloud) {
      const local = getState()
      // "More advanced" = more total balls purchased (purchases can't be undone).
      if ((cloud.totalBallsPurchased ?? 0) > (local.totalBallsPurchased ?? 0)) {
        console.log('[PlayFab] Cloud save is ahead — merging into localStorage and reloading')
        // Write cloud fields into localStorage; next page load mergeState() handles it.
        const merged = { ...local, ...cloud }
        localStorage.setItem('cr_v3', JSON.stringify(merged))
        location.reload()
      }
    }

    // Restore analytics opt-out from cloud (survives localStorage clears).
    const cloudOptOut = await PlayFab.loadAnalyticsOptOut()
    if (cloudOptOut === true  && !analyticsIsOptedOut()) analyticsOptOut()
    if (cloudOptOut === false &&  analyticsIsOptedOut()) analyticsOptIn()
    if (cloudOptOut !== null) _updateAnalyticsStatus()

    console.log('[PlayFab] Ready. Player:', PlayFab.getPlayFabId())
  } catch (err) {
    // Non-fatal — game works fine on local state alone.
    console.warn('[PlayFab] Init failed (offline?)', err)
  }
})()
