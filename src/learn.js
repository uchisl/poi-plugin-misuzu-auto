'use strict'

const { settings } = require('./settings')
const { log } = require('./log')
const { clamp } = require('./util')
const catalogue = require('./data/expeditions')

/**
 * Expedition knowledge.
 *
 * Base rewards are the fixed values from kcwiki (`./data/expeditions.js`), so a
 * recommendation is available immediately, before the player has run anything.
 * Every completed expedition is also recorded from `api_req_mission/result`;
 * once a mission has real samples the measured reward *replaces* the table value
 * for that mission, because the actual payout depends on fleet composition
 * (daihatsu, level) and great success.
 */

const STORAGE_KEY = 'learned'

const RESOURCE_KEYS = ['fuel', 'ammo', 'steel', 'bauxite']
const RESOURCE_LABELS = { fuel: '燃料', ammo: '弹药', steel: '钢材', bauxite: '铝土' }
/** Soft caps used to decide whether a resource is worth farming. */
const DEFAULT_CAPS = { fuel: 200000, ammo: 200000, steel: 200000, bauxite: 120000 }

/**
 * Buckets (高速修復材) are the one consumable that gates progress, so they get
 * their own weight instead of being a rounding error next to 200k resources.
 * Below `BUCKET_LOW` the plugin actively prefers expeditions that drop them.
 */
const BUCKET_LOW = 300
const BUCKET_TARGET = 300
/**
 * Score given to one expected bucket per hour at full bucket weight.  Tuned so
 * that an expedition dropping ~1 bucket/h outranks the best pure-resource run
 * once the stock is low, while staying at zero when buckets are plentiful.
 */
const BUCKET_SCORE_WEIGHT = 150

const emptyStats = () => ({ expeditions: {}, decks: {} })

let cache = null

function load() {
  if (cache) return cache
  const stored = settings.readData(STORAGE_KEY, null)
  cache = { ...emptyStats(), ...(stored && typeof stored === 'object' ? stored : {}) }
  if (!cache.expeditions) cache.expeditions = {}
  if (!cache.decks) cache.decks = {}
  return cache
}

function persist() {
  settings.writeData(STORAGE_KEY, cache)
}

/* ------------------------------------------------------------------ *
 * Catalogue + learned stats
 * ------------------------------------------------------------------ */

/** Static catalogue, optionally with measured data merged in. */
function catalogueRows() {
  return catalogue.list()
}

function getExpeditionStats(id) {
  const data = load()
  return data.expeditions[id] || null
}

function allExpeditionStats() {
  return load().expeditions
}

/**
 * Merge the static table with measured runs.
 * Returns `{ id, name, nameJa, minutes, per, source, runs }`.
 */
function merged(id) {
  const base = catalogue.get(id)
  const stats = getExpeditionStats(id)
  if (!stats || !stats.runs) {
    if (!base) return null
    return {
      id: base.id,
      name: base.name,
      nameJa: base.nameJa,
      minutes: base.minutes,
      per: {
        fuel: base.fuel,
        ammo: base.ammo,
        steel: base.steel,
        bauxite: base.bauxite,
        bucket: base.buckets || 0,
      },
      source: 'table',
      runs: 0,
      reward: base.reward,
      rewardGreat: base.rewardGreat,
    }
  }
  const per = {
    fuel: stats.fuel / stats.runs,
    ammo: stats.ammo / stats.runs,
    steel: stats.steel / stats.runs,
    bauxite: stats.bauxite / stats.runs,
    // buckets come from the catalogue: the API result does not report them
    bucket: base ? base.buckets || 0 : 0,
  }
  const minutes = stats.durationMs ? stats.durationMs / 60000 : base ? base.minutes : 0
  return {
    id: Number(id),
    name: base ? base.name : `远征 ${id}`,
    nameJa: base ? base.nameJa : '',
    minutes,
    per,
    source: 'measured',
    runs: stats.runs,
    reward: base ? base.reward : '',
    rewardGreat: base ? base.rewardGreat : '',
  }
}

/** Everything the plugin knows about one expedition. */
function describe(id) {
  return merged(id)
}

/**
 * Learn from a mission result.
 * `detail.body.api_material` is `[fuel, ammo, steel, bauxite]`.
 */
function recordMissionResult(detail) {
  const body = detail && detail.body
  const postBody = (detail && detail.postBody) || {}
  if (!body || !Array.isArray(body.api_material)) return null
  const deckId = Number(postBody.api_deck_id) || 0
  const data = load()
  const deck = deckId ? data.decks[deckId] : null
  const missionId = Number((deck && deck.missionId) || 0)
  if (!missionId) return null

  const [fuel, ammo, steel, bauxite] = body.api_material.map(n => Number(n) || 0)
  const duration = deck.durationMs && deck.durationMs > 0 ? deck.durationMs : 0
  const prev = data.expeditions[missionId] || {
    id: missionId,
    runs: 0,
    fuel: 0,
    ammo: 0,
    steel: 0,
    bauxite: 0,
    durationMs: duration,
    samples: [],
  }

  const next = {
    ...prev,
    runs: prev.runs + 1,
    fuel: prev.fuel + fuel,
    ammo: prev.ammo + ammo,
    steel: prev.steel + steel,
    bauxite: prev.bauxite + bauxite,
    durationMs: duration || prev.durationMs || 0,
    updatedAt: Date.now(),
    samples: prev.samples.concat([{ fuel, ammo, steel, bauxite, duration, at: Date.now() }]).slice(-30),
  }
  data.expeditions[missionId] = next
  if (deck) {
    deck.missionId = 0
    deck.startedAt = 0
    deck.durationMs = 0
  }
  persist()
  const info = catalogue.get(missionId)
  log.info(
    `远征 ${missionId}${info ? ` ${info.name}` : ''} 收益：燃料 ${fuel} / 弹药 ${ammo} / 钢材 ${steel} / 铝土 ${bauxite}` +
      (duration ? `（用时 ${Math.round(duration / 60000)} 分）` : ''),
  )
  return next
}

/**
 * Track per-deck mission state so durations and rewards can be attributed.
 * Called by the engine on every tick and on responses.
 */
function recordDeckMission(deckId, missionId, state, remainMs) {
  if (!deckId) return
  const data = load()
  const prev = data.decks[deckId] || { missionId: 0, state: 0, startedAt: 0, durationMs: 0 }
  const next = { ...prev, state }
  if (missionId && missionId !== prev.missionId) {
    next.missionId = missionId
    next.startedAt = Date.now()
    next.durationMs = 0
  }
  if (state === 1 && !next.startedAt) next.startedAt = Date.now()
  if (state === 2 && next.startedAt && missionId) {
    const duration = Date.now() - next.startedAt
    // ignore absurd values (e.g. plugin loaded mid-expedition)
    if (duration > 60000 && duration < 48 * 3600000) next.durationMs = duration
  }
  data.decks[deckId] = next
  persist()
}

function deckMission(deckId) {
  return load().decks[deckId] || null
}

/* ------------------------------------------------------------------ *
 * Recommendation
 * ------------------------------------------------------------------ */

/** Parse the user's "allowed expeditions" setting (comma separated ids). */
function parseAllowed(raw) {
  const text = String(raw || '').trim()
  if (!text) return null
  const ids = text
    .split(/[,，\s]+/)
    .map(part => Number(part))
    .filter(id => Number.isFinite(id) && id > 0)
  return ids.length ? new Set(ids) : null
}

/**
 * Rank expeditions for the given resource state.
 *
 * Scoring is `sum(per-hour gain * weight)` over fuel/ammo/steel/bauxite plus a
 * dedicated bucket term.  Buckets are weighted much more heavily than resources
 * while the stock is below `BUCKET_LOW`, so the ranking flips to repair-material
 * expeditions exactly when the player is running out.
 *
 * `options.daihatsu` (a fraction, e.g. 0.2 for +20%) scales every resource gain,
 * because 大発動艇 multiplies the payout of whichever expedition it is sent on
 * — it does not change which expedition is best, but it does change the numbers
 * shown and therefore the absolute value of each choice.
 *
 * @param {number[]} resources poi's `info.resources` array (bucket at index 5)
 * @param {object} options `{ caps, allowed, buckets, daihatsu }`
 */
function recommend(resources, options = {}) {
  const caps = { ...DEFAULT_CAPS, ...(options.caps || {}) }
  const bonus = Number(options.daihatsu) || 0
  const current = {
    fuel: Number(resources[0] || 0),
    ammo: Number(resources[1] || 0),
    steel: Number(resources[2] || 0),
    bauxite: Number(resources[3] || 0),
    bucket: options.buckets === undefined ? Number(resources[5] || 0) : Number(options.buckets),
  }
  // weight a resource by how far the player is from its cap
  const weights = {}
  for (const key of RESOURCE_KEYS) {
    weights[key] = clamp(1 - current[key] / caps[key], 0.02, 1)
  }
  // 0 when the bucket stock is healthy, ramping to 1 at 0 buckets
  const bucketWeight = clamp((BUCKET_TARGET - current.bucket) / BUCKET_TARGET, 0, 1)
  weights.bucket = bucketWeight

  const allowed = options.allowed instanceof Set ? options.allowed : parseAllowed(options.allowed)
  const rows = []
  for (const base of catalogueRows()) {
    if (allowed && !allowed.has(base.id)) continue
    const item = merged(base.id)
    if (!item || !item.minutes) continue
    const perHour = {}
    const perHourWithBonus = {}
    let score = 0
    let total = 0
    for (const key of RESOURCE_KEYS) {
      perHour[key] = (item.per[key] * 60) / item.minutes
      // 大発動艇 multiplies the payout of any expedition it is sent on
      perHourWithBonus[key] = perHour[key] * (1 + bonus)
      total += item.per[key]
      score += perHourWithBonus[key] * weights[key]
    }
    perHour.bucket = ((item.per.bucket || 0) * 60) / item.minutes
    score += perHour.bucket * bucketWeight * BUCKET_SCORE_WEIGHT
    if (total <= 0 && perHour.bucket <= 0) continue
    // table values are exact; measured ones gain confidence with sample count
    const confidence = item.source === 'table' ? 1 : clamp(item.runs / 5, 0.3, 1)
    rows.push({
      id: item.id,
      name: item.name,
      nameJa: item.nameJa,
      minutes: item.minutes,
      per: item.per,
      perHour,
      perHourWithBonus,
      total,
      score: score * confidence,
      confidence,
      source: item.source,
      runs: item.runs,
      reward: item.reward,
      rewardGreat: item.rewardGreat,
      weights: { ...weights, bucket: bucketWeight },
    })
  }
  rows.sort((a, b) => b.score - a.score)
  return {
    rows,
    weights: { ...weights, bucket: bucketWeight },
    current,
    caps,
    bucketLow: current.bucket < BUCKET_LOW,
    daihatsuBonus: bonus,
  }
}

/**
 * Greedy assignment of the best expeditions to the given number of fleets,
 * skipping expeditions that are already assigned to another slot.
 */
function suggestAssignment(resources, fleetCount, options = {}) {
  const { rows } = recommend(resources, options)
  const used = new Set(options.exclude || [])
  const picked = []
  for (const row of rows) {
    if (picked.length >= Math.max(0, fleetCount)) break
    if (used.has(row.id)) continue
    used.add(row.id)
    picked.push({ ...row, slot: picked.length + 1 })
  }
  return picked
}

function reset() {
  cache = emptyStats()
  persist()
}

module.exports = {
  RESOURCE_KEYS,
  RESOURCE_LABELS,
  DEFAULT_CAPS,
  catalogue: catalogueRows,
  describe,
  merged,
  recordMissionResult,
  recordDeckMission,
  deckMission,
  getExpeditionStats,
  allExpeditionStats,
  recommend,
  suggestAssignment,
  parseAllowed,
  reset,
}
