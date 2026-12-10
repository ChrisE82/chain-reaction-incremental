// src/ui/menu.js — main menu (title screen) and settings.
//
// Shown on boot and from the HUD menu button. The board keeps drifting behind it
// (attract mode); main.js freezes the game while a chain is mid-flight.
// Items: Continue (a run in progress) · New run · How to play · The Lab (once the
// meta layer is unlocked) · Settings.

import './menu.css'
import { setOverlayZone } from '../gamepad.js'

/** Game title on the menu (rename pending: change it here). */
export const TITLE = 'Poppenheimer'

let root, items, panel
let open = false
let api = null

/**
 * api: {
 *   info()          → { inProgress, round, runOver, labUnlocked, atRisk }
 *   onContinue()    resume the current run
 *   onNewRun()      start a fresh run (abandoning the current one)
 *   onHowToPlay()   reset the tutorial and start a fresh run
 *   onLab()         open the Lab
 *   settings: [{ id, label, get(), set(v) }]
 * }
 */
export function initMenu(a) {
  api = a
  root = document.createElement('div')
  root.id = 'main-menu'
  root.className = 'hidden'
  root.innerHTML = `
    <div class="floor" aria-hidden="true"></div>
    <div class="mm-col">
      <h1 class="mm-title" aria-label="${TITLE}"><span class="o mm-echo" aria-hidden="true">${TITLE}</span><span class="o">${TITLE}</span></h1>
      <span class="lbl mm-sub">a chain reaction</span>
      <nav class="mm-items" aria-label="Main menu"></nav>
      <div class="mm-panel brk hidden" role="dialog" aria-label="Settings"></div>
    </div>
    <p class="lbl mm-foot">Tap to pop &#183; chain to win</p>`
  document.body.appendChild(root)
  items = root.querySelector('.mm-items')
  panel = root.querySelector('.mm-panel')
  root.addEventListener('pointerdown', e => e.stopPropagation())
}

export const isMenuOpen = () => open

export function showMenu() {
  open = true
  panel.classList.add('hidden')
  items.classList.remove('hidden')
  render()
  root.classList.remove('hidden')
  setOverlayZone(items)
}

export function hideMenu() {
  open = false
  root.classList.add('hidden')
  setOverlayZone(null)
}

function item(label, { primary = false, sub = '', onClick, danger = false } = {}) {
  const b = document.createElement('button')
  b.className = 'mm-item' + (primary ? ' primary' : '') + (danger ? ' danger' : '')
  b.setAttribute('data-nav', 'true')
  b.innerHTML = `<span class="mm-arrow" aria-hidden="true">&#9654;</span><span class="mm-l">${label}</span>${sub ? `<span class="lbl mm-s">${sub}</span>` : ''}`
  b.onclick = () => onClick(b)
  items.appendChild(b)
  return b
}

/** Two presses: the first arms it (red, says what you lose), the second does it. */
function armed(b, warn, go) {
  if (b.classList.contains('armed')) { go(); return }
  const old = b.innerHTML
  b.classList.add('armed')
  b.querySelector('.mm-l').textContent = warn
  b.querySelector('.mm-s')?.remove()
  setTimeout(() => { if (b.isConnected) { b.classList.remove('armed'); b.innerHTML = old } }, 3000)
}

function render() {
  items.innerHTML = ''
  const i = api.info()
  const live = i.inProgress && !i.runOver
  const lose = i.atRisk ? 'Abandon run? Pot is lost' : `Abandon round ${i.round}?`

  if (live) item('Continue', { primary: true, sub: `Round ${i.round}`, onClick: () => { hideMenu(); api.onContinue() } })
  item(live ? 'New run' : 'Play', {
    primary: !live,
    onClick: b => live ? armed(b, lose, () => { hideMenu(); api.onNewRun() }) : (hideMenu(), api.onNewRun()),
  })
  item('How to play', {
    sub: 'Plays the tutorial in a new run',
    onClick: b => live ? armed(b, lose, () => { hideMenu(); api.onHowToPlay() }) : (hideMenu(), api.onHowToPlay()),
  })
  if (i.labUnlocked) item('The Lab', { sub: 'Permanent head starts', onClick: () => api.onLab() })
  item('Settings', { onClick: () => openSettings() })
}

function openSettings() {
  items.classList.add('hidden')
  panel.classList.remove('hidden')
  const draw = () => {
    panel.innerHTML = `<h2 class="o">Settings</h2><div class="mm-rows"></div><div class="mm-acts"></div>`
    const rows = panel.querySelector('.mm-rows')
    for (const s of api.settings) {
      const row = document.createElement('div')
      row.className = 'mm-row'
      row.innerHTML = `<span class="mm-rl">${s.label}</span>`
      const on = s.get()
      const t = document.createElement('button')
      t.className = 'vb brk mm-tog' + (on ? ' on' : '')
      t.setAttribute('data-nav', 'true')
      t.setAttribute('aria-pressed', String(on))
      t.textContent = on ? 'On' : 'Off'
      t.onclick = () => { s.set(!s.get()); draw() }
      row.appendChild(t)
      rows.appendChild(row)
    }
    const back = document.createElement('button')
    back.className = 'vb brk can'
    back.setAttribute('data-nav', 'true')
    back.innerHTML = '&#8249; Back'
    back.onclick = () => { panel.classList.add('hidden'); items.classList.remove('hidden'); setOverlayZone(items) }
    panel.querySelector('.mm-acts').appendChild(back)
    setOverlayZone(panel)
  }
  draw()
}
