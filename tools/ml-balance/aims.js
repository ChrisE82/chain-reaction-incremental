// tools/ml-balance/aims.js — scripted tap policies (baselines for the learners).
//
// An aim takes one tap (or a refresh) on the sim. Ported from the earlier
// physics sim (tools/physics-sim/bots.js, tools/econ/aim.js):
//   patient       scans 6 s ahead for the moment the densest cluster sits under the tap
//   skilled       a human-like read: picks the ball whose explosion the most
//                 other balls will run into while it grows and holds
//   planner-lite  plays candidate taps out to the end of the chain (superhuman ceiling)
//   chaos         random taps at random times, random refreshes (incl. mid-chain);
//                 for parity coverage only
//
// Human limits (opts): noise = gaussian tap-position σ in world units,
// delay = reaction delay in frames between the chosen moment and the tap.

import { cloneSim, step, tap, canTap, canRefresh, refresh, settle, isTriggerable, tapReach, botRand, waitUntilTappable } from './engine.js'

const COLLIDE = 2.76

function gauss(sim) {
  const u = Math.max(1e-12, botRand(sim)), v = botRand(sim)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}
function humanTap(sim, x, y, { noise = 0, delay = 0 } = {}) {
  for (let i = 0; i < delay && canTap(sim); i++) step(sim)
  if (noise > 0) { x += gauss(sim) * noise; y += gauss(sim) * noise }
  return tap(sim, x, y)
}

function bestCluster(sim) {
  const R = tapReach(sim) + COLLIDE
  const pos = []
  for (const b of sim.balls) if (isTriggerable(b)) pos.push([b.x + b.vx * 6, b.y + b.vy * 6])
  if (!pos.length) return { n: 0, p: [sim.arenaW / 2, sim.arenaH / 2], all: [] }
  const pts = []
  for (let i = 0; i < pos.length; i++) {
    pts.push(pos[i])
    for (let j = i + 1; j < pos.length; j++) {
      const dx = pos[i][0] - pos[j][0], dy = pos[i][1] - pos[j][1]
      if (dx * dx + dy * dy < 4 * R * R) pts.push([(pos[i][0] + pos[j][0]) / 2, (pos[i][1] + pos[j][1]) / 2])
    }
  }
  const all = pts.map(p => {
    let n = 0
    for (const q of pos) { const dx = q[0] - p[0], dy = q[1] - p[1]; if (dx * dx + dy * dy < R * R) n++ }
    return { n, p }
  }).sort((a, b) => b.n - a.n)
  return { n: all[0].n, p: all[0].p, all }
}

const SCAN_FRAMES = 360, SCAN_STRIDE = 15   // 6 s ahead, every 250 ms at 60 fps

export function makePatient(h = {}) {
  return function aimPatient(sim) {
    waitUntilTappable(sim)
    if (!canTap(sim)) return
    const f = cloneSim(sim)
    let best = { n: -1, frame: f.frame }
    for (let k = 0; k <= SCAN_FRAMES; k += SCAN_STRIDE) {
      const c = bestCluster(f)
      if (c.n > best.n) best = { n: c.n, frame: f.frame }
      for (let i = 0; i < SCAN_STRIDE; i++) step(f)
    }
    if (best.n <= 1 && sim.balls.length >= 4 && canRefresh(sim)) { refresh(sim); return aimPatient(sim) }
    while (sim.frame < best.frame) step(sim)
    const { p } = bestCluster(sim)
    humanTap(sim, p[0], p[1], h)
  }
}

// First-generation catch count: balls whose straight path passes inside b's
// explosion while it grows and holds, plus b itself.
function holdScore(b, idle) {
  const t0 = b.growMs * 0.5 * 0.06, t1 = (b.growMs + b.holdMs) * 0.06
  const R = b.maxRadius + COLLIDE
  let n = 1
  for (const j of idle) {
    if (j === b) continue
    const dx = j.x - b.x, dy = j.y - b.y, vv = j.vx * j.vx + j.vy * j.vy
    let t = vv > 0 ? -(dx * j.vx + dy * j.vy) / vv : t0
    t = Math.max(t0, Math.min(t1, t))
    const ex = dx + j.vx * t, ey = dy + j.vy * t
    if (ex * ex + ey * ey < R * R) n++
  }
  return n
}
export function makeSkilled(h = {}, { scanFrames = 360, stride = 12 } = {}) {
  return function aimSkilled(sim) {
    waitUntilTappable(sim)
    if (!canTap(sim)) return
    const f = cloneSim(sim)
    let best = { n: -1, frame: f.frame, id: null }
    for (let k = 0; k <= scanFrames; k += stride) {
      const idle = f.balls.filter(isTriggerable)
      for (const b of idle) { const n = holdScore(b, idle); if (n > best.n) best = { n, frame: f.frame, id: b.id } }
      for (let i = 0; i < stride; i++) step(f)
    }
    if (best.n <= 1 && sim.balls.length >= 4 && canRefresh(sim)) { refresh(sim); return aimSkilled(sim) }
    while (sim.frame < best.frame) step(sim)
    const b = sim.balls.find(x => x.id === best.id)
    if (b) humanTap(sim, b.x, b.y, h); else humanTap(sim, sim.arenaW / 2, sim.arenaH / 2, h)
  }
}

function payoutOf(sim, p) {
  const f = cloneSim(sim)
  const c0 = f.st.coins, p0 = f.rs.pops
  tap(f, p[0], p[1]); settle(f)
  for (let i = 0; i < 2; i++) step(f)
  return { gain: f.st.coins - c0, pops: f.rs.pops - p0 }
}
function candidates(sim, maxCands) {
  const pos = sim.balls.filter(isTriggerable).map(b => [b.x + b.vx * 6, b.y + b.vy * 6])
  const out = [...pos]
  for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
    const dx = pos[i][0] - pos[j][0], dy = pos[i][1] - pos[j][1]
    if (dx * dx + dy * dy < 400) out.push([(pos[i][0] + pos[j][0]) / 2, (pos[i][1] + pos[j][1]) / 2])
  }
  if (out.length <= maxCands) return out
  const stride = out.length / maxCands
  return Array.from({ length: maxCands }, (_, k) => out[Math.floor(k * stride)])
}
export function makePlanner(h = {}, { scanFrames = 360, stride = 24, maxCands = 10 } = {}) {
  return function aimPlanner(sim) {
    waitUntilTappable(sim)
    if (!canTap(sim)) return
    const f = cloneSim(sim)
    let best = { gain: -1, pops: 0, frame: f.frame, p: [f.arenaW / 2, f.arenaH / 2] }
    for (let k = 0; k <= scanFrames; k += stride) {
      for (const p of candidates(f, maxCands)) {
        const r = payoutOf(f, p)
        if (r.gain > best.gain) best = { ...r, frame: f.frame, p }
      }
      for (let i = 0; i < stride; i++) step(f)
    }
    if (best.pops <= Math.max(2, sim.balls.length * 0.25) && sim.balls.length >= 4 && canRefresh(sim)) { refresh(sim); return aimPlanner(sim) }
    while (sim.frame < best.frame) step(sim)
    humanTap(sim, best.p[0], best.p[1], h)
  }
}

/** Random everything. Exercises edge cases (refresh mid-chain, odd timing) for parity. */
export function makeChaos() {
  return function aimChaos(sim) {
    const wait = Math.floor(botRand(sim) * 90)
    for (let i = 0; i < wait && sim.phase === 'round'; i++) step(sim)
    if (botRand(sim) < 0.15 && canRefresh(sim)) { refresh(sim); return }
    waitUntilTappable(sim)
    if (canTap(sim)) {
      tap(sim, botRand(sim) * sim.arenaW, botRand(sim) * sim.arenaH)
      // sometimes refresh while the chain is still running
      if (botRand(sim) < 0.2) { const k = Math.floor(botRand(sim) * 40); for (let i = 0; i < k; i++) step(sim); refresh(sim) }
    }
  }
}

/** Mostly skilled, one action in four random (parity coverage with longer runs). */
export function makeSkilledChaos() {
  const sk = makeSkilled(), ch = makeChaos()
  return sim => (botRand(sim) < 0.25 ? ch : sk)(sim)
}

export const AIMS = {
  patient: makePatient(),
  skilled: makeSkilled(),
  'planner-lite': makePlanner(),
  chaos: makeChaos(),
  'skilled-chaos': makeSkilledChaos(),
}
