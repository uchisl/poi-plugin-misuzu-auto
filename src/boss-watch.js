'use strict'

/**
 * Boss-result stop rule for the sortie task.
 *
 * The player wants to stop farming after the boss has been reached or after a particular victory
 * grade has been scored — e.g. "stop after two S ranks".  Two questions have to be kept apart:
 *
 *   1. *Was this the boss fight?*  The client says so in every `api_req_map/start` and
 *      `api_req_map/next` packet: `api_event_id === 5` marks the boss cell.  This is the same test
 *      poi's own battle-detail plugin uses to label a fight `Boss`, verified against fights on this
 *      client.  A run can end in the middle of a map, and not every map's last cell is a boss — so
 *      "where the fleet ended up" is not a substitute for the client's own flag.
 *
 *   2. *What grade did it get?*  The client announces it in `api_req_sortie/battleresult` as
 *      `api_win_rank` (also `api_winrank`) — S/A/B/C/D/E.  That is read from the packet, never from
 *      the screen.
 *
 * The module keeps the progress for the current farming session.  Changing the rule resets it, and
 * so does turning the master switch on or resetting counters — a new session starts at zero.
 */

const poi = require('./poi')

/** `api_event_id` the client sends for a boss cell (and that battle-detail labels `Boss`). */
const BOSS_EVENT_ID = 5

/** Fields that carry the victory grade, in the order they are tried. */
const RANK_KEYS = ['api_winrank', 'api_win_rank', 'api_result_rank', 'api_rank']

/** The dropdown the panel offers. */
const RANK_OPTIONS = ['off', 'arrive', 'B', 'A', 'S']

const LABELS = {
  off: '不检测',
  arrive: '到达',
  B: 'B胜',
  A: 'A胜',
  S: 'S胜',
}

let rule = { rank: 'off', count: 1 }
let hits = 0
let satisfied = false
let last = null
/** The cell the client last moved the fleet to, with its boss flag. */
let position = null
let subscribed = false

/**
 * Record the cell announced by a map packet, and whether the client calls it a boss cell.
 *
 * Exported so the packet contract is pinned by a test.  The map packet arrives *before* the fight,
 * so this must be called as the response comes in, not after the result screens.
 *
 * @param {object} detail a `game.response` detail
 * @returns {{cell: number, boss: boolean, at: number}|null}
 */
function noteMap(detail) {
  const path = String((detail && detail.path) || '')
  if (!/api_req_map\/(start|next)$/.test(path)) return null
  const body = (detail && detail.body) || {}
  const cellData = body.api_cell_data || body.api_cell || null
  const cell = Number(
    cellData && cellData.api_cell_id !== undefined ? cellData.api_cell_id : body.api_no,
  )
  const eventId = Number(
    cellData && cellData.api_event_id !== undefined ? cellData.api_event_id : body.api_event_id,
  )
  if (!Number.isFinite(cell) || cell <= 0) return position
  position = { cell, boss: eventId === BOSS_EVENT_ID, at: Date.now() }
  return position
}

/** Was the cell the fleet just moved to marked as the boss by the client? */
function bossHere() {
  return Boolean(position && position.boss)
}

/** Forget the previous run's cell before pressing 出撃. */
function resetPosition() {
  position = null
}

/** Subscribe once to the response bus, so map packets are seen from the first cell onwards. */
function install() {
  if (subscribed) return
  try {
    poi.onResponse(noteMap)
    subscribed = true
  } catch (err) {
    subscribed = false
  }
}

/**
 * Read the victory grade out of one `battleresult` body.
 *
 * Exported on its own so the packet contract is pinned by a test.  The grade is one letter, but
 * clients have been seen to wrap it ("S勝利"), so the first grade letter wins.  An unknown or absent
 * field is an empty string: for an A/S rule that simply does not match, while the "到达" rule only
 * needs a boss fight and counts regardless.
 *
 * @param {object} body
 * @returns {string} `S` / `A` / `B` / `C` / `D` / `E`, or ''
 */
function readRank(body) {
  const packet = body || {}
  for (const key of RANK_KEYS) {
    if (packet[key] === undefined || packet[key] === null) continue
    const found = String(packet[key]).toUpperCase().match(/[SABCDE]/)
    if (found) return found[0]
  }
  return ''
}

/** Turn the panel's value (or a legacy string) into one of `RANK_OPTIONS`. */
function normaliseRank(value) {
  const raw = typeof value === 'string' ? value : value && value.rank
  const text = String(raw || 'off').trim().toLowerCase()
  if (['arrive', 'reach', 'boss', '到达', '到達'].includes(text)) return 'arrive'
  if (['b', 'b胜', 'b勝', 'b胜利', 'b勝利'].includes(text)) return 'B'
  if (['a', 'a胜', 'a勝', 'a胜利', 'a勝利'].includes(text)) return 'A'
  if (['s', 's胜', 's勝', 's胜利', 's勝利'].includes(text)) return 'S'
  return 'off'
}

/** Current rule and progress, for the panel and the engine status. */
function snapshot() {
  return {
    rank: rule.rank,
    count: rule.count,
    hits,
    satisfied,
    label: LABELS[rule.rank] || rule.rank,
    last: last ? { ...last } : null,
  }
}

/**
 * Arm the rule for a run.  A changed rule starts a fresh count; unchanged settings keep progress,
 * so repeated sorties accumulate towards the player's target.
 *
 * @param {{rank?: string, count?: number}|string} cfg
 * @returns {object} snapshot
 */
function configure(cfg) {
  const input = cfg || {}
  const rank = normaliseRank(input)
  const count = Math.max(1, Math.min(999, Number(input.count) || 1))
  if (rank !== rule.rank || count !== rule.count) {
    rule = { rank, count }
    hits = 0
    satisfied = false
    last = null
  }
  return snapshot()
}

/**
 * Does one grade satisfy the configured condition?
 *
 * Grades are inclusive: S counts towards A and B, A towards B.  Asking for "A胜×5" means five
 * *at least A* victories, so an S victory is progress too.  Only "S胜" is a strict test, and
 * "到达" ignores the grade entirely.
 */
const RANK_ORDER = ['E', 'D', 'C', 'B', 'A', 'S']
function matches(rank) {
  if (rule.rank === 'off') return false
  if (rule.rank === 'arrive') return true
  const got = RANK_ORDER.indexOf(String(rank || '').toUpperCase())
  const need = RANK_ORDER.indexOf(rule.rank)
  return got >= 0 && got >= need
}

/**
 * Record one finished boss fight.
 *
 * Non-boss nodes are ignored — counting every A rank on the way to the boss would stop the farm
 * long before the player's condition was actually met.
 *
 * @param {{rank?: string, boss?: boolean, at?: number}} input
 * @returns {{counted: boolean, satisfied: boolean, rank: string, hits: number, count: number, label: string}}
 */
function record(input = {}) {
  const rank = String(input.rank || '')
  const boss = Boolean(input.boss)
  if (rule.rank === 'off' || !boss) {
    return { counted: false, satisfied, rank, hits, count: rule.count, label: LABELS[rule.rank] || rule.rank }
  }
  const counted = matches(rank)
  if (counted) hits += 1
  satisfied = rule.rank !== 'off' && hits >= rule.count
  last = { rank, boss: true, matched: counted, at: Number(input.at) || Date.now() }
  return {
    counted,
    satisfied,
    rank,
    hits,
    count: rule.count,
    label: LABELS[rule.rank] || rule.rank,
  }
}

/** The reason to hand back to the engine when the target has been reached. */
function hit() {
  if (rule.rank === 'off' || !satisfied) return null
  return {
    rank: rule.rank,
    label: LABELS[rule.rank] || rule.rank,
    count: rule.count,
    hits,
    last: last ? { ...last } : null,
  }
}

/** Forget progress without changing the rule. */
function reset() {
  hits = 0
  satisfied = false
  last = null
  return snapshot()
}

module.exports = {
  BOSS_EVENT_ID,
  RANK_OPTIONS,
  LABELS,
  noteMap,
  bossHere,
  resetPosition,
  install,
  readRank,
  normaliseRank,
  configure,
  matches,
  record,
  hit,
  snapshot,
  reset,
}
