// src/runEnd/index.js — the hybrid run ending.
//
// Run shape: a boss every 6 rounds (mode.js). Round 12's boss wins the run;
// after that the run can go on in endless, with a boss every 6 rounds.
//
// Meta currency (name in META below, so a rename is one line):
//   • Silent until the run's first boss is beaten. Before that nothing is earned
//     and nothing about it is shown. A player who has never beaten a boss never
//     sees it at all.
//   • The first boss kill of a run pays the first currency and offers
//     "cash out" or "continue".
//   • ONE free bank, ever: the player's first-ever boss kill banks a small share
//     for free, to teach banking. Never again after that.
//   • After the first boss, each cleared round adds to an AT-RISK pot.
//   • Shop Bank cards cost coins (a share of the NEXT quota, expensive) and
//     PROTECT a percentage of the pot (moves it to "safe").
//   • Later bosses (round 12, every endless boss) lock the whole pot in (safe).
//   • Failing a round loses everything not safe. Cashing out (shop strip, or the
//     boss screen) ends the run and keeps pot + safe.
//
// main.js calls these hooks:
//   popMult(colorKey)          coin multiplier per pop (boss twist: Eclipse)
//   chainBonus(len, bonus)     chain-end bonus after boss twists (Fizzle)
//   onNewRun()                 after store.startNewRun(): reset pot, Lab head starts
//   onRoundStart()             per-round rules (Short fuse, Lab refreshes) + boss banner
//   hudText()                  short line under the round number
//   roundClearRows(rd)         extra rows on the "Round cleared" screen
//   storeHeadText(rd)          strip at the top of the shop
//   storeCards(ctx)            Bank cards in the shop
//   storeHeadButtons(ctx)      Cash out button in the shop strip
//   onRoundPassed(rd, ctx)     true if handled (boss rounds)
//   onRunFailed(rd, ctx)       true if handled
//   onReloadRunOver(ctx)       reopen the end screen after a reload

import './runEnd.css'
import { FINAL_ROUND, BOSS_EVERY } from './mode.js'
import { getState, getRoundState, setRoundState, saveNow, COLOR_ORDER, COLOR_HEX } from '../store.js'
import { RelicDefs, getRoundGoal } from '../balance/config.js'
import { seededRng, deriveRoundSeed } from '../rng.js'
import { fmt } from '../ui/fmt.js'
import { colorName } from '../ui/shopGrid.js'

// ─── Name and first-guess numbers (ALL TUNABLE) ───────────────────────────

/** Meta currency name. Rename pending: change it here only. */
export const META = { name: 'Fallout', icon: '☢' }

const TUNE = {
  firstBossPay: 10,          // first boss of a run pays this into the pot
  bossPay:      10,          // every later boss (round 12, endless) pays this, then locks the pot
  roundPay:     n => n,      // a cleared normal round after the first boss pays its round number
  freeBankShare: 0.25,       // the one free bank ever: this share of the pot (rounded up)
  // Bank cards: protect pct of the current pot, cost = costShare × NEXT quota.
  banks: [
    { pct: 25, costShare: 0.15 },
    { pct: 50, costShare: 0.35 },
  ],
  repeatBankMult: 1.6,       // each further bank in one shop visit costs this much more
}

const C = n => `<span class="fall">${META.icon} ${fmt(n)}</span>`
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

// ─── Bosses ───────────────────────────────────────────────────────────────

const TWISTS = {
  eclipse: {
    name: 'Eclipse',
    rule: c => `<b style="color:${COLOR_HEX[c]}">${colorName(c)}</b> balls pay nothing`,
  },
  fizzle: {
    name: 'Fizzle',
    rule: () => 'Only chains of <b>10+</b> pay a chain bonus',
  },
  short_fuse: {
    name: 'Short fuse',
    rule: () => '<b>One tap fewer</b> this round',
  },
}
const TWIST_IDS = Object.keys(TWISTS)

/** Twist for boss round n: fixed by the run seed, so it can be shown ahead. */
export function bossTwist(n) {
  const r = seededRng(deriveRoundSeed(getState().runSeed, n + 0x4b055))
  const id = TWIST_IDS[Math.floor(r() * TWIST_IDS.length)]
  const color = COLOR_ORDER[Math.floor(r() * COLOR_ORDER.length)]
  return { id, color, name: TWISTS[id].name, ruleHtml: TWISTS[id].rule(color) }
}
const nextBossRound = n => Math.ceil(n / BOSS_EVERY) * BOSS_EVERY
const activeTwist = () => {
  const rd = getRoundState()
  return rd?.isBoss ? bossTwist(rd.number) : null
}

// ─── Meta save (between runs) ─────────────────────────────────────────────

const META_KEY = 'poppen_meta_v2'
function meta() {
  let m
  try { m = JSON.parse(localStorage.getItem(META_KEY)) } catch { m = null }
  m ??= {}
  m.cur ??= 0; m.lv ??= {}; m.runs ??= 0; m.best ??= 0; m.totalEarned ??= 0; m.wins ??= 0
  m.unlocked ??= false       // has ever beaten a boss: the meta layer is visible
  m.freeBankUsed ??= false   // the one free bank, ever
  return m
}
function saveMeta(m) { localStorage.setItem(META_KEY, JSON.stringify(m)) }

// Lab: permanent head starts (carried over from prototype B as placeholders
// until the Payload/unlock design is built). Lead lining is gone: a failed
// round now loses the whole unbanked pot.
const LAB = [
  { id: 'seed',    name: 'Seed money',  max: 4, cost: l => 5 * Math.pow(2, l),
    desc: l => `Start each run with ◆${75 * (l + 1)}` },
  { id: 'refresh', name: 'Spare board', max: 2, cost: l => [10, 25][l],
    desc: l => `+${l + 1} refresh every round` },
  { id: 'relic',   name: 'Lucky charm', max: 1, cost: () => 15,
    desc: () => 'Start each run with a random common relic' },
]
const VET_MAX = 2
const vetCost = l => [6, 15][l]

// ─── Run pot ──────────────────────────────────────────────────────────────

const pot  = () => getState().rePot ?? 0
const safe = () => getState().reSafe ?? 0
const earning = () => !!getState().reEarning

function settle(kind, extra = {}) {
  const st = getState()
  if (st.reSettled) return st.reSettled
  const m = meta()
  const lost = kind === 'fail' ? pot() : 0
  const kept = kind === 'fail' ? safe() : pot() + safe()
  m.cur += kept; m.totalEarned += kept; m.runs++
  m.best = Math.max(m.best, extra.round ?? 0)
  saveMeta(m)
  st.rePot = 0; st.reSafe = 0
  st.reSettled = { kind, lost, kept, ...extra }
  saveNow()
  return st.reSettled
}

function endScreenRows(s) {
  const rows = []
  if (s.rows) rows.push(...s.rows)
  rows.push(['Reached', `Round ${s.round}`])
  if (s.lost) rows.push(['Lost', C(s.lost), 'v bad'])
  rows.push(['Kept', C(s.kept), 'v'])
  return rows
}
const endTitle = s => s.kind === 'fail' ? (s.bossName ? `${s.bossName} wins` : 'Run over') : s.kind === 'won' ? 'Run won' : 'Cashed out'

function cashOut(rd, newRun, kind = 'cash') {
  setRoundState({ runOver: true })
  const s = settle(kind, { round: rd.number })
  openLab({ title: endTitle(s), kind: 'win', rows: endScreenRows(s), newRun })
}

// ─── Menu hooks ───────────────────────────────────────────────────────────

/** For the main menu: has a boss ever been beaten (Lab visible), and is a pot at risk. */
export function menuInfo() {
  return { labUnlocked: meta().unlocked, atRisk: earning() && pot() > 0, earning: earning() }
}
/** Leaving a live run from the menu counts as a failed run: the unbanked pot is lost. */
export function abandonRun() {
  const st = getState()
  if (!earning() || st.reSettled) return
  settle('fail', { round: getRoundState()?.number ?? 0 })
}
export function closeOverlays() { closeModal() }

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
  st.reEarning = false
  st.rePot = 0
  st.reSafe = 0
  st.rePaid = 0
  st.reFreeBank = null
  st.reFirstBossRound = 0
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
  saveNow()
}

export function onRoundStart() {
  const rd = getRoundState()
  if (rd.reApplied) return
  const patch = { reApplied: true }
  patch.refreshesLeft = rd.refreshesLeft + (meta().lv.refresh ?? 0)
  const t = activeTwist()
  if (t?.id === 'short_fuse') patch.clicksLeft = Math.max(1, rd.clicksLeft - 1)
  setRoundState(patch)
  if (t) {
    const locks = rd.number > BOSS_EVERY || earning()
    modal({
      title: `Boss: ${t.name}`, kind: 'boss',
      html: `<p class="re-rule">${t.ruleHtml}</p>${ledger([['Quota', fmt(rd.goal), 'v money-c'], ['Round', rd.number]])}
        ${meta().unlocked ? `<p class="re-note">${locks ? `Beat it to lock your pot in.` : `Beat it to start earning ${META.name}.`}</p>` : ''}`,
      buttons: [{ label: 'Fight &#8250;', onClick: () => {} }],
    })
  }
}

export function hudText() {
  const rd = getRoundState()
  if (!rd) return ''
  const bossPart = rd.isBoss
    ? `<span class="re-hud boss">Boss · ${bossTwist(rd.number).name}</span>`
    : `<span class="re-hud">Boss in ${nextBossRound(rd.number) - rd.number}</span>`
  const potPart = earning() ? `<span class="re-hud fall">${META.icon} ${fmt(pot())} at risk</span>` : ''
  return bossPart + potPart
}

/** Extra rows on the normal "Round cleared" screen (pay was added in onRoundPassed). */
export function roundClearRows(rd) {
  if (!earning()) return []
  return [[META.name, `+${META.icon} ${fmt(TUNE.roundPay(rd.number))} at risk`, 'v fall']]
}

export function storeHeadText(rd) {
  const n = rd.number + 1
  const b = nextBossRound(n)
  const t = bossTwist(b)
  const boss = `${b === n ? 'Next round is the boss' : `Boss at round ${b}`}: <b>${t.name}</b>, ${t.ruleHtml}`
  if (!earning()) return `<span class="re-sh">${boss}</span>`
  return `<span class="re-sh">Pot ${C(pot())} at risk · ${C(safe())} safe · fail a round and the pot is gone<br>${boss}</span>`
}

let _banksThisVisit = 0
export function onStoreOpen() { _banksThisVisit = 0 }

/** Bank cards: pay coins to move a share of the at-risk pot to safe. */
export function storeCards({ cards, offerCard, spendable, rerender }) {
  if (!earning() || pot() <= 0) return
  const rd = getRoundState()
  const nextGoal = getRoundGoal(rd.number + 1)
  const repeat = Math.pow(TUNE.repeatBankMult, _banksThisVisit)
  for (const bk of [...TUNE.banks].reverse()) {
    const cost = Math.ceil(bk.costShare * nextGoal * repeat)
    const amt = Math.ceil(pot() * bk.pct / 100)
    cards.prepend(offerCard({
      k: '#d4ff4a',
      art: `<span class="re-rad">${META.icon}</span>`,
      name: `Bank ${bk.pct}%`,
      sub: `<span class="lbl">pot ${META.icon} ${fmt(pot())}</span>`,
      up: `Make ${META.icon} ${fmt(amt)} of your pot safe`,
      down: _banksThisVisit ? `Costs more each bank this visit` : 'The rest stays at risk',
      cost, spendable, status: null,
      onBuy: () => {
        const st = getState()
        if (st.coins - rd.goal < cost || pot() <= 0) return
        const a = Math.ceil(pot() * bk.pct / 100)
        st.coins -= cost
        st.rePot = pot() - a
        st.reSafe = safe() + a
        _banksThisVisit++
        saveNow()
        rerender()
      },
    }))
  }
}

/** Cash out button in the shop strip (two presses, no browser dialog). */
export function storeHeadButtons({ container, rd, newRun, hideStore }) {
  container.querySelector('.re-cash')?.remove()
  if (!earning()) return
  const btn = document.createElement('button')
  btn.className = 'vb brk can lg re-cash'
  btn.setAttribute('data-nav', 'true')
  const label = () => `Cash out ${C(pot() + safe())}`
  btn.innerHTML = label()
  let armed = false
  btn.onclick = () => {
    if (!armed) {
      armed = true; btn.classList.add('armed'); btn.innerHTML = 'End run and keep it all?'
      setTimeout(() => { armed = false; btn.classList.remove('armed'); btn.innerHTML = label() }, 3000)
      return
    }
    hideStore()
    cashOut(rd, newRun)
  }
  container.appendChild(btn)
}
export function refreshCashOut(container) {
  const sh = document.querySelector('#between-store .re-sh')
  if (sh) sh.outerHTML = storeHeadText(getRoundState())
  const b = container.querySelector('.re-cash')
  if (b && !b.classList.contains('armed')) b.innerHTML = `Cash out ${C(pot() + safe())}`
}

/** Called when a quota is met. Pays into the pot; returns true on boss rounds (screen shown here). */
export function onRoundPassed(rd, { carried, openShop, newRun }) {
  const st = getState()
  const n = rd.number
  const firstPay = st.rePaid !== n   // a reload on this screen must not pay twice

  if (!rd.isBoss) {
    if (firstPay && earning()) {
      st.rePot = pot() + TUNE.roundPay(n)
      st.rePaid = n
      saveNow()
    }
    return false
  }

  const t = bossTwist(n)
  const m = meta()
  const firstBossOfRun = !earning() || st.reFirstBossRound === n
  if (firstPay) {
    st.rePaid = n
    if (!earning()) {
      st.reEarning = true
      st.reFirstBossRound = n
      st.rePot = pot() + TUNE.firstBossPay
      if (!m.freeBankUsed) {
        const free = Math.ceil(st.rePot * TUNE.freeBankShare)
        st.rePot -= free
        st.reSafe = safe() + free
        st.reFreeBank = { round: n, free }
        m.freeBankUsed = true
      }
    } else {
      st.rePot = pot() + TUNE.bossPay
      st.reSafe = safe() + pot()   // later bosses lock the pot in
      st.rePot = 0
    }
    m.unlocked = true
    saveMeta(m)
    saveNow()
  }

  const won = n === FINAL_ROUND && !st.reEndless
  const cashBtn = { label: `Cash out ${C(pot() + safe())}`, primary: false, onClick: () => cashOut(rd, newRun, won ? 'won' : 'cash') }

  if (firstBossOfRun) {
    const fb = st.reFreeBank?.round === n ? st.reFreeBank : null
    const html = fb
      ? `<p class="re-rule">${t.name} is down. You earned your first <b class="fall">${META.name}</b>.</p>
         ${ledger([['Boss pays', C(TUNE.firstBossPay)], ['Banked free', C(fb.free)], ['At risk', C(pot())]])}
         <p class="re-note">${META.name} buys permanent head starts between runs. From now on every round you clear adds to your pot, but the pot is <b>at risk</b>: fail a round and you lose everything not banked.</p>
         <p class="re-note">Banking costs coins in the shop and only makes part of the pot safe. This first bank was free, the only free one you get. Cash out in any shop to keep it all. The next boss locks the pot in.</p>`
      : `<p class="re-rule">${t.name} is down.</p>
         ${ledger([['Boss pays', C(TUNE.firstBossPay)], ['At risk', C(pot())], ['Safe', C(safe())], ['To spend', fmt(carried), 'num money']])}
         <p class="re-note">Cash out now and keep it, or push on: each round adds to the pot, a fail loses what isn't banked, and the boss at round ${n + BOSS_EVERY} locks it in.</p>`
    modal({
      title: 'Boss beaten', kind: 'win', html,
      buttons: [cashBtn, { label: 'Continue &#8250;', onClick: () => openShop('Boss beaten') }],
    })
  } else if (won) {
    m.wins = (m.wins ?? 0) + (firstPay ? 1 : 0)
    saveMeta(m)
    modal({
      title: 'Run won', kind: 'win',
      html: `<p class="re-rule">You beat <b>${t.name}</b>. Your pot is locked in.</p>${ledger([
        ['Boss pays', C(TUNE.bossPay)],
        ['Safe', C(safe())],
        ['Run earned', fmt(st.stats.current.totalEarned), 'v money-c'],
        ['Runs won', m.wins],
      ])}<p class="re-note">Or keep going: a new pot starts, the quota keeps climbing and a boss comes every ${BOSS_EVERY} rounds to lock it in.</p>`,
      buttons: [
        { label: `Cash out ${C(safe())}`, primary: false, onClick: () => cashOut(rd, newRun, 'won') },
        { label: 'Keep going: endless &#8250;', onClick: () => { st.reEndless = true; saveNow(); openShop('Boss beaten') } },
      ],
    })
  } else {
    modal({
      title: 'Boss beaten', kind: 'win',
      html: `<p class="re-rule">${t.name} is down. Your pot is locked in.</p>${ledger([
        ['Boss pays', C(TUNE.bossPay)], ['Safe', C(safe())], ['To spend', fmt(carried), 'num money'], ['Next boss', `Round ${n + BOSS_EVERY}`],
      ])}`,
      buttons: [cashBtn, { label: 'Continue &#8250;', onClick: () => openShop('Boss beaten') }],
    })
  }
  return true
}

/** Called when a quota is missed: the at-risk pot is lost, safe is kept. */
export function onRunFailed(rd, { newRun }) {
  const st = getState()
  const t = rd.isBoss ? bossTwist(rd.number) : null
  const rows = [['Quota', fmt(rd.goal), 'v money-c'], ['You had', fmt(st.coins), 'v money-c']]
  const s = settle('fail', { round: rd.number, bossName: t?.name ?? null, rows })
  if (!meta().unlocked) {
    // Never beaten a boss: the meta layer stays invisible.
    modal({
      title: endTitle(s), kind: 'fail',
      html: ledger([...rows, ['Reached', `Round ${rd.number}`]]),
      buttons: [{ label: '&#9654; New run', onClick: newRun }],
    })
    return true
  }
  openLab({ title: endTitle(s), kind: 'fail', rows: endScreenRows(s), newRun })
  return true
}

/** Page reloaded while the run was over. */
export function onReloadRunOver({ newRun }) {
  const s = getState().reSettled
  if (!s || !meta().unlocked) return false
  openLab({ title: endTitle(s), kind: s.kind === 'fail' ? 'fail' : 'win', rows: endScreenRows(s), newRun })
  return true
}

// ─── The Lab (meta shop between runs) ─────────────────────────────────────

export function openLab({ title = 'The Lab', kind = 'win', rows = [], newRun, onBack }) {
  closeModal()
  const wrap = document.createElement('div')
  wrap.className = 'overlay re-overlay re-lab'
  document.body.appendChild(wrap)
  _modal = wrap
  const render = () => {
    const m = meta()
    const row = (name, desc, lv, max, cost, onBuy, k) => {
      const maxed = lv >= max
      const can = !maxed && m.cur >= cost
      const el = document.createElement('div')
      el.className = 're-lab-row'
      if (k) el.style.setProperty('--c', k)
      el.innerHTML = `<div class="re-lab-what"><b>${esc(name)}</b><span>${maxed ? 'Maxed' : esc(desc)}</span></div>
        <span class="re-lv">${'●'.repeat(lv)}${'○'.repeat(max - lv)}</span>`
      const b = document.createElement('button')
      b.className = 'vb brk' + (can ? ' can' : '')
      b.disabled = !can
      b.setAttribute('data-nav', 'true')
      b.innerHTML = maxed ? 'Max' : `<span class="fall">${META.icon} ${cost}</span>`
      b.onclick = () => { const mm = meta(); if (mm.cur < cost) return; mm.cur -= cost; onBuy(mm); saveMeta(mm); render() }
      el.appendChild(b)
      return el
    }
    wrap.innerHTML = `<div class="modal brk re-lab-card ${kind === 'fail' ? 'reo-fail' : 'reo-win'}">
      <h2 class="o">${esc(title)}</h2>
      ${rows.length ? ledger(rows) : ''}
      <div class="re-lab-head"><span class="lbl">The Lab · permanent head starts</span><span class="fall big">${META.icon} ${fmt(m.cur)}</span></div>
      <div class="re-lab-list"></div>
      <div class="re-lab-sub lbl">Veteran colors: start with +1 Size, Hold and Speed per level</div>
      <div class="re-lab-list re-vets"></div>
      <p class="re-note">Runs ${m.runs} · won ${m.wins} · best round ${m.best} · ${META.name} earned ${fmt(m.totalEarned)}</p>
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
    if (onBack) {
      const back = document.createElement('button')
      back.className = 'vb brk' + (newRun ? '' : ' can lg')
      back.setAttribute('data-nav', 'true')
      back.innerHTML = '&#8249; Back'
      back.onclick = () => { closeModal(); onBack() }
      wrap.querySelector('.actions').appendChild(back)
    }
    if (newRun) {
      const go = document.createElement('button')
      go.className = 'vb brk can lg'
      go.setAttribute('data-nav', 'true')
      go.innerHTML = '&#9654; Start new run'
      go.onclick = () => { closeModal(); newRun() }
      wrap.querySelector('.actions').appendChild(go)
    }
  }
  render()
}
