'use strict'

/**
 * 能動分岐 — the branch points where the player chooses a direction.
 *
 * Two separate questions, answered from two separate places, and keeping them apart is the
 * whole design:
 *
 *   1. *Have we arrived at one?*  The client says so itself.  Every map step arrives as
 *      `api_req_map/start` or `api_req_map/next`, and the response names the cell that was
 *      reached (`api_cell_data.api_cell_id`) together with what is on it
 *      (`api_cell_data.api_event_id`).  Reading that is exact, and it costs nothing — no
 *      screenshot, no template, nothing to mis-match.
 *
 *   2. *Which way?*  No packet carries this.  The direction is the player's choice, made by
 *      pressing a button on the map, and the client sends nothing until after it is pressed.
 *      So the answer is a coordinate the player supplies: at this cell, press here.
 *
 * Matching on the cell id rather than "the first branch point we meet" is deliberate.  A map
 * with two branch points can be steered differently at each, and a run that has come back to an
 * earlier cell is not mistaken for the first one.  When the player does not care, a single entry
 * with `cell` left empty applies to any branch point.
 */

const { log } = require('./log')
const coords = require('./branch-coords')

/** `api_event_id` for a 能動分岐 cell. */
const EVENT_BRANCH = 6

/**
 * How long to wait between seeing the caption and pressing it.
 *
 * The prompt fades in; a press sent while it is still animating is swallowed.  Five seconds is the
 * player's own measurement on this client.
 */
const SETTLE_MS = 5000

/**
 * How long to wait after pressing before looking for what came next.
 *
 * The player asked for ten seconds: the client needs that long to move the fleet and put the next
 * screen up, and looking sooner just reads the old screen again.
 */
const RECHECK_MS = 10000

/** What the client last said about where the fleet is. */
let current = null
/** Set when the client asked the player to pick a direction, cleared once it is handled. */
let awaitingChoice = false
/** The cells the client offered at the branch, in the order it listed them. */
let choices = []
/** Guards against subscribing twice when the module is re-required after a reload. */
let subscribed = false

/**
 * Record the cell the fleet just moved to.
 *
 * Called for every `api_req_map/*` response.  A packet without cell data is ignored rather than
 * clearing the state: `api_req_map/start` on some maps carries the cell, and the loss of one
 * packet must not make the flow forget where it is.
 *
 * @param {object} detail the `game.response` detail
 * @returns {{cell: number, eventId: number, eventKind: number}|null} what was recorded
 */
function noteResponse(detail) {
  const path = String((detail && detail.path) || '')
  if (!/api_req_map\/(start|next)$/.test(path)) return null
  const body = (detail && detail.body) || {}
  const cellData = body.api_cell_data || body.api_cell || null

  // `api_select_route` is the client asking which way to go, and it only appears on a packet
  // that ends at a branch point.  Measured on a live 2-2 run: ordinary nodes carry `api_no`,
  // `api_event_id` and `api_event_kind` and nothing else, while the branch packet additionally
  // carried `api_select_route`.  Trusting the field's presence rather than a hard-coded number
  // means a map that numbers its events differently still works.
  if (body.api_select_route) {
    awaitingChoice = true
    const cells = body.api_select_route.api_select_cells
    choices = Array.isArray(cells) ? cells.map(Number).filter(n => Number.isFinite(n) && n > 0) : []
  }

  // Where the cell number lives depends on the packet: `api_req_map/start` describes the map and
  // carries a cell list, while `api_req_map/next` names the cell it arrived at in a top-level
  // `api_no`.  Measured on the live run — reading only `api_cell_data` lost every branch on
  // `next`, which is the packet every branch actually arrives on.
  const rawCell =
    cellData && cellData.api_cell_id !== undefined
      ? cellData.api_cell_id
      : cellData && cellData.api_no !== undefined
        ? cellData.api_no
        : body.api_no
  const cell = Number(rawCell)
  if (!Number.isFinite(cell) || cell <= 0) return current

  current = {
    cell,
    eventId: Number(cellData ? cellData.api_event_id : body.api_event_id) || 0,
    eventKind: Number(cellData ? cellData.api_event_kind : body.api_event_kind) || 0,
  }
  return current
}

/** Forget the last cell, e.g. when the fleet comes home. */
function reset() {
  current = null
  awaitingChoice = false
  choices = []
}

/** What the client last reported, for the panel and for tests. */
function position() {
  return current
}

/**
 * Is the fleet standing on a branch point right now?
 *
 * Only `api_select_route` counts.  Measured on a live 2-2 run: cells 4 and 7 both reported
 * `api_event_id: 6` with no route list and no prompt, while the real branch (cell 15) carried
 * `api_select_route: { api_select_cells: [11, 16] }`.  Trusting the event id alone therefore
 * pressed buttons on ordinary map cells — the event id numbers more than branch points.
 *
 * @returns {boolean}
 */
function atBranchPoint() {
  return awaitingChoice
}

/** Mark the choice as made, so the same branch is not pressed twice. */
function clearChoice() {
  awaitingChoice = false
  choices = []
}

/** The cells the client offered at the branch being handled, e.g. `[11, 16]`. */
function choicesFor() {
  return choices.slice()
}

/**
 * Subscribe to the game's response bus once.
 *
 * Called by the sortie flow before it begins, so the position is known from the first map packet
 * rather than only after a branch has already been missed.
 */
function subscribe() {
  if (subscribed) return
  subscribed = true
  try {
    const poi = require('./poi')
    poi.onResponse(noteResponse)
  } catch (err) {
    subscribed = false
    log.warn(`能动分歧：无法订阅游戏响应（${err && err.message}）`)
  }
}

/**
 * The configured press for the cell the fleet is on, if there is one.
 *
 * @param {object} cfg the `sortie.branch` settings block
 * @param {{cell: number, eventId: number}|null} where defaults to the last reported position
 * @returns {{cell: number, x: number, y: number, exact: boolean}|null}
 */
function pressFor(cfg, where) {
  const branch = cfg || {}
  if (branch.enabled === false) return null
  const places = Array.isArray(branch.points) ? branch.points : []
  const here = where || current
  if (!here) return null

  // A point bound to this exact cell wins; an unbound one is the catch-all.
  const exact = places.find(point => Number(point.cell) === here.cell && validPoint(point))
  if (exact) return { cell: here.cell, x: Number(exact.x), y: Number(exact.y), exact: true }
  const any = places.find(point => !Number(point.cell) && validPoint(point))
  if (any) return { cell: here.cell, x: Number(any.x), y: Number(any.y), exact: false }
  return null
}

/** A point is usable only when it names a real spot on the 1200x720 canvas. */
function validPoint(point) {
  if (!point) return false
  const x = Number(point.x)
  const y = Number(point.y)
  return Number.isFinite(x) && Number.isFinite(y) && x > 0 && x < 1200 && y > 0 && y < 720
}

/**
 * The press a planned route asks for at the current branch, if there is one.
 *
 * A brainoff plan names one direction per branch node (`routeChoices`, e.g. `{ A: 'D' }`), and
 * `branch-coords` turns that into the target node icon's screen position.  A plan route takes
 * precedence over the manual `sortie.branch` points: the plan was simulated along that route,
 * and walking another way would make its win rate meaningless.  Manual points remain the
 * fallback when the plan names no usable direction for this branch.
 *
 * @returns {{press: object|null, reason: string}}
 */
function plannedPress(input = {}) {
  if (!current || !input.map || !input.routeChoices) return { press: null, reason: '' }
  const pick = coords.routePick({
    map: input.map,
    cell: current.cell,
    choices,
    routeChoices: input.routeChoices,
    fcd: input.fcd,
  })
  if (!pick.ok) return { press: null, reason: pick.reason || '' }
  return {
    press: {
      cell: pick.cell, x: pick.x, y: pick.y,
      exact: true, auto: true, from: pick.from, to: pick.to,
    },
    reason: '',
  }
}

/**
 * Choose the direction, if this is a branch point the player has configured.
 *
 * Returns what it did so the caller can log it and decide whether to keep waiting.  Never
 * throws: a missing configuration means "no branch handling", not a failed sortie.
 *
 * @param {{tap: function, cfg: object, map?: string, routeChoices?: object, fcd?: object}} input
 * @returns {Promise<{handled: boolean, reason?: string, cell?: number, x?: number, y?: number}>}
 */
async function chooseDirection(input) {
  const { tap, cfg, bridge, confirmScreen, map, routeChoices, fcd } = input || {}
  // Not a branch point is the ordinary case — most screen polls land here — so it answers
  // quietly instead of handing the caller something to warn about.
  if (!atBranchPoint()) return { handled: false }

  const planned = plannedPress({ map, routeChoices, fcd })
  const press = planned.press || pressFor(cfg, current)
  if (!press) {
    // Reported once per branch: the loop asks repeatedly while the prompt is up, and repeating
    // this line every second would bury the rest of the log.
    const at = current ? `cell ${current.cell}` : '位置未知'
    const ways = choices.length ? `可选 ${choices.join(' / ')}` : '方向未知'
    return {
      handled: false,
      reason: `能动分歧（${at}，${ways}）` +
        (planned.reason ? `，方案路线不可用：${planned.reason}` : '没有配置点击位置'),
      cell: current ? current.cell : null,
    }
  }

  if (confirmScreen !== false) {
    // The client says a branch exists; this says the caption is actually on screen.  Pressing
    // between the two lands on a map that is still fading in and does nothing.
    const screen = await require('./branch-screen')
      .captionOnScreen({ bridge })
      .catch(() => ({ ok: false, score: 0 }))
    if (!screen.ok) {
      return { handled: false, reason: '能动分歧画面还没有出现，继续等待', waiting: true }
    }
    // The caption being up is not the same as the buttons accepting a press: the prompt fades in
    // and its buttons only take a click once that has settled.  The player asked for five seconds
    // here, measured on their own client.
    log.debug(`能动分歧画面已出现，等 ${SETTLE_MS / 1000} 秒再点击`)
    await require('./pacing').pause(SETTLE_MS)
  }

  const ways = choices.length ? `（可选 ${choices.join(' / ')}）` : ''
  log.info(
    `能动分歧：${current ? `cell ${current.cell}` : '位置未知'}${ways}，点击 (${press.x}, ${press.y})` +
      (press.auto ? `，按方案 ${press.from}→${press.to}` : press.exact ? '' : '，未绑定 cell 按通用位置'),
  )
  // Cleared before the press: a slow tap must not let the next poll press the same spot again.
  clearChoice()
  if (typeof tap === 'function') {
    try {
      await tap({ gx: press.x, gy: press.y }, '能动分歧')
    } catch (err) {
      log.warn(`能动分歧点击失败：${err && err.message}`)
      return { handled: false, reason: `点击失败：${err && err.message}`, cell: press.cell }
    }
  }
  return { handled: true, cell: press.cell, x: press.x, y: press.y }
}

module.exports = {
  EVENT_BRANCH,
  SETTLE_MS,
  RECHECK_MS,
  noteResponse,
  subscribe,
  reset,
  position,
  atBranchPoint,
  clearChoice,
  choicesFor,
  pressFor,
  chooseDirection,
  validPoint,
}
