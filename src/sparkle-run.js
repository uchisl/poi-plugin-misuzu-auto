'use strict'

/**
 * 刷闪 (sparkle grinding) on 1-1.
 *
 * One rule decides the whole design: **only the flagship makes morale from a 1-1 run.**  Every
 * other ship in the fleet loses it, because 回港 costs −15 while a non-flagship only earns a
 * point or two per node.  So sparkling is done one ship at a time, that ship as the flagship,
 * with throwaway escorts behind it — never a fleet at once.
 *
 * And a ship below 40 morale cannot be sparkled at all: sortieing a tired ship makes it more
 * tired, not less.  Morale recovers on its own at +3 every three minutes up to 49, so the
 * answer for anything under 40 is to wait or to pick another ship, never to grind.
 *
 * Reference: 士气 on zh.kcwiki.cn — 50+ 战意高扬, 40–49 通常, 30–39 轻度疲劳.
 */

/** Morale at or above this counts as キラキラ (sparkled). */
const SPARKLE_COND = 50

/** 1-1 is the only map worth grinding: two nodes, trivial supply cost. Fixed and immutable. */
const SPARKLE_MAP = { world: 1, mapIndex: 0, id: '1-1' }

/** How many nodes a full 1-1 run visits. */
const SPARKLE_NODES = 2

/**
 * Below this, sortieing only makes the ship more tired.
 *
 * 40–49 is 通常状態 and can be ground up to 闪; 30–39 is 轻度疲劳, and a sortie from there lands
 * in 中度 or 重度疲劳 — strictly worse.  The number comes from the 士气 table on zh.kcwiki.cn,
 * and it is the one threshold that makes grinding a *choice* rather than something to retry.
 */
const GRINDABLE_COND = 40

/**
 * Natural recovery: +3 every three minutes, capped at 49.
 *
 * The cap is why a tired ship can be left alone and come back ready, and why the flow prefers
 * waiting or picking another target over grinding a ship at 35 into the ground.
 */
const RECOVERY = { perTick: 3, tickMs: 3 * 60 * 1000, cap: 49 }

/**
 * The morale ledger for one run.
 *
 * Kept as named terms rather than a single +13 so an A rank or a lost MVP can be modelled
 * without guesswork — and so the numbers can be read against the player's own figures.
 */
const MORALE = {
  /** every node costs this much */
  battle: -3,
  /** S rank */
  sRank: 4,
  /** A rank */
  aRank: 2,
  /** flagship bonus, every node */
  flagship: 3,
  /** MVP */
  mvp: 10,
  /** coming home */
  port: -15,
}

/**
 * What one run is worth to the flagship.
 *
 * @param {{rank?: 'S'|'A', mvp?: boolean, nodes?: number}} [options]
 * @returns {number} morale change, positive when the run pays off
 */
function flagshipGain(options = {}) {
  const nodes = Number(options.nodes) || SPARKLE_NODES
  const rank = options.rank === 'A' ? MORALE.aRank : MORALE.sRank
  const mvp = options.mvp === false ? 0 : MORALE.mvp
  const perNode = MORALE.battle + rank + MORALE.flagship + mvp
  return perNode * nodes + MORALE.port
}

/**
 * What one run does to an escort.
 *
 * Negative by a wide margin, which is why escorts are throwaway ships rather than the ones
 * being sparkled.
 *
 * @param {{rank?: 'S'|'A', nodes?: number}} [options]
 * @returns {number}
 */
function escortGain(options = {}) {
  const nodes = Number(options.nodes) || SPARKLE_NODES
  const rank = options.rank === 'A' ? MORALE.aRank : MORALE.sRank
  const perNode = MORALE.battle + rank
  return perNode * nodes + MORALE.port
}

/**
 * How many runs a ship needs as flagship.
 *
 * Driven by the *worst* case the player described: S rank and MVP.  If a run comes back weaker
 * the measured morale corrects the estimate, so this only has to be a reasonable starting
 * point — and being optimistic here is safe, because the loop re-checks morale after every run
 * rather than trusting a count.
 *
 * @param {number} cond current morale
 * @param {{gainPerRun?: number}} [options]
 * @returns {number}
 */
function runsForShip(cond, options = {}) {
  const gain = Number(options.gainPerRun) || flagshipGain()
  const goal = Number(options.target) || SPARKLE_COND
  if (gain <= 0) return 0
  const missing = goal - (Number(cond) || 0)
  if (missing <= 0) return 0
  return Math.max(1, Math.ceil(missing / gain))
}

/**
 * Is this ship sparkling?
 *
 * The default is the 闪 threshold (50), but a caller can ask for more: 闪 lasts longer the
 * higher the morale it started from, so a long expedition is worth grinding past 50.  Passing a
 * target here keeps that decision with the caller instead of baking one number in.
 *
 * @param {object} ship
 * @param {number} [target] morale to reach, defaulting to the 闪 threshold
 */
function isSparkled(ship, target) {
  const goal = Number(target) || SPARKLE_COND
  return Boolean(ship) && Number(ship.cond) >= goal
}

/**
 * Can this ship be ground up to 闪 right now?
 *
 * Below 40 the answer is no: the sortie costs more than it earns, and the ship ends up more
 * tired than it started.  The useful response is to let it recover (+3 per three minutes) or to
 * work on a different ship, which is what `nextAction` reports.
 */
function canGrind(ship, target) {
  return Boolean(ship) && Number(ship.cond) >= GRINDABLE_COND && !isSparkled(ship, target)
}

/**
 * The ships that can be ground up to 闪 right now.
 *
 * Two filters, in this order: not already sparkled, and at or above 40 morale.  A ship at 35 is
 * a *waiting* problem, not a grinding problem — putting it on this list would send the flow out
 * to make it more tired.  `waiting` is reported separately so the caller can say so.
 *
 * @param {Array} ships
 * @param {{limit?: number}} [options]
 * @returns {Array}
 */
function targets(ships, options = {}) {
  const list = (ships || []).filter(Boolean)
  const target = Number(options.target) || SPARKLE_COND
  // The fleet's own order, not sorted.  Sorting by morale put the worst-off ship first, which is not
  // what the player sees: they expect slot 1, then slot 2.  Following the fleet makes a run
  // predictable, and slot 1 is also the ship that gains the most per run.
  const grindable = list.filter(ship => canGrind(ship, target))
  const limit = Number(options.limit) || 0
  return limit > 0 ? grindable.slice(0, limit) : grindable
}

/**
 * Ships that would be sparkled but are too tired to sortie.
 *
 * Reported so the panel and the task layer can say "waiting" rather than silently doing nothing
 * — and so a session that is blocked for this reason is distinguishable from one that is done.
 *
 * @param {Array} ships
 */
function waiting(ships, target) {
  return (ships || []).filter(ship => ship && !isSparkled(ship, target) && Number(ship.cond) < GRINDABLE_COND)
}

/** Summary of a fleet's sparkle state, for the panel and for the stop condition. */
function sparkleStatus(ships, target) {
  const list = (ships || []).filter(Boolean)
  const sparkled = list.filter(ship => isSparkled(ship, target))
  const missing = list.filter(ship => !isSparkled(ship, target))
  return {
    total: list.length,
    sparkled,
    missing,
    need: missing.length,
    done: list.length > 0 && missing.length === 0,
  }
}

/**
 * Identity of the *hull*, not of the roster entry.
 *
 * The game will not let the same ship appear twice in one fleet — and "the same ship" means the same
 * hull, so 初霜 and 初霜改 and 初霜改二 are one ship even though their master ids (41 / 241 / 419)
 * all differ, and 響 and Верный are one ship too.  Composing a fleet with two of them is refused by
 * the client, and the picker then sits there with a slot that will not accept anything.
 *
 * `api_yomi` is the reading of the name, and it stays the same across every refit: measured,
 * 初霜 / 初霜改 / 初霜改二 all read はつしも, and 響 / 響改 / Верный all read ひびき.  That makes it a
 * better key than the name (which changes) and than the master id (which also changes).
 *
 * @param {object} ship
 * @returns {string|null}
 */
function hullKey(ship) {
  if (!ship) return null
  if (ship.yomi) return String(ship.yomi)
  if (ship.api_yomi) return String(ship.api_yomi)
  // last resort: strip the refit suffix off the name, which covers most cases but not renames
  const name = String(ship.name || ship.api_name || '')
  return name ? name.replace(/(改二?|甲|乙|丙|丁|特|Верный)$/u, '') || name : null
}

/**
 * Pick throwaway escorts: the lowest level destroyers that are not in any fleet.
 *
 * Two reasons for level 1 destroyers.  They lose morale every run, so they have to be ships
 * nothing is expected of — and a low level ship takes the hits in a 1-1 node, which keeps the
 * flagship's damage down and the grinding sustainable.
 *
 * Same-hull exclusion matters as much as the level: the escort sits in the same fleet as the target,
 * so a 初霜 picked to accompany 初霜改 makes the composition impossible and the picker stalls on the
 * slot rather than accepting the ship.
 *
 * @param {Array} pool every owned ship
 * @param {{exclude?: Set<number>, excludeHulls?: Set<string>, count?: number, maxLevel?: number}} [options]
 * @returns {Array}
 */
function pickEscorts(pool, options = {}) {
  const exclude = options.exclude || new Set()
  const excludeHulls = options.excludeHulls || new Set()
  const count = Number(options.count) === undefined ? 5 : Number(options.count)
  const maxLevel = Number(options.maxLevel) || 0
  const candidates = (pool || [])
    .filter(ship => ship && !exclude.has(Number(ship.id)))
    .filter(ship => {
      const hull = hullKey(ship)
      return !hull || !excludeHulls.has(hull)
    })
    // destroyers only: cheap to run, and the class a 1-1 fleet is expected to be made of
    .filter(ship => Number(ship.api_stype) === 2)
    .filter(ship => !ship.locked)
    .filter(ship => (maxLevel > 0 ? Number(ship.api_lv) <= maxLevel : true))
    .sort((a, b) => Number(a.api_lv) - Number(b.api_lv) || Number(a.id) - Number(b.id))
  return candidates.slice(0, Math.max(0, count))
}

/**
 * Build the decks to grind, one per target ship.
 *
 * Each step is a complete composition: the target in slot 1 and escorts behind it.  Emitting
 * compositions rather than just ids is what lets the caller apply them with the existing
 * formation flow and then fly 1-1 without any further thinking.
 *
 * @param {Array} needSparkle ships that must end up sparkled, in the order to work through
 * @param {Array} pool the whole roster, for escorts
 * @param {{deckSize?: number, exclude?: Set<number>, maxEscortLevel?: number, gainPerRun?: number}} [options]
 * @returns {Array<{target: object, ships: number[], escorts: Array, runs: number}>}
 */
function buildPlan(needSparkle, pool, options = {}) {
  const deckSize = Number(options.deckSize) || 6
  const exclude = options.exclude || new Set()
  const gain = Number(options.gainPerRun) || flagshipGain()
  const steps = []
  // escorts are shared across steps: the same throwaway ships serve every target, and they are
  // never the ships being sparkled.  Whole hulls are reserved, not just roster ids — a 初霜 picked
  // as escort could not accompany 初霜改, because the client treats them as one ship.
  const reserved = new Set(exclude)
  const reservedHulls = new Set(options.excludeHulls || [])
  for (const target of needSparkle || []) {
    reserved.add(Number(target.id))
    const hull = hullKey(target)
    if (hull) reservedHulls.add(hull)
  }
  for (const hull of options.targetHulls || []) reservedHulls.add(hull)
  const escorts = pickEscorts(pool, {
    exclude: reserved,
    excludeHulls: reservedHulls,
    count: Math.max(0, deckSize - 1),
    maxLevel: options.maxEscortLevel,
  })
  for (const target of needSparkle || []) {
    const ships = [Number(target.id), ...escorts.map(ship => Number(ship.id))]
    while (ships.length < deckSize) ships.push(0)
    steps.push({
      target,
      ships: ships.slice(0, deckSize),
      escorts,
      runs: runsForShip(target.cond, { gainPerRun: gain }),
      expectedGain: gain,
    })
  }
  return steps
}

/**
 * Should a run start?
 *
 * @param {object} input `{ target, taiha, runsDone, runsWanted }`
 */
function nextAction(input = {}) {
  const target = input.target
  const goal = Number(input.moraleTarget) || SPARKLE_COND
  if (!target) return { action: 'done', reason: '没有需要刷闪的舰娘' }
  if (isSparkled(target, goal)) return { action: 'done', reason: `${target.name} 已达 ${goal}` }

  // Below 40 the sortie costs more morale than it earns.  Reporting `wait` rather than `skip`
  // matters: this is a "come back later" condition, not a failure, and the caller should not
  // log it as one or back off as though something broke.
  if (Number(target.cond) < GRINDABLE_COND) {
    return {
      action: 'wait',
      reason: `${target.name} 士气 ${target.cond}，低于 ${GRINDABLE_COND}，出击只会更疲劳（自然回复每 3 分钟 +3）`,
    }
  }

  if (Array.isArray(input.taiha) && input.taiha.length) {
    return { action: 'skip', reason: `有大破：${input.taiha.map(ship => ship.name).join('、')}` }
  }

  const budget = Number(input.runsWanted) || 0
  if (budget > 0 && Number(input.runsDone) >= budget) {
    return { action: 'skip', reason: `已达次数上限 ${budget}` }
  }

  const steps = runsForShip(target.cond, { target: goal })
  return {
    action: 'run',
    reason: `${target.name} 士气 ${target.cond} → ${goal}，预计 ${steps} 次 1-1`,
    steps,
  }
}

/**
 * Read what a run actually did to the flagship.
 *
 * The ledger above is the expectation, not a promise: an A rank, a lost MVP or a retreat all
 * change it.  Measuring the real delta is what keeps the loop honest.
 *
 * @param {object} before the target before the run
 * @param {object} after the same ship after the run
 */
function measureRun(before, after) {
  if (!before || !after) return { delta: 0, improved: false, expected: flagshipGain() }
  const delta = (Number(after.cond) || 0) - (Number(before.cond) || 0)
  return {
    delta,
    improved: delta > 0,
    expected: flagshipGain(),
    // what the run looks like it was worth, for the log
    looksLike: delta > 0 ? 'flagship-mvp' : delta < 0 ? 'escort-or-retreat' : 'no-change',
  }
}

module.exports = {
  SPARKLE_COND,
  SPARKLE_MAP,
  SPARKLE_NODES,
  GRINDABLE_COND,
  RECOVERY,
  MORALE,
  flagshipGain,
  escortGain,
  runsForShip,
  isSparkled,
  canGrind,
  targets,
  waiting,
  sparkleStatus,
  hullKey,
  pickEscorts,
  buildPlan,
  nextAction,
  measureRun,
}
