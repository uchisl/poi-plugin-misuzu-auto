'use strict'

/**
 * Which quest to do next.
 *
 * Pure functions only: they take quests and limits and return a decision, so the rules can
 * be tested without a game in front of them.  The flow that presses the buttons is a
 * separate module.
 *
 * The ordering follows how the quests actually matter to a player:
 *
 *  1. **Collect before accepting.**  A completed quest holds one of the six accepted slots
 *     until its reward is taken, so collecting is always the more urgent action.
 *  2. **Daily before weekly before monthly.**  A daily that is skipped is lost at reset; a
 *     monthly has the whole month.  This is the order 非提助手 uses as well.
 *  3. **Then by category**, in the order the quest tabs appear, so the flow walks the list
 *     in a straight line instead of jumping around.
 *  4. **Then by number**, which is stable and roughly matches the in-game list order.
 *
 * Nothing here decides *whether the quest can be finished* — that would need to know the
 * player's fleet and map progress.  A quest that cannot be finished simply stays accepted
 * until it can, which is what a player does too.
 */

const { STATE } = require('./quest-data')

/** Sort weight for `api_type`: smaller runs first. */
const TYPE_ORDER = {
  1: 0, // daily
  2: 1, // weekly
  3: 2, // monthly
  4: 3, // quarterly
  5: 4, // yearly
  6: 5, // other / one-off
}

/** The order the quest tabs appear in game. */
const CATEGORY_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]

/**
 * Rank two quests by how soon they should be handled.
 *
 * @returns {number} negative when `a` should be handled before `b`
 */
function compare(a, b) {
  const byType = (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9)
  if (byType !== 0) return byType
  const ai = CATEGORY_ORDER.indexOf(a.category)
  const bi = CATEGORY_ORDER.indexOf(b.category)
  const byCategory = (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi)
  if (byCategory !== 0) return byCategory
  return a.no - b.no
}

/**
 * Decide what to do.
 *
 * @param {Array<object>} quests normalised quests (see `quest-data`)
 * @param {{freeSlots?: number, maxAccept?: number, allow?: Function}} [options]
 *   `freeSlots` — how many may be accepted right now
 *   `maxAccept` — a per-run cap, so a single tick cannot accept everything
 *   `allow` — optional predicate to veto a quest
 * @returns {{claim: object[], accept: object[], waiting: object[]}}
 *   `claim` — completed quests, in the order to collect
 *   `accept` — unaccepted quests, limited to the free slots
 *   `waiting` — unaccepted quests left over for a later run
 */
function plan(quests, options = {}) {
  const list = Array.isArray(quests) ? quests : []
  const allow = typeof options.allow === 'function' ? options.allow : () => true

  const claim = list
    .filter(quest => quest && quest.state === STATE.COMPLETED && allow(quest))
    .sort(compare)

  const candidates = list
    .filter(quest => quest && quest.state === STATE.UNSELECTED && allow(quest))
    .sort(compare)

  const room = Math.max(0, Number(options.freeSlots) || 0)
  const cap = Number(options.maxAccept) > 0 ? Number(options.maxAccept) : Infinity
  const limit = Math.min(room, cap)
  const accept = candidates.slice(0, limit)
  const waiting = candidates.slice(limit)

  return { claim, accept, waiting }
}

/**
 * The single next action, or null when there is nothing to do.
 *
 * The engine runs one action per tick, so this is what it actually uses; `plan` is used by
 * the panel to show what is queued.
 *
 * Collecting comes first for the reason in the header.
 */
function nextAction(quests, options = {}) {
  const { claim, accept } = plan(quests, options)
  if (claim.length) return { action: 'claim', quest: claim[0] }
  if (accept.length) return { action: 'accept', quest: accept[0] }
  return null
}

module.exports = { TYPE_ORDER, CATEGORY_ORDER, compare, plan, nextAction }
