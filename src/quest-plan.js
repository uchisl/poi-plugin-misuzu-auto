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
  // null means "no restriction"; an empty array would mean "accept nothing", which is why the check
  // is on length rather than truthiness
  const types = Array.isArray(options.types) && options.types.length ? options.types : null
  const prefer = Array.isArray(options.preferCategories) ? options.preferCategories : []
  const categories =
    Array.isArray(options.categories) && options.categories.length ? options.categories : null
  // Quest numbers the player has declared un-finishable with the current setup.  Only acceptance is
  // filtered: a quest that is already completed should still be collected, because the reward is free
  // and holding it blocks a slot.
  const skip = new Set(
    (Array.isArray(options.skip) ? options.skip : []).map(Number).filter(n => Number.isFinite(n) && n > 0),
  )
  // Player-stated completion conditions: a quest whose requirement the current configuration does not
  // meet is not accepted.  This is stricter than the skip list because a condition can become true
  // later — 410 only needs expedition 110 to be dispatched — while a skipped quest never is.
  const meets =
    typeof options.meets === 'function'
      ? options.meets
      : () => ({ ok: true, why: '' })

  // A quest is collected when its goals are met, whatever `api_state` says.
  //
  // `api_state` only moves when the quest screen is opened, so a quest that finished in the background
  // still reports 2.  `meetsCollect` is the caller's judgement of that — the flow passes one that reads
  // the goal counters and checks the player still holds the quest.
  //
  // The category filter does *not* apply here.  Acceptance is restricted by category because the plugin
  // has to be able to finish what it takes on, but a reward for something already done is free whatever
  // the category: a 改装 quest that completed is worth the same as any other.  Filtering collection by
  // category left `#702` (改装, completed, held) collectable by `completed()` yet invisible to this
  // planner — two answers to the same question — and the screen was reopened every ten seconds to find
  // nothing.  What keeps an un-held quest out is `meetsCollect`, not the category list.
  //
  // `skip` is not applied either: a skipped quest is one the player does not want *accepted*, and
  // collecting a reward they already earned is a different thing.
  const collectable = typeof options.meetsCollect === 'function' ? options.meetsCollect : null
  const claim = list
    .filter(quest => {
      if (!quest || !allow(quest)) return false
      // `api_state` 3 on its own is not enough to justify a visit.
      //
      // The board cache keeps whatever state the quest had when the screen was last read, and a
      // collected quest is only removed from `activeQuests` — the cached copy stays at 3 forever.
      // Measured: `#221` was collected, `activeQuests` dropped it, and the cache still said 3, so this
      // branch short-circuited on state alone and the screen was reopened every ten seconds to find a
      // reward that no longer existed.
      //
      // When a caller supplies meetsCollect, that is the authority for both states.
      if (collectable) return collectable(quest)
      return quest.state === STATE.COMPLETED
    })
    .sort(compare)

  const candidates = list
    .filter(quest => quest && quest.state === STATE.UNSELECTED && allow(quest))
    .filter(quest => !skip.has(Number(quest.no)))
    // acceptance only: a quest that somehow completed is still collected, since the reward is free
    .filter(quest => meets(Number(quest.no)).ok)
    // `types` restricts acceptance by api_type.  The player's rule: accept the daily and weekly
    // quests, never the one-shot ones.  One-shot quests are a fixed list the player works through by
    // hand; accepting them automatically just fills the six slots with quests nothing here finishes.
    .filter(quest => !types || types.includes(Number(quest.type)))
    // Categories the plugin can actually finish.  演習 quests are excluded here rather than in the
    // caller so a manual run and an automatic one cannot disagree: the exercise screen is never opened,
    // so accepting one only parks it in a slot until it expires.
    .filter(quest => !categories || categories.includes(Number(quest.category)) ||
      options.extraQuestNos?.includes(Number(quest.no)))
    // `preferCategories` moves the categories a switched-on feature will actually be working on to
    // the front.  An expedition quest is worth a slot while expeditions run, because that is what
    // completes it; the same quest with only 出击 on would just occupy a slot.
    .sort((a, b) => {
      const ap = prefer.indexOf(Number(a.category))
      const bp = prefer.indexOf(Number(b.category))
      const aw = ap < 0 ? 99 : ap
      const bw = bp < 0 ? 99 : bp
      if (aw !== bw) return aw - bw
      return compare(a, b)
    })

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
