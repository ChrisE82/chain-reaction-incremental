// src/runEnd/index.js — the two run-ending prototypes (see mode.js).
//
// main.js calls these hooks; everything run-end specific lives here so it can be
// dropped or swapped without touching the round/shop code.
//
//   popMult(colorKey)          coin multiplier per pop (boss twist: Eclipse)
//   chainBonus(len, bonus)     chain-end bonus after boss twists (Fizzle)
//   onNewRun()                 after store.startNewRun(): endless off, Lab head starts
//   onRoundStart(showBanner)   per-round rules (Short fuse, Lab refreshes) + boss banner
//   hudText()                  short line under the round number
//   storeHeadText(rd)          line in the shop header
//   storeCards(ctx)            extra shop cards (prestige: Bank Fallout)
//   storeHeadButtons(ctx)      extra shop header buttons (prestige: Cash out)
//   onRoundPassed(rd, ctx)     true if handled (boss beaten / run won)
//   onRunFailed(rd, ctx)       true if handled (prestige: settle pot, go to Lab)

import './runEnd.css'
import { RUN_END_MODE, FINAL_ROUND, ENDLESS_BOSS_EVERY } from './mode.js'
import { getState, getRoundState, setRoundState, saveNow, COLOR_ORDER, COLOR_HEX } from '../store.js'
import { RelicDefs } from '../balance/config.js'
import { seededRng, deriveRoundSeed } from '../rng.js'
import { fmt } from '../ui/fmt.js'
import { colorName } from '../ui/shopGrid.js'

export { RUN_END_MODE }
const BOSS = RUN_END_MODE === 'boss'
const PRESTIGE = RUN_END_MODE === 'prestige'
const esc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))

// ─── Small modal helper (several buttons) ─────────────────────────────────

let _modal = null
function modal({ title, kind = 'win', html, buttons }) {
  closeModal()
  const wrap = document.createElement('div')
  wrap.className = 'overlay re-overlay'
  wrap.innerHTML = `<div class="modal brk reo-card ${kind === 'fail' ? 'reo-fail' : kind === 'boss' ? 're-boss' : 'reo-win'}">
    <h2 class="o">${title}</h2><div class="re-body">${html}</div><div class="actions"></div></div>`
  const act = wrap.querySelector('.actions')
  for (const b of buttons) {
    const btn = document.createElement('button')
    btn.className = 'vb brk' + (b.primary === false ? '' : ' can')
    btn.setAttribute('data-nav', 'true')
    btn.innerHTML = b.label
    btn.onclick = () => { closeModal(); b.onClick() }
    act.appendChild(btn)
  }
  document.body.appendChild(wrap)
  _modal = wrap
}
function closeModal() { _modal?.remove(); _modal = null }
const ledger = rows => `<div class="ledger">${rows.map(([l, v, c = 'v']) =>
  `<span class="lbl">${l}</span><span class="dots"></span><span class="${c}">${v}</span>`).join('')}</div>`

// ═══ A: BOSS ═══════════════════════════════════════════════════════════════

const TWISTS = {
  eclipse: {
    name: 'Eclipse',
    rule: c => `<b style="color:${COLOR_HEX[c]}">${colorName(c)}</b> balls pay nothing`,
    plain: c => `${colorName(c)} balls pay nothing`,
  },
  fizzle: {
    name: 'Fizzle',
    rule: () => 'Only chains of <b>10+</b> pay a chain bonus',
    plain: () => 'Only chains of 10+ pay a chain bonus',
  },
  short_fuse: {
    name: 'Short fuse',
    rule: () => '<b>One tap fewer</b> this round',
    plain: () => 'One tap fewer this round',
  },
}
const TWIST_IDS = Object.keys(TWISTS)

/** Twist for boss round n: fixed by the run seed, so it can be shown from round 1. */
export function bossTwist(n) {
  const r = seededRng(deriveRoundSeed(getState().runSeed, n + 0x4b055))
  const id = TWIST_IDS[Math.floor(r() * TWIST_IDS.length)]
  const color = COLOR_ORDER[Math.floor(r() * COLOR_ORDER.length)]
  return { id, color, ...TWISTS[id], ruleHtml: TWISTS[id].rule(color), ruleText: TWISTS[id].plain(color) }
}
function nextBossRound(n) {
  if (n <= FINAL_ROUND) return FINAL_ROUND
  return FINAL_ROUND + Math.ceil((n - FINAL_ROUND) / ENDLESS_BOSS_EVERY) * ENDLESS_BOSS_EVERY
}
const activeTwist = () => {
  const rd = getRoundState()
  return BOSS && rd?.isBoss ? bossTwist(rd.number) : null
}

const BOSS_KEY = 'poppen_runend_boss'
function bossRecord() { try { return JSON.parse(localStorage.getItem(BOSS_KEY)) ?? {} } catch { return {} } }
function saveBossRecord(r) { localStorage.setItem(BOSS_KEY, JSON.stringify(r)) }

// ═══ B: PRESTIGE (Fallout + Lab) ═══════════════════════════════════════════

const META_KEY = 'poppen_meta_v1'
function meta() {
  let m
  try { m = JSON.parse(localStorage.getItem(META_KEY)) } catch { m = null }
  m ??= {}
  m.fallout ??= 0; m.lv ??= {}; m.runs ??= 0; m.best ??= 0; m.totalEarned ??= 0
  return m
}
function saveMeta(m) { localStorage.setItem(META_KEY, JSON.stringify(m)) }

// Lab upgrades. Every one is a head start, never a new rule, so the run itself
// stays the same game; per-color ones follow the "every upgrade is per color" rule.
const LAB = [
  { id: 'seed',      name: 'Seed money',  max: 4, cost: l => 5 * Math.pow(2, l),
    desc: l => `Start each run with ◆${75 * (l + 1)}` },
  { id: 'refresh',   name: 'Spare board', max: 2, cost: l => [10, 25][l],
    desc: l => `+${l + 1} refresh every round` },
  { id: 'insurance', name: 'Lead lining', max: 2, cost: l => [8, 20][l],
    desc: l => `Keep ${50 + 25 * l}% of your pot when a run fails` },
  { id: 'relic',     name: 'Lucky charm', max: 1, cost: () => 15,
    desc: () => 'Start each run with a random common relic' },
]
const VET_MAX = 2
const vetCost = l => [6, 15][l]
const keepPct = m => 25 + 25 * (m.lv.insurance ?? 0)

/** Fallout gained by one bank in round n: grows with depth, so pushing on pays. */
const bankGain = n => 1 + n
/** Coin price of the k-th bank this shop visit. */
const bankCost = (goal, k) => Math.ceil(0.4 * (goal || 300) * Math.pow(1.6, k))
let _banksThisVisit = 0

// ═══ Hooks ═════════════════════════════════════════════════════════════════

export function popMult(colorKey) {
  const t = activeTwist()
  return t?.id === 'eclipse' && t.color === colorKey ? 0 : 1
}

export function chainBonus(len, bonus) {
  const t = activeTwist()
  return t?.id === 'fizzle' && len < 10 ? 0 : bonus
}

export function onNewRun() {
  const st = getState()
  st.reEndless = false
  st.reSettled = null
  st.falloutPot = 0
  if (PRESTIGE) {
    const m = meta()
    st.coins += 75 * (m.lv.seed ?? 0)
    for (const c of COLOR_ORDER) {
      const v = m.lv['vet_' + c] ?? 0
      if (!v) continue
      const b = st.colorBuckets[c]
      b.diameterLevel = (b.diameterLevel ?? 0) + v
      b.durationLevel = (b.durationLevel ?? 0) + v
      b.speedLevel    = (b.speedLevel ?? 0) + v
    }
    if (m.lv.relic) {
      const commons = Object.values(RelicDefs).filter(r => (r.rarity ?? 'common') === 'common')
      const r = seededRng(st.runSeed ^ 0x1ab)
      if (commons.length) st.relics.push(commons[Math.floor(r() * commons.length)].id)
    }
  }
  saveNow()
}

export function onRoundStart() {
  const rd = getRoundState()
  if (rd.reApplied) return
  const patch = { reApplied: true }
  if (PRESTIGE) patch.refreshesLeft = rd.refreshesLeft + (meta().lv.refresh ?? 0)
  const t = activeTwist()
  if (t?.id === 'short_fuse') patch.clicksLeft = Math.max(1, rd.clicksLeft - 1)
  setRoundState(patch)
  if (t) {
    modal({
      title: `Boss: ${t.name}`, kind: 'boss',
      html: `<p class="re-rule">${t.ruleHtml}</p>${ledger([['Quota', fmt(rd.goal), 'v money-c'], ['Round', rd.number]])}`,
      buttons: [{ label: 'Fight &#8250;', onClick: () => {} }],
    })
  }
}

export function hudText() {
  const rd = getRoundState()
  if (!rd) return ''
  if (BOSS) {
    if (rd.isBoss) return `<span class="re-hud boss">Boss · ${bossTwist(rd.number).name}</span>`
    const b = nextBossRound(rd.number)
    return `<span class="re-hud">Boss in ${b - rd.number}</span>`
  }
  if (PRESTIGE) {
    const pot = getState().falloutPot ?? 0
    return pot ? `<span class="re-hud fall">☢ ${fmt(pot)} at risk</span>` : ''
  }
  return ''
}

export function storeHeadText(rd) {
  if (BOSS) {
    const n = rd.number + 1
    const b = nextBossRound(n)
    const t = bossTwist(b)
    return `<span class="re-sh">${b === n ? 'Next round is the boss' : `Boss at round ${b}`}: <b>${t.name}</b>, ${t.ruleHtml}</span>`
  }
  if (PRESTIGE) {
    const pot = getState().falloutPot ?? 0
    const m = meta()
    return `<span class="re-sh">Pot <b class="fall">☢ ${fmt(pot)}</b> at risk · Lab <b class="fall">☢ ${fmt(m.fallout)}</b> · fail and you keep ${keepPct(m)}%</span>`
  }
  return ''
}

export function onStoreOpen() { _banksThisVisit = 0 }

/** Prestige: Bank card in the shop's card grid. */
export function storeCards({ cards, offerCard, spendable, rerender }) {
  if (!PRESTIGE) return
  const rd = getRoundState()
  const gain = bankGain(rd.number)
  const cost = bankCost(rd.goal, _banksThisVisit)
  cards.prepend(offerCard({
    k: '#d4ff4a',
    art: `<span class="re-rad">☢</span>`,
    name: 'Bank fallout',
    sub: `<span class="lbl">pot ☢ ${fmt(getState().falloutPot ?? 0)}</span>`,
    up: `+☢ ${gain} to your pot (more each round)`,
    down: 'Pot is at risk until you cash out',
    cost, spendable, status: null,
    onBuy: () => {
      const st = getState()
      if (st.coins - rd.goal < cost) return
      st.coins -= cost
      st.falloutPot = (st.falloutPot ?? 0) + gain
      _banksThisVisit++
      saveNow()
      rerender()
    },
  }))
}

/** Prestige: Cash out button in the shop header (two presses, no browser dialog). */
export function storeHeadButtons({ container, rd, endRunToLab }) {
  container.querySelector('.re-cash')?.remove()
  if (!PRESTIGE) return
  const btn = document.createElement('button')
  btn.className = 'vb brk can lg re-cash'
  btn.setAttribute('data-nav', 'true')
  const label = () => `Cash out <span class="fall">☢ ${fmt(getState().falloutPot ?? 0)}</span>`
  btn.innerHTML = label()
  let armed = false
  btn.onclick = () => {
    if (!armed) { armed = true; btn.classList.add('armed'); btn.innerHTML = 'End run and keep it all?'; setTimeout(() => { armed = false; btn.classList.remove('armed'); btn.innerHTML = label() }, 3000); return }
    const st = getState()
    const m = meta()
    const pot = st.falloutPot ?? 0
    m.fallout += pot; m.totalEarned += pot; m.runs++; m.best = Math.max(m.best, rd.number)
    saveMeta(m)
    st.falloutPot = 0
    st.reSettled = { cashedOut: true, pot, round: rd.number }
    saveNow()
    endRunToLab({ title: 'Cashed out', rows: [['Reached', `Round ${rd.number}`], ['Kept', `☢ ${fmt(pot)}`, 'v fall']] })
  }
  container.appendChild(btn)
}
export function refreshCashOut(container) {
  const sh = document.querySelector('#between-store .re-sh')
  if (sh && PRESTIGE) sh.outerHTML = storeHeadText(getRoundState())
  const b = container.querySelector('.re-cash')
  if (b && !b.classList.contains('armed')) b.innerHTML = `Cash out <span class="fall">☢ ${fmt(getState().falloutPot ?? 0)}</span>`
}

/** Called when a quota is met. Returns true if this module showed the screen. */
export function onRoundPassed(rd, { carried, openShop, newRun }) {
  if (!BOSS || !rd.isBoss) return false
  const st = getState()
  const t = bossTwist(rd.number)
  const rec = bossRecord()
  if (rd.number === FINAL_ROUND && !st.reEndless) {
    rec.wins = (rec.wins ?? 0) + 1
    rec.best = Math.max(rec.best ?? 0, rd.number)
    saveBossRecord(rec)
    modal({
      title: 'Run won', kind: 'win',
      html: `<p class="re-rule">You beat <b>${t.name}</b>.</p>${ledger([
        ['Run earned', fmt(st.stats.current.totalEarned), 'v money-c'],
        ['Best chain', st.stats.bestChainLength ?? 0],
        ['Runs won', rec.wins],
      ])}<p class="re-note">Keep going: the quota keeps climbing and a new boss comes every ${ENDLESS_BOSS_EVERY} rounds.</p>`,
      buttons: [
        { label: '&#9654; New run', primary: false, onClick: newRun },
        { label: 'Keep going: endless &#8250;', onClick: () => { st.reEndless = true; saveNow(); openShop('Boss beaten') } },
      ],
    })
  } else {
    rec.best = Math.max(rec.best ?? 0, rd.number)
    saveBossRecord(rec)
    modal({
      title: 'Boss beaten', kind: 'win',
      html: `<p class="re-rule">${t.name} is down.</p>${ledger([['To spend', fmt(carried), 'num money'], ['Next boss', `Round ${rd.number + ENDLESS_BOSS_EVERY}`]])}`,
      buttons: [{ label: 'Open shop &#8250;', onClick: () => openShop('Boss beaten') }],
    })
  }
  return true
}

/** Called when a quota is missed. Returns true if this module showed the screen. */
export function onRunFailed(rd, { newRun }) {
  const st = getState()
  const short = [['Quota', fmt(rd.goal), 'v money-c'], ['You had', fmt(st.coins), 'v money-c'], ['Reached', `Round ${rd.number}`]]
  if (BOSS) {
    const rec = bossRecord()
    rec.best = Math.max(rec.best ?? 0, rd.number - 1)
    saveBossRecord(rec)
    const t = rd.isBoss ? bossTwist(rd.number) : null
    modal({
      title: t ? `${t.name} wins` : 'Run over', kind: 'fail',
      html: ledger([...short, ['Best round', rec.best], ['Runs won', rec.wins ?? 0]]),
      buttons: [{ label: '&#9654; New run', onClick: newRun }],
    })
    return true
  }
  if (PRESTIGE) {
    // Settle once (a reload on the fail screen must not pay twice).
    if (!st.reSettled) {
      const m = meta()
      const pot = st.falloutPot ?? 0
      const kept = Math.floor(pot * keepPct(m) / 100)
      m.fallout += kept; m.totalEarned += kept; m.runs++; m.best = Math.max(m.best, rd.number - 1)
      saveMeta(m)
      st.reSettled = { pot, kept }
      st.falloutPot = 0
      saveNow()
    }
    const { pot, kept } = st.reSettled
    openLab({ title: 'Run over', kind: 'fail', rows: [...short, ['Pot', `☢ ${fmt(pot)}`, 'v fall'], ['Kept', `☢ ${fmt(kept)}`, 'v fall']], newRun })
    return true
  }
  return false
}

// ─── The Lab (prestige meta shop) ─────────────────────────────────────────

export function openLab({ title = 'The Lab', kind = 'win', rows = [], newRun }) {
  closeModal()
  const wrap = document.createElement('div')
  wrap.className = 'overlay re-overlay re-lab'
  document.body.appendChild(wrap)
  _modal = wrap
  const render = () => {
    const m = meta()
    const row = (name, desc, lv, max, cost, onBuy, k) => {
      const maxed = lv >= max
      const can = !maxed && m.fallout >= cost
      const el = document.createElement('div')
      el.className = 're-lab-row'
      if (k) el.style.setProperty('--c', k)
      el.innerHTML = `<div class="re-lab-what"><b>${esc(name)}</b><span>${maxed ? 'Maxed' : esc(desc)}</span></div>
        <span class="re-lv">${'●'.repeat(lv)}${'○'.repeat(max - lv)}</span>`
      const b = document.createElement('button')
      b.className = 'vb brk' + (can ? ' can' : '')
      b.disabled = !can
      b.setAttribute('data-nav', 'true')
      b.innerHTML = maxed ? 'Max' : `<span class="fall">☢ ${cost}</span>`
      b.onclick = () => { const mm = meta(); if (mm.fallout < cost) return; mm.fallout -= cost; onBuy(mm); saveMeta(mm); render() }
      el.appendChild(b)
      return el
    }
    wrap.innerHTML = `<div class="modal brk re-lab-card ${kind === 'fail' ? 'reo-fail' : 'reo-win'}">
      <h2 class="o">${esc(title)}</h2>
      ${rows.length ? ledger(rows) : ''}
      <div class="re-lab-head"><span class="lbl">The Lab · permanent head starts</span><span class="fall big">☢ ${fmt(m.fallout)}</span></div>
      <div class="re-lab-list"></div>
      <div class="re-lab-sub lbl">Veteran colors: start with +1 Size, Hold and Speed per level</div>
      <div class="re-lab-list re-vets"></div>
      <p class="re-note">Runs ${m.runs} · best round ${m.best} · fallout earned ${fmt(m.totalEarned)}</p>
      <div class="actions"></div></div>`
    const list = wrap.querySelector('.re-lab-list')
    for (const u of LAB) {
      const lv = m.lv[u.id] ?? 0
      list.appendChild(row(u.name, u.desc(lv), lv, u.max, u.cost(Math.min(lv, u.max - 1)), mm => { mm.lv[u.id] = lv + 1 }))
    }
    const vets = wrap.querySelector('.re-vets')
    for (const c of COLOR_ORDER) {
      const id = 'vet_' + c, lv = m.lv[id] ?? 0
      vets.appendChild(row(`Veteran ${colorName(c)}`, `${colorName(c)} starts at level ${lv + 1}`, lv, VET_MAX, vetCost(Math.min(lv, VET_MAX - 1)), mm => { mm.lv[id] = lv + 1 }, COLOR_HEX[c]))
    }
    const go = document.createElement('button')
    go.className = 'vb brk can lg'
    go.setAttribute('data-nav', 'true')
    go.innerHTML = '&#9654; Start new run'
    go.onclick = () => { closeModal(); newRun() }
    wrap.querySelector('.actions').appendChild(go)
  }
  render()
}

/** Page reloaded while a run was over: reopen the Lab after a cash-out. */
export function onReloadRunOver({ newRun }) {
  const s = getState().reSettled
  if (!PRESTIGE || !s?.cashedOut) return false
  openLab({ title: 'Cashed out', rows: [['Reached', `Round ${s.round}`], ['Kept', `☢ ${fmt(s.pot)}`, 'v fall']], newRun })
  return true
}
