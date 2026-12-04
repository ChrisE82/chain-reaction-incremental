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

// Relic glyphs (UI only). Unknown relics fall back to their first letter.
const RELIC_GLYPH = {
  echo: '◌', lens: '◎', glass: '◇', warm_fusion: '♨', cool_fusion: '❄', spillover: '⇲',
  heatwave: '☀', deep_freeze: '✻', monochrome: '◐', chain_catalyst: '⛓', crowd: '⁂',
  warm_order: '▲', cool_order: '▼', cramped: '▣',
}
export const relicGlyph = r => RELIC_GLYPH[r.id] ?? (r.name?.[0] ?? '?')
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
 * Render the color × stat grid into `root`.
 * opts: { st, avail: () => number, free, suggestion, keyPrefix, onBuy(colorKey, type) }
 */
export function renderUpgradeGrid(root, opts) {
  const { st, avail, free = false, suggestion = null, keyPrefix = '', onBuy } = opts
  const cycle = getColorOrderProgress(st).cycle
  const grid = el('div', 'ugrid')
  grid.appendChild(el('div'))
  for (const c of STAT_COLS) {
    const h = el('div', 'colh')
    h.appendChild(el('b', null, c.icon))
    h.appendChild(document.createTextNode(c.label))
    grid.appendChild(h)
  }
  const colors = ownedColors(st)
  for (const colorKey of colors) {
    const bkt = st.colorBuckets[colorKey]
    const eff = relicBucket(st, colorKey)
    const hex = COLOR_HEX[colorKey]
    const rh = el('div', 'rowh'); rh.style.setProperty('--c', hex)
    rh.appendChild(el('span', 'dot'))
    const nm = el('span', null, colorName(colorKey))
    const specials = (bkt.specialBalls ?? []).map(t => SpecialBallDefs[t]?.icon ?? '').join(' ')
    const n = bkt.ballsOwned ?? 0
    nm.appendChild(el('small', null, `${n} ball${n === 1 ? '' : 's'}${specials ? ' ' + specials : ''}`))
    rh.appendChild(nm)
    grid.appendChild(rh)

    for (const { type } of STAT_COLS) {
      const level = bkt[type + 'Level'] ?? 0
      const cost  = colorUpgradeCost(type, level, cycle, colorKey)
      const cell  = el('button', 'cell')
      cell.style.setProperty('--c', hex)
      cell.dataset.cost = free ? 0 : cost
      cell.setAttribute('data-nav', 'true')
      cell.setAttribute('aria-label', `${colorName(colorKey)} ${STAT_LABEL[type]} level ${level}, costs ${fmt(cost)}`)
      const lv = el('span', 'lv', `Lv ${level}`)
      const e = Math.round(eff[type + 'Level'] ?? level)
      if (e !== level) lv.appendChild(el('span', e > level ? 'up' : 'dn', ` → ${e}`))
      cell.appendChild(lv)
      cell.appendChild(el('span', 'p', free ? 'Free' : fmt(cost)))
      if (suggestion && suggestion.color === colorKey && suggestion.upgradeType === type) cell.classList.add('best')
      attachArmedHold(cell, `${keyPrefix}${colorKey}-${type}`,
        () => onBuy(colorKey, type),
        () => free || avail() >= colorUpgradeCost(type, getLevel(colorKey, type), getColorOrderProgress(opts.getState()).cycle, colorKey))
      grid.appendChild(cell)
    }
  }
  function getLevel(colorKey, type) { return opts.getState().colorBuckets[colorKey]?.[type + 'Level'] ?? 0 }
  if (!colors.length) root.appendChild(el('div', 'ugrid-empty', 'Buy a ball to unlock upgrades.'))
  else root.appendChild(grid)
  refreshAffordability(root, avail())
  return grid
}

/** Tap-upgrade row (radius, duration): same cell style, applies to every tap. */
export function renderTapGrid(root, { st, avail, free = false, keyPrefix = '', onBuy, getState }) {
  const g = el('div', 'ugrid ugrid--tap')
  for (const [stat, label] of [['radius', 'Tap radius'], ['duration', 'Tap duration']]) {
    const level = st.clicks[stat + 'Level'] ?? 0
    const cost  = tapUpgradeCost(stat, level)
    const cell  = el('button', 'cell')
    cell.style.setProperty('--c', '#3ee0ff')
    cell.dataset.cost = free ? 0 : cost
    cell.setAttribute('data-nav', 'true')
    cell.appendChild(el('span', 'lv', `${label} · Lv ${level}`))
    cell.appendChild(el('span', 'p', free ? 'Free' : fmt(cost)))
    attachArmedHold(cell, `${keyPrefix}tap-${stat}`, () => onBuy(stat),
      () => free || avail() >= tapUpgradeCost(stat, getState().clicks[stat + 'Level'] ?? 0))
    g.appendChild(cell)
  }
  root.appendChild(g)
  refreshAffordability(root, avail())
}

/** Cheap per-frame update: light up the cells the player can afford right now. */
export function refreshAffordability(root, coins) {
  for (const c of root.querySelectorAll('.cell[data-cost]')) {
    const can = coins >= +c.dataset.cost
    if (c.classList.contains('can') !== can) { c.classList.toggle('can', can); c.disabled = !can }
  }
}

// ── Relics ────────────────────────────────────────────────────────────────
const tipEl = () => document.getElementById('tip')

export function relicTipHtml(relic) {
  const { up, down } = relicParts(relic.desc)
  const esc = s => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
  const r = rarityOf(relic)
  return `<b>${esc(relic.name)}</b><span class="tag ${r}">${colorName(r)}</span>` +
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
    const b = el('button', `relic r-${rarityOf(r)}`, relicGlyph(r))
    b.setAttribute('aria-label', `${r.name}: ${r.desc ?? ''}`)
    b.addEventListener('pointerenter', () => showTip(b, relicTipHtml(r)))
    b.addEventListener('pointerleave', hideTip)
    b.addEventListener('focus', () => showTip(b, relicTipHtml(r)))
    b.addEventListener('blur', hideTip)
    b.addEventListener('click', e => { e.stopPropagation(); showTip(b, relicTipHtml(r)); setTimeout(hideTip, 2500) })
    wrap.appendChild(b)
  }
  if (!relicIds.length) wrap.appendChild(el('div', 'lbl', 'No relics yet. They show up in the shop between rounds.'))
  root.appendChild(wrap)
}
