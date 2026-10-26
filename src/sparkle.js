'use strict'

/**
 * 刷闪 (sparkle farming) planning.
 *
 * Great success on a transport expedition requires every ship to be sparkled
 * (士气 ≥ 50); `poi-plugin-ezexped` encodes that as the `AllSparkled` term in the
 * `gs` list.  This module decides *who* needs sparkling and *with whom* they
 * should sortie 1-1, and tracks progress while the runs happen.
 *
 * The actual fleet swap cannot be done by the plugin (there is no fleet API and
 * the composition screen is canvas drag and drop), so the plan is paired with a
 * recorded 1-1 macro; see `docs` in the README.
 */

/** Morale at or above this counts as 闪 (キラキラ). */
const SPARKLE_COND = 50

function isSparkled(ship) {
  return Number(ship && ship.cond) >= SPARKLE_COND
}

/**
 * How many sparkled ships the great-success condition needs.
 *
 * - `AllSparkled` → every ship in the fleet must be sparkled
 * - `GSRateDrum` (21 / 37 / 38 / 44 / 24 / 40 / E2 …) → 4 sparkled ships, the
 *   long standing rule for drum expeditions
 * - rate based conditions (`GSRateNorm` / `GSRateFlag`) → 4 as well
 *
 * @param {object} req `ezexped.forExpedition(id)` result
 * @param {number} shipCount size of the planned fleet
 */
function requiredFor(req, shipCount) {
  const gs = (req && req.gs) || []
  const has = type => gs.some(item => item && item.type === type)
  if (has('AllSparkled')) return { required: Math.max(1, Number(shipCount) || 0), reason: '全员闪' }
  if (has('GSRateDrum')) return { required: 4, reason: '桶类，4 人闪' }
  if (has('GSRateNorm')) return { required: 4, reason: '概率条件，4 人闪' }
  // GSRateFlag is a flag based condition (E1 etc.): sparkle is not the lever,
  // so do not grind 1-1 for it
  return { required: 0, reason: '旗标条件，不刷闪' }
}

/** Sparkle status of one fleet. */
function status(ships) {
  const list = (ships || []).filter(Boolean)
  const sparkled = list.filter(isSparkled)
  const missing = list.filter(ship => !isSparkled(ship)).sort((a, b) => (b.api_lv || 0) - (a.api_lv || 0))
  return {
    total: list.length,
    sparkled: sparkled.length,
    missing,
    // how many more ships still have to be sparkled
    need: missing.length,
  }
}

/** A ship may be used as the 1-1 escort: unlocked and not in any fleet. */
function eligibleEscort(ship, options = {}) {
  if (!ship) return false
  if (Number(ship.api_locked) === 1) return false
  if (options.fleetIds && options.fleetIds.has(Number(ship.id))) return false
  if (Number(ship.api_stype) !== 2) return false // DD only
  return true
}

/**
 * Build the work list: highest level unsparkled ship first, each paired with the
 * lowest level unlocked DD that is not already in a fleet.
 *
 * @param {Array} ships ships of the expedition fleet (need sparkling)
 * @param {Array} pool candidate escorts (the whole roster)
 * @param {object} options `{ needed, fleetIds }`
 */
function buildPlan(ships, pool, options = {}) {
  const needed = Math.max(0, Number(options.needed) || 0)
  const fleetIds = options.fleetIds || new Set()
  const { missing } = status(ships)
  const targets = missing.slice(0, Math.max(0, needed - status(ships).sparkled))

  const escorts = (pool || [])
    .filter(ship => eligibleEscort(ship, { fleetIds }))
    .filter(ship => !ships.some(owned => Number(owned.id) === Number(ship.id)))
    .sort((a, b) => (a.api_lv || 0) - (b.api_lv || 0))

  const used = new Set()
  const steps = []
  for (const target of targets) {
    const escort = escorts.find(ship => !used.has(Number(ship.id)) && Number(ship.id) !== Number(target.id))
    if (!escort) break
    used.add(Number(escort.id))
    steps.push({
      target: { id: target.id, name: target.name, level: target.api_lv, cond: target.cond },
      escort: { id: escort.id, name: escort.name, level: escort.api_lv, cond: escort.cond },
    })
  }
  return steps
}

/**
 * Progress bookkeeping while the runs happen.
 *
 * `advance` is called after each 1-1 run with the freshly read morale; it walks
 * the current pair to completion before moving on.
 */
class SparkleRun {
  constructor(steps) {
    this.steps = (steps || []).map(step => ({ ...step, done: false }))
    this.index = 0
    this.runs = 0
  }

  get current() {
    return this.steps[this.index] || null
  }

  get finished() {
    return this.index >= this.steps.length
  }

  /** Count one 1-1 run for the current pair. */
  recordRun() {
    this.runs += 1
  }

  /**
   * Mark the current pair as sparkled (or keep going).
   * @param {boolean} sparkled whether the target reached 50 morale
   */
  advance(sparkled) {
    if (!this.current) return null
    if (!sparkled) return this.current
    this.current.done = true
    this.index += 1
    return this.current
  }

  summary() {
    return {
      total: this.steps.length,
      done: this.steps.filter(step => step.done).length,
      runs: this.runs,
      current: this.current,
    }
  }
}

module.exports = {
  SPARKLE_COND,
  isSparkled,
  requiredFor,
  status,
  buildPlan,
  eligibleEscort,
  SparkleRun,
}
