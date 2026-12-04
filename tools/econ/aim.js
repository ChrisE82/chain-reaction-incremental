// tools/econ/aim.js — "planner" aim: plays every candidate tap out to the end of
// its chain (including a board-clear bonus) and takes the biggest total payout.
// Unlike patient (most balls under the tap) and oracle (top 3 of those), it
// also tries taps on lone balls, so a long Hold that catches balls drifting in
// later gets full credit.
import { cloneSim, step, tap, canTap, canRefresh, refresh, settle, isTriggerable } from '../physics-sim/engine.js'
import { AIMS } from '../physics-sim/bots.js'

function waitUntilTappable(sim, maxMs = 20000) {
  const end = sim.t + maxMs
  while (!canTap(sim) && !sim.roundOver && sim.t < end) step(sim)
}
function payoutOf(sim, p) {
  const f = cloneSim(sim)
  const c0 = f.st.coins, p0 = f.rs.pops
  tap(f, p[0], p[1]); settle(f)
  for (let i = 0; i < 2; i++) step(f)
  return { gain: f.st.coins - c0, pops: f.rs.pops - p0 }
}
// Candidate spots: every triggerable ball (a tap centred on it), plus the
// midpoint of each close pair. Capped to maxCands, spread over the board.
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
function plan(sim, { scanMs, stepMs, maxCands }) {
  const f = cloneSim(sim)
  let best = { gain: -1, t: f.t, p: [f.arenaW / 2, f.arenaH / 2] }
  const end = f.t + scanMs
  while (f.t <= end) {
    for (const p of candidates(f, maxCands)) {
      const r = payoutOf(f, p)
      if (r.gain > best.gain) best = { gain: r.gain, pops: r.pops, t: f.t, p }
    }
    const stop = f.t + stepMs
    while (f.t < stop) step(f)
  }
  return best
}
export function makePlanner(opts = {}) {
  const o = { scanMs: 6000, stepMs: 200, maxCands: 16, ...opts }
  return function aimPlanner(sim) {
    waitUntilTappable(sim)
    if (!canTap(sim)) return
    const pl = plan(sim, o)
    // No peeking at the refreshed board: refresh only when the best tap here is weak.
    if (pl.pops <= Math.max(2, sim.balls.length * 0.25) && sim.balls.length >= 4 && canRefresh(sim)) { refresh(sim); return aimPlanner(sim) }
    while (sim.t < pl.t) step(sim)
    tap(sim, pl.p[0], pl.p[1])
  }
}
AIMS.planner = makePlanner()
AIMS['planner-lite'] = makePlanner({ stepMs: 400, maxCands: 10 })

// "skilled" aim: a human-like read of the board, no playouts. For each ball it
// counts the balls whose straight-line path will pass inside that ball's
// explosion while it grows and holds (first generation of the chain), plus
// balls under the tap. Hold, speed and size all raise that count, so it values
// them the way a player watching trajectories would. Picks the best moment in
// the next 6 s and taps that ball.
const COLLIDE = 2.76
function holdScore(sim, b, idle) {
  const t0 = b.growMs * 0.5 * 0.06, t1 = (b.growMs + b.holdMs) * 0.06   // frames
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
export function makeSkilled({ scanMs = 6000, stepMs = 200, colorW = null } = {}) {
  return function aimSkilled(sim) {
    waitUntilTappable(sim)
    if (!canTap(sim)) return
    const f = cloneSim(sim)
    let best = { n: -1, t: f.t, id: null }
    const end = f.t + scanMs
    while (f.t <= end) {
      const idle = f.balls.filter(isTriggerable)
      for (const b of idle) { const raw = holdScore(f, b, idle), n = raw * (colorW ? colorW(sim, b.colorKey) : 1); if (n > best.n) best = { n, raw, t: f.t, id: b.id } }
      const stop = f.t + stepMs
      while (f.t < stop) step(f)
    }
    if ((best.raw ?? best.n) <= 1 && sim.balls.length >= 4 && canRefresh(sim)) { refresh(sim); return aimSkilled(sim) }
    while (sim.t < best.t) step(sim)
    const b = sim.balls.find(x => x.id === best.id)
    if (b) tap(sim, b.x, b.y); else tap(sim, sim.arenaW / 2, sim.arenaH / 2)
  }
}
AIMS.skilled = makeSkilled()

// Skilled aim that prefers colors with deeper chains (for CHAIN.mode 'root').
AIMS['skilled-depth'] = makeSkilled({ colorW: (sim, c) => 1 + 0.25 * (sim.st.colorBuckets[c].depth || 0) })
