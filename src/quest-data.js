'use strict'

/**
 * Quest bookkeeping: what the game says about each quest, and what should be done next.
 *
 * Everything here is decided from data.  The quest screen is a long list of rows whose
 * contents cannot be read reliably from a screenshot — but the client already told us
 * everything worth knowing when it fetched the list, so the only thing the UI is needed
 * for is *pressing* the buttons.
 *
 * The field meanings are the client's own, taken from poi's definitions rather than
 * guessed:
 *
 *   api_state          1 = not accepted, 2 = in progress, 3 = completed
 *   api_progress_flag  0 = under 50%, 1 = 50%+, 2 = 80%+
 *   api_category       1 編成, 2 出撃, 3 遠征, 4 補給, 5 工廠, 6 改修, 7 改装, 8–10 出撃系, 11 改修系
 *   api_type           1 daily, 2 weekly, 3 monthly, 4 quarterly?, 5 yearly, 6 other
 *
 * `api_state` 4 ("completed and rewarded") does not exist as a distinct value in this
 * client's model: a quest that has been collected is simply no longer in the list.  So a
 * quest seen at state 1 with a goal counter already full is still "not accepted", which
 * is why acceptance never depends on the counters.
 */

const poi = require('./poi')

/** `api_state` values. */
const STATE = {
  UNSELECTED: 1,
  IN_PROGRESS: 2,
  COMPLETED: 3,
}

/**
 * `api_type` values, which are the tab a quest belongs to.
 *
 * Read off the live data rather than assumed: the `単発` quests (162, 179, 190 — the
 * one-shot composition quests) all report `api_type: 4`, while 201 is `1` and the
 * monthly 249 is `3`.
 */
const TYPE = {
  1: 'daily',
  2: 'weekly',
  3: 'monthly',
  4: 'once',
  5: 'yearly',
  6: 'other',
}

/** `api_category` values, named after the tab the quest appears under in game. */
const CATEGORY = {
  1: '編成',
  2: '出撃',
  3: '遠征',
  4: '補給',
  5: '工廠',
  6: '改修',
  7: '改装',
  8: '出撃',
  9: '出撃',
  10: '出撃',
  11: '改修',
}

/**
 * The quest categories worth accepting, given what the plugin has switched on.
 *
 * A quest is finished by doing the thing it is about, so it only deserves one of the six slots while
 * that thing is actually running. An 遠征 quest is completed by expeditions; the same quest with only
 * 出击 enabled would sit in a slot until it expired.
 *
 * 補給 comes first: the pre-sortie resupply and the dock work both happen before a sortie, so a quest
 * they complete is the cheapest one to carry.
 *
 * `api_category`: 1 編成, 2 出撃, 3 遠征, 4 補給, 5 工廠, 6 改修, 7 改装, 8-10 出撃, 11 改修.
 *
 * @param {object} settings
 * @returns {number[]}
 */
function preferredCategories(settings) {
  const out = []
  const on = name => Boolean(settings && settings[name] && settings[name].enabled)
  if (on('sortie') || on('repair')) out.push(4)
  if (on('expedition')) out.push(3)
  if (on('sortie')) out.push(2, 8, 9, 10)
  return out
}

/**
 * The `api_type` values this plugin accepts on its own.
 *
 * Daily and weekly only. The one-shot quests (`api_type: 4`) are a fixed list the player works
 * through deliberately, and the monthlies have a whole month to be taken — neither is worth an
 * automatic slot.
 */
const ACCEPT_TYPES = [1, 2]

/** How a quest is named in logs and the panel. */
function label(quest) {
  if (!quest) return '(未知任务)'
  const no = quest.no != null ? quest.no : quest.api_no
  const title = quest.title || quest.api_title || ''
  return title ? `#${no} ${title}` : `#${no}`
}

function typeName(quest) {
  const raw = Number(quest && (quest.type != null ? quest.type : quest.api_type))
  return TYPE[raw] || `type${raw || 0}`
}

function categoryName(quest) {
  const raw = Number(quest && (quest.category != null ? quest.category : quest.api_category))
  return CATEGORY[raw] || `分类${raw || 0}`
}

/**
 * Normalise one quest entry from either the API shape or the store shape.
 *
 * @param {object} raw
 * @returns {{no: number, title: string, category: number, type: number, state: number, progress: number}}
 */
function normalise(raw) {
  const detail = raw && raw.detail ? raw.detail : raw || {}
  return {
    no: Number(detail.api_no != null ? detail.api_no : detail.no) || 0,
    title: detail.api_title || detail.title || '',
    category: Number(detail.api_category != null ? detail.api_category : detail.category) || 0,
    type: Number(detail.api_type != null ? detail.api_type : detail.type) || 0,
    state: Number(detail.api_state != null ? detail.api_state : detail.state) || 0,
    progress: Number(detail.api_progress_flag != null ? detail.api_progress_flag : detail.progress) || 0,
    detail: detail.api_detail || detail.detail || '',
  }
}

/**
 * Quests seen so far, keyed by number.
 *
 * poi's store only records the quests the client *accepted* (`activeQuests`), so it never
 * holds the unaccepted ones — which are exactly the ones worth accepting.  The full list
 * arrives in `api_get_member/questlist`, and `quest-flow` feeds it in here so the rest of
 * the plugin (the engine's task and the panel) can plan from it.
 */
const seen = new Map()

/** Record a batch of quests, newest state winning per quest number. */
function remember(list) {
  if (!Array.isArray(list)) return
  let added = 0
  for (const raw of list) {
    const quest = normalise(raw)
    if (!quest.no) continue
    if (!seen.has(quest.no)) added += 1
    seen.set(quest.no, quest)
  }
  return added
}

/** Drop everything remembered.  Tests use it; nothing in the plugin needs to. */
function forget() {
  seen.clear()
}

/**
 * Every quest the plugin currently knows about.
 *
 * The remembered list comes first because it is the fuller one; the store is merged in so
 * a quest that changed state (accepted, or finished) is not reported from a stale copy.
 * The client sends a fresh list on every accept and reward, so `remember` keeps up.
 *
 * @returns {Array<object>} normalised quests, sorted by number
 */
function known() {
  const merged = new Map(seen)
  const store = poi.getQuests() || {}
  const active = store.activeQuests || {}
  for (const key of Object.keys(active)) {
    const quest = normalise(active[key])
    if (!quest.no) continue
    // the store is the more recent word on a quest the player already holds
    merged.set(quest.no, quest)
  }
  return Array.from(merged.values()).sort((a, b) => a.no - b.no)
}

/** Quests that are finished and whose reward has not been taken. */
function completed() {
  return known().filter(quest => quest.state === STATE.COMPLETED)
}

/** Quests that are accepted and still running. */
function inProgress() {
  return known().filter(quest => quest.state === STATE.IN_PROGRESS)
}

/**
 * How many more quests can be accepted right now.
 *
 * The client enforces this too; asking first avoids pointless clicks that the game
 * answers with a "you cannot take any more" dialog.
 */
function freeSlots() {
  const store = poi.getQuests() || {}
  const capacity = Number(store.activeCapacity) || 0
  const used = Number(store.activeNum) || 0
  if (!capacity) return 0
  return Math.max(0, capacity - used)
}

module.exports = {
  STATE,
  TYPE,
  CATEGORY,
  ACCEPT_TYPES,
  preferredCategories,
  label,
  typeName,
  categoryName,
  normalise,
  remember,
  forget,
  known,
  completed,
  inProgress,
  freeSlots,
}
