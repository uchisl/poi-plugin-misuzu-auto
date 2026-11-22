'use strict'

/**
 * Boss-result stop rule for the sortie task.
 *
 * The player wants to stop farming after the boss has been reached or after a particular victory
 * grade has been scored — e.g. "stop after two S ranks".  Two questions have to be kept apart:
 *
 *   1. *Was this the boss fight?*  The sortie flow knows: a node whose result screens lead straight
 *      back to 母港 is the map's final fight (the boss on ordinary farming maps).  Deciding that in
 *      the flow avoids guessing at cell event ids, which change between maps and client versions.
 *
 *   2. *What grade did it get?*  The client announces it in `api_req_sortie/battleresult` as
 *      `api_winrank` — S/A/B/C/D/E.  That is read from the packet, never from the screen.
 *
 * The module keeps the progress for the current farming session.  Changing the rule resets it, and
 * so does turning the master switch on or resetting counters — a new session starts at zero.
 */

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

/** Does one grade satisfy the configured condition? */
function matches(rank) {
  if (rule.rank === 'off') return false
  if (rule.rank === 'arrive') return true
  return String(rank || '').toUpperCase() === rule.rank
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
  RANK_OPTIONS,
  LABELS,
  readRank,
  normaliseRank,
  configure,
  matches,
  record,
  hit,
  snapshot,
  reset,
}
