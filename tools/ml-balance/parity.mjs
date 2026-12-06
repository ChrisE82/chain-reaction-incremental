#!/usr/bin/env node
// tools/ml-balance/parity.mjs — check the sim against the real game.
//
// Plays runs in the sim with a trace of every action (taps, refreshes, mid-round
// buys, bank early, store picks, burns, Continue), then replays the same actions
// at the same frames in the real game (Vite dev server + headless Chromium, fake
// clock and timers) through the dev-only window.__crTest hook. Compares the
// accept/reject result and coins after every action, the store offers, and
// coins when each round ends. Writes parity-status.json with the economy
// fingerprint so training jobs can refuse to run on an unchecked economy.
//
//   npm run ml:parity                         # 50 seeds × 3 bots, 8 rounds
//   npm run ml:parity -- --seeds 5 --rounds 4 # quick gate
//   options: --bots aim/policy,... --seeds N --seed0 S --rounds R --workers W

import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright'
import { runEpisode } from './episode.js'
import { AIMS } from './aims.js'
import { POLICIES } from './policies.js'
import { economyFingerprint } from './fingerprint.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const args = {}
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]; if (!a.startsWith('--')) continue
  const n = process.argv[i + 1]
  if (n === undefined || n.startsWith('--')) args[a.slice(2)] = true; else { args[a.slice(2)] = n; i++ }
}
const BOTS = String(args.bots ?? 'patient/none,skilled/hint,skilled-chaos/random').split(',')
const SEEDS = +(args.seeds ?? 50), SEED0 = +(args.seed0 ?? 1000), ROUNDS = +(args.rounds ?? 8)
const WORKERS = +(args.workers ?? 10), PORT = +(args.port ?? 5199)

// ── 1. sim runs ─────────────────────────────────────────────────────────
const jobs = []
for (const bot of BOTS) {
  const [aimK, polK] = bot.split('/')
  for (let i = 0; i < SEEDS; i++) {
    const seed = (SEED0 + i * 7919) >>> 0
    const r = runEpisode({ seed, aim: AIMS[aimK], policy: POLICIES[polK], maxRounds: ROUNDS, trace: true, keepDecisions: false })
    jobs.push({ bot, seed, actions: r.actions, rounds: r.perRound.length, cleared: r.roundsCleared })
  }
}
process.stderr.write(`sim: ${jobs.length} runs, ${jobs.reduce((a, j) => a + j.actions.length, 0)} actions\n`)
// What the replay exercises: accepted and rejected actions by type, relics and special balls bought.
const coverage = { accepted: {}, rejected: {}, relics: {}, specials: {} }
for (const j of jobs) {
  let offers = null
  for (const a of j.actions) {
    if (a.type === 'storeOpen') { offers = a.offers; continue }
    if (a.ok === undefined) continue
    const k = (a.phase === 'store' && a.type !== 'continue' ? 'store.' : '') + a.type
    const m = a.ok ? coverage.accepted : coverage.rejected
    m[k] = (m[k] ?? 0) + 1
    if (a.ok && a.type === 'relic') { const id = offers.relicOffers[a.args[0]]; coverage.relics[id] = (coverage.relics[id] ?? 0) + 1 }
    if (a.ok && a.type === 'special') { const t = offers.ballOffers[a.args[0]].split('.')[1]; coverage.specials[t] = (coverage.specials[t] ?? 0) + 1 }
  }
}

// ── 2. replay in the real game ─────────────────────────────────────────
const vite = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
await new Promise((res, rej) => {
  vite.stdout.on('data', d => { if (String(d).includes('Local')) res() })
  vite.on('exit', c => rej(new Error('vite exited ' + c)))
  setTimeout(() => rej(new Error('vite did not start')), 30000)
})

const INIT = ({ seed }) => {
  let now = 0, raf = [], timers = [], tid = 1
  performance.now = () => now
  window.requestAnimationFrame = cb => { raf.push(cb); return raf.length }
  window.cancelAnimationFrame = () => {}
  window.setTimeout = (fn, ms = 0, ...a) => { const id = tid++; timers.push({ id, due: now + (+ms || 0), fn, a }); return id }
  window.clearTimeout = id => { timers = timers.filter(t => t.id !== id) }
  window.__frameErrors = 0
  window.__frame = n => {
    for (let i = 0; i < n; i++) {
      now += 1000 / 60
      for (;;) {
        let t = null
        for (const x of timers) if (x.due <= now && (!t || x.due < t.due || (x.due === t.due && x.id < t.id))) t = x
        if (!t) break
        timers = timers.filter(x => x !== t)
        try { if (typeof t.fn === 'function') t.fn(...t.a) } catch (e) { window.__frameErrors++; window.__lastFrameError = 'timer: ' + e }
      }
      const q = raf; raf = []
      for (const cb of q) { try { cb(now) } catch (e) { window.__frameErrors++; window.__lastFrameError = String(e && e.stack || e) } }
    }
  }
  const orig = crypto.getRandomValues.bind(crypto)
  crypto.getRandomValues = a => { if (a instanceof Uint32Array && a.length === 1) { a[0] = seed; return a } return orig(a) }
  localStorage.setItem('cr_v3', JSON.stringify({ introComplete: true, round: { number: 1 }, totalBallsPurchased: 6,
    colorBuckets: Object.fromEntries(['violet', 'blue', 'green', 'yellow', 'orange', 'red'].map(c => [c, { ballsOwned: 1 }])) }))
}

const STORE_NAME = { special: 'buySpecial', relic: 'buyRelic', burn: 'burn', upgrade: 'buyUpgrade', tapUp: 'buyTap' }

async function replay(browser, job) {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 400 } })
  const page = await ctx.newPage()
  try {
    await page.addInitScript(INIT, { seed: job.seed })
    await page.goto(`http://localhost:${PORT}/`)
    await page.waitForFunction(() => window.__crTest && document.getElementById('dev-new-run'))
    await page.evaluate(() => document.getElementById('dev-new-run').click())
    let frame = 0, shopOpen = false, n = 0
    for (const a of job.actions) {
      n++
      if (a.f > frame) { await page.evaluate(k => window.__frame(k), a.f - frame); frame = a.f }
      let ok = a.ok, extra = null
      if (a.type === 'storeOpen') {
        shopOpen = await page.evaluate(() => window.__crTest.openShop())
        const offers = await page.evaluate(() => window.__crTest.store())
        if (!shopOpen) return { ok: false, at: n, a, why: 'store did not open' }
        if (JSON.stringify(offers) !== JSON.stringify(a.offers)) return { ok: false, at: n, a, why: `offers differ: game ${JSON.stringify(offers)}` }
      } else if (a.type === 'runOver') {
        const failShown = await page.evaluate(() => !document.getElementById('round-end-overlay').classList.contains('hidden') && document.querySelector('#round-end-overlay .reo-card').classList.contains('reo-fail'))
        if (!failShown) return { ok: false, at: n, a, why: 'game did not end the run here' }
      } else if (a.phase === 'store' && STORE_NAME[a.type]) {
        ok = await page.evaluate(({ name, args }) => window.__crTest.storeAct(name, ...args), { name: STORE_NAME[a.type], args: a.args })
      } else if (a.type === 'continue') {
        ok = await page.evaluate(() => window.__crTest.continue())
        shopOpen = false
      } else {
        const fn = { tap: 'tap', refresh: 'refresh', bank: 'endEarly', ball: 'buyBall', upgrade: 'buyUpgrade', tapUp: 'buyTap' }[a.type]
        ok = await page.evaluate(({ fn, args }) => window.__crTest[fn](...args), { fn, args: a.args })
      }
      const snap = await page.evaluate(() => window.__crTest.snapshot())
      if (ok !== a.ok || snap.coins !== a.coins)
        return { ok: false, at: n, a, why: `game ok=${ok} coins=${snap.coins}, sim ok=${a.ok} coins=${a.coins}` }
      extra
    }
    const errs = await page.evaluate(() => [window.__frameErrors, window.__lastFrameError])
    return { ok: true, actions: n, frames: frame, frameErrors: errs[0], lastError: errs[1] }
  } finally { await ctx.close() }
}

const browser = await chromium.launch()
const results = []
const t0 = Date.now()
try {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(WORKERS, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++]
      let res
      try { res = await replay(browser, job) } catch (e) { res = { ok: false, why: 'harness error: ' + e.message } }
      results.push({ bot: job.bot, seed: job.seed, rounds: job.rounds, cleared: job.cleared, ...res })
      process.stderr.write(`${res.ok ? '.' : 'X'}`)
    }
  }))
} finally { await browser.close(); vite.kill() }
process.stderr.write(`\n`)

// ── 3. report ───────────────────────────────────────────────────────────
const fails = results.filter(r => !r.ok)
const byBot = {}
for (const r of results) { const b = (byBot[r.bot] ??= { runs: 0, ok: 0, actions: 0, rounds: 0 }); b.runs++; b.ok += r.ok ? 1 : 0; b.actions += r.actions ?? 0; b.rounds += r.rounds }
console.log('bot | runs | exact | actions replayed | rounds')
for (const [b, x] of Object.entries(byBot)) console.log(`${b} | ${x.runs} | ${x.ok} | ${x.actions} | ${x.rounds}`)
for (const f of fails.slice(0, 10)) console.log(`FAIL ${f.bot} seed ${f.seed} action #${f.at} ${JSON.stringify(f.a)}: ${f.why}`)
const frameErr = results.filter(r => r.frameErrors)
if (frameErr.length) console.log(`note: game threw in frames on ${frameErr.length} runs, e.g. ${frameErr[0].lastError}`)
console.log('\ncoverage:', JSON.stringify(coverage))
const status = {
  fingerprint: economyFingerprint(), checkedAt: new Date().toISOString(), passed: fails.length === 0,
  bots: BOTS, seeds: SEEDS, seed0: SEED0, rounds: ROUNDS, runs: results.length, failures: fails.length, coverage,
  seconds: Math.round((Date.now() - t0) / 1000),
}
writeFileSync(args.status ? String(args.status) : join(HERE, 'parity-status.json'), JSON.stringify(status, null, 2) + '\n')
console.log(status.passed ? `\nParity OK: ${results.length} runs exact.` : `\nPARITY FAILED: ${fails.length}/${results.length} runs`)
process.exit(status.passed ? 0 : 1)
