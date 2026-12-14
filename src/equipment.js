'use strict'

/**
 * Equipment pool.
 *
 * KanColle stores equipment twice: `const.$equips` is the master table (keyed by
 * `api_slotitem_id`) and `info.equips` holds the instances the player owns
 * (keyed by instance `api_id`).  A ship's `api_slot` contains *instance* ids.
 *
 * `api_type` on the master is an array, not a number: index 2 is the equipment
 * type used by `api_equip_type` restrictions.  (Getting this wrong silently
 * breaks every "can this ship mount it" check, so it is centralised here.)
 */

const poi = require('./poi')
const daihatsuModule = require('./daihatsu')

/** Master equip type ids (`const.$equipTypes`). */
const EQUIP_TYPE = {
  DRUM: 30,
  SONAR: 14,
  LARGE_SONAR: 40,
  DEPTH_CHARGE: 15,
  SMALL_RADAR: 12,
  LARGE_RADAR: 13,
  SEA_RADAR: 93,
  FIGHTER: 6,
  SEA_FIGHTER: 45,
  SEA_RECON: 10,
  SEA_BOMBER: 11,
  RECON: 9,
  SMALL_GUN: 1,
  MEDIUM_GUN: 2,
  LARGE_GUN: 3,
  AA_GUN: 21,
  TORPEDO: 5,
  SUB_TORPEDO: 32,
  DAMAGE_CONTROL: 23,
  LANDING_CRAFT: 24,
  SEARCHLIGHT: 29,
  STAR_SHELL: 33,
  SUPPLY: 44,
}

/** 輸送ドラム缶 master id. */
const DRUM_MASTER_ID = 75

function typeIndexOf(master) {
  if (!master) return 0
  const type = master.api_type
  if (Array.isArray(type)) return Number(type[2]) || 0
  return Number(type) || 0
}

function masterOf(slotitemId) {
  const masters = poi.getStore('const.$equips')
  return (masters && masters[Number(slotitemId)]) || null
}

/** Which ships currently hold which equipment instance. */
function equippedMap() {
  const ships = poi.getShips()
  const map = new Map()
  for (const key of Object.keys(ships || {})) {
    const ship = ships[key]
    if (!ship) continue
    for (const id of ship.api_slot || []) {
      const value = Number(id)
      if (value > 0) map.set(value, Number(ship.api_id))
    }
    const extra = Number(ship.api_slot_ex)
    if (extra > 0) map.set(extra, Number(ship.api_id))
  }
  return map
}

/**
 * Every owned equipment instance with the data the planner needs.
 *
 * `available` means the plugin may plan to use it: either it sits in the
 * warehouse, or it sits on a ship that is not part of any fleet and can be
 * stripped without disturbing a sortie fleet.
 *
 * `options.forDeck` treats the ships of that deck as available too: they are the
 * fleet being rebuilt, so their equipment is about to be removed anyway.
 */
function inventory(options = {}) {
  const forDeck = Number(options.forDeck) || 0
  const equips = poi.getStore('info.equips') || {}
  const holders = equippedMap()
  const docked = require('./domain').dockedShipIds()
  const fleetShips = new Set()
  for (const deck of poi.getFleets()) {
    // the deck being planned does not count as "occupied"
    if (forDeck && Number(deck.api_id) === forDeck) continue
    for (const id of deck.api_ship || []) {
      if (Number(id) > 0) fleetShips.add(Number(id))
    }
  }
  const out = []
  for (const key of Object.keys(equips)) {
    const item = equips[key]
    if (!item) continue
    const instanceId = Number(item.api_id)
    const masterId = Number(item.api_slotitem_id)
    const master = masterOf(masterId)
    const equipType = typeIndexOf(master)
    const holder = holders.get(instanceId) || 0
    const onFleetShip = holder ? fleetShips.has(holder) : false
    // 改修★数 matters for the daihatsu bonus
    const daihatsu = daihatsuModule.classify(master)
    out.push({
      instanceId,
      masterId,
      name: master ? master.api_name : `#${masterId}`,
      equipType,
      isDrum: equipType === EQUIP_TYPE.DRUM || masterId === DRUM_MASTER_ID,
      daihatsuKind: daihatsu ? daihatsu.kind : null,
      daihatsuBonus: daihatsu ? daihatsu.bonus : 0,
      level: Number(item.api_level) || 0,
      alv: Number(item.api_alv) || 0,
      sortNo: Number(master && master.api_sortno) || 0,
      holder,
      onFleetShip,
      locked: Boolean(item.api_locked),
      // equipment on an idle ship can be moved over
      available: holder === 0 || (!onFleetShip && !docked.has(holder)),
    })
  }
  return out
}

/** Only the instances a plan may claim. */
function available(options = {}) {
  return inventory(options).filter(item => item.available)
}

function drumsAvailable() {
  return available().filter(item => item.isDrum)
}

/**
 * Can a ship type mount this equipment type?
 * `equipTypeMap` is `const.$shipTypes[stype].api_equip_type`.
 */
function canMount(equipTypeMap, equipType) {
  if (!equipTypeMap) return true // unknown ship type: let the player decide
  return Number(equipTypeMap[Number(equipType)] || 0) === 1
}

// POI: 0 = locked, -1 = opened and empty, positive = a physical item.
function expansionOpen(ship) {
  const id = ship && ship.api_slot_ex
  return Number.isSafeInteger(id) && (id === -1 || id > 0)
}

let expansionRules
function canMountExpansion(ship, item) {
  if (!expansionOpen(ship)) return false
  if (expansionRules === undefined) {
    try {
      const path = require('path')
      expansionRules = require(path.join(process.env.APPDATA, 'poi/plugins/node_modules/poi-plugin-brainoff/src/data/portLoader')).canEquipExSlotMaster
    } catch (_) { expansionRules = null }
  }
  // The actual expansion picker must still return the exact instance before confirmation.
  if (!expansionRules) return true
  return expansionRules({
    masterId: ship.api_ship_id, stype: ship.api_stype, ctype: ship.api_ctype,
  }, { id: item.masterId, type2: item.equipType, lv: item.level || 0 })
}

module.exports = {
  expansionOpen,
  canMountExpansion,
  EQUIP_TYPE,
  DRUM_MASTER_ID,
  typeIndexOf,
  masterOf,
  inventory,
  available,
  drumsAvailable,
  canMount,
  equippedMap,
}
