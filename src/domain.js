'use strict'

const poi = require('./poi')

/**
 * Derived game state used by the tasks.  Everything here is read-only and
 * computed from poi's redux slices, so it never lags behind the game.
 */

function shipMaster(shipId) {
  const ships = poi.getStore('const.$ships')
  return (ships && ships[shipId]) || null
}

function getDeck(deckId) {
  return poi.getFleets().find(deck => Number(deck.api_id) === Number(deckId)) || null
}

function getDeckShips(deckId) {
  const deck = getDeck(deckId)
  if (!deck || !Array.isArray(deck.api_ship)) return []
  const ships = poi.getShips()
  return deck.api_ship
    .filter(id => Number(id) > 0)
    .map(id => ships[id])
    .filter(Boolean)
    .map(ship => {
      // `info.ships` is keyed by roster id; the ship *type* (master data) id is
      // `api_ship_id`, which is what `const.$ships` is keyed by.
      const master = shipMaster(ship.api_ship_id) || shipMaster(ship.api_id)
      const stype = master ? Number(master.api_stype) : 0
      const typeMaster = shipTypeMaster(stype)
      return {
        ...ship,
        master,
        api_stype: stype,
        name: (master && master.api_name) || ship.api_name || `#${ship.api_id}`,
        displayName: (master && master.api_name) || ship.api_name || `#${ship.api_id}`,
        fuelMax: master ? Number(master.api_fuel_max) || 0 : 0,
        ammoMax: master ? Number(master.api_bull_max) || 0 : 0,
        hp: Number(ship.api_nowhp) || 0,
        maxHp: Number(ship.api_maxhp) || 1,
        cond: Number(ship.api_cond) || 0,
        equipType: typeMaster ? typeMaster.api_equip_type : null,
        // these arrive as `[current, maximum]`; the current value already
        // includes equipment bonuses, which is what the expedition rules want
        firepower: statValue(ship.api_karyoku),
        antiAir: statValue(ship.api_taiku),
        asw: statValue(ship.api_taisen),
        los: statValue(ship.api_sakuteki),
        slotCount: Number(ship.api_slotnum) || (ship.api_slot || []).length || 4,
        slotUsed: (ship.api_slot || []).filter(id => Number(id) > 0).length,
      }
    })
}

/** `api_*` stats are `[current, max]` pairs (or a plain number). */
function statValue(raw) {
  if (Array.isArray(raw)) return Number(raw[0]) || 0
  return Number(raw) || 0
}

function fleetStats(deckId) {
  const ships = getDeckShips(deckId)
  if (!ships.length) return null
  let fuel = 0
  let fuelMax = 0
  let ammo = 0
  let ammoMax = 0
  let hp = 0
  let hpMax = 0
  let minCond = Infinity
  let minHpRatio = 1
  const damaged = []
  for (const ship of ships) {
    fuel += Number(ship.api_fuel) || 0
    ammo += Number(ship.api_bull) || 0
    // only ships with known master data can contribute to the supply ratio;
    // otherwise one unknown ship would drag the whole fleet to 0%
    fuelMax += ship.fuelMax || 0
    ammoMax += ship.ammoMax || 0
    hp += ship.hp
    hpMax += ship.maxHp
    minCond = Math.min(minCond, ship.cond)
    const ratio = ship.hp / ship.maxHp
    minHpRatio = Math.min(minHpRatio, ratio)
    if (ratio < 1) damaged.push({ id: ship.api_id, name: ship.name, ratio })
  }
  const fuelRatio = fuelMax ? fuel / fuelMax : 1
  const ammoRatio = ammoMax ? ammo / ammoMax : 1
  return {
    deckId: Number(deckId),
    ships,
    fuel: fuel,
    ammo: ammo,
    fuelRatio: Math.min(1, fuelRatio),
    ammoRatio: Math.min(1, ammoRatio),
    hpRatio: hpMax ? hp / hpMax : 1,
    minHpRatio,
    minCond: Number.isFinite(minCond) ? minCond : 100,
    damaged,
    needsResupply: fuelMax ? fuelRatio < 0.95 || ammoRatio < 0.95 : false,
  }
}

function dockedShipIds() {
  const ids = new Set()
  for (const dock of poi.getDockStatus()) {
    if (dock.shipId > 0) ids.add(dock.shipId)
  }
  return ids
}

function freeDock() {
  const dock = poi.getDockStatus().find(item => !item.shipId)
  return dock || null
}

/** Ships (with location) that are damaged enough to deserve a dock slot. */
function repairCandidates(thresholdPercent) {
  const docked = dockedShipIds()
  const fleets = poi.getFleets()
  const threshold = Number(thresholdPercent) || 50
  const out = []
  for (const deck of fleets) {
    const stats = fleetStats(deck.api_id)
    if (!stats) continue
    for (const ship of stats.ships) {
      const ratio = (ship.hp / ship.maxHp) * 100
      if (ratio >= threshold) continue
      if (docked.has(ship.api_id)) continue
      out.push({
        id: ship.api_id,
        name: ship.name || `#${ship.api_id}`,
        deckId: Number(deck.api_id),
        ratio,
      })
    }
  }
  out.sort((a, b) => a.ratio - b.ratio)
  return out
}

/** Expedition state of every deck the plugin is configured to use. */
function expeditionDecks(deckIds) {
  return deckIds
    .map(id => {
      const deck = getDeck(id)
      if (!deck) return null
      const mission = poi.fleetMission(deck)
      const stats = fleetStats(id)
      return {
        deckId: Number(id),
        name: deck.api_name,
        mission,
        stats,
        state: mission.state,
        // The client does not refetch the port when a timer runs out, so the store
        // keeps reporting "sailing" with zero time left.  `due` marks that window:
        // the expedition is over but the game has not noticed yet, and a 母港 visit
        // is what makes it notice.
        due: mission.state === 1 && mission.remain <= 0,
      }
    })
    .filter(Boolean)
}

function completedQuests() {
  const quests = poi.getQuests()
  const active = (quests && quests.activeQuests) || {}
  const out = []
  for (const key of Object.keys(active)) {
    const detail = active[key] && active[key].detail
    if (!detail) continue
    // api_state: 2 = in progress, 3 = completed, 4 = completed & rewarded
    if (Number(detail.api_state) === 3) {
      out.push({
        no: Number(detail.api_no != null ? detail.api_no : key),
        title: detail.api_title || '',
        detail: detail.api_detail || '',
      })
    }
  }
  const activeNum = Number((quests && quests.activeNum) || 0)
  return { completed: out, activeNum }
}

function inventory() {
  const resources = poi.getResources()
  return {
    fuel: Number(resources[0] || 0),
    ammo: Number(resources[1] || 0),
    steel: Number(resources[2] || 0),
    bauxite: Number(resources[3] || 0),
    instantBuild: Number(resources[4] || 0),
    bucket: Number(resources[5] || 0),
    devMat: Number(resources[6] || 0),
    screw: Number(resources[7] || 0),
  }
}

/* ------------------------------------------------------------------ *
 * Composition support
 * ------------------------------------------------------------------ */

function missionMaster(missionId) {
  const missions = poi.getStore('const.$missions')
  return (missions && missions[Number(missionId)]) || null
}

function shipTypeMaster(stype) {
  const types = poi.getStore('const.$shipTypes')
  return (types && types[Number(stype)]) || null
}

/** Roster ids that already sit in a fleet (any deck). */
function fleetRosterIds() {
  const ids = new Set()
  for (const deck of poi.getFleets()) {
    for (const id of deck.api_ship || []) {
      if (Number(id) > 0) ids.add(Number(id))
    }
  }
  return ids
}

/** Roster ids of one deck's ships. */
function deckShipIds(deckId) {
  const deck = getDeck(deckId)
  if (!deck || !Array.isArray(deck.api_ship)) return []
  return deck.api_ship.map(id => Number(id)).filter(id => id > 0)
}

/**
 * Every owned ship as the composer needs it: type, level, condition, mountable
 * equipment types and how many slots are still free.
 */
/**
 * How full the ship roster is.
 *
 * The client reports the ceiling in `info.basic.api_max_chara` and the roster itself in
 * `info.ships`.  Knowing both is what lets the flow refuse to sortie when a drop would not fit:
 * a map that drops a ship at 299/300 simply loses the drop, and the run that farmed for it reports
 * success having gained nothing.
 *
 * @returns {{current: number, max: number, free: number, known: boolean}}
 */
function shipCapacity() {
  const basic = poi.getStore('info.basic') || {}
  const max = Number(basic.api_max_chara) || 0
  const ships = poi.getShips() || {}
  const current = Object.keys(ships).length
  return { current, max, free: max > 0 ? max - current : 0, known: max > 0 }
}

function candidateShips() {
  const ships = poi.getShips()
  const equips = poi.getStore('const.$equips') || {}
  const out = []
  for (const key of Object.keys(ships || {})) {
    const ship = ships[key]
    if (!ship) continue
    const master = shipMaster(ship.api_ship_id) || shipMaster(ship.api_id)
    const stype = master ? Number(master.api_stype) : 0
    const typeMaster = shipTypeMaster(stype)
    const slotIds = (ship.api_slot || []).filter(id => Number(id) > 0)
    out.push({
      id: Number(ship.api_id),
      // The master id has to travel with the ship record: `const.$equipShip` (the game's own
      // per-ship equipability table) is keyed by it, and without it the equipment model silently
      // fell back to the ship-type default — 100 extra rows in 迅鯨改's picker, which is exactly
      // the offset that made the 换装 click land on the wrong equipment.
      mstId: Number(ship.api_ship_id) || 0,
      api_ship_id: Number(ship.api_ship_id) || 0,
      name: (master && master.api_name) || ship.api_name || `#${ship.api_id}`,
      // The reading of the ship's name, which is what identifies the *hull*: it survives refits and
      // renames, where both the name and the master id change.  初霜 / 初霜改 / 初霜改二 all read
      // はつしも; 響 / 響改 / Верный all read ひびき.  Needed because the client will not accept the
      // same hull twice in one fleet.
      yomi: (master && master.api_yomi) || '',
      api_lv: Number(ship.api_lv) || 0,
      api_stype: stype,
      cond: Number(ship.api_cond) || 0,
      hp: Number(ship.api_nowhp) || 0,
      maxHp: Number(ship.api_maxhp) || 1,
      api_slot: ship.api_slot || [],
      api_slot_ex: ship.api_slot_ex,
      api_ctype: master && master.api_ctype,
      slotUsed: slotIds.length,
      slotCount: Number(ship.api_slotnum) || (ship.api_slot || []).length || 4,
      equipType: typeMaster ? typeMaster.api_equip_type : null,
      locked: Boolean(ship.api_locked),
      firepower: statValue(ship.api_karyoku),
      antiAir: statValue(ship.api_taiku),
      asw: statValue(ship.api_taisen),
      los: statValue(ship.api_sakuteki),
    })
  }
  return out
}

module.exports = {
  getDeck,
  getDeckShips,
  fleetStats,
  dockedShipIds,
  freeDock,
  repairCandidates,
  expeditionDecks,
  completedQuests,
  inventory,
  missionMaster,
  shipTypeMaster,
  fleetRosterIds,
  deckShipIds,
  candidateShips,
  shipCapacity,
  shipMaster,
}
