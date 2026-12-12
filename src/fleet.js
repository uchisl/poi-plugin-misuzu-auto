'use strict'

/**
 * Turns a composition plan into an executable check list.
 *
 * The game has no API to change a fleet or move equipment, so the plugin cannot
 * silently "apply" a plan: it compares the plan with the current deck and tells
 * the player (and the engine) what is missing.  When a fleet already matches,
 * dispatching the expedition is safe; when it does not, the engine refuses and
 * the panel shows the diff.
 */

const compose = require('./compose')
const domain = require('./domain')
const poi = require('./poi')
const ezexped = require('./ezexped')
const requirementCheck = require('./requirement-check')
const { log } = require('./log')

const DRUM_ITEM_ID = 75 // 輸送ドラム缶 master id
const shipTypes = require('./data/ship-types')
const equipment = require('./equipment')

function stypeName(stype) {
  return shipTypes.label(stype)
}

function stypeList(types) {
  return types.map(stypeName).join('/')
}

/** Drums mounted on one ship. */
function countShipDrums(ship) {
  const equips = require('./poi').getStore('info.equips') || {}
  const masters = require('./poi').getStore('const.$equips') || {}
  const slots = (ship.api_slot || []).concat(ship.api_slot_ex ? [ship.api_slot_ex] : [])
  let drums = 0
  for (const slot of slots) {
    const instanceId = Number(slot)
    if (instanceId <= 0) continue
    const instance = equips[instanceId]
    if (!instance) continue
    const master = masters[Number(instance.api_slotitem_id)]
    if (!master) continue
    const type = Array.isArray(master.api_type) ? Number(master.api_type[2]) : Number(master.api_type)
    if (type === equipment.EQUIP_TYPE.DRUM || Number(master.api_id) === equipment.DRUM_MASTER_ID) drums += 1
  }
  return drums
}

/** How many drums are physically equipped on this deck right now. */
function countDrums(deckId) {
  return domain.getDeckShips(deckId).reduce((total, ship) => total + countShipDrums(ship), 0)
}

/**
 * Compare a deck against the expedition requirements.
 *
 * When `poi-plugin-ezexped` is installed its requirement table is authoritative
 * (it covers the letter coded expeditions and the stat thresholds), so it is
 * evaluated first.  The plugin's own simplified rules remain as a fallback so
 * the feature still works without ezexped.
 *
 * @returns {{ok: boolean, problems: string[], drums: {have: number, need: number}, source: string}}
 */
function checkDeck(deckId, missionId, options = {}) {
  const mission = domain.missionMaster(missionId)
  const ships = domain.getDeckShips(deckId)
  const problems = []
  // whether this fleet is expected to chase the great-success bonus; when it is
  // not, a failing great-success condition must not block the dispatch
  const wantGreatSuccess = options.greatSuccess !== false

  // how many drums are physically on the deck, and on how many ships
  let haveDrums = 0
  let drumCarriers = 0
  for (const ship of ships) {
    const perShip = countShipDrums(ship)
    if (perShip > 0) drumCarriers += 1
    haveDrums += perShip
  }

  // a heavily damaged fleet never sails, whatever the expedition rules say
  const damaged = ships.filter(ship => ship.hp / ship.maxHp <= 0.25)
  const damageProblems = damaged.length ? [`有大破舰娘：${damaged.map(ship => ship.name).join('、')}`] : []

  // 1) preferred path: ezexped's declarative requirements
  if (ezexped.available()) {
    const result = requirementCheck.evaluate(missionId, { ships, drums: haveDrums, drumCarriers })
    if (result.available && !result.missing) {
      const gsProblems = result.greatProblems || []
      const allProblems = (result.problems || []).concat(damageProblems)
      return {
        ok: Boolean(result.ok) && !damageProblems.length,
        problems: allProblems,
        wantGreatSuccess,
        greatOk: gsProblems.length === 0,
        // only a blocker when the fleet is actually chasing the bonus
        greatBlocking: wantGreatSuccess && gsProblems.length > 0,
        greatProblems: gsProblems,
        family: result.family || null,
        drums: {
          have: haveDrums,
          need: (result.successDrums && result.successDrums.drums) || 0,
          gsNeed: (result.drums && result.drums.drums) || 0,
          gsCarriers: (result.drums && result.drums.ships) || 0,
          carriers: drumCarriers,
        },
        checks: result.normal || [],
        greatChecks: result.great || [],
        source: 'ezexped',
      }
    }
  }

  // 2) no ezexped: refuse to guess.  A wrong "OK" here would send a fleet that
  // fails the expedition, and a wrong "no" would silently stop automation.
  return {
    ok: false,
    problems: ['未安装 poi-plugin-ezexped，无法校验远征要求'].concat(damageProblems),
    greatOk: null,
    greatProblems: [],
    family: null,
    drums: { have: haveDrums, need: 0, gsNeed: 0, gsCarriers: 0, carriers: drumCarriers },
    checks: [],
    greatChecks: [],
    source: 'none',
  }
}

/**
 * Propose a fleet for one expedition.
 *
 * Ships sitting in a *different* fleet are avoided first: pulling a destroyer out of the sortie
 * fleet to run an expedition would silently break it.  The deck being planned is the exception —
 * its ships are exactly what the plan is about to replace, so they must stay available.
 *
 * That avoidance is a preference, not a rule.  When the free ships cannot meet the expedition at
 * all, the plan is re-solved allowing ships parked in *idle* fleets to be borrowed: 遠征 132
 * 西方潜水艦作戦 needs a 潜水母艦 in the flagship slot, and with the only AS sitting in another
 * fleet the first pass had nothing to offer but destroyers.  Ships that are actually away on an
 * expedition stay excluded — the game cannot recall them, so borrowing one is not an option.
 *
 * Results are cached briefly: the panel and the ticking task layer both plan for
 * several decks, and solving the same deck twice within one tick is pure waste.
 * The cache key includes the roster, equipment and fleet state identities, which
 * poi replaces whenever new data arrives.
 */
const CACHE_TTL = 900
const cache = new Map()

/** Ship ids that are genuinely unavailable because their fleet is out on an expedition. */
function shipsAwayOnExpedition() {
  const out = new Set()
  for (const deck of poi.getFleets() || []) {
    const state = deck && deck.api_mission ? Number(deck.api_mission[0]) || 0 : 0
    if (state !== 1) continue
    for (const id of deck.api_ship || []) if (Number(id) > 0) out.add(Number(id))
  }
  return out
}

/** Which fleet a roster ship currently belongs to, 0 when it is free. */
function deckOfShip(shipId) {
  const wanted = Number(shipId)
  for (const deck of poi.getFleets() || []) {
    if ((deck.api_ship || []).some(id => Number(id) === wanted)) return Number(deck.api_id) || 0
  }
  return 0
}

function plan(missionId, options = {}) {
  const mission = domain.missionMaster(missionId)
  const targetDeck = Number(options.deckId) || 0
  const excluded = new Set(options.excluded || [])
  if (targetDeck) {
    for (const id of domain.deckShipIds(targetDeck)) excluded.delete(Number(id))
  }
  const shipsState = poi.getStore('info.ships') || {}
  const equipsState = poi.getStore('info.equips') || {}
  const key = [
    missionId,
    targetDeck,
    options.greatSuccess ? 1 : 0,
    excluded.size,
    Object.keys(shipsState).length,
    Object.keys(equipsState).length,
    poi.getFleets().map(deck => (deck.api_ship || []).join(',')).join('|'),
  ].join('#')
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value

  const candidates = domain.candidateShips()

  /** Solve once with a given exclusion set; returns the plan pieces the caller needs. */
  const solveWith = (excludedIds, deferredIds) => {
    const pool = equipment.available({ forDeck: targetDeck })
    const result = compose.compose({
      mission: mission || { api_id: Number(missionId) },
      ships: candidates,
      excluded: excludedIds,
      equipment: pool,
      options: {
        respectDamage: true,
        minCond: options.minCond || 0,
        minLevel: options.minLevel === undefined ? 30 : options.minLevel,
        greatSuccess: Boolean(options.greatSuccess),
        // usable, but only after every free ship has been passed over
        deferred: deferredIds,
      },
    })

    // validate the proposal against the authoritative requirements, so the panel
    // never recommends a fleet that the checker would then reject
    let validation = null
    if (ezexped.available() && result.picks && result.picks.length) {
      const byId = new Map(candidates.map(ship => [ship.id, ship]))
      const ships = result.picks.map(pick => {
        const ship = byId.get(pick.shipId) || {}
        // the picks come in fleet order, and the flagship slot matters for FSLevel
        return { ...ship, api_stype: pick.stype, api_lv: pick.level, cond: pick.cond }
      })
      validation = requirementCheck.evaluate(missionId, {
        ships,
        drums: result.drumsPlanned || 0,
        drumCarriers: (result.picks || []).filter(pick => (pick.drums || 0) > 0).length,
      })
    }
    return { result, validation, pool }
  }

  // A plan is only usable when it actually satisfies the expedition.  Without ezexped the
  // composition cannot be judged, so "the solver produced ships" has to be good enough.
  const usable = ({ result, validation }) =>
    Boolean(result.picks && result.picks.length) && (!validation || validation.ok !== false)

  let attempt = solveWith(excluded)
  let borrowed = []
  if (!usable(attempt)) {
    const away = shipsAwayOnExpedition()
    // Ships that are actually out on an expedition cannot be recalled, so they stay excluded;
    // the rest become *deferred* — allowed, but only after every free ship.
    const relaxed = new Set(Array.from(excluded).filter(id => away.has(Number(id))))
    const deferred = new Set(Array.from(excluded).filter(id => !away.has(Number(id))))
    if (relaxed.size < excluded.size) {
      const second = solveWith(relaxed, deferred)
      if (usable(second)) {
        attempt = second
        borrowed = (second.result.picks || [])
          .filter(pick => deferred.has(Number(pick.shipId)))
          .map(pick => ({
            shipId: Number(pick.shipId),
            name: pick.shipName,
            deckId: deckOfShip(pick.shipId),
          }))
        log.info(
          `远征 ${missionId}：空闲舰娘不足，借用 ${borrowed
            .map(item => `${item.name}（第 ${item.deckId} 舰队）`)
            .join('、')}`,
        )
      }
    }
  }

  const { result, validation, pool } = attempt
  const warnings = (result.warnings || []).slice()
  if (borrowed.length) {
    warnings.unshift(
      `借用其他舰队：${borrowed.map(item => `${item.name}（第 ${item.deckId} 舰队）`).join('、')}`,
    )
  }

  const value = {
    ...result,
    warnings,
    // An empty plan is a *result*, not a missing one: the solver refused because no fleet in
    // the pool can meet the composition.  Carry the reason so the panel can say why instead of
    // the unhelpful "没有编队方案".
    error: (result.picks || []).length ? undefined : warnings.join('；') || '无法生成编成方案',
    missionName: mission ? mission.api_name : `远征 ${missionId}`,
    available: candidates.length,
    excluded: excluded.size,
    borrowed,
    equipmentAvailable: pool.length,
    // how much daihatsu the plan could use, and how much is locked up on ships
    // that belong to other fleets (the usual reason a plan looks daihatsu-poor)
    daihatsuPool: pool.filter(item => item.daihatsuKind).length,
    daihatsuTotal: equipment.inventory().filter(item => item.daihatsuKind).length,
    validation: validation && validation.available && !validation.missing ? validation : null,
    validationProblems: validation && validation.problems ? validation.problems : [],
  }
  cache.set(key, { at: Date.now(), value })
  // keep the cache small; entries are worthless once their tick has passed
  if (cache.size > 24) {
    for (const [k, entry] of cache) {
      if (Date.now() - entry.at > CACHE_TTL) cache.delete(k)
    }
  }
  return value
}

/**
 * Check a *planned* composition instead of the deck's current ships.
 *
 * Same shape as `checkDeck`, so the panel can render either one with the same
 * table: page 1 answers "is the fleet I have now ready", page 2 answers "would
 * the auto-composed fleet be ready".
 */
function checkPlan(missionId, plan) {
  const mission = domain.missionMaster(missionId)
  const empty = {
    ok: false,
    problems: ['没有编队方案'],
    greatOk: null,
    greatBlocking: false,
    greatProblems: [],
    family: null,
    drums: { have: 0, need: 0, gsNeed: 0, gsCarriers: 0, carriers: 0 },
    checks: [],
    greatChecks: [],
    source: 'plan',
    missionName: mission ? mission.api_name : `远征 ${missionId}`,
  }
  if (!plan || plan.error) {
    return { ...empty, problems: [plan && plan.error ? `生成失败：${plan.error}` : '没有编队方案'] }
  }
  if (!plan.picks || !plan.picks.length) return empty

  const byId = new Map(domain.candidateShips().map(ship => [ship.id, ship]))
  const ships = plan.picks.map(pick => {
    const ship = byId.get(Number(pick.shipId)) || {}
    return { ...ship, api_stype: pick.stype, api_lv: pick.level, cond: pick.cond, name: pick.shipName || ship.name }
  })
  const drums = Number(plan.drumsPlanned) || 0
  const drumCarriers = (plan.picks || []).filter(pick => (Number(pick.drums) || 0) > 0).length

  if (!ezexped.available()) {
    return { ...empty, problems: ['未安装 poi-plugin-ezexp，无法校验'], source: 'none' }
  }
  const result = requirementCheck.evaluate(missionId, { ships, drums, drumCarriers })
  if (!result.available || result.missing) {
    return { ...empty, problems: ['ezexped 没有该远征的要求'] }
  }
  const gsProblems = result.greatProblems || []
  return {
    ok: Boolean(result.ok),
    problems: result.problems || [],
    greatOk: gsProblems.length === 0,
    greatBlocking: gsProblems.length > 0,
    greatProblems: gsProblems,
    family: result.family || null,
    drums: {
      have: drums,
      need: (result.successDrums && result.successDrums.drums) || 0,
      gsNeed: (result.drums && result.drums.drums) || 0,
      gsCarriers: (result.drums && result.drums.ships) || 0,
      carriers: drumCarriers,
    },
    checks: result.normal || [],
    greatChecks: result.great || [],
    source: 'plan',
    missionName: mission ? mission.api_name : `远征 ${missionId}`,
  }
}

/**
 * Plan several decks at once, reserving each plan's ships for the next one.
 *
 * A ship can only be in one fleet, so planning decks independently would happily
 * recommend the same destroyer for two expeditions.  Each deck is planned with
 * the previous plans' picks added to the exclusion set.
 *
 * @param {Array} items `[{ deckId, missionId, greatSuccess }]`
 * @param {object} options `{ excluded }` ships already unavailable (other fleets)
 * @returns {Array} the same items with a `plan` field
 */
function planSet(items, options = {}) {
  const used = new Set(options.excluded || [])
  const out = []
  for (const item of items) {
    // note: the local must not be called `plan`, that shadows the function
    const result = plan(item.missionId, {
      excluded: Array.from(used),
      deckId: item.deckId,
      greatSuccess: item.greatSuccess,
    })
    for (const pick of result.picks || []) used.add(Number(pick.shipId))
    out.push({ ...item, plan: result })
  }
  return out
}

module.exports = { checkDeck, checkPlan, plan, planSet, countDrums }
