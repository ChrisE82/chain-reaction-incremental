// src/tutorial.js — the first-run tutorial and one-time contextual tips.
//
// Principles (what makes a great in-run tutorial work, applied our own way):
//   • It is a real run. Nothing is staged: the first round of the first run IS the lesson.
//   • One idea at a time, shown at the moment it matters (the quota after the first
//     chain, upgrades once you can afford one, "end round" once the quota is met).
//   • Short. One or two sentences, never a page. The thing being taught is lit up,
//     everything else dims.
//   • You learn by doing: the first step waits for your tap, not for a "Next" click.
//   • Skippable at any moment, replayable from the menu, tips can be turned off.
//   • Later systems (relics, bosses, the at-risk pot) get a single tip the first time
//     they show up, in any run.
//
// main.js supplies a context getter and emits a few events; this module owns
// the steps, what has been seen (localStorage), and the coach overlay.

import { getAudio, isMuted } from './engine/audio.js'
import './ui/menu.css'

const KEY = 'poppen_tut_v1'

function load() {
  let s
  try { s = JSON.parse(localStorage.getItem(KEY)) } catch { s = null }
  s ??= {}
  s.seen ??= {}
  s.tipsOff ??= false
  s.coreDone ??= false
  s.coreSeed ??= null
  return s
}
let S = load()
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)) } catch (_) {} }

// In-memory event flags for the current run.
const flags = { chainEnded: false }

const coin = '<span class="money-c">◆</span>'

// ─── Steps ────────────────────────────────────────────────────────────────
// when(c)   : show this step now (the first unseen step whose when() holds wins)
// target    : selector, 'board', or a function returning an element/rect
// block     : a click anywhere moves on (the game below can't be tapped meanwhile)
// doneOn    : event name that completes it
// doneIf(c) : condition that completes it
// core      : part of the first-run tutorial (only in the tutorial run, skippable as a whole)
const core = c => !S.coreDone && c.runSeed === S.coreSeed
const seen = id => !!S.seen[id]
const inRound = c => c.screen === 'round'

const STEPS = [
  // ── Round 1: the core loop ──
  {
    id: 'tap', core: true, tag: 'How to play',
    when: c => inRound(c) && c.round === 1 && !c.chainActive && c.clicksLeft === c.clicksMax,
    target: 'board',
    text: () => '<b>Tap the board.</b> Your blast pops every ball it touches, and every popped ball blasts too. That\'s a chain.',
    doneOn: 'tap',
  },
  {
    id: 'quota', core: true, tag: 'How to play', block: true,
    when: c => inRound(c) && (flags.chainEnded || c.clicksLeft < c.clicksMax) && !c.chainActive,
    target: '#hud-coins-btn',
    text: () => `Every pop pays ${coin}. Longer chains pay a bonus on top. <b>Reach the quota</b> before your taps run out.`,
  },
  {
    id: 'taps', core: true, tag: 'How to play', block: true,
    when: c => inRound(c) && seen('quota') && !c.chainActive,
    target: () => document.getElementById('hud-taps')?.parentElement,
    text: c => `<b>${c.clicksMax} taps</b> a round. Watch the board and tap where balls bunch up.`,
  },
  {
    id: 'upgrade-open', core: true, tag: 'How to play',
    when: c => inRound(c) && seen('taps') && !c.docked && !c.sheetOpen && c.canUpgrade && !c.chainActive,
    target: '#tb-upgrades-btn',
    text: () => `You can afford an upgrade. Open <b>Upgrades</b>.`,
    doneIf: c => c.sheetOpen,
  },
  {
    id: 'upgrade', core: true, tag: 'How to play', block: true,
    when: c => inRound(c) && seen('taps') && (c.docked || c.sheetOpen) && c.canUpgrade && !c.chainActive,
    target: () => document.querySelector('#shop-body .wires') ?? document.getElementById('shop-panel'),
    text: () => 'Upgrade <b>any time</b>, even mid-round. Each color levels up on its own: <b>Size</b> blasts wider, <b>Hold</b> stays open longer, <b>Speed</b> moves faster, <b>Value</b> pays more.',
  },
  {
    id: 'upgrade2', core: true, tag: 'How to play', block: true,
    when: c => inRound(c) && seen('upgrade') && !c.chainActive,
    target: '#hud-coins-btn',
    text: () => `Upgrades and the quota use the <b>same coins</b>. Grow your build, but keep enough to clear the round.`,
  },
  {
    id: 'endround', core: true, tag: 'How to play',
    when: c => inRound(c) && c.goalMet && c.clicksLeft > 0 && !c.chainActive,
    target: '#btn-end-round',
    text: () => `Quota met. <b>End the round</b> now, or use your last taps to earn more. Coins over the quota are yours to spend in the shop.`,
    doneIf: c => c.screen !== 'round' || c.clicksLeft <= 0,
    button: 'Got it',
  },
  {
    id: 'shop1', core: true, tag: 'The shop', block: true,
    when: c => c.screen === 'store',
    target: '#bstore-grid .cards',
    text: () => '<b>The shop.</b> New balls mean longer chains, and the board grows with them. <b>Relics</b> bend the rules. Offers change every visit.',
  },
  {
    id: 'shop2', core: true, tag: 'The shop', block: true,
    when: c => c.screen === 'store' && seen('shop1'),
    target: '#bstore-build',
    text: () => 'Your upgrades are here too. Everything is paid from what\'s left after the quota.',
  },
  {
    id: 'shop3', core: true, tag: 'The shop', block: true,
    when: c => c.screen === 'store' && seen('shop2'),
    target: () => document.querySelector('#between-store .store-head .hud-group--end'),
    text: () => 'You always see the <b>next quota</b> before you start. It climbs every round.',
  },
  {
    id: 'refresh', core: true, tag: 'How to play', block: true,
    when: c => inRound(c) && c.round >= 2 && !c.chainActive && c.clicksLeft === c.clicksMax && c.refreshesLeft > 0,
    target: '#btn-refresh',
    text: () => 'Bad layout? <b>Refresh</b> deals a new board. It doesn\'t cost a tap.',
  },
  {
    id: 'boss-ahead', core: true, tag: 'How to play', block: true, last: true,
    when: c => inRound(c) && seen('refresh') && !c.chainActive,
    target: '#hud-runend',
    text: () => 'Every 6th round is a <b>boss</b> with a twist. Beat the boss at round 12 to win the run. Good luck.',
  },

  // ── One-time tips, any run ──
  {
    id: 'relic', tag: 'Tip', block: true,
    when: c => inRound(c) && c.relics > 0 && !c.chainActive,
    target: '#hud-relics',
    text: () => 'Your <b>relics</b> live up here. Hover or tap one to read what it does.',
  },
  {
    id: 'special', tag: 'Tip', block: true,
    when: c => inRound(c) && c.specials > 0 && !c.chainActive,
    target: 'board',
    text: () => '<b>Special balls</b> carry an icon. They follow their color\'s upgrades, plus their own twist.',
  },
  {
    id: 'boss', tag: 'Boss', block: true,
    when: c => inRound(c) && c.isBoss && !c.chainActive,
    target: '#hud-runend',
    text: () => 'Boss round. The twist only lasts this round and is shown up here. Clear the quota to beat it.',
  },
  {
    id: 'pot', tag: 'Tip', block: true,
    when: c => c.screen === 'store' && c.earning && !!document.querySelector('#between-store .re-strip:not(.hidden)'),
    target: '#between-store .re-strip',
    text: () => 'Your pot is <b>at risk</b>: every round you clear adds to it, and a failed round loses it. <b>Bank</b> cards make part of it safe. <b>Cash out</b> ends the run and keeps it all.',
  },
]

// ─── Public API ───────────────────────────────────────────────────────────

let getCtx = () => null
export function init(ctxGetter) { getCtx = ctxGetter; buildDom() }

/** A new run started. If the core tutorial isn't finished, this run teaches it. */
export function onNewRun(runSeed) {
  flags.chainEnded = false
  if (!S.coreDone) { S.coreSeed = runSeed; save() }
  hide()
}

export function emit(ev) {
  if (ev === 'chainEnd') flags.chainEnded = true
  if (cur && cur.doneOn === ev) complete()
}

/** Forget everything seen; the next new run teaches from the start. */
export function replay() {
  S = { ...load(), seen: {}, coreDone: false, coreSeed: null }
  save()
  hide()
}
export function tipsOn() { return !S.tipsOff }
export function setTipsOn(on) { S.tipsOff = !on; save(); if (!on && cur && !cur.core) hide() }
export function isShowing() { return !!cur }

/** Per frame. Cheap when nothing is due. */
export function tick() {
  const c = getCtx()
  if (!c || c.screen === 'menu' || c.screen === 'modal') { if (cur) hide(); return }
  if (cur) {
    if (cur.doneIf?.(c)) { complete(); return }
    if (!cur.when(c) && !cur.doneIf) { hide(); return }
    place()
    return
  }
  if (performance.now() < _cooldown) return
  for (const st of STEPS) {
    if (seen(st.id)) continue
    if (st.core ? !core(c) : S.tipsOff) continue
    if (!st.when(c)) continue
    if (!resolveTarget(st)) continue
    show(st, c)
    return
  }
}

// ─── Coach overlay ────────────────────────────────────────────────────────

let root, catcher, spot, wire, bubble, tagEl, textEl, actsEl
let cur = null
let _shownAt = 0
let _cooldown = 0

function buildDom() {
  root = document.createElement('div')
  root.id = 'coach'
  root.className = 'hidden'
  root.innerHTML = `
    <div class="coach-catch"></div>
    <div class="coach-spot"></div>
    <svg class="coach-wire" aria-hidden="true"><polyline points="" /></svg>
    <div class="coach-bubble brk" role="dialog" aria-live="polite">
      <span class="lbl coach-tag"></span>
      <p class="coach-text"></p>
      <div class="coach-acts"></div>
    </div>`
  document.body.appendChild(root)
  catcher = root.querySelector('.coach-catch')
  spot    = root.querySelector('.coach-spot')
  wire    = root.querySelector('.coach-wire polyline')
  bubble  = root.querySelector('.coach-bubble')
  tagEl   = root.querySelector('.coach-tag')
  textEl  = root.querySelector('.coach-text')
  actsEl  = root.querySelector('.coach-acts')
  catcher.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); if (performance.now() - _shownAt > 350) complete() })
  bubble.addEventListener('pointerdown', e => e.stopPropagation())
  window.addEventListener('resize', () => cur && place())
}

function resolveTarget(st) {
  const t = st.target
  if (t === 'board') return 'board'
  const el = typeof t === 'function' ? t() : document.querySelector(t)
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return null
  return el
}

function targetRect() {
  const t = resolveTarget(cur)
  if (!t) return null
  if (t === 'board') return getCtx()?.boardRect ?? null
  return t.getBoundingClientRect()
}

function show(st, c) {
  // Bring an off-screen target into view (phone shop: "Your build" sits below the offers).
  const el = resolveTarget(st)
  if (el && el !== 'board') {
    const r = el.getBoundingClientRect()
    if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: r.height > innerHeight * 0.6 ? 'start' : 'center' })
  }
  cur = st
  _shownAt = performance.now()
  root.classList.remove('hidden')
  root.classList.toggle('blocking', !!st.block)
  root.classList.toggle('on-board', st.target === 'board')
  tagEl.textContent = st.tag ?? ''
  textEl.innerHTML = st.text(c)
  textEl.classList.remove('scan'); void textEl.offsetWidth; textEl.classList.add('scan')
  actsEl.innerHTML = ''
  const skip = document.createElement('button')
  skip.className = 'vb coach-skip'
  skip.textContent = st.core ? 'Skip tutorial' : 'No more tips'
  skip.onclick = () => {
    if (st.core) { S.coreDone = true; for (const s of STEPS) if (s.core) S.seen[s.id] = true }
    else S.tipsOff = true
    save(); hide()
  }
  actsEl.appendChild(skip)
  if (st.block || st.button) {
    const ok = document.createElement('button')
    ok.className = 'vb brk can'
    ok.setAttribute('data-nav', 'true')
    ok.innerHTML = (st.button ?? (st.last ? 'Play' : 'Next')) + ' &#8250;'
    ok.onclick = () => complete()
    actsEl.appendChild(ok)
  }
  place()
  blip()
}

function complete() {
  if (!cur) return
  S.seen[cur.id] = true
  if (cur.last) S.coreDone = true
  save()
  hide()
  _cooldown = performance.now() + 450
}

function hide() {
  cur = null
  root?.classList.add('hidden')
}

let _lastKey = ''
function place() {
  const r0 = targetRect()
  if (!r0) { hide(); return }
  const pad = cur.target === 'board' ? 0 : 6
  const r = { left: r0.left - pad, top: r0.top - pad, right: r0.right + pad, bottom: r0.bottom + pad }
  r.width = r.right - r.left; r.height = r.bottom - r.top
  const bw = bubble.offsetWidth, bh = bubble.offsetHeight
  const key = [r.left, r.top, r.width, r.height, bw, bh, innerWidth, innerHeight].map(Math.round).join(',')
  if (key === _lastKey) return
  _lastKey = key

  Object.assign(spot.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' })

  const gap = 26, m = 10, W = innerWidth, H = innerHeight
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2
  const clampX = x => Math.max(m, Math.min(W - bw - m, x))
  const clampY = y => Math.max(m, Math.min(H - bh - m, y))
  let x, y, side
  if (r.bottom + gap + bh + m <= H && r.height < H * 0.55)      { side = 'below'; x = clampX(cx - bw / 2); y = r.bottom + gap }
  else if (r.top - gap - bh - m >= 0 && r.height < H * 0.55)    { side = 'above'; x = clampX(cx - bw / 2); y = r.top - gap - bh }
  else if (r.right + gap + bw + m <= W)                          { side = 'right'; x = r.right + gap; y = clampY(cy - bh / 2) }
  else if (r.left - gap - bw - m >= 0)                           { side = 'left';  x = r.left - gap - bw; y = clampY(cy - bh / 2) }
  else                                                           { side = 'inside'; x = clampX(cx - bw / 2); y = clampY(r.bottom - bh - 18) }
  bubble.style.left = Math.round(x) + 'px'
  bubble.style.top  = Math.round(y) + 'px'

  // The wire: from the bubble to the lit target, one elbow, like the shop's wires.
  let pts = ''
  if (side === 'below' || side === 'above') {
    const bx = Math.max(x + 16, Math.min(x + bw - 16, cx))
    const tx = Math.max(r.left + 8, Math.min(r.right - 8, bx))
    const by = side === 'below' ? y : y + bh
    const ty = side === 'below' ? r.bottom : r.top
    const my = (by + ty) / 2
    pts = `${bx},${by} ${bx},${my} ${tx},${my} ${tx},${ty}`
  } else if (side === 'right' || side === 'left') {
    const by = Math.max(y + 14, Math.min(y + bh - 14, cy))
    const ty = Math.max(r.top + 8, Math.min(r.bottom - 8, by))
    const bx = side === 'right' ? x : x + bw
    const tx = side === 'right' ? r.right : r.left
    const mx = (bx + tx) / 2
    pts = `${bx},${by} ${mx},${by} ${mx},${ty} ${tx},${ty}`
  }
  wire.setAttribute('points', pts)
}

function blip() {
  if (isMuted()) return
  try {
    const ac = getAudio(), now = ac.currentTime + 0.02
    const o = ac.createOscillator(), g = ac.createGain()
    o.type = 'square'; o.connect(g); g.connect(ac.destination)
    o.frequency.setValueAtTime(880, now); o.frequency.setValueAtTime(1320, now + 0.05)
    g.gain.setValueAtTime(0.04, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.12)
    o.start(now); o.stop(now + 0.13)
  } catch (_) {}
}
