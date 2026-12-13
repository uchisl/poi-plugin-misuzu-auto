'use strict'

/**
 * Fleet composer / equipment planner.
 *
 * Pure logic: given the ships the player owns and an expedition, it proposes
 * which ships to put in the fleet and which equipment to give them.  It never
 * touches the game.
 *
 * Requirements come exclusively from `poi-plugin-ezexped` (see src/ezexped.js).
 * This plugin deliberately keeps no rule table of its own: two sources always
 * drift apart, and the game-side rules are the ones that matter.
 */

const shipTypes = require('./data/ship-types')
const equipment = require('./equipment')
const greatSuccessModule = require('./great-success')
const solver = require('./solver')
const ezexped = require('./ezexped')
const daihatsu = require('./daihatsu')

/** Ship type ids used in rules. */
const STYPE = {
  DE: 1,
  DD: 2,
  CL: 3,
  CLT: 4,
  CA: 5,
  CAV: 6,
  CVL: 7,
  FBB: 8,
  BB: 9,
  BBV: 10,
  CV: 11,
  SS: 13,
  SSV: 14,
  AV: 16,
  LHA: 17,
  CVB: 18,
  CT: 21,
}

/** Equipment type ids (`const.$equipTypes`). */
const ETYPE = {
  SMALL_GUN: 1,
  MEDIUM_GUN: 2,
  LARGE_GUN: 3,
  SECONDARY: 4,
  TORPEDO: 5,
  FIGHTER: 6,
  DIVE_BOMBER: 7,
  TORPEDO_BOMBER: 8,
  RECON: 9,
  SEA_RECON: 10,
  SEA_BOMBER: 11,
  SMALL_RADAR: 12,
  LARGE_RADAR: 13,
  SONAR: 14,
  DEPTH_CHARGE: 15,
  AA_GUN: 21,
  LANDING_CRAFT: 24,
  DRUM: 30,
}

/**
 * Normalize the requirements of one expedition into the flat spec the solver
 * understands.
 *
 * ezexped is the single source of truth; it carries the exact numbers including
 * the letter coded expeditions (A1-A6, B1-B6, D1-D3, E1, E2).  Only the ship
 * count falls back to the API (`api_deck_num`) so the panel can still say
 * something when ezexped is missing.
 *
 * Tests pass `override` to exercise the solver without poi/ezexped.
 */
function buildSpec(missionId, mission, override) {
  const spec = {
    minShips: Number((mission && mission.api_deck_num) || 0),
    compoOptions: [],
    fsLevel: 0,
    fsTypeAbbr: null,
    levelSum: 0,
    morale: 0,
    totals: {},
    drums: 0,
    drumCarriers: 0,
    gsDrums: 0,
    gsDrumCarriers: 0,
  }
  if (override) {
    return { ...spec, ...override, totals: { ...spec.totals, ...(override.totals || {}) } }
  }

  if (!ezexped.available()) return spec
  const entry = ezexped.forExpedition(missionId)
  if (!entry) return spec

  const compoOptions = []
  for (const req of entry.norm) {
    switch (req.type) {
      case 'ShipCount':
        spec.minShips = Number(req.count) || spec.minShips
        break
      case 'FleetCompo':
        if (req.compo) compoOptions.push(req.compo)
        break
      case 'AnyFleetCompo':
        for (const compo of req.compos || []) compoOptions.push(compo)
        break
      case 'FSLevel':
        spec.fsLevel = Number(req.level) || 0
        break
      case 'FSType':
        spec.fsTypeAbbr = req.estype || null
        break
      case 'LevelSum':
        spec.levelSum = Number(req.level) || 0
        break
      case 'Morale':
        spec.morale = Number(req.morale !== undefined ? req.morale : req.value) || 0
        break
      case 'TotalFirepower':
        spec.totals.firepower = Number(req.firepower) || 0
        break
      case 'TotalAntiAir':
        spec.totals.antiAir = Number(req.antiAir) || 0
        break
      case 'TotalAsw':
        spec.totals.asw = Number(req.asw) || 0
        break
      case 'TotalLos':
        spec.totals.los = Number(req.los) || 0
        break
      case 'DrumCount':
        spec.drums = Math.max(spec.drums, Number(req.count) || 0)
        break
      case 'DrumCarrierCount':
        spec.drumCarriers = Math.max(spec.drumCarriers, Number(req.count) || 0)
        break
      default:
        break
    }
  }
  if (compoOptions.length) spec.compoOptions = compoOptions

  const gs = ezexped.drumTargets(missionId) || {}
  if (gs.drums) spec.gsDrums = Number(gs.drums) || 0
  if (gs.ships) spec.gsDrumCarriers = Number(gs.ships) || 0
  // keep the raw great-success term types: whether the bonus hangs on drums or
  // on sparkled ships changes how the fleet should be shaped
  spec.gsTypes = (entry.gs || []).map(item => item && item.type)
  return spec
}

/**
 * Keep one ship per hull.
 *
 * The client refuses two ships of the same hull in one fleet — 初霜 and 初霜改二 are the same 艦娘 as
 * far as the server is concerned — so a plan listing both can never be applied: the first goes in,
 * the second press is rejected, and the deck is left half-written.  `api_yomi` (the reading of the
 * name) is what identifies the hull: it survives refits and renames, where the name and the master
 * id both change.  The higher level wins, because a refit is the same ship with better stats.
 *
 * Ships without a reading are left alone: an empty key would merge every one of them into a single
 * hull, which is worse than the duplicate this guards against.
 */
function oneHullEach(ships) {
  const best = new Map()
  const out = []
  for (const ship of ships) {
    const key = String(ship.yomi || '').trim()
    if (!key) {
      out.push(ship)
      continue
    }
    const kept = best.get(key)
    if (!kept) {
      best.set(key, ship)
      out.push(ship)
      continue
    }
    if (Number(ship.api_lv) > Number(kept.api_lv)) {
      out[out.indexOf(kept)] = ship
      best.set(key, ship)
    }
  }
  return out
}

/**
 * Compose a fleet for one expedition.
 *
 * @param {object} input
 * @param {object} input.mission `const.$missions[id]`
 * @param {Array} input.ships candidate ships (see `domain.candidateShips()`)
 * @param {Set<number>} input.excluded roster ids already used elsewhere
 * @param {Array} input.equipment available equipment instances (see `equipment.available()`)
 * @param {object} [input.spec] explicit spec override (tests)
 * @param {object} options `{ respectDamage, minCond, minLevel, greatSuccess }`
 */
function compose(input) {
  const { mission, ships, excluded } = input
  const options = { respectDamage: true, minCond: 0, minLevel: 30, ...(input.options || {}) }
  const missionId = Number(mission && mission.api_id)

  const pool = oneHullEach((ships || []).filter(ship => {
    if (!ship) return false
    if (excluded && excluded.has(ship.id)) return false
    // expeditions only use ships at or above the configured level floor
    if (Number(ship.api_lv) < Number(options.minLevel || 0)) return false
    if (options.minCond && ship.cond < options.minCond) return false
    if (options.respectDamage && ship.maxHp && ship.hp / ship.maxHp <= 0.25) return false
    return true
  }))

  const spec = buildSpec(missionId, mission, input.spec)

  if (!pool.length) {
    return {
      missionId,
      spec,
      picks: [],
      warnings: [`没有 Lv${options.minLevel || 0} 以上的可用舰娘（可能都在舰队里、大破或等级不足）`],
    }
  }

  const wantGreat = Boolean(options.greatSuccess)
  // Non-drum great success hangs on the whole fleet being sparkled, so the deck
  // is filled to six: the trip costs the same, and a full deck spreads the
  // sparkle work instead of concentrating it on four ships.
  const gsTypes = spec.gsTypes || []
  const drumGreat = gsTypes.includes('GSRateDrum')
  if (wantGreat && spec.gsTypes && !drumGreat) {
    spec.minShips = Math.max(Number(spec.minShips) || 0, 6)
  }
  // Daihatsu are always planned: they multiply the payout and the fleet has the
  // slots anyway.  `options.daihatsu === false` remains for tests only.
  const wantDaihatsu = options.daihatsu !== false
  const daihatsuCount = wantDaihatsu
    ? (input.equipment || []).filter(item => item.daihatsuKind).length
    : 0
  const solved = solver.solve(spec, pool, {
    greatSuccess: wantGreat,
    // only build the fleet around daihatsu we can actually mount
    daihatsuBudget: Math.min(4, daihatsuCount),
    // ships the caller released only as a last resort: usable, but behind every free ship
    deferred: options.deferred,
  })
  const warnings = (solved.issues || []).slice()
  const picked = solved.picks || []

  const picks = picked.map((ship, index) => ({
    ship,
    reason: index === 0 && (spec.fsLevel || spec.fsTypeAbbr) ? '旗舰' : '编成需要',
  }))

  if (!picks.length) {
    return { missionId, spec, picks: [], warnings: warnings.concat('无法生成编成方案') }
  }

  // Drums: the success requirement is mandatory, the great-success target is
  // only pursued when the deck is flagged for it.  Planning for the stricter
  // number when it is not wanted would waste drums and slots.
  //
  // Some expeditions only require "N ships carry a drum" with no minimum total
  // (expedition 21), so the carrier count is itself a drum count — without it the
  // plan would satisfy the numbers on paper but fail the requirement.
  const successDrums = Number(spec.drums) || 0
  const successCarriers = Number(spec.drumCarriers) || 0
  const greatDrums = wantGreat ? Number(spec.gsDrums) || 0 : 0
  const greatDrumShips = wantGreat ? Number(spec.gsDrumCarriers) || 0 : 0
  const drumsNeeded = Math.max(successDrums, greatDrums, successCarriers, greatDrumShips)
  const minDrumCarriers = Math.min(Math.max(successCarriers, greatDrumShips), Math.max(1, drumsNeeded))

  let drumsPlanned = 0
  let drumCarriers = 0
  const drumPool = (input.equipment || []).filter(item => item.isDrum)
  // 特大発 first: it contributes to both the 20% cap and the special term
  const daihatsuPool = wantDaihatsu
    ? (input.equipment || [])
        .filter(item => item.daihatsuKind)
        .slice()
        .sort((a, b) => {
          const rank = { tokudai: 0, daihatsu: 1, other: 2 }
          return (rank[a.daihatsuKind] ?? 3) - (rank[b.daihatsuKind] ?? 3) || (b.level || 0) - (a.level || 0)
        })
    : []

  if (drumsNeeded > 0) {
    // Drum carriers: ships that cannot carry landing craft go first.
    //
    // A daihatsu-capable ship has three slots worth 5% each; using one of them
    // for a drum costs payout that a plain destroyer could have carried for
    // free.  With four drums and four daihatsu the slots do not fit otherwise,
    // and the plan silently drops from 20% to 15%.
    const carriers = picks
      .map(pick => pick.ship)
      .filter(ship => drumCapacity(ship) > 0)
      .sort((a, b) => {
        const ca = daihatsu.canCarry(a) ? 1 : 0
        const cb = daihatsu.canCarry(b) ? 1 : 0
        if (ca !== cb) return ca - cb
        return drumCapacity(b) - drumCapacity(a)
      })

    // first pass: one drum each, to satisfy the "N ships carry drums" rule
    for (const ship of carriers) {
      if (drumCarriers >= minDrumCarriers) break
      const pick = picks.find(item => item.ship === ship)
      pick.drums = 1
      drumsPlanned += 1
      drumCarriers += 1
    }
    // second pass: top up to the total drum count
    for (const ship of carriers) {
      if (drumsPlanned >= drumsNeeded) break
      const pick = picks.find(item => item.ship === ship)
      const free = drumCapacity(ship) - (pick.drums || 0)
      if (free <= 0) continue
      const take = Math.min(free, drumsNeeded - drumsPlanned)
      pick.drums = (pick.drums || 0) + take
      drumsPlanned += take
    }
    if (drumsPlanned < drumsNeeded) {
      warnings.push(`桶不足：需要 ${drumsNeeded}，当前编成最多只能装 ${drumsPlanned}`)
    }
    if (drumPool.length < drumsNeeded) {
      warnings.push(`仓库里可用的桶只有 ${drumPool.length} 个（含闲置舰娘身上可卸下的）`)
    }
  }

  // Equipment: assign real instances, never twice, only what is required.
  //
  // Order matters: drums first (they gate the expedition), then daihatsu
  // (they multiply the payout).  Both come from the shared pool, so a drum and
  // a daihatsu can never be the same physical item.
  // Only load the daihatsu that actually raise the payout: the 20% base cap is
  // reached with four, and beyond it a plain 大発動艇 adds nothing while still
  // occupying a slot.  A 特大発動艇 can still help after the cap because it
  // feeds the separate special term, so the pool is consumed greedily and an
  // item is kept only when the computed bonus grows.
  const toBonusInput = item => ({ kind: item.daihatsuKind, bonus: item.daihatsuBonus, level: item.level })
  const chosenDaihatsu = []
  if (wantDaihatsu) {
    let current = daihatsu.bonusFor([])
    for (const item of daihatsuPool) {
      if (chosenDaihatsu.length >= 8) break
      const trial = daihatsu.bonusFor(chosenDaihatsu.concat([item]).map(toBonusInput))
      if (trial.total > current.total + 1e-9) {
        chosenDaihatsu.push(item)
        current = trial
      }
    }
  }

  const claimed = new Set()
  let drumCursor = 0
  let daihatsuCursor = 0
  const equippedDaihatsu = []

  // Drums go to ships that cannot carry landing craft first.
  //
  // A daihatsu-capable ship has few slots and they are worth 5% each; putting a
  // drum there trades 5% of payout for the same drum that a plain destroyer
  // could have carried.  With four drums and four daihatsu on a two-capable-ship
  // fleet the slots simply do not fit, and the plan silently drops to 15%.
  const equipOrder = picks.slice().sort((a, b) => {
    const ca = daihatsu.canCarry(a.ship) ? 1 : 0
    const cb = daihatsu.canCarry(b.ship) ? 1 : 0
    return ca - cb
  })

  for (const pick of equipOrder) {
    const plan = []
    const ship = pick.ship
    const canCarryDaihatsu = daihatsu.canCarry(ship)
    const slotCount = Math.max(0, Math.min(slotTotal(ship), freeSlots(ship) + (pick.drums || 0)))
    for (let slot = 0; slot < slotCount; slot += 1) {
      if (slot < (pick.drums || 0)) {
        const drum = drumPool[drumCursor]
        if (drum && !claimed.has(drum.instanceId)) {
          claimed.add(drum.instanceId)
          drumCursor += 1
          plan.push({
            slot,
            type: 'drum',
            label: drum.name,
            equipName: drum.name,
            masterId: drum.masterId,
            instanceId: drum.instanceId,
            fromShip: drum.holder || 0,
          })
        } else {
          plan.push({ slot, type: 'missing', label: '缺少桶' })
        }
        continue
      }
      // fill the remaining slots with the pre-selected daihatsu
      if (canCarryDaihatsu && daihatsuCursor < chosenDaihatsu.length) {
        const item = chosenDaihatsu[daihatsuCursor]
        if (item && !claimed.has(item.instanceId)) {
          claimed.add(item.instanceId)
          daihatsuCursor += 1
          equippedDaihatsu.push(item)
          plan.push({
            slot,
            type: 'daihatsu',
            label: item.name,
            equipName: item.name,
            masterId: item.masterId,
            instanceId: item.instanceId,
            fromShip: item.holder || 0,
          })
          continue
        }
      }
      // nothing else is required for expeditions: leave the slot empty
      plan.push({ slot, type: 'empty', label: '（空）' })
    }
    pick.equipment = plan
  }

  const daihatsuBonus = daihatsu.bonusFor(
    equippedDaihatsu.map(item => ({ kind: item.daihatsuKind, bonus: item.daihatsuBonus, level: item.level })),
  )

  // Clean-up pass: a ship may have been promoted into the fleet for its
  // landing-craft capability and then receive no daihatsu at all (the bonus caps
  // out after four, or the drums took the slots).  Such a ship is pure cost —
  // swap it back for the cheapest hull of the same type, which keeps the
  // composition (and therefore the expedition requirement) intact.
  if (wantDaihatsu) {
    const usedIds = new Set(picks.map(pick => pick.ship.id))
    for (const pick of picks) {
      const hasEquipment = (pick.equipment || []).some(item => item.type !== 'empty')
      if (hasEquipment) continue
      if (!daihatsu.canCarry(pick.ship)) continue
      const stype = Number(pick.ship.api_stype)
      const cheaper = pool
        .filter(
          ship =>
            !usedIds.has(ship.id) &&
            Number(ship.api_stype) === stype &&
            !daihatsu.canCarry(ship) &&
            Number(ship.api_lv) < Number(pick.ship.api_lv),
        )
        .sort((a, b) => (Number(a.api_lv) || 0) - (Number(b.api_lv) || 0))[0]
      if (!cheaper) continue
      usedIds.delete(pick.ship.id)
      usedIds.add(cheaper.id)
      pick.ship = cheaper
      pick.reason = '补足编成'
    }
  }

  // Great-success outlook for the planned fleet
  const drumShips = picks.filter(pick => (pick.drums || 0) > 0).length
  const greatSuccess = greatSuccessModule.estimate({
    missionId,
    missionName: mission && mission.api_name,
    ships: picks.map(pick => ({ cond: pick.ship.cond, level: pick.ship.api_lv })),
    drums: drumsPlanned,
    drumShips,
  })

  return {
    missionId,
    spec,
    picks: picks.map(pick => ({
      shipId: pick.ship.id,
      shipName: pick.ship.displayName || pick.ship.name,
      stype: pick.ship.api_stype,
      stypeLabel: shipTypes.label(pick.ship.api_stype),
      level: pick.ship.api_lv,
      cond: pick.ship.cond,
      reason: pick.reason,
      drums: pick.drums || 0,
      equipment: pick.equipment,
    })),
    warnings,
    drumsPlanned,
    drumsNeeded,
    drumsAvailable: drumPool.length,
    daihatsu: daihatsuBonus,
    greatSuccess,
  }
}

/**
 * How many drums this ship could carry.
 *
 * Counted against the ship's whole equipment rack, not just its empty slots: the plan is free to
 * take off whatever the ship is currently holding.  A ship that happens to be carrying three items
 * can still carry three drums once those are removed, and refusing it on the grounds that it is
 * "full" is what left expedition 21 one drum carrier short — three of the five picked ships were at
 * 3/3 and were treated as unable to take a drum at all.
 *
 * @param {object} ship
 * @returns {number} slots that could hold a drum
 */
function drumCapacity(ship) {
  if (!equipment.canMount(ship.equipType, equipment.EQUIP_TYPE.DRUM)) return 0
  return slotTotal(ship)
}

function slotTotal(ship) {
  return Number(ship.slotCount) || (Array.isArray(ship.api_slot) ? ship.api_slot.length : 4)
}

/**
 * Slots the plan may use.
 *
 * Same as `slotTotal`: the existing loadout is not a constraint, because applying the composition
 * replaces it.
 */
function freeSlots(ship) {
  return slotTotal(ship)
}

module.exports = {
  compose,
  oneHullEach,
  buildSpec,
  drumCapacity,
  freeSlots,
  slotTotal,
  STYPE,
  ETYPE,
}
