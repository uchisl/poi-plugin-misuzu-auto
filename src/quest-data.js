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
 *   api_category       1 編成, 2 出撃, 3 演習, 4 遠征, 5 補給, 6 工廠, 7 改装, 8–10 出撃系, 11 改修系
 *   api_type           1 daily, 2 weekly, 3 monthly, 4 once, 5 includes Bd4/Bd6, 6 other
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
 * `api_type` — the quest's period, which is also the tab it belongs to.
 *
 * Confirmed against the live client and cross-checked with the wiki codes: the weekly quests 213
 * (`Bw3`) and 221 (`Bw4`) both report `api_type: 2`, while the monthly 249 (`Bm1`) and 256 (`Bm2`)
 * report `3`.  The one-shot composition quests (162, 179, 190) report `4`, and 201 reports `1`.
 *
 * The suffix in the wiki code says the same thing more readably — none/d = daily, w = weekly,
 * m = monthly, q = quarterly, y = yearly — but that table lives in another plugin, so this mapping
 * has to come from the client's own field.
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
  3: '演習',
  4: '遠征',
  5: '補給',
  6: '工廠',
  7: '改装',
  8: '出撃',
  9: '出撃',
  10: '出撃',
  11: '改修',
}

/**
 * Categories this plugin can actually finish.
 *
 * The general queue may accept recurring exercise quests in either practice mode.
 *
 * 編成 (1) is excluded for the same reason: the composition flow serves expedition requirements, not
 * the composition quests.
 *
 * @param {number} category
 * @returns {boolean}
 */
const USABLE_CATEGORIES = [2, 3, 4, 5, 8, 9, 10]
// Only these recurring modernization quests, not the entire remodel tab.
const MODERNIZATION_QUESTS = [702, 703]

/**
 * The quest categories worth accepting, given what the plugin has switched on.
 *
 * A quest is finished by doing the thing it is about, so it only deserves one of the six slots while
 * that thing is actually running.  An 遠征 quest is completed by expeditions; the same quest with only
 * 出击 enabled would sit in a slot until it expired.
 *
 * The numbers are the client's, read off the live data rather than assumed — `api_category` is
 * 1 編成, 2 出撃, 3 演習, 4 遠征, 5 補給, 6 工廠, 7 改装, 8-10 出撃, 11 改修.  An earlier version of
 * this function had them shifted by one, which made it prefer 演習 quests while believing it was
 * preferring expeditions.
 *
 * @param {object} settings
 * @returns {number[]}
 */
function preferredCategories(settings) {
  const out = []
  const on = name => Boolean(settings && settings[name] && settings[name].enabled)
  if (on('modernize')) out.push(7)
  if (on('practice')) out.push(3)
  // 補給 (5) first: the pre-sortie resupply and the dock work both happen before a sortie, so a quest
  // they complete is the cheapest one to carry
  const sorties = on('sortie') || (on('quest') && settings.quest.idleSortie)
  if (sorties || on('repair')) out.push(5)
  if (on('expedition')) out.push(4)
  if (sorties) out.push(2, 8, 9, 10)
  return out
}

/**
 * The `api_type` values this plugin accepts on its own.
 *
 * Daily and weekly only. The one-shot quests (`api_type: 4`) are a fixed list the player works
 * through deliberately, and the monthlies have a whole month to be taken — neither is worth an
 * automatic slot.
 */
// Resolve whole codes so a typo never silently excludes its numeric suffix.
function parseQuestNumbers(text, unknown = []) {
  if (typeof text !== 'string' || !text.trim()) return []
  const { questNumber } = require('./quest-catalog')
  const out = new Set()
  for (const token of text.match(/#?[a-z0-9]+/gi) || []) {
    const no = questNumber(token)
    if (no) out.add(no)
    else unknown.push(token)
  }
  return [...out]
}

const ACCEPT_TYPES = [1, 2]

function acceptanceOptions(settings) {
  const cfg = settings.quest || {}
  const conditions = require('./quest-conditions')
  const table = require('./quest-requirements').merge(conditions.parse(cfg.conditions))
  return {
    types: ACCEPT_TYPES,
    categories: USABLE_CATEGORIES,
    extraQuestNos: MODERNIZATION_QUESTS,
    preferCategories: preferredCategories(settings),
    skip: acceptanceSkips(cfg.skipQuests),
    meets: no => require('./quest-routes').check(no, table, settings),
  }
}

// Date-limited dailies share type 5 with unrelated quests. The server decides
// when they appear. Preserve the raw type for tab navigation.
function periodType(quest) {
  const type = Number(quest?.type ?? quest?.api_type)
  const no = Number(quest?.no ?? quest?.api_no)
  return type === 5 && (no === 211 || no === 212) ? 1 : type
}

/** How a quest is named in logs and the panel. */
function label(quest) {
  if (!quest) return '(未知任务)'
  const no = quest.no != null ? quest.no : quest.api_no
  const title = quest.title || quest.api_title || ''
  return title ? `#${no} ${title}` : `#${no}`
}

function typeName(quest) {
  const raw = periodType(quest)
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

/**
 * When the client last sent a quest list.
 *
 * The list is only fetched when the quest screen is opened, and it only ever holds the tab that is
 * showing.  Without a timestamp the task had no way to tell "I have all the quests" from "I have the
 * two I saw twenty minutes ago", and it sat waiting for a candidate that would never appear — nothing
 * to accept, so nothing proposed, so the screen was never opened, so no list was ever fetched.
 */
let fetchedAt = 0

// 04:00 UTC+8 is 20:00 UTC. Shift that boundary to UTC midnight, independently
// of the desktop's timezone and of the practice opponent refresh schedule.
function questDay(at = Date.now()) {
  return Math.floor((at + 4 * 3600000) / 86400000)
}

let cacheDay = questDay()
function ensureCurrentDay() {
  if (cacheDay !== questDay()) resetCache()
}

/** Record a batch of quests, newest state winning per quest number. */
function remember(list) {
  if (!Array.isArray(list)) return
  ensureCurrentDay()
  fetchedAt = Date.now()
  let added = 0
  for (const raw of list) {
    const quest = normalise(raw)
    if (!quest.no) continue
    if (!seen.has(quest.no)) added += 1
    seen.set(quest.no, quest)
  }
  return added
}

/** Milliseconds since the client last sent a quest list; `Infinity` if it never has. */
function ageMs() {
  ensureCurrentDay()
  return fetchedAt ? Date.now() - fetchedAt : Infinity
}

/** Drop everything remembered.  Tests use it. */
function forget() {
  seen.clear()
}

// A generic quest tick must not immediately undo the chain's low-rate decision.
const deferred = new Set()
function deferAcceptance(no) {
  ensureCurrentDay()
  deferred.add(Number(no))
}
function acceptanceSkips(text) {
  ensureCurrentDay()
  return [...parseQuestNumbers(text), ...deferred]
}

/**
 * Throw the whole quest cache away, timestamp included.
 *
 * Called when the game page loads.  A new session means the board may have reset — dailies cleared,
 * weeklies rolled over — so a cache carried over from the previous session describes a game that no
 * longer exists.  Measured: right after a client restart the plugin announced "日常与周常已全部完成"
 * while the dailies were in fact untouched, because it was still reading rows from before the restart
 * and their age looked fresh.
 */
function resetCache() {
  cacheDay = questDay()
  deferred.clear()
  seen.clear()
  fetchedAt = 0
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
  ensureCurrentDay()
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

/**
 * Has every goal of this quest been met?
 *
 * poi keeps a per-goal counter under `records`: 「遠征」を１０回 reports `mission_success: {count: 10,
 * required: 10}`, 「艦隊酒保祭り！」 reports `supply: {count: 15, required: 15}`.  All of them have to be
 * satisfied, and every one of them carries its own numbers — a quest with several goals has several
 * counters, so checking only the first would be wrong.
 *
 * This is the number poi's own quest panel shows as "10/10", and it is the only signal that means
 * "finished" without opening the quest screen.  `api_state` stays 2 for an accepted quest until the
 * client is told otherwise, and the client is only told when the screen is opened — so a quest that
 * completed in the background still reads as in-progress there.  Measured: 「遠征」を１０回 was at 10/10
 * and 「艦隊酒保祭り！」 at 15/15, both still reporting `api_state: 2`.
 *
 * @param {number} no quest number
 * @returns {boolean}
 */
function goalsMet(no) {
  const records = (poi.getQuests() || {}).records || {}
  const record = records[String(no)]
  if (!record) return false
  const goals = Object.values(record).filter(value => value && typeof value === 'object' && 'required' in value)
  // with no counters at all there is nothing to judge, so nothing to claim on this evidence
  if (!goals.length) return false
  return goals.every(goal => Number(goal.count) >= Number(goal.required))
}

/**
 * Is this quest ready to collect?
 *
 * Both live states count: the client may already report 3 for a quest it knows is finished, or still
 * report 2 for one that completed in the background — measured, 「艦隊酒保祭り！」 was at 15/15 and
 * reporting 3, while 「遠征」を１０回 was at 10/10 and still reporting 2.
 *
 * A quest that was never accepted is never collected, whatever its counters say.  poi keeps goal
 * records for quests the player has only looked at, and those counters can be full: measured, `#218`
 * sat at 3/3 with `state: 1`, and proposing it for collection opened the quest screen every thirty
 * seconds to find a quest that was not on the player's list.
 *
 * @param {number} no quest number
 * @returns {boolean}
 */
function readyToCollect(no) {
  // The deciding fact is whether the player still *holds* the quest.  poi's `activeQuests` is live and
  // a collected quest leaves it immediately, while the board cache (`seen`) keeps whatever `api_state`
  // it had when the screen was last read — measured, `#210` stayed at state 3 in the cache after being
  // collected, and `activeQuests` no longer had it.  Trusting the cached state alone would keep
  // proposing a reward that was already taken.
  const active = (poi.getQuests() || {}).activeQuests || {}
  if (!active[String(no)]) return false
  const quest = known().find(entry => Number(entry.no) === Number(no))
  if (!quest) return false
  if (quest.state !== STATE.IN_PROGRESS && quest.state !== STATE.COMPLETED) return false
  return goalsMet(no)
}

/** Quests that are finished and whose reward has not been taken. */
function completed() {
  return known().filter(quest => readyToCollect(quest.no))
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
  acceptanceOptions,
  USABLE_CATEGORIES,
  preferredCategories,
  parseQuestNumbers,
  acceptanceSkips,
  deferAcceptance,
  questDay,
  label,
  typeName,
  periodType,
  categoryName,
  normalise,
  remember,
  forget,
  resetCache,
  known,
  ageMs,
  completed,
  readyToCollect,
  goalsMet,
  inProgress,
  freeSlots,
}
