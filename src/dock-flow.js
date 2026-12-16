'use strict'

/**
 * Automatic docking (入渠) driven by measured coordinates.
 *
 * Flow, per damaged ship:
 *
 *   母港 → 「入渠」 → pick a slot → pick the ship → 入渠開始 → back to the port
 *
 * The ordinary repair task only uses the *first three* slots: the fourth is left to
 * the player, who may be holding it for a ship of their own choosing.  An automatic
 * sortie (including a 1-1 sparkle run) may borrow it when 1–3 are all busy — see
 * `RESERVED_SLOT` below.
 *
 * Success is judged from poi's dock data (`api_ndock`), not from a server response:
 * the client does not hand this plugin a usable `api_req_nyukyo/start` event, and
 * guessing from clicks produced false failures.
 */

const bridge = require('./bridge')
const poi = require('./poi')
const domain = require('./domain')
const uiAnchors = require('./ui-anchors')
const expeditionFlow = require('./expedition-flow')
const { log } = require('./log')
const { sleep } = require('./util')
const pacing = require('./pacing')

/**
 * Dock slots the ordinary repair task may use.
 *
 * Slots 1–3 are the plugin's own.  The fourth is deliberately held back: the routine 入渠 task on the
 * repair page never touches it, so the player can keep it for a ship of their choosing.  It is only
 * claimed by the pre-sortie repair (normal sorties and 1-1 sparkle runs) via `includeReserve`, and
 * even then only when it is actually empty — a manual repair already sitting there is never touched.
 */
const DOCK_SLOTS = [1, 2, 3]
/** The fourth dock, reserved for sortie / sparkle pre-repair. */
const RESERVED_SLOT = 4
const AUTO_SLOTS = DOCK_SLOTS.length

/**
 * Fixed coordinates of the docking screen at 100% zoom.
 *
 * Measured from the running client, so no calibration is needed — the 入渠 layout
 * does not move.  The docks are stacked *vertically*: slot 1 sits at (380, 245) and
 * slot 2 at (380, 370), i.e. one pitch of 125 px apart.
 */
const DOCK_UI = {
  entry: { gx: 182, gy: 540 },
  slot1: { gx: 380, gy: 245 },
  /** vertical distance between two dock slots */
  slotPitch: 125,
  shipList1: { gx: 800, gy: 205 },
  /** vertical distance between two rows of the repair list */
  shipRowPitch: 45,
  confirm: { gx: 1020, gy: 655 },
  /** second confirmation dialog that appears after 入渠開始 */
  confirm2: { gx: 760, gy: 600 },
  /**
   * 高速修復材 (instant repair) button.
   *
   * It only appears once a ship is in a dock, and it sits level with that dock's row: the same
   * vertical position as the slot itself, at x = 1130 on the right-hand edge.  Its own confirmation
   * reuses the 入渠 dialog's position, so confirm2 is pressed again.
   */
  speedup: { gx: 1130 },
}

/**
 * Rows the ship picker shows at once.
 *
 * Measured from the click that went wrong: the list starts at y = 205 and steps 45 pixels, so row 11
 * would already sit at 655 and row 13 at 745 — past the 720-pixel canvas.  The picker does not scroll,
 * it pages, exactly like the composition screen's picker, which is why the same pager module is used
 * here.
 */
const SHIP_ROWS_PER_PAGE = 10

/**
 * How long the instant-repair animation runs.
 *
 * The dock row ignores input while it plays, so the next ship must not be pressed into this window.
 * Measured at about three seconds; a little over is deliberate, because being early costs a silently
 * failed docking while being late costs nothing.
 */
const SPEEDUP_ANIMATION_MS = 3500

/** Wait ceiling for a screen change, matching the expedition flow. */
const WAIT_MS = 6000

/**
 * One flow at a time across the whole plugin.
 *
 * Shared with the expedition flow through a tiny module-level lock: docking and
 * dispatching both click the same bottom bar, and running them together is exactly
 * how buttons end up pressed twice.
 */
let dockRunning = false

async function waitFor(name, timeoutMs = WAIT_MS, intervalMs = 350) {
  const deadline = Date.now() + timeoutMs
  let last = { ok: false, score: 0 }
  while (Date.now() < deadline) {
    last = await uiAnchors.verify(bridge, name, { local: true }).catch(() => ({ ok: false, score: 0 }))
    if (last.ok) return last
    await sleep(intervalMs)
  }
  return last
}

/** Press an anchor once, without a screenshot first (a capture swallows the click). */
async function press(name, label) {
  bridge.assertNotStopped()
  const result = await uiAnchors.click(bridge, name, { verify: false, coordFallback: true, guardMs: 0 })
  log.info(`${label}：点击 (${result.clicked.gx}, ${result.clicked.gy})`)
  return result
}

/**
 * Which of the plugin's slots are free, according to the game.
 *
 * By default only slots 1–3 — the ordinary repair task must leave the fourth to the player.  The
 * pre-sortie repair (a normal sortie or a sparkle run) passes `includeReserve: true`: when the fleet
 * must sail and 1–3 are all busy, the reserved fourth is the only way to get the damaged ship fixed
 * without stopping the automation.
 *
 * @param {{includeReserve?: boolean}} [options]
 */
function freeAutoSlots(options = {}) {
  const allowed = options.includeReserve ? [...DOCK_SLOTS, RESERVED_SLOT] : DOCK_SLOTS
  const docks = poi.getDockStatus() || []
  return docks
    .filter(dock => allowed.includes(Number(dock.id)) && !dock.shipId)
    // The fourth sits last: callers take `free[0]`, so it is only reached once 1–3 are occupied.
    // poi does not promise an ordering for `api_get_member/ndock`.
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id))
}

/** Docks whose timer has run out but whose ship the client still reports. */
function finishedSlots() {
  const docks = poi.getDockStatus() || []
  return docks.filter(dock => dock.due)
}

/**
 * Make the client notice repairs that have finished.
 *
 * A dock keeps reporting its ship after the timer expires; the game only clears it when
 * it refetches the port.  Opening 出撃 and coming straight back does exactly that, the
 * same visit the expedition flow uses for its own refresh.
 *
 * @returns {Promise<{ok: boolean, changed: boolean, reason?: string}>}
 */
async function refreshDockState() {
  const before = (poi.getDockStatus() || []).map(dock => `${dock.id}:${dock.shipId}`).join(',')
  const flow = require('./expedition-flow')
  log.info('入渠计时已到，进出撃刷新状态')
  // The repair flow's own judgement of "the client noticed".
  //
  // A finished repair empties a dock slot and leaves every fleet exactly as it was, so the expedition
  // flow's fleet-state test can never pass here — it reported "进出撃后舰队状态没有刷新" and failed with a
  // sixty-second cooldown every time.  What this visit is for is the dock data.
  const result = await flow.refreshExpeditionState({
    before: () => before,
    settled: async () => {
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => setTimeout(resolve, 400))
        const now = (poi.getDockStatus() || []).map(dock => `${dock.id}:${dock.shipId}`).join(',')
        if (now !== before) return { ok: true, changed: ['入渠栏位'] }
      }
      return { ok: false, reason: '入渠栏位没有变化' }
    },
  })
  const after = (poi.getDockStatus() || []).map(dock => `${dock.id}:${dock.shipId}`).join(',')
  if (result?.reportPending) return { ...result, changed: before !== after }
  if (before !== after) {
    log.info('入渠栏位已刷新（有舰娘出渠）')
    return { ok: true, changed: true }
  }
  return { ok: Boolean(result && result.ok), changed: false, reason: result && result.reason }
}

// Ordinary docking must not preempt the sortie's own repair thresholds and bucket policy.
// Reserve by instance, including the ships a rotation preset has yet to compose.
function sortieShipIds(cfg, counters = {}) {
  const reserved = new Set()
  const decks = new Set()
  const active = (plan, count, limit = 'runs') =>
    plan?.enabled && (!(Number(plan[limit]) > 0) || (Number(count) || 0) < Number(plan[limit]))
  const current = require('./sortie-flow').currentSortieDeck()
  if (current) decks.add(Number(current))
  if (cfg.questChain?.enabled) {
    decks.add(1)
  } else {
    const sortie = cfg.sortie || {}
    const farming = active(cfg.farm, counters.farmCycles, 'maxCycles') ||
      active(cfg.farmMaterials, counters.materialCycles, 'maxCycles')
    const looping = active(sortie, counters.sortieRuns)
    if (looping || farming) {
      const rotation = require('./fleet-rotation')
      const entries = rotation.rotationEntries(sortie)
      if (entries.length > 1 || entries[0]?.preset) {
        for (const entry of entries) {
          decks.add(entry.deckId)
          if (!entry.preset) continue
          const preset = rotation.loadPreset(entry.preset)
          for (const id of preset?.ships || []) reserved.add(Number(id))
        }
      } else {
        if (looping) decks.add(Number(sortie.fleet) || 1)
        if (farming) decks.add(1)
      }
    }
    if (active(cfg.sparkle, counters.sparkleRuns)) {
      const deckId = Number(cfg.sparkle.fleet) || 1
      const ships = require('./sparkle-flow').fleetShips(deckId)
      const status = require('./sparkle-run').sparkleStatus(ships)
      // 大破 blocks sparkle before its repair pass, so ordinary repairs must remain possible.
      if (status.sparkled.length < (Number(cfg.sparkle.needed) || status.total) &&
          !require('./guard').findTaiha(ships).taiha.length) decks.add(deckId)
    }
  }
  for (const deck of poi.getFleets() || []) {
    if (!decks.has(Number(deck.api_id))) continue
    for (const id of deck.api_ship || []) if (Number(id) > 0) reserved.add(Number(id))
  }
  return reserved
}

function autoRepairCandidates(thresholdPercent, cfg, counters) {
  const reserved = sortieShipIds(cfg, counters)
  return shipsNeedingRepair(thresholdPercent).filter(ship => !reserved.has(ship.id))
}

// Keep the full damaged pool available to preflight and to the game's row lookup.
function shipsNeedingRepair(thresholdPercent) {
  const threshold = Number(thresholdPercent) || 50
  const docked = dockedShipIds()
  const sailing = sailingShipIds()
  const out = []
  for (const ship of domain.candidateShips() || []) {
    const maxHp = Number(ship.maxHp) || 0
    const hp = Number(ship.hp) || 0
    if (!maxHp) continue
    const ratio = (hp / maxHp) * 100
    if (ratio >= threshold) continue
    if (docked.has(Number(ship.id))) continue
    if (sailing.has(Number(ship.id))) continue
    out.push({ id: Number(ship.id), name: ship.name || `#${ship.id}`, ratio })
  }
  return out
}

/** Ships belonging to a deck that is currently away on an expedition. */
function sailingShipIds() {
  const out = new Set()
  for (const deck of poi.getFleets() || []) {
    const mission = poi.fleetMission(deck)
    // state 1 = sailing, 2 = returned but not yet reported
    if (mission.state !== 1 && mission.state !== 2) continue
    for (const id of deck.api_ship || []) {
      const n = Number(id)
      if (n > 0) out.add(n)
    }
  }
  return out
}

/** Backwards-compatible alias used by the panel. */
function damagedShips(thresholdPercent) {
  return shipsNeedingRepair(thresholdPercent)
}

/**
 * Which list row holds a given ship.
 *
 * The repair list is ordered by damage, and — importantly — it still contains ships
 * that are *already* in a dock.  So the row index must be counted against every
 * damaged ship, not just the repairable ones: a docked ship keeps its place at the
 * top, and skipping it would make the flow press the wrong row.
 *
 * @param {number} shipId target ship
 * @param {number} thresholdPercent damage threshold the list is filtered by
 * @returns {number} 0-based row index, or -1 when the ship is not in the list
 */
function repairListRow(shipId, thresholdPercent) {
  const threshold = Number(thresholdPercent) || 50
  const rows = (domain.candidateShips() || [])
    .filter(ship => {
      const maxHp = Number(ship.maxHp) || 0
      if (!maxHp) return false
      return (Number(ship.hp) / maxHp) * 100 < threshold
    })
    .slice()
    .sort((a, b) => Number(a.hp) / Number(a.maxHp) - Number(b.hp) / Number(b.maxHp))
  return rows.findIndex(ship => Number(ship.id) === Number(shipId))
}

/**
 * Turn the ship picker to a given page.
 *
 * Same pager, same logic as the composition flow: read the five visible page numbers, work out which
 * slot holds the wanted page, press it, re-read to confirm.  The dock list and the composition list
 * are the same widget, so this is reuse rather than a second implementation.
 *
 * @param {number} page 1-based
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function goToShipPage(page) {
  const pager = require('./formation-pager')
  for (let guard = 0; guard < 5; guard += 1) {
    // eslint-disable-next-line no-await-in-loop
    const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
    if (!frame) return { ok: false, reason: '抓不到画面' }
    const bar = pager.readPager(frame)
    if (!bar || !bar.leftPage) {
      // a freshly opened picker is always on page 1, so that answer is safe; anything else is not
      if (page === 1) return { ok: true }
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(700)
      continue
    }
    if (bar.currentPage === page) return { ok: true }

    const slot = pager.slotForPage(bar, page)
    if (slot < 0) {
      // outside the five shown: step the bar towards it and re-read
      const forward = page > bar.currentPage
      const step = forward ? pager.PAGER.xs.length - 1 : 0
      // eslint-disable-next-line no-await-in-loop
      await tap(
        { gx: pager.PAGER.xs[step], gy: pager.PAGER.y },
        `翻页到第 ${bar.leftPage + step} 页`,
      )
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(1200)
      continue
    }
    // eslint-disable-next-line no-await-in-loop
    await tap({ gx: pager.PAGER.xs[slot], gy: pager.PAGER.y }, `点页码 → 第 ${page} 页`)
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1200)
  }
  return { ok: false, reason: `翻页没有到达第 ${page} 页` }
}

/** Is the game showing the dock screen? */
async function detectDockScreen() {
  // No anchors are needed: the dock screen is recognised by whether the fleet
  // summary (port) is gone.  A screenshot of the top-left resource bar decides it.
  const frame = await uiAnchors.grabFrame(bridge)
  const portButton = uiAnchors.ready('port.sortie')
    ? await uiAnchors.verify(bridge, 'port.sortie', { frame, local: true }).catch(() => ({ ok: false }))
    : { ok: false }
  if (portButton.ok) return { screen: 'port' }
  return { screen: 'other' }
}

/** Click a fixed game-space point. */
async function tap(point, label, manual = false) {
  bridge.assertNotStopped()
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual })
  // Park the cursor: a button left under the pointer animates, and the next screen's
  // template match reads that animation as 'not the screen I expected'.
  await bridge.hoverAway().catch(() => {})
  return point
}

/** Get from the port into the docking screen. */
async function goToDock(maxSteps = 6, options = {}) {
  // A pending expedition report swallows the next tap anywhere on the port, so collect it first —
  // otherwise pressing 入渠 lands on the report and the dock screen never opens.
  await require('./expedition-flow').clearPendingReports().catch(() => {})

  let clicks = 0
  for (let i = 0; i < maxSteps; i += 1) {
    // Only `api_get_member/ndock` proves we arrived — the dock screen has no element
    // unique enough to template, and guessing from pixels made the flow press slot 1
    // while still on the port.
    if (expeditionFlow.apiScreen().screen === 'dock') {
      log.info('已进入入渠界面（api_get_member/ndock）')
      return { ok: true, screen: 'dock' }
    }

    // The 入渠 button only exists on the port.  If the port is not showing, go home
    // first instead of clicking a coordinate that means something else.
    const state = await detectDockScreen()
    if (state.screen !== 'port') {
      await expeditionFlow.returnToPort().catch(() => {})
      await pacing.pause(1000)
      continue
    }

    if (clicks >= 2) {
      // pressing 入渠 repeatedly is pointless; give the client a moment to answer
      await pacing.pause(1500)
      continue
    }
    await tap(DOCK_UI.entry, '母港「入渠」', options.manual)
    clicks += 1
    await pacing.pause(2000)
  }
  return {
    ok: false,
    reason: expeditionFlow.apiScreen().screen === 'dock' ? '' : '没有进入入渠界面（未收到 api_get_member/ndock）',
  }
}

/**
 * Repair the worst-damaged ship into one dock slot.
 *
 * Select from eligible ships, then locate the target in the unfiltered game list.
 *
 * @param {number} slot dock slot number (1–3, or 4 when the pre-sortie repair borrows the reserve)
 * @returns {Promise<{ok: boolean, picked?: string, reason?: string}>}
 */
async function dockShip(slot, thresholdPercent, options = {}) {
  // Refuse to click blind: the slot/ship/confirm coordinates only mean something on
  // the dock screen, and pressing them from the port hits unrelated buttons.
  if (expeditionFlow.apiScreen().screen !== 'dock') {
    const entered = await goToDock()
    if (!entered.ok) return { ok: false, reason: entered.reason }
  }

  // Pick a ship to dock.  Two callers with different needs:
  //
  //   - `options.shipId` — repair *this* ship.  The pre-sortie repair needs it: the fleet that is
  //     about to sail has specific members, and docking the worst-damaged ship in the whole roster
  //     would repair a stranger while the fleet's own 大破 ship stayed ashore and kept the sortie
  //     refused.  The roster-wide pick is fine for a general "tidy up", but not for this.
  //   - nothing given — the worst-damaged ship anywhere, which is the original behaviour.
  //
  // The list still shows docked ships at the top, so the row to press is the target's index among
  // *all* damaged ships — pressing row 1 again would re-select the ship docked a moment ago.
  let target = null
  if (options.shipId) {
    const wanted = Number(options.shipId)
    // `force` skips the *threshold* test, not the damage test.  It exists for the ships the pre-sortie
    // repair already selected against their own (possibly higher) threshold: re-filtering them by
    // the fleet bar rejected them with "不需要修理" and left the fleet refused forever.
    //
    // The pool must therefore contain *every* damaged ship — any HP below full.  These functions read
    // the argument as "HP percent strictly below this", so it has to be 100, not 1: `damagedShips(1)`
    // only matches a ship at less than 1% HP, which is why the forced Gambier Bay改 at 14/38 (37%)
    // was reported "#7476 不需要修理" even after force was passed.  The row lookup below already uses
    // 100 for the same reason; the two must agree or the target sits at a row the search never saw.
    const pool = options.force ? damagedShips(100) : shipsNeedingRepair(thresholdPercent)
    target = pool.find(ship => Number(ship.id) === wanted) || null
    if (!target) {
      // Either it is not damaged any more or it is already in a dock: both mean "nothing to do",
      // and saying which avoids a pointless retry loop.
      const docked = dockedShipIds().has(wanted)
      return {
        ok: false,
        reason: docked ? `#${wanted} 已在入渠中` : `#${wanted} 不需要修理`,
        skip: true,
      }
    }
  } else {
    const candidates = options.auto
      ? autoRepairCandidates(thresholdPercent, require('./settings').settings.get(), options.counters)
      : shipsNeedingRepair(thresholdPercent)
    target = candidates.slice()
      .sort((a, b) => a.ratio - b.ratio)[0]
  }
  if (!target) return { ok: false, skip: true, reason: '没有需要修理的舰娘' }
  // The row index is this ship's position among the ships the game lists as damaged, so the same
  // threshold has to be used for both the lookup and the row — otherwise a forced ship sits at a row
  // the search never looked at.
  const rowThreshold = options.force ? 100 : thresholdPercent
  const row = repairListRow(target.id, rowThreshold)
  if (row < 0) return { ok: false, reason: `在修理列表里找不到 ${target.name}` }

  const before = dockedShipIds()

  // the docks are stacked vertically: slot N sits (N-1) pitches below slot 1
  const slotPoint = {
    gx: DOCK_UI.slot1.gx,
    gy: DOCK_UI.slot1.gy + (slot - 1) * DOCK_UI.slotPitch,
  }
  await tap(slotPoint, `入渠栏位 ${slot}`)
  await pacing.pause(1400)

  // The picker pages; it does not scroll.  Pressing the raw index put row 13 at y = 745, past the
  // bottom of the 720-pixel canvas, so the click landed nowhere and the repair reported "入渠后游戏
  // 数据没有出现该舰娘".  Turn to the right page first, then use the row's position within it.
  const page = Math.floor(row / SHIP_ROWS_PER_PAGE) + 1
  const rowOnPage = row % SHIP_ROWS_PER_PAGE
  if (page > 1) {
    const turned = await goToShipPage(page)
    if (!turned.ok) {
      return { ok: false, reason: `翻到第 ${page} 页失败：${turned.reason || '未知原因'}` }
    }
  }

  const rowPoint = {
    gx: DOCK_UI.shipList1.gx,
    gy: DOCK_UI.shipList1.gy + rowOnPage * DOCK_UI.shipRowPitch,
  }
  await tap(
    rowPoint,
    `选择列表第 ${rowOnPage + 1} 行（第 ${page} 页）：${target.name}`,
  )
  await pacing.pause(1200)

  if (options.auto && sortieShipIds(require('./settings').settings.get(), options.counters).has(target.id)) {
    return { ok: false, skip: true, reason: target.name + ' 已列入出击计划，取消普通入渠' }
  }
  await tap(DOCK_UI.confirm, '入渠開始')
  await pacing.pause(1400)

  // 入渠開始 raises a second confirmation dialog; the repair only starts once that
  // is accepted, which is why pressing 入渠開始 alone left the docks empty.
  await tap(DOCK_UI.confirm2, '确认入渠（二次确认）')
  await pacing.pause(1400)

  const confirmed = await waitForDockStart(null, before, 8000)
  if (!confirmed.ok) return { ok: false, reason: confirmed.reason }

  // 高速修復材, when asked for: the repair is instant instead of running on a timer, which is what
  // makes "repair before a sortie" usable at all — a timed repair would keep the fleet in port for
  // hours and the run would never start.
  //
  // The button only exists once a ship occupies a dock, and it is level with that dock's row, so its
  // y is the same arithmetic as the slot.  Its confirmation is the same dialog as 入渠開始's, which is
  // why the same point is pressed again.
  let spedUp = false
  if (options.useSpeedup) {
    const speedupPoint = { gx: DOCK_UI.speedup.gx, gy: slotPoint.gy }
    await tap(speedupPoint, '高速修復')
    await pacing.pause(1200)
    await tap(DOCK_UI.confirm2, '确认高速修復（二次确认）')
    // The repair plays a ~3 s animation, and the whole dock row is unusable while it runs. Pressing the
    // next ship into that window does nothing — measured as "a second docking that silently did not
    // happen". So the wait is for the animation, not for the click to register.
    await pacing.pause(SPEEDUP_ANIMATION_MS)
    spedUp = true
    log.info('已使用高速修復材')
  }

  // report which ship actually went in, so the log is readable
  const docks = poi.getDockStatus() || []
  const occupied = docks.find(dock => Number(dock.id) === Number(slot))
  const shipId = occupied ? Number(occupied.shipId) : 0
  const ship = shipId ? (domain.candidateShips() || []).find(s => Number(s.id) === shipId) : null
  const picked = ship ? ship.name : shipId ? `#${shipId}` : ''
  log.info(`入渠完成：${picked || '舰娘'} → 栏位 ${slot}`)
  return { ok: true, picked, spedUp }
}

function dockedShipIds() {
  const docks = poi.getDockStatus() || []
  return new Set(docks.map(dock => Number(dock.shipId)).filter(Boolean))
}

/**
 * Finish a repair that is already running, with 高速修復材.
 *
 * A ship in a dock cannot sail: the client refuses the sortie, and the flow then waits for a 舰队选择
 * screen that never appears.  Waiting is the answer when buckets are off — but with them on the player
 * has already said "do not wait", so one is spent here and the fleet can go.
 *
 * The button only exists while a ship occupies a dock, and it is level with that dock's row, so its y
 * is the same arithmetic as the slot.  Its confirmation is the 入渠 dialog, which is why `confirm2` is
 * pressed again — exactly what `dockShip` does after a fresh docking.
 *
 * @param {number} slot 1..4
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function speedUpDock(slot, label, options = {}) {
  const row = Number(slot)
  if (!Number.isInteger(row) || row < 1 || row > 4) return { ok: false, reason: '入渠栏位数据异常' }
  const stillTarget = () => !options.shipId || (expeditionFlow.apiScreen().screen === 'dock' &&
    (!options.checkDonor || options.checkDonor()) &&
    poi.getDockStatus().some(d => Number(d.id) === row && Number(d.shipId) === options.shipId && d.state === 1 &&
      !d.due && (!d.completeAt || d.completeAt > Date.now())))
  if (!stillTarget()) return { ok: false, reason: '入渠栏位已变化，取消高速修复' }
  const point = { gx: DOCK_UI.speedup.gx, gy: DOCK_UI.slot1.gy + (row - 1) * DOCK_UI.slotPitch }
  await tap(point, label || `高速修復 栏位 ${row}`, options.manual)
  await pacing.pause(1200)
  if (!stillTarget()) return { ok: false, reason: '入渠栏位已变化，不确认高速修复' }
  await tap(DOCK_UI.confirm2, '确认高速修復（二次确认）', options.manual)
  // the animation owns the row until it ends; the caller re-reads the dock afterwards
  await pacing.pause(SPEEDUP_ANIMATION_MS)
  return { ok: true }
}

// Accept changed fleet members or explicitly verified unique equipment donors. Entering 入渠
// refreshes the dock list, so a timer that finished in transit costs no bucket.
async function finishForEquipment(deckId, steps, options = {}) {
  if (dockRunning) return { ok: false, reason: '入渠流程已在执行' }
  dockRunning = true
  let entered = false
  let home
  try {
    const opened = await goToDock(6, options)
    if (!opened.ok) return opened
    entered = true
    const docks = poi.getDockStatus()
    if (!docks.length) return { ok: false, reason: '无法读取入渠状态' }
    const targets = steps.filter(step => docks.some(d => d.shipId === step.shipId && !d.due))
    const buckets = () => Number(poi.getResourceMap()['桶']) || 0
    if (buckets() < targets.length) {
      return { ok: false, reason: `换装前需要 ${targets.length} 个高速修复桶，现有 ${buckets()} 个，暂停换装` }
    }
    for (const step of targets) {
      const dock = poi.getDockStatus().find(d => d.shipId === step.shipId)
      if (!dock || dock.due) continue
      if (step.checkDonor ? !step.checkDonor() : Number(domain.getDeck(deckId)?.api_ship?.[step.slotIndex]) !== step.shipId) {
        return { ok: false, reason: '编队已变化，取消高速修复' }
      }
      if (!buckets()) return { ok: false, reason: '高速修复桶不足，暂停换装' }
      const result = await speedUpDock(dock.id, '换装前高速修復 ' + step.shipName,
        { shipId: step.shipId, manual: options.manual, checkDonor: step.checkDonor })
      if (!result.ok) return result
      const updated = poi.getDockStatus().find(d => Number(d.id) === Number(dock.id))
      if (!updated || updated.shipId !== 0 || domain.dockedShipIds().has(step.shipId)) {
        return { ok: false, reason: step.shipName + ' 未确认出渠，暂停换装' }
      }
      log.info('已用高速修复桶完成修理：' + step.shipName)
    }
  } finally {
    try {
      if (entered) home = await expeditionFlow.returnToPort(1, { manual: options.manual, verifiedOnly: true })
    } finally {
      dockRunning = false
    }
  }
  if (!home?.ok) return { ok: false, reason: '高速修复后未确认回港，暂停换装' }
  return { ok: true }
}

/** Wait until poi reports the ship occupying a dock. */
async function waitForDockStart(shipId, before, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const docks = poi.getDockStatus() || []
    if (shipId) {
      const docked = docks.find(dock => Number(dock.shipId) === Number(shipId))
      if (docked) return { ok: true, dockId: Number(docked.id) }
    }
    // a dock that was empty before and is occupied now is proof enough
    if (dockedShipIds().size > before.size) return { ok: true, dockId: 0 }
    await sleep(400)
  }
  return { ok: false, reason: '入渠后游戏数据没有出现该舰娘，可能没有真的开始修理' }
}

/**
 * Repair everything that needs it, within the three automatic slots.
 *
 * @returns {Promise<{ok: boolean, repaired: string[], reason?: string}>}
 */
async function repairAll(thresholdPercent, counters = {}) {
  if (dockRunning) return { ok: false, repaired: [], reason: '入渠流程已在执行' }
  const live = require('./settings').settings.get()
  if (!live.master) return { ok: false, repaired: [], reason: '总开关已关闭，未执行' }
  dockRunning = true
  const repaired = []
  try {
    const free = freeAutoSlots()
    if (!free.length) return { ok: false, repaired, reason: '前三个入渠栏位都在使用中' }
    const needed = autoRepairCandidates(thresholdPercent, live, counters)
    if (!needed.length) return { ok: false, repaired, reason: '没有需要修理的舰娘' }

    const entered = await goToDock()
    if (!entered.ok) return { ok: false, repaired, reason: entered.reason }

    for (let i = 0; i < free.length; i += 1) {
      const slot = Number(free[i].id)
      if (!DOCK_SLOTS.includes(slot)) continue
      const result = await dockShip(slot, thresholdPercent, { auto: true, counters })
      if (result.skip) {
        log.info(result.reason)
        return { ok: true, repaired }
      }
      if (result.ok) repaired.push(result.picked || `栏位 ${slot}`)
      else {
        log.warn(`入渠失败（栏位 ${slot}）：${result.reason}`)
        if (!repaired.length) return { ok: false, repaired, reason: result.reason }
        break
      }
    }
    return { ok: repaired.length > 0, repaired }
  } finally {
    dockRunning = false
    // leave the game on the port so the next flow starts clean
    if (uiAnchors.ready('port.home')) {
      await uiAnchors.click(bridge, 'port.home', { verify: false }).catch(() => {})
      await sleep(600)
    }
  }
}

/** Is the plugin allowed to use this slot? */
function isAutoSlot(slotId) {
  return DOCK_SLOTS.includes(Number(slotId))
}

/**
 * Is a docking flow running right now?
 *
 * The engine's idle tidy-up asks this before pressing 「母港」.  It previously only
 * knew about its own flows, so it pressed 母港 in the middle of a dock cycle and the
 * next ship never went in.
 */
function isBusy() {
  return dockRunning
}

module.exports = {
  DOCK_SLOTS,
  RESERVED_SLOT,
  AUTO_SLOTS,
  isAutoSlot,
  isBusy,
  repairAll,
  dockShip,
  repairListRow,
  shipsNeedingRepair,
  autoRepairCandidates,
  damagedShips,
  freeAutoSlots,
  finishedSlots,
  refreshDockState,
  detectDockScreen,
  goToDock,
  speedUpDock,
  finishForEquipment,
}
