'use strict'

/**
 * Automatic fleet composition (編成) driven by poi's data and screen checks.
 *
 * The only thing that needs looking at is *where* a ship sits in the game's roster
 * list.  Everything else — which ships exist, their type, level, morale, equipment —
 * comes from poi, so no templates or OCR are involved in choosing a ship.
 *
 * Row targeting is self-correcting.  The client's list order is not documented, so
 * the flow assumes one (newest first), places a ship, and then checks poi to see who
 * actually went in.  That single observation reveals the offset between the assumed
 * order and the real one, and the next attempt uses it.  In practice this converges
 * on the first retry and never silently puts the wrong ship in a slot.
 */

const bridge = require('./bridge')
const fs = require('fs')
const path = require('path')
const poi = require('./poi')
const domain = require('./domain')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')
const formationSort = require('./formation-sort')
const { sleep } = require('./util')
const pacing = require('./pacing')
const png = require('./vision/png')
const match = require('./vision/match')

/**
 * Coordinates measured from the running client at 100% zoom.
 *
 * The six slots are laid out in two columns of three, and the roster list opens on
 * the right with a 45 px row pitch.
 */
const FORMATION_UI = {
  /** the port's 「編成」 button (second of the six on the bottom bar) */
  portEntry: { gx: 300, gy: 200 },
  /**
   * Fleet tabs along the top of the 編成 screen, one per deck.  The six slot positions
   * below are the same for every fleet — only the tab changes.
   */
  fleetTabs: {
    1: { gx: 196, gy: 180 },
    2: { gx: 240, gy: 180 },
    3: { gx: 285, gy: 180 },
    4: { gx: 330, gy: 180 },
  },
  slots: [
    { gx: 613, gy: 320 },
    { gx: 1125, gy: 320 },
    { gx: 613, gy: 490 },
    { gx: 1125, gy: 490 },
    { gx: 613, gy: 655 },
    { gx: 1125, gy: 655 },
  ],
  /**
   * Ship-list geometry.  Row 1 is centred at y≈241 and row 10 at y≈628, so the pitch
   * is 43 px — not the 45 that a rough "240 then 630" reading suggests, which put a
   * click 13 px off by the eighth row and landed between two ships.
   */
  rosterRow1: { gx: 800, gy: 241 },
  rosterPitch: 43,
  /** how many rows fit before the list has to be scrolled */
  rosterRowsVisible: 10,
  /**
   * Confirm button of the ship picker.  Picking a row only highlights the ship — the
   * change is not sent until this is pressed, which is why a row click on its own left
   * the deck untouched.
   */
  pickerConfirm: { gx: 1035, gy: 660 },
  /**
   * Remove button of the ship picker.  Opening a slot and pressing this empties it,
   * which is what lets a composition with fewer than six ships be written exactly
   * instead of leaving the old occupants in place.
   */
  pickerRemove: { gx: 1160, gy: 675 },

  /** opens the sort menu */
  sortButton: { gx: 1160, gy: 200 },
  /** clears slots 2-6, leaving only the flagship; no confirmation dialog */
  clearAll: { gx: 630, gy: 180 },
  /**
   * Sort-menu entries, top to bottom: 新着順 / レベル順 / 艦種順 / 損傷順 / 修復順 /
   * 疲労順.  The geometry is filled in once the menu has been measured; only
   * レベル順 is used, because a level sort is fully reproducible from poi's `api_lv`
   * — that is what makes the row arithmetic exact.
   */
  sortMenu: {
    level: null,
  },

  /** master switch for the ship-type filters: all off <-> all on */
  filterMaster: { gx: 1133, gy: 164 },
  /**
   * Explicit centres of the eight type-filter buttons, measured one by one.
   *
   * They are *not* evenly spaced (630, 700, 770, 827, 888, 950, 1020, 1083) because
   * each button is as wide as its label.  Dividing a span into eight produced sample
   * points between buttons, which read as "all on" every time.
   */
  filterX: [630, 700, 770, 827, 888, 950, 1020, 1083],
  filterY: 170,
  filterCount: 8,

  /** the wheel is the paging control; it is turned over the middle of the list */
  rosterWheel: { gx: 900, gy: 430 },
}

/**
 * The eight filter buttons, left to right, and the ship types each one shows.
 *
 * The client merges several `api_stype` values under one button: Atlanta and Gotland
 * both carry stype 3 (軽巡洋艦) in the game data, so 防空巡洋艦 / 軽(航空)巡洋艦 live
 * under 轻巡级; 宗谷 and 山汐丸 carry stype 22, so 特務艦 / 特設護衛空母 live under
 * 辅助舰艇.
 */
const FILTER_GROUPS = [
  { key: 'battleship', name: '战舰级', types: [8, 9, 10, 12] },
  { key: 'carrier', name: '航空母舰', types: [7, 11, 18] },
  { key: 'heavyCruiser', name: '重巡级', types: [5, 6] },
  { key: 'lightCruiser', name: '轻巡级', types: [3, 4, 21] },
  { key: 'destroyer', name: '驱逐舰', types: [2] },
  { key: 'coastalDefense', name: '海防舰', types: [1] },
  { key: 'submarine', name: '潜水舰', types: [13, 14] },
  { key: 'auxiliary', name: '辅助舰艇', types: [15, 16, 17, 19, 20, 22] },
]

/** Which filter button shows a given ship type. */
function groupOfType(stype) {
  const id = Number(stype)
  return FILTER_GROUPS.find(group => group.types.includes(id)) || null
}

/** Screen point of a filter button, by index (0-based). */
function filterPoint(index) {
  return {
    gx: FORMATION_UI.filterX[index],
    gy: FORMATION_UI.filterY,
  }
}

/** A flow lock, so docking and composing never fight over the same buttons. */
let busy = false
/**
 * True while a run was started by hand (the panel's 「一键应用配队」 button).
 *
 * The master switch governs *automatic* behaviour; a button the player pressed is an
 * explicit instruction, so its clicks pass through the bridge's existing `manual`
 * escape.  Reset when the run ends.
 */
let manualRun = false
/**
 * Wheel delta for one page turn.  The client reads the wheel event itself, so this only
 * has to be a notch the browser recognises; a single notch moves one page.
 */
const PAGING_WHEEL_DELTA = 120
function isBusy() {
  return busy
}

/** Click a fixed game-space point. */
async function tap(point, label) {
  bridge.assertNotStopped()
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual: manualRun })
  await bridge.hoverAway().catch(() => {})
  return point
}

/** Where a roster row sits on screen. */
function rowPoint(row) {
  return {
    gx: FORMATION_UI.rosterRow1.gx,
    gy: FORMATION_UI.rosterRow1.gy + row * FORMATION_UI.rosterPitch,
  }
}

/**
 * The roster with master sort indices attached, straight from poi's raw ship store.
 *
 * `domain.candidateShips()` is convenient but drops the master ship id, and the master
 * id is what `api_sort_id` hangs off — so the list is rebuilt here from the raw roster
 * instead.  This mirrors poi's own picker (`buildShipList`) rather than approximating it.
 *
 * @param {number[]|null} typeFilter api_stype values to include, or null for all
 */
function rosterEntries(typeFilter) {
  const types = typeFilter && typeFilter.length ? new Set(typeFilter.map(Number)) : null
  const roster = poi.getShips() || {}
  const out = []
  for (const key of Object.keys(roster)) {
    const ship = roster[key]
    if (!ship) continue
    const masterId = ship.api_ship_id
    const master = poi.getStore(`const.$ships.${masterId}`) || {}
    const stype = Number(master.api_stype) || 0
    if (types && !types.has(stype)) continue
    out.push({
      id: Number(ship.api_id) || 0,
      name: master.api_name || `#${masterId}`,
      api_lv: Number(ship.api_lv) || 0,
      api_stype: stype,
      cond: Number(ship.api_cond) || 0,
      sortId: Number(master.api_sort_id) || 0,
    })
  }
  return out
}

/**
 * The roster in the exact order the ship picker shows it.
 *
 * The comparator is the client's own, lifted from poi's picker module: level descending,
 * then `api_sort_id` ascending, then roster id ascending.  `api_sort_id` is the master
 * sort index — *not* `api_sortno` (the picture-book number), and getting those two mixed
 * up is what made the list disagree from the fourth row on.
 *
 * @param {number[]} [typeFilter] api_stype values to include; omit for no filtering
 */
function rosterOrder(typeFilter) {
  return rosterEntries(typeFilter).sort(
    (a, b) => b.api_lv - a.api_lv || a.sortId - b.sortId || a.id - b.id,
  )
}

/** The client's master sort index for a ship (`api_sort_id`). */
function sortNoOf(ship) {
  if (ship && ship.sortId !== undefined) return Number(ship.sortId) || 0
  return 0
}

/**
 * Ships that are away on an expedition (or waiting for their report).
 *
 * They stay in the picker list — the row arithmetic must still count them — but they
 * must never be *chosen*: taking one would fight the expedition that is using it.
 */
function sailingShipIds() {
  const out = new Set()
  for (const deck of poi.getFleets() || []) {
    const mission = poi.fleetMission(deck)
    if (mission.state !== 1 && mission.state !== 2) continue
    for (const id of deck.api_ship || []) {
      const n = Number(id)
      if (n > 0) out.add(n)
    }
  }
  return out
}

/**
 * Pick ships for a composition, leaving out anything on an expedition.
 *
 * @param {number} count how many to pick
 * @param {{random?: boolean, exclude?: number[], filter?: (ship) => boolean}} [options]
 * @returns {Array<object>} the chosen roster entries
 */
function pickShips(count, options = {}) {
  const sailing = sailingShipIds()
  const exclude = new Set((options.exclude || []).map(Number))
  const pool = rosterOrder(null).filter(ship => {
    if (sailing.has(Number(ship.id))) return false
    if (exclude.has(Number(ship.id))) return false
    if (typeof options.filter === 'function' && !options.filter(ship)) return false
    // a ship already docked cannot be sortied either
    return true
  })
  if (!options.random) return pool.slice(0, count)
  const out = []
  const used = new Set()
  while (out.length < count && used.size < pool.length) {
    const index = Math.floor(Math.random() * pool.length)
    const ship = pool[index]
    if (used.has(ship.id)) continue
    used.add(ship.id)
    out.push(ship)
  }
  return out
}

/** 0-based row of a ship in `rosterOrder`, or -1. */
function rowOfShip(shipId, typeFilter) {
  return rosterOrder(typeFilter).findIndex(ship => Number(ship.id) === Number(shipId))
}

/** The ship that would be at a given row of the assumed order. */
function shipAtRow(row) {
  return rosterOrder()[row] || null
}

/** Ships currently in a deck, as ids. */
function deckShipIds(deckId) {
  const deck = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
  if (!deck) return []
  return (deck.api_ship || []).map(Number).filter(id => id > 0)
}

/** Id of the ship in a specific slot of a deck, or 0. */
function slotShipId(deckId, slotIndex) {
  const ids = deckShipIds(deckId)
  return Number(ids[slotIndex]) || 0
}

/**
 * Make the type filters show exactly `wanted` — by reading each button and toggling
 * only the ones that differ.
 *
 * The master switch is deliberately not used.  Its colour reads as plain button fill
 * rather than a state indicator, so trusting it risked a blind double-press that could
 * leave the opposite state and hide the ship we were about to pick.  All eight buttons
 * can be read directly (their fill is 237,223,203 when on and 197,194,185 when off,
 * a 50+ colour distance apart), which makes the whole thing deterministic.
 *
 * @param {string[]} wanted group keys from FILTER_GROUPS
 */
async function setFilters(wanted) {
  const keys = Array.isArray(wanted) ? wanted : []
  const wantedIndexes = new Set(
    FILTER_GROUPS.map((group, index) => (keys.includes(group.key) ? index : -1)).filter(i => i >= 0),
  )

  let bar = await readBar()
  if (!bar) return { ok: false, reason: '读不到筛选栏状态' }

  for (let index = 0; index < FILTER_GROUPS.length; index += 1) {
    const shouldBeOn = wantedIndexes.has(index)
    const isOn = Boolean(bar.buttons[index] && bar.buttons[index].on)
    if (shouldBeOn === isOn) continue
    const group = FILTER_GROUPS[index]
    await tap(filterPoint(index), `筛选：${group.name} → ${shouldBeOn ? '开' : '关'}`)
    await pacing.pause(800)
    bar = await readBar()
    if (!bar) break
  }

  // report what the bar actually says now, not what we hoped for
  const actual = bar ? bar.buttons.filter(button => button.on).map(button => FILTER_GROUPS[button.index].name) : []
  const ok = bar ? actual.length === wantedIndexes.size : false
  if (!ok) log.warn(`筛选未达到目标，当前开启：${actual.join('、') || '无'}`)
  else log.info(`编成筛选：${actual.join('、') || '（全部关闭）'}`)
  return { ok, groups: keys, actual }
}

/** Read the filter bar from a fresh frame. */
async function readBar() {
  const sorter = require('./formation-sort')
  const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
  if (!frame) return null
  return sorter.readFilterBar(frame, {
    xs: FORMATION_UI.filterX,
    y: FORMATION_UI.filterY,
    count: FORMATION_UI.filterCount,
    master: FORMATION_UI.filterMaster,
  })
}

/**
 * Turn the wheel over the list to change page.
 *
 * The client has no ordinary "next page" button — the wheel is the paging control.
 * Scrolling *down* (away from the user, positive deltaY here) goes to the next page and
 * up goes back, one page per notch; the pointer may rest anywhere over the list.
 *
 * @param {number} pages positive for forward, negative for backward
 */
async function turnPages(pages) {
  const direction = pages >= 0 ? 1 : -1
  for (let i = 0; i < Math.abs(pages); i += 1) {
    await bridge.scrollGame(FORMATION_UI.rosterWheel.gx, FORMATION_UI.rosterWheel.gy, direction * PAGING_WHEEL_DELTA, { settleMs: 700 })
    await sleep(400)
  }
  return { ok: true, pages }
}

/**
 * Jump to a page using the pager, and verify the jump happened.
 *
 * The wheel turned out to be unusable through synthetic events — a single `mouseWheel`
 * (and even a short burst of them) left the list exactly where it was, while scrolling by
 * hand worked.  The pager is better in every way: the numbers are readable, so the target
 * slot can be computed and the result checked afterwards instead of hoping.
 *
 * @param {number} page 1-based page we want to be on
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function goToPage(page) {
  const pager = require('./formation-pager')
  for (let guard = 0; guard < 5; guard += 1) {
    const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
    if (!frame) return { ok: false, reason: '抓不到画面' }
    const bar = pager.readPager(frame)
    if (!bar || !bar.leftPage) {
      // The bar could not be read.  Not a hard failure: a fresh picker always opens on
      // page 1, so asking for page 1 is still safe to answer here.  Anything else has to
      // stop — guessing would press a row on the wrong page.
      if (page === 1) return { ok: true, assumed: 'page1' }
      log.debug(`页码读不到，暂停翻页（目标第 ${page} 页）`)
      await pacing.pause(700)
      continue
    }
    log.debug(`当前第 ${bar.currentPage} 页（栏 ${bar.cells.join('/')}），目标第 ${page} 页`)
    if (bar.currentPage === page) return { ok: true }

    const slot = pager.slotForPage(bar, page)
    if (slot < 0) {
      // The wanted page is outside the five shown.  Step the bar towards it — to the
      // last slot when going forward, the first when going back — and re-read.  (This
      // used to jump backwards regardless of direction, which made forward paging spin
      // in place.)
      const forward = page > bar.currentPage
      const step = forward ? pager.PAGER.xs.length - 1 : 0
      await tap({ gx: pager.PAGER.xs[step], gy: pager.PAGER.y }, `翻页到第 ${bar.leftPage + step} 页`)
      await pacing.pause(1200)
      continue
    }
    await tap({ gx: pager.PAGER.xs[slot], gy: pager.PAGER.y }, `点页码 → 第 ${page} 页`)
    await pacing.pause(1200)
  }
  const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
  const after = frame ? require('./formation-pager').readPager(frame) : null
  return { ok: false, reason: `没能翻到第 ${page} 页（当前 ${after && after.currentPage ? after.currentPage : '读不到'}）` }
}

/** Screen point for a 0-based row inside the current page. */
function pageRowPoint(rowInPage) {
  return rowPoint(rowInPage)
}

let fleetNameLabel

/** Read the single highlighted tab on the fleet editor. The picker hides the fleet name label. */
function selectedFormationFleet(frame) {
  if (!frame || frame.width < 767 || frame.height < 196) return null
  if (!fleetNameLabel) {
    const file = path.join(__dirname, '../assets/templates/formation-fleet-label.png')
    fleetNameLabel = png.decode(fs.readFileSync(file))
  }
  const labelRegion = png.crop(frame, 687, 149, 80, 43)
  if (!match.exists(labelRegion, fleetNameLabel, 0.86)) return null

  const active = []
  for (const [deckId, { gx, gy }] of Object.entries(FORMATION_UI.fleetTabs)) {
    let teal = 0
    for (let y = gy - 15; y < gy + 15; y += 1) {
      for (let x = gx - 17; x < gx + 17; x += 1) {
        const i = 4 * (y * frame.width + x)
        const red = frame.data[i]
        if (frame.data[i + 1] - red >= 35 && frame.data[i + 2] - red >= 28) teal += 1
      }
    }
    if (teal >= 100) active.push(Number(deckId))
  }
  return active.length === 1 ? active[0] : null
}

async function waitForFleetTab(expected, attempts) {
  for (let i = 0; i < attempts; i += 1) {
    if (i) await pacing.pause(300)
    const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
    const current = selectedFormationFleet(frame)
    if (current !== null && (expected === null || current === expected)) return current
  }
  return null
}

/** Switch tabs only if the editor shows a different fleet, then verify the switch. */
async function selectFleet(deckId) {
  const id = Number(deckId)
  const tab = FORMATION_UI.fleetTabs[id]
  if (!tab) return { ok: false, reason: `没有第 ${id} 舰队的标签坐标` }
  const current = await waitForFleetTab(null, 3)
  if (current === id) return { ok: true }
  if (current === null) return { ok: false, reason: '无法确认编成界面当前选中的舰队' }
  await tap(tab, `切到第 ${id} 舰队`)
  if (await waitForFleetTab(id, 5) === null) {
    return { ok: false, reason: `画面未确认切到第 ${id} 舰队` }
  }
  return { ok: true }
}

/**
 * Is the 編成 screen showing?
 *
 * Three answers, in order of how much they can be trusted when they say yes:
 *
 *   1. the client's own scene graph — it knows exactly which overlay it drew.  This is the only
 *      signal that works when the run *starts* on 編成: the packet below is sent once, when the
 *      screen opens, and a screen that was already open sends nothing.  Measured: a second run
 *      while sitting on 編成 pressed 「編成」 at the port's coordinate (a ship card there), nothing
 *      happened, and the flow reported 「没有进入编成界面」 about a screen it was already on.
 *   2. `api_get_member/preset_deck`, which the client requests when 編成 is opened.
 *   3. the template, for when the request scrolled out of the event window.
 */
async function detectFormationScreen() {
  const { apiScreen } = require('./expedition-flow')
  const page = await require('./game-filter').screen().catch(() => null)
  if (page && page.ok) {
    if (page.overlay === 'organize') return { screen: 'formation', via: 'scene' }
    // A different overlay is on screen, so whatever the packet says is stale.
    if (page.overlay) return { screen: 'unknown', via: 'scene', overlay: page.overlay }
  }
  if (apiScreen().screen === 'formation') return { screen: 'formation', via: 'api_get_member/preset_deck' }
  // Template fallback: `formation.slot1` is calibrated on few installs, but the fleet tabs
  // (`formation.deck1..4`) usually are.  Any of them on screen is 編成.  Measured: when the scene
  // graph and the packet both came up empty (runtime just re-installed, packet older than the
  // window) the flow gave up on a screen it was looking at while the deck tabs were right there.
  const names = ['formation.slot1', 'formation.deck1', 'formation.deck2', 'formation.deck3', 'formation.deck4']
  if (!names.some(name => uiAnchors.ready(name))) return { screen: 'unknown', reason: 'formation.slot1 未校准' }
  for (const name of names) {
    if (!uiAnchors.ready(name)) continue
    // eslint-disable-next-line no-await-in-loop
    const hit = await uiAnchors.verify(bridge, name, { local: true }).catch(() => ({ ok: false }))
    if (hit.ok) return { screen: 'formation', via: name, score: hit.score }
  }
  return { screen: 'unknown', reason: 'formation 模板未命中' }
}

/**
 * Wait for 編成 to be detected, polling for up to `timeoutMs`.
 *
 * A single check after a fixed pause missed screens that were still drawing: the client loads
 * `organize_*.json` and the fleet cards first, and on a busy machine that takes longer than the
 * old 2.5 s.  The caller then pressed 母港 on a 編成 that had just appeared, the loop bounced
 * port → 編成 → port, and it ended with 「没有进入编成界面（未收到 api_get_member/preset_deck）」
 * while the game was in fact sitting on 編成.  Polling also means the last press of the loop is
 * checked: previously the loop returned failure right after its final press without looking.
 */
async function waitForFormationScreen(timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  let state = await detectFormationScreen()
  while (state.screen !== 'formation' && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(400)
    // eslint-disable-next-line no-await-in-loop
    state = await detectFormationScreen()
  }
  return state
}

/** Walk from the port into the 編成 screen. */
async function goToFormation(maxSteps = 4) {
  const expeditionFlow = require('./expedition-flow')
  for (let i = 0; i < maxSteps; i += 1) {
    const state = await detectFormationScreen()
    if (state.screen === 'formation') return { ok: true }
    // The 編成 button only exists on the port, so any other screen has to be left first.
    //
    // "Home" is decided by the port template, not by the API-derived screen.  `apiScreen()`
    // answers `unknown` whenever no screen-changing packet has arrived recently — a fresh
    // reload, a long 遠征 wait, a sortie that ended a few minutes ago — and treating `unknown`
    // as "not the port" made this loop call `returnToPort()` four times and never press 編成 at
    // all.  Measured: 「编成失败：没有进入编成界面」 every ~7s with no 「母港「編成」」 entry
    // anywhere in the click audit trail, while (300,200) was opening 編成 correctly by hand.
    // `portIsShowing()` is the check `returnToPort()` itself trusts, so ask it directly.
    if (!(await expeditionFlow.portIsShowing())) {
      await expeditionFlow.returnToPort(3, { manual: manualRun }).catch(() => ({}))
      await pacing.pause(1000)
    }
    // Always press: going home is a precondition, not the goal, and a failed returnToPort must
    // not turn this loop into a silent no-op again.
    await tap(FORMATION_UI.portEntry, '母港「編成」')
    const shown = await waitForFormationScreen(4000)
    if (shown.screen === 'formation') return { ok: true }
  }
  return { ok: false, reason: '没有进入编成界面（未收到 api_get_member/preset_deck）' }
}

/**
 * The picker's rows while the page filter is on: the plan's ships, in plan order, minus the ones
 * already in the deck — because the client never lists a ship that is already in the fleet.
 *
 * Returns null when the target ship itself is already in the deck: the picker will not list it, so
 * the filtered row means nothing and the caller falls back to the roster path.
 */
function filteredOrder(deckId, shipIds, targetId) {
  const inDeck = new Set(deckShipIds(deckId))
  if (inDeck.has(Number(targetId))) return null
  const order = (shipIds || []).map(Number).filter(id => id > 0 && !inDeck.has(id))
  return order.includes(Number(targetId)) ? order : null
}

/**
 * Place one ship into one slot, correcting the row mapping as it goes.
 *
 * @param {number} deckId deck being edited
 * @param {number} slotIndex 0-based slot
 * @param {number} shipId target ship
 * @param {number[]|null} typeFilter api_stype values the picker is currently showing
 * @param {{pickerOpen?: boolean, planOrder?: number[]}} [options] `pickerOpen` when the caller
 *   already opened the picker; `planOrder` when the in-game filter is showing only the plan's
 *   ships, in which case that list — not the roster — is what the rows refer to.
 * @returns {Promise<{ok: boolean, row?: number, reason?: string}>}
 */
async function placeShip(deckId, slotIndex, shipId, typeFilter, options = {}) {
  const slot = FORMATION_UI.slots[slotIndex]
  if (!slot) return { ok: false, reason: `没有第 ${slotIndex + 1} 号位的坐标` }

  // With the page filter on, the picker holds exactly the plan's ships in plan order — no sorting,
  // no type filter, no paging — so the row is the ship's index in that list.  Without it the row is
  // the ship's index in the roster after the type filter, which is what the old path computed.
  const planOrder = Array.isArray(options.planOrder) ? options.planOrder.map(Number) : null
  const order = planOrder
    ? planOrder.map(id => ({ id }))
    : rosterOrder(typeFilter)
  const target = order.findIndex(item => Number(item.id) === Number(shipId))
  if (target < 0) return { ok: false, reason: `舰娘 #${shipId} 不在筛选后的名单里` }

  const perPage = FORMATION_UI.rosterRowsVisible
  log.info(
    `编成定位：#${shipId} 在筛选后名单第 ${target + 1} 位（第 ${Math.floor(target / perPage) + 1} 页第 ${(target % perPage) + 1} 行，名单共 ${order.length} 艘）`,
  )
  let pickerReady = Boolean(options.pickerOpen)

  /**
   * Pick the row at a 0-based roster index.
   *
   * The index is the only argument: the page and the row inside it are both derived
   * here.  Passing a page in as well invited the two to drift apart, and they did —
   * the flow once asked for "page 0", pressed nothing, and then reported a row from a
   * page it had never reached.
   */
  const attempt = async index => {
    const previous = slotShipId(deckId, slotIndex)
    const page = Math.floor(index / perPage) + 1 // 1-based, as the pager shows it
    if (!pickerReady) {
      await tap(slot, `第 ${slotIndex + 1} 号位`)
      await pacing.pause(1500)
      pickerReady = true
    }
    // Paging must succeed before a row is pressed.  Pressing anyway put whatever sat at
    // that row into the fleet — which is exactly how a wrong ship kept appearing while
    // the log only said "row 8 of page 2".
    const paged = await goToPage(page)
    if (!paged.ok) {
      pickerReady = false
      return { ok: false, shipId: previous, reason: paged.reason }
    }
    const rowInPage = index % perPage
    await tap(rowPoint(rowInPage), `舰娘列表第 ${rowInPage + 1} 行（第 ${page} 页）`)
    await pacing.pause(900)
    // Picking a row only highlights the ship; the client sends nothing until the
    // confirm button is pressed, so a row click on its own changed nothing.
    await tap(FORMATION_UI.pickerConfirm, '确认变更')
    await pacing.pause(1200)
    // the picker closes after confirming, so the next attempt must reopen it
    pickerReady = false
    // the client answers with api_req_hensei/change; the deck data is the real proof
    return waitForSlot(deckId, slotIndex, previous, 8000)
  }

  const first = await attempt(target)
  if (first.ok && Number(first.shipId) === Number(shipId)) {
    return { ok: true, row: target, page: Math.floor(target / perPage) + 1 }
  }

  // The visible order differs from the computed one (equal levels can swap places).
  // The ship that actually went in reveals the offset, so one subtraction fixes it —
  // no guessing and no silent wrong fleet.
  const actualId = Number(first.shipId) || 0
  const actualIndex = actualId ? order.findIndex(item => Number(item.id) === Number(actualId)) : -1
  if (actualIndex < 0) {
    return { ok: false, reason: `第 ${slotIndex + 1} 号位没有写入预期的舰娘（读到 #${actualId || '空'}）` }
  }
  const offset = actualIndex - target
  const corrected = target - offset
  if (corrected < 0 || corrected >= order.length) {
    return { ok: false, reason: '列表顺序与假设差别过大，无法定位' }
  }
  log.info(
    `编成：列表顺序偏移 ${offset}，改用第 ${Math.floor(corrected / perPage) + 1} 页第 ${(corrected % perPage) + 1} 行重试`,
  )

  const second = await attempt(corrected)
  if (second.ok && Number(second.shipId) === Number(shipId)) {
    log.info(`编成：第 ${slotIndex + 1} 号位已放入 #${shipId}`)
    return { ok: true, row: corrected, page: Math.floor(corrected / perPage) + 1 }
  }
  return {
    ok: false,
    reason: `第 ${slotIndex + 1} 号位写入失败（读到 #${Number(second.shipId) || 0}）`,
  }
}

/**
 * Wait for a slot's ship to *change*, and report what it changed to.
 *
 * Waiting for "not empty" is wrong when the slot is already occupied — it returned the
 * old ship immediately and the flow then compared against a value that had never been
 * updated.  So the previous occupant is passed in and any different value counts as
 * the change.
 *
 * @param {number} deckId deck being edited
 * @param {number} slotIndex 0-based slot
 * @param {number} previousId ship that was there before the click
 */
async function waitForSlot(deckId, slotIndex, previousId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let last = previousId
  while (Date.now() < deadline) {
    last = slotShipId(deckId, slotIndex)
    if (last && Number(last) !== Number(previousId)) return { ok: true, shipId: last }
    await sleep(350)
  }
  return { ok: false, shipId: last }
}

/**
 * Open a slot's ship picker.
 *
 * The sort button, the type filters and the ship list all live in this picker — they
 * do not exist on the 編成 screen itself, which is why configuring filters before
 * opening a slot silently pressed whatever happened to be at those coordinates.
 *
 * @param {number} slotIndex 0-based slot
 */
async function openPicker(
slotIndex) {
  // A pending expedition report swallows the next tap anywhere on the port, so collect it
  // first — otherwise the press below lands on the report and the screen never opens.
  await require('./expedition-flow').clearPendingReports().catch(() => {})

  const slot = FORMATION_UI.slots[slotIndex]
  if (!slot) return { ok: false, reason: `没有第 ${slotIndex + 1} 号位的坐标` }
  await tap(slot, `第 ${slotIndex + 1} 号位`)
  await pacing.pause(1500)
  return { ok: true }
}

/**
 * Empty one slot of a deck.
 *
 * Opening the slot shows the picker with the current ship highlighted; the picker's
 * remove button sends the change.  Needed so a composition shorter than six ships is
 * applied *exactly* — otherwise the ships that used to sit in the leftover slots would
 * stay in the fleet and go out on the expedition.
 *
 * @param {number} deckId deck being edited
 * @param {number} slotIndex 0-based slot
 */
async function clearSlot(deckId, slotIndex) {
  const before = slotShipId(deckId, slotIndex)
  if (!before) return { ok: true, already: true }
  const opened = await openPicker(slotIndex)
  if (!opened.ok) return { ok: false, reason: opened.reason }
  await tap(FORMATION_UI.pickerRemove, `第 ${slotIndex + 1} 号位：移除`)
  await pacing.pause(1400)
  const after = slotShipId(deckId, slotIndex)
  if (after) return { ok: false, reason: `第 ${slotIndex + 1} 号位没有清空（仍是 #${after}）` }
  log.info(`编成：第 ${slotIndex + 1} 号位已清空`)
  return { ok: true }
}

/**
 * Clear slots 2–6 of a deck, leaving only the flagship in slot 1.
 *
 * The client's own "clear" button — it acts immediately, with no confirmation, so there is
 * nothing to verify beyond the fleet actually ending up with one ship.  That verification is the
 * point: a half-cleared deck would then be filled by `applyDeck`, and the roster reorders itself
 * with every ship placed, so a wrong starting state turns into wrong row numbers later.
 *
 * @param {number} deckId
 * @param {{manual?: boolean}} [options]
 * @returns {Promise<{ok: boolean, kept?: number, reason?: string}>}
 */
async function clearSlots(deckId, options = {}) {
  if (busy) return { ok: false, reason: '编成流程已在执行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }
  busy = true
  manualRun = Boolean(options.manual)
  try {
    const entered = await goToFormation()
    if (!entered.ok) return { ok: false, reason: entered.reason }

    const selected = await selectFleet(deckId)
    if (!selected.ok) return { ok: false, reason: selected.reason }

    const before = deckShipIds(deckId)
    await tap(FORMATION_UI.clearAll, '清空舰位')
    await pacing.pause(1400)

    const after = deckShipIds(deckId)
    if (after.length > 1) {
      return { ok: false, reason: `清空后仍有 ${after.length} 艘（预期只剩旗舰）`, kept: after.length }
    }
    log.info(`第 ${deckId} 舰队已清空：${before.length} 艘 → ${after.length} 艘`)
    await require('./expedition-flow').returnToPort(3, { manual: manualRun }).catch(() => {})
    return { ok: true, kept: after.length }
  } finally {
    busy = false
    manualRun = false
  }
}

/**
 * Write a whole composition into a deck.
 *
 * Each ship gets its own picker session: open the slot, narrow the filters to that
 * ship's type, turn to its page, pick its row and confirm.  Every placement is
 * verified against poi's deck data, so a wrong ship is corrected rather than left in
 * the fleet.  Slots beyond the given list are left alone: clearing a slot needs a drag
 * in the client, which this flow does not do.
 *
 * @param {number} deckId target deck
 * @param {number[]} shipIds ships for slots 1..n
 * @param {{manual?: boolean}} [options] `manual` — the player pressed a button, so the
 *   master switch (which governs automatic behaviour) does not apply
 */
async function applyDeck(deckId, shipIds, options = {}) {
  if (busy) return { ok: false, reason: '编成流程已在执行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }
  busy = true
  manualRun = Boolean(options.manual)
  const placed = []
  // Show the plan in the game page before the picker opens, so each ship is at a known row instead
  // of at a row computed from a 293-entry roster.  `endApply` puts the player's own filter back.
  const gameFilter = require('./game-filter')
  const useFilter = options.useFilter === false ? false : await gameFilter.beginForApply(deckId, shipIds, null)
  try {
    const entered = await goToFormation()
    if (!entered.ok) return { ok: false, placed, reason: entered.reason }

    // all four fleets share the same six slot coordinates, so the fleet tab is the only
    // thing that decides which deck gets rewritten
    const switched = await selectFleet(deckId)
    if (!switched.ok) return { ok: false, placed, reason: switched.reason }

    // Optional: clear the deck down to the flagship before filling it.
    //
    // This exists for the picker's sake.  The roster is rebuilt every time a slot is filled - a
    // ship already placed stops being a candidate - so every slot written shifts the row numbers
    // of all the others.  Starting from a nearly empty deck keeps the shifts small and
    // predictable.  It has to happen here, inside the same goToFormation session: doing it as a
    // separate call re-enters the screen, and the client resets the deck on the way back, which is
    // how a two-ship composition once ended up as one.
    if (options.clearFirst) {
      await tap(FORMATION_UI.clearAll, '清空舰位')
      await pacing.pause(1400)
      const left = deckShipIds(deckId)
      if (left.length > 1) {
        return { ok: false, placed, reason: `清空后仍有 ${left.length} 艘（预期只剩旗舰）` }
      }
      log.info(`第 ${deckId} 舰队已清空，保留 ${left.length} 艘`)
    }

    // a ship that is away on an expedition cannot be pulled into a deck; refuse up front
    // rather than half-composing a fleet and failing in the middle
    const sailing = sailingShipIds()
    for (const id of shipIds) {
      if (sailing.has(Number(id))) {
        return { ok: false, placed, reason: `舰娘 #${id} 正在远征中，不能编入` }
      }
    }

    // One ship, one slot.  A plan that repeats a roster id would be half-written before the
    // client refused the second copy, and the half-written deck is the one that then sails.
    const repeated = new Set()
    const seen = new Set()
    for (const id of shipIds) {
      const n = Number(id)
      if (!n) continue
      if (seen.has(n)) repeated.add(n)
      seen.add(n)
    }
    if (repeated.size) {
      return { ok: false, placed, reason: `编成方案重复了同一艘舰娘（#${Array.from(repeated).join('、#')}）` }
    }

    for (let i = 0; i < shipIds.length; i += 1) {
      const shipId = Number(shipIds[i])
      if (!shipId) continue
      if (slotShipId(deckId, i) === shipId) {
        placed.push(shipId)
        continue
      }

      const ship = rosterEntries(null).find(item => Number(item.id) === shipId)
      if (!ship) {
        log.warn(`编成失败（第 ${i + 1} 号位）：找不到舰娘 #${shipId}`)
        return { ok: false, placed, reason: `找不到舰娘 #${shipId}` }
      }
      const group = groupOfType(ship.api_stype)

      // Re-push the plan with this deck's current occupants before the picker opens.
      //
      // The filter rebuilds the picker's list from the raw roster, and the client's own rule —
      // a ship already in the fleet is not offered — does not apply to a rebuilt list.  Without
      // this, row 1 of the filtered list is the ship that was just placed in the previous slot,
      // and the composition puts the same ship in twice (the client refuses the second press, so
      // the slot silently stays empty).  The deck changes with every placement, so it is re-read
      // here rather than once at the start.
      if (useFilter) await gameFilter.beginForApply(deckId, shipIds, null)

      const selected = await selectFleet(deckId)
      if (!selected.ok) return { ok: false, placed, reason: selected.reason }
      const opened = await openPicker(i)
      if (!opened.ok) return { ok: false, placed, reason: opened.reason }

      let planOrder = null
      if (useFilter) {
        // The picker is showing the plan's ships, in plan order, minus the ones already in the
        // deck — so the row is an index into that short list, and the sort order, the type tabs
        // and the pager all stop mattering.  Checking the list against the plan is what keeps
        // this honest: if the page filter is not actually up (the frame was reloaded under us),
        // the fallback below computes the row the old way instead of pressing row 1 blindly.
        planOrder = filteredOrder(deckId, shipIds, shipId)
      }

      if (!planOrder) {
        // Confirm the picker's order before computing a row number.
        //
        // The player can change the sort at any time by clicking the button, and a row index only
        // means something relative to a known order.  Assuming it was 等级降序 is what wrote the
        // wrong ship: the client was sorting by 新着, so slot 2 came out as 阿武隈改二 instead of
        // 球磨改.  The order is read from the button's picture and corrected if needed.  Filtering
        // does not change it, so this only has to be done once per picker.
        const sorted = await formationSort.forceSortOrder({ manual: manualRun })
        if (!sorted.ok) {
          log.warn(`编成失败（第 ${i + 1} 号位）：${sorted.reason}`)
          return { ok: false, placed, reason: sorted.reason }
        }

        // filters and paging only exist inside the picker
        if (group) await setFilters([group.key])
      }

      const result = await placeShip(deckId, i, shipId, group ? group.types : null, {
        pickerOpen: true,
        planOrder,
      })
      if (!result.ok) {
        log.warn(`编成失败（第 ${i + 1} 号位）：${result.reason}`)
        return { ok: false, placed, reason: result.reason }
      }
      placed.push(shipId)
    }

    // Empty the slots the composition does not use.  Without this the previous occupants
    // stayed in the fleet and would have been sent on the expedition — a six-ship plan
    // was fine, but "4 艘" silently became "4 艘 + the 2 that were already there".
    for (let i = shipIds.length; i < FORMATION_UI.slots.length; i += 1) {
      if (!slotShipId(deckId, i)) continue
      const again = await selectFleet(deckId)
      if (!again.ok) return { ok: false, placed, reason: again.reason }
      const cleared = await clearSlot(deckId, i)
      if (!cleared.ok) {
        log.warn(`清空第 ${i + 1} 号位失败：${cleared.reason}`)
        return { ok: false, placed, reason: cleared.reason }
      }
    }

    log.info(`第 ${deckId} 舰队编成完成：${placed.length} 艘`)
    // End where the caller expects to be.  Every flow that composes a fleet goes on to press a
    // port button — 出撃 for a sortie, 遠征 for a dispatch, 補給 for the pre-sortie top-up — and
    // those coordinates mean nothing on the 編成 screen.
    //
    // The outcome is *reported*, not swallowed.  It used to be `returnToPort().catch(() => {})`
    // followed by an unconditional success, so a composition that could not get home still looked
    // fine; the caller then pressed 補給 and 補給 on a screen that had neither, produced no charge,
    // and the whole session stopped with a message about the supply rather than about navigation.
    const home = await require('./expedition-flow')
      .returnToPort(3, { manual: manualRun })
      .catch(err => ({ ok: false, reason: err && err.message }))
    if (!home.ok) {
      log.warn(`编成完成，但没能回到母港：${home.reason || home.via || '未知原因'}`)
    }
    return { ok: true, placed, home }
  } finally {
    if (useFilter) await gameFilter.endApply().catch(() => {})
    busy = false
    manualRun = false
  }
}

module.exports = {
  FORMATION_UI,
  FILTER_GROUPS,
  groupOfType,
  filterPoint,
  rowPoint,
  pageRowPoint,
  rosterOrder,
  rosterEntries,
  pickShips,
  sailingShipIds,
  rowOfShip,
  shipAtRow,
  deckShipIds,
  slotShipId,
  setFilters,
  turnPages,
  goToPage,
  detectFormationScreen,
  goToFormation,
  selectFleet,
  openPicker,
  clearSlot,
  placeShip,
  filteredOrder,
  applyDeck,
  clearSlots,
  isBusy,
}
