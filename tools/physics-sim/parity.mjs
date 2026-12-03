#!/usr/bin/env node
// tools/physics-sim/parity.mjs — check the sim against the real game.
//
// Plays a run in the sim, then replays the exact same taps (same frame, same
// spot) in the real game running in headless Chromium with a fake clock, and
// compares coins after every round. Run this after changing src/main.js to
// make sure the sim still matches.
//
//   npm run balance:parity                 # needs `npm install` (vite) + Playwright
//   npm run balance:parity -- --bot patient/none/none --rounds 3 --seed 1234
//
// Purchases are left out of the replay (the bot spec's mid/store parts are
// ignored): it checks physics, chains, payouts, clears, refreshes and rounds.

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createRun, canTap, settle, step, roundPassed, advanceRound } from './engine.js'
import { AIMS } from './bots.js'

const require = createRequire(import.meta.url)
const args = {}
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
const AIM = (args.bot ?? 'patient').split('/')[0]
const ROUNDS = +(args.rounds ?? 3)
const SEED = +(args.seed ?? 424242)
const PORT = 5199

// ── 1. Sim run, recording every tap/refresh ───────────────────────────────
const sim = createRun({ seed: SEED, fps: 60 })
const simRounds = []
for (let r = 1; r <= ROUNDS; r++) {
  while (!sim.roundOver) {
    const before = sim.rs.taps
    AIMS[AIM](sim)
    if (sim.rs.taps === before && !sim.roundOver) step(sim)
    settle(sim)
  }
  simRounds.push({ round: r, coins: sim.st.coins, chains: sim.rs.chains.map(c => c.len), clears: sim.rs.clears })
  if (!roundPassed(sim) || r === ROUNDS) break
  advanceRound(sim)
}
const plan = sim.tapLog

// ── 2. Replay in the real game ───────────────────────────────────────────
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] })
await new Promise((res, rej) => {
  vite.stdout.on('data', d => { if (String(d).includes('Local')) res() })
  vite.on('exit', c => rej(new Error('vite exited ' + c)))
  setTimeout(() => rej(new Error('vite did not start')), 30000)
})

const { chromium } = require('playwright')
const browser = await chromium.launch()
let failed = false
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.addInitScript(({ seed }) => {
    // Fake clock: frames advance only when __frame() is called, exactly 1/60 s apart.
    let now = 0, queue = []
    performance.now = () => now
    window.requestAnimationFrame = cb => { queue.push(cb); return queue.length }
    window.__frame = n => { for (let i = 0; i < n; i++) { now += 1000 / 60; const q = queue; queue = []; for (const cb of q) { try { cb(now) } catch (e) { window.__frameErrors = (window.__frameErrors ?? 0) + 1; window.__lastFrameError = String(e) } } } }
    // startNewRun() takes its run seed from crypto.getRandomValues
    const orig = crypto.getRandomValues.bind(crypto)
    crypto.getRandomValues = a => { if (a instanceof Uint32Array && a.length === 1) { a[0] = seed; return a } return orig(a) }
    localStorage.setItem('cr_v3', JSON.stringify({ introComplete: true, round: { number: 1 }, totalBallsPurchased: 6,
      colorBuckets: Object.fromEntries(['violet', 'blue', 'green', 'yellow', 'orange', 'red'].map(c => [c, { ballsOwned: 1 }])) }))
  }, { seed: SEED })
  await page.goto(`http://localhost:${PORT}/`)
  await page.waitForFunction(() => typeof window.__frame === 'function' && document.getElementById('dev-new-run'))
  await page.evaluate(() => document.getElementById('dev-new-run').click())

  const gameCoins = () => page.evaluate(async () => (await import('/src/store.js')).getState().coins)
  const gameRound = () => page.evaluate(async () => (await import('/src/store.js')).getState().round.number)

  let frame = 0, round = 1
  const gameRounds = []
  const finishRound = async () => {
    await page.evaluate(() => window.__frame(600))        // let the last chain + shrink resolve
    gameRounds.push({ round, coins: await gameCoins() })
  }
  for (const ev of plan) {
    if (ev.round !== round) {
      await finishRound()
      // round-end overlay appears after a real-time 1.2 s timeout; click through store
      await page.waitForSelector('#round-end-overlay:not(.hidden) .reo-btn-primary', { timeout: 10000 })
      await page.click('#round-end-overlay .reo-btn-primary')
      await page.evaluate(() => document.getElementById('bstore-continue').click())
      if (await gameRound() !== ev.round) throw new Error(`game did not advance to round ${ev.round}`)
      round = ev.round; frame = 0
    }
    await page.evaluate(n => window.__frame(n), ev.frame - frame)
    frame = ev.frame
    if (ev.refresh) {
      await page.evaluate(() => document.getElementById('btn-refresh')?.click())
    } else {
      await page.evaluate(async ({ x, y }) => {
        const { rs } = await import('/src/engine/renderState.js')
        const c = document.getElementById('game') ?? document.querySelector('canvas')
        const sx = x / rs.currentArenaScale * rs.gameScale + rs.gameOffsetX
        const sy = y / rs.currentArenaScale * rs.gameScale + rs.gameOffsetY
        c.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, isPrimary: true, bubbles: true }))
      }, ev)
    }
  }
  await finishRound()

  console.log('round | sim coins | game coins | match')
  for (let i = 0; i < simRounds.length; i++) {
    const s = simRounds[i], g = gameRounds[i]
    const ok = g && Math.abs(s.coins - g.coins) <= 1
    if (!ok) failed = true
    console.log(`${s.round} | ${s.coins} | ${g?.coins ?? '—'} | ${ok ? 'yes' : 'NO'}  (sim chains ${s.chains.join(' ')}, clears ${s.clears})`)
  }
  const errs = await page.evaluate(() => [window.__frameErrors ?? 0, window.__lastFrameError])
  if (errs[0]) console.log(`\nnote: the game threw in ${errs[0]} frames (draw code, after update() ran): ${errs[1]}`)
  console.log(failed ? '\nPARITY FAILED' : '\nParity OK: sim and game agree on every round.')
} finally {
  await browser.close()
  vite.kill()
}
process.exit(failed ? 1 : 0)
