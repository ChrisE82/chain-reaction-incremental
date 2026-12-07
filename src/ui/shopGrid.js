// src/ui/shopGrid.js — shared UI pieces for the upgrades dock, the phone sheet
// and the between-round store: the color × stat upgrade grid, the relic strip
// and the relic tooltip. Purchases are passed in as callbacks so all game logic
// stays in main.js / store.js.

import { COLOR_ORDER, COLOR_HEX, colorUpgradeCost, getColorOrderProgress, tapUpgradeCost,
         SpecialBallDefs, RelicDefs } from '../store.js'
import { relicBucket } from '../relics.js'
import { attachArmedHold } from '../armedHold.js'
import { fmt } from './fmt.js'

export const STAT_COLS = [
  { type: 'value',    icon: '✦', label: 'Value' },
  { type: 'diameter', icon: '◉', label: 'Size'  },
  { type: 'duration', icon: '⏳', label: 'Hold'  },
  { type: 'speed',    icon: '➤', label: 'Speed' },
]
export const STAT_LABEL = Object.fromEntries(STAT_COLS.map(c => [c.type, c.label]))
export const colorName = c => c.charAt(0).toUpperCase() + c.slice(1)

// Relic shapes (UI only): line drawings, stroked in the rarity color.
const RELIC_SHAPE = {
  echo:           'M-15 0A15 15 0 1 1 15 0 M-9 0A9 9 0 1 1 9 0 M-3 0A3 3 0 1 1 3 0',
  lens:           'M-16 0Q0-14 16 0Q0 14-16 0Z M-5 0A5 5 0 1 0 5 0A5 5 0 1 0-5 0',
  glass:          'M0-16L16 0L0 16L-16 0Z M0-8L8 0L0 8L-8 0Z',
  warm_fusion:    'M0-16L14-8V8L0 16L-14 8V-8Z M0-7L6 4H-6Z',
  cool_fusion:    'M0-16L14-8V8L0 16L-14 8V-8Z M0 7L6-4H-6Z',
  spillover:      'M-12-14V2H12 M12 2L6-4 M12 2L6 8 M-12 14H12',
  heatwave:       'M-16 4Q-8-8 0 4T16 4 M-16-6Q-8-18 0-6T16-6',
  deep_freeze:    'M0-16V16 M-14-8L14 8 M-14 8L14-8 M-4-12L0-8L4-12 M-4 12L0 8L4 12',
  monochrome:     'M0-16A16 16 0 1 1 0 16A16 16 0 1 1 0-16 M0-16V16',
  chain_catalyst: 'M-15 0A6 6 0 1 1-3 0A6 6 0 1 1-15 0 M3 0A6 6 0 1 1 15 0A6 6 0 1 1 3 0 M-3 0H3',
  crowd:          'M-9-6A4 4 0 1 1-1-6A4 4 0 1 1-9-6 M1-6A4 4 0 1 1 9-6A4 4 0 1 1 1-6 M-4 6A4 4 0 1 1 4 6A4 4 0 1 1-4 6',
  warm_order:     'M0-16L5-5L16 0L5 5L0 16L-5 5L-16 0L-5-5Z',
  cool_order:     'M0-16L4-4L16 0L4 4L0 16L-4 4L-16 0L-4-4Z M0-6L6 0L0 6L-6 0Z',
  cramped:        'M-14-14H14V14H-14Z M-7-7H7V7H-7Z',
  overcharge:     'M3-16L-9 2H0L-3 16L9-2H0Z',
}
const RARITY_STROKE = { common: 'var(--steel)', uncommon: 'var(--white)', rare: 'url(#rg-prism)', legendary: 'var(--gold)' }
export function relicSvg(relic, size = 44) {
  const d = RELIC_SHAPE[relic.id] ?? 'M0-14L12 7H-12Z'
  const r = rarityOf(relic)
  return `<svg class="rshape r-${r}" width="${size}" height="${size}" viewBox="-21 -21 42 42" aria-hidden="true"><path d="${d}" fill="none" stroke="${RARITY_STROKE[r]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`
}
export const rarityOf   = r => r?.rarity ?? 'common'

/** Split a relic description into its upside and downside. */
export function relicParts(desc = '') {
  const parts = desc.split(' · ')
  const isDown = s => /−|-\d|loses|no bonus|cost|smaller|Shorter/i.test(s)
  let cut = parts.length
  for (let i = parts.length - 1; i > 0; i--) { if (isDown(parts[i])) cut = i; else break }
  return { up: parts.slice(0, cut).join(' · '), down: parts.slice(cut).join(' · ') }
}

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

export function ownedColors(st) {
  return COLOR_ORDER.filter(c => {
    const b = st.colorBuckets[c]
    return b && ((b.ballsOwned ?? 0) > 0 || (b.specialBalls?.length ?? 0) > 0)
  })
}

/**
 * Render the color × stat grid ("wires"): one wire per owned color, one ring per stat.
 * opts: { st, getState, avail: () => number, free, suggestion, keyPrefix, onBuy(colorKey, type) }
 */
export function renderUpgradeGrid(root, opts) {
  const { st, getState, avail, free = false, suggestion = null, keyPrefix = '', onBuy } = opts
  const cycle = getColorOrderProgress(st).cycle
  const colors = ownedColors(st)
  if (!colors.length) { root.appendChild(el('div', 'lbl', 'Buy a ball to unlock upgrades')); return }
  const grid = el('div', 'wires')
  grid.appendChild(el('div'))
  for (const c of STAT_COLS) grid.appendChild(el('div', 'colh lbl', c.label))
  const level = (colorKey, type) => getState().colorBuckets[colorKey]?.[type + 'Level'] ?? 0
  for (const colorKey of colors) {
    const bkt = st.colorBuckets[colorKey]
    const eff = relicBucket(st, colorKey)
    const hex = COLOR_HEX[colorKey]
    const head = el('div', 'wname'); head.style.setProperty('--k', hex)
    const orb = el('span', 'orb'); orb.style.setProperty('--c', hex)
    head.appendChild(orb)
    head.appendChild(el('span', 'wn', colorName(colorKey)))
    const specials = (bkt.specialBalls ?? []).map(t => SpecialBallDefs[t]?.icon ?? '').join(' ')
    head.appendChild(el('small', null, `×${bkt.ballsOwned ?? 0}${specials ? ' ' + specials : ''}`))
    grid.appendChild(head)
    STAT_COLS.forEach(({ type }, i) => {
      const lv   = bkt[type + 'Level'] ?? 0
      const cost = colorUpgradeCost(type, lv, cycle, colorKey)
      const slot = el('button', 'slot' + (i === STAT_COLS.length - 1 ? ' last' : ''))
      slot.style.setProperty('--k', hex)
      slot.dataset.cost = free ? 0 : cost
      slot.dataset.sug = `${colorKey}-${type}`
      slot.setAttribute('data-nav', 'true')
      slot.setAttribute('aria-label', `${colorName(colorKey)} ${STAT_LABEL[type]}, level ${lv}, costs ${fmt(cost)}`)
      const ring = el('span', 'ring', String(lv))
      const e = Math.round(eff[type + 'Level'] ?? lv)
      if (e !== lv) ring.appendChild(el('i', e > lv ? 'up' : 'dn', String(e)))
      slot.appendChild(ring)
      slot.appendChild(el('span', 'price', free ? 'Free' : '◆' + fmt(cost)))
      if (suggestion && suggestion.color === colorKey && suggestion.upgradeType === type) slot.classList.add('best')
      attachArmedHold(slot, `${keyPrefix}${colorKey}-${type}`, () => onBuy(colorKey, type),
        () => free || avail() >= colorUpgradeCost(type, level(colorKey, type), getColorOrderProgress(getState()).cycle, colorKey))
      grid.appendChild(slot)
    })
  }
  root.appendChild(grid)
  refreshAffordability(root, free ? Infinity : avail())
}

/** Tap upgrades (radius, duration) on their own cyan wire. */
export function renderTapGrid(root, { st, getState, avail, free = false, keyPrefix = '', onBuy }) {
  const grid = el('div', 'wires wires--tap')
  const head = el('div', 'wname'); head.style.setProperty('--k', 'var(--act)')
  head.appendChild(el('span', 'wn', 'Tap'))
  head.appendChild(el('small', null, 'every tap'))
  grid.appendChild(head)
  const defs = [['radius', 'Radius'], ['duration', 'Duration']]
  defs.forEach(([stat, label], i) => {
    const lv   = st.clicks[stat + 'Level'] ?? 0
    const cost = tapUpgradeCost(stat, lv)
    const slot = el('button', 'slot' + (i === defs.length - 1 ? ' last' : ''))
    slot.style.setProperty('--k', 'var(--act)')
    slot.dataset.cost = free ? 0 : cost
    slot.setAttribute('data-nav', 'true')
    slot.setAttribute('aria-label', `Tap ${label}, level ${lv}, costs ${fmt(cost)}`)
    slot.appendChild(el('span', 'ring', String(lv)))
    slot.appendChild(el('span', 'price', free ? 'Free' : '◆' + fmt(cost)))
    slot.appendChild(el('span', 'lbl', label))
    attachArmedHold(slot, `${keyPrefix}tap-${stat}`, () => onBuy(stat),
      () => free || avail() >= tapUpgradeCost(stat, getState().clicks[stat + 'Level'] ?? 0))
    grid.appendChild(slot)
  })
  root.appendChild(grid)
  refreshAffordability(root, free ? Infinity : avail())
}

/** Cheap per-frame update: light up whatever the player can afford right now. */
export function refreshAffordability(root, coins) {
  for (const c of root.querySelectorAll('[data-cost]')) {
    const can = coins >= +c.dataset.cost
    if (c.classList.contains('can') !== can || c.disabled === can) { c.classList.toggle('can', can); c.disabled = !can }
  }
}

/** Move the suggested-buy marker without rebuilding the grid. */
export function markSuggestion(root, sug) {
  const key = sug ? `${sug.color}-${sug.upgradeType}` : ''
  for (const c of root.querySelectorAll('[data-sug]')) c.classList.toggle('best', c.dataset.sug === key)
}

// ── Relics ────────────────────────────────────────────────────────────────
const tipEl = () => document.getElementById('tip')

export function relicTipHtml(relic) {
  const { up, down } = relicParts(relic.desc)
  const esc = s => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
  const r = rarityOf(relic)
  return `<b>${esc(relic.name)}</b><span class="rar ${r}">[ ${r} ]</span>` +
    (up ? `<p class="up">${esc(up)}</p>` : '') + (down ? `<p class="dn">${esc(down)}</p>` : '')
}

export function showTip(anchor, html) {
  const t = tipEl(); if (!t) return
  t.innerHTML = html
  t.classList.remove('hidden')
  const a = anchor.getBoundingClientRect(), w = t.offsetWidth, h = t.offsetHeight
  let x = Math.min(Math.max(8, a.left + a.width / 2 - w / 2), innerWidth - w - 8)
  let y = a.top - h - 8
  if (y < 8) y = a.bottom + 8
  t.style.left = x + 'px'; t.style.top = y + 'px'
}
export function hideTip() { tipEl()?.classList.add('hidden') }

export function renderRelicStrip(root, relicIds = []) {
  const wrap = el('div', 'relics')
  for (const id of relicIds) {
    const r = RelicDefs[id]; if (!r) continue
    const b = el('button', `relic r-${rarityOf(r)}`)
    b.innerHTML = relicSvg(r)
    b.setAttribute('aria-label', `${r.name}: ${r.desc ?? ''}`)
    b.addEventListener('pointerenter', () => showTip(b, relicTipHtml(r)))
    b.addEventListener('pointerleave', hideTip)
    b.addEventListener('focus', () => showTip(b, relicTipHtml(r)))
    b.addEventListener('blur', hideTip)
    b.addEventListener('click', e => { e.stopPropagation(); showTip(b, relicTipHtml(r)); setTimeout(hideTip, 2500) })
    wrap.appendChild(b)
  }
  if (!relicIds.length) wrap.appendChild(el('div', 'lbl', 'None yet. Relics show up in the shop between rounds.'))
  root.appendChild(wrap)
}
