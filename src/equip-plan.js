'use strict'

/**
 * Equipment loadout planner & 改装 (remodel) picker list model.
 *
 * Pure logic: compares a deck's desired equipment (`masterId`s or `compose` picks
 * or `instanceId`s) against the live roster and inventory, allocates physical
 * equipment instances without double-claiming, and predicts the 改装 equipment
 * picker's list order so the flow can target rows and self-correct from `poi`.
 */

const equipment = require('./equipment')
const daihatsu = require('./daihatsu')
const kohyoteki = require('./data/kohyoteki-ships')
const seaplane = require('./data/seaplane-ships')

/**
 * The `api_equip_type` map for a ship's type, or null when it cannot be resolved.
 *
 * `canMount` wants the *map* (`const.$shipTypes[stype].api_equip_type`), not a bare ship-type
 * number.  This used to pass `ship.equipType`, which does not exist on poi's ship record, so
 * `canMount(undefined, …)` returned true for every type — the picker model then listed the entire
 * inventory (993 rows, ~100 pages) instead of the ~500 rows the game actually shows for a 潜水母艦,
 * and every row index was wrong (the measured 迅鯨 failure: expected #324, landed #72).
 *
 * Resolved lazily so this module stays testable without poi: the lookup is only attempted when a
 * caller hands in a live ship record.
 */
/**
 * The ship's master id (`api_mst_ship.id`), however the caller's record happens to carry it.
 *
 * `const.$equipShip` is keyed by this, so getting it wrong silently disables the override.  Ship
 * records reach this module in several shapes — poi's raw record (`api_ship_id`), the domain
 * projection (`mstId`), and callers that only have the instance id — so fall back to the live
 * roster instead of giving up.
 */
function resolveShipMasterId(ship) {
  if (!ship) return 0
  const direct = Number(ship.api_ship_id) || Number(ship.mstId) || Number(ship.masterId) || 0
  if (direct) return direct
  const instanceId = Number(ship.id) || 0
  if (!instanceId) return 0
  try {
    const poi = require('./poi')
    const ships = poi.getShips() || {}
    const raw = ships[instanceId] || ships[String(instanceId)]
    return raw ? Number(raw.api_ship_id) || 0 : 0
  } catch (_) {
    return 0
  }
}

function equipTypeMapFor(ship) {
  if (!ship) return null
  // Some callers hand the map in directly — tests and `liveShipObject`'s fallback put the
  // `api_equip_type` map on `equipType`, and candidateShips does the same. A bare number here would
  // be a ship-type id, not a map, so only an object counts.
  if (ship.equipTypeMap) return ship.equipTypeMap
  if (ship.equipType && typeof ship.equipType === 'object') return ship.equipType
  try {
    const poi = require('./poi')
    const domain = require('./domain')
    const masterId = resolveShipMasterId(ship)
    if (!masterId) return null
    const master = domain.shipMaster(masterId)
    const stype = master && Number(master.api_stype)
    if (!stype) return null
    const types = poi.getStore('const.$shipTypes') || {}
    const entry = types[stype] || types[String(stype)]
    return entry && entry.api_equip_type ? entry.api_equip_type : null
  } catch (_) {
    return null
  }
}

/**
 * The per-ship equipment override from poi's `api_mst_equip_ship` (`const.$equipShip`).
 *
 * This is the authority the game itself uses, and it differs from the ship-type default in a way
 * that matters: 潜水母艦 迅鯨改 has `2: null` (any 中口径主砲), `11: null` (any 水爆), `15: [346,347]`
 * (only those two 爆雷), while its type's `api_equip_type` says 0 for those types.  Judging by the
 * type default alone dropped 83 主砲 and more from the picker model, so the predicted list was 61
 * rows shorter than the game's and every row index was wrong (the 迅鯨 换装 failure).
 *
 * Semantics (mirrors poi):
 *   - ship not in the table        → no override, caller falls back to the type default
 *   - type key absent              → denied
 *   - type key null                → any item of that type is allowed
 *   - type key number[]            → only those equipment master ids are allowed
 *
 * @returns {boolean|null} true/false when the override decides, null when there is no override
 */
function equipShipOverride(ship, item) {
  try {
    const poi = require('./poi')
    const table = poi.getStore('const.$equipShip')
    if (!table) return null
    const shipMstId = resolveShipMasterId(ship)
    if (!shipMstId || !(shipMstId in table)) return null
    const entry = table[shipMstId] && table[shipMstId].api_equip_type
    if (!entry) return null
    const typeEntry = entry[Number(item.equipType)]
    if (typeEntry === undefined) return false
    if (typeEntry === null) return true
    if (Array.isArray(typeEntry)) return typeEntry.includes(Number(item.masterId))
    return false
  } catch (_) {
    return null
  }
}

/**
 * Can `ship` mount `item`?
 *
 * `api_equip_type` reports 0 for destroyers/cruisers that can carry landing craft
 * (24), special boats (46), a midget submarine (22), or seaplane bombers/fighters
 * (11/45), so those fall back to the kcwiki ship-name tables.
 *
 * The per-ship override (`equipShipOverride`) is consulted first, because it can both grant types
 * the ship-type default denies and narrow a type to specific equipment — the game shows exactly
 * what it allows, so the model has to agree with it or the picker rows drift.
 */
function canMountItem(ship, item) {
  if (!ship || !item) return false
  const equipType = Number(item.equipType) || 0
  if (!equipType) return true

  const override = equipShipOverride(ship, item)
  if (override !== null) return override

  const map = equipTypeMapFor(ship)
  if (equipType === daihatsu.LANDING_CRAFT) {
    return equipment.canMount(map, equipType) || daihatsu.canCarry(ship)
  }
  if (equipType === daihatsu.SPECIAL_BOAT) {
    return equipment.canMount(map, equipType) || daihatsu.canCarrySpecialBoat(ship)
  }
  if (equipType === kohyoteki.KOHYOTEKI_TYPE) {
    return equipment.canMount(map, equipType) || kohyoteki.canCarry(ship)
  }
  if (equipType === seaplane.SEAPLANE_BOMBER_TYPE || equipType === seaplane.SEAPLANE_FIGHTER_TYPE) {
    return equipment.canMount(map, equipType) || seaplane.canCarry(ship)
  }
  return equipment.canMount(map, equipType)
}

/** Normalize one ship's desired equipment array into `{ masterId, instanceId }` entries. */
function normalizeDesiredEquips(rawEquips, slotCount, options = {}) {
  const count = Math.max(0, Number(slotCount) || 0)
  const out = []
  const byInstance = Boolean(options.byInstance)
  const list = Array.isArray(rawEquips) ? rawEquips : []
  for (let slot = 0; slot < count; slot += 1) {
    const entry = list[slot]
    if (!entry) {
      out.push({ slot, masterId: 0, instanceId: 0 })
      continue
    }
    if (typeof entry === 'object') {
      if (entry.type === 'empty' || entry.type === 'missing') {
        out.push({ slot, masterId: 0, instanceId: 0 })
      } else {
        out.push({
          slot,
          masterId: Math.max(0, Number(entry.masterId) || 0),
          instanceId: Math.max(0, Number(entry.instanceId) || 0),
        })
      }
      continue
    }
    const id = Math.max(0, Number(entry) || 0)
    out.push(byInstance ? { slot, masterId: 0, instanceId: id } : { slot, masterId: id, instanceId: 0 })
  }
  return out
}

/** Read a ship's current normal slots as `{ slot, instanceId, masterId, level, alv }`. */
function shipCurrentSlots(ship, equipsMap = {}) {
  const count = Math.max(0, Number(ship && (ship.slotCount || ship.api_slotnum)) || (ship && Array.isArray(ship.api_slot) ? ship.api_slot.length : 0))
  const raw = (ship && ship.api_slot) || []
  const out = []
  for (let slot = 0; slot < count; slot += 1) {
    const instanceId = Math.max(0, Number(raw[slot]) || 0)
    const inst = instanceId ? equipsMap[instanceId] || equipsMap[String(instanceId)] : null
    out.push({
      slot,
      instanceId,
      masterId: inst ? Math.max(0, Number(inst.api_slotitem_id) || 0) : 0,
      level: inst ? Number(inst.api_level) || 0 : 0,
      alv: inst ? Number(inst.api_alv) || 0 : 0,
    })
  }
  return out
}

/** True when `desiredEquips` has at least one managed ship entry (non-null array). */
function hasManagedEquips(desiredEquips) {
  if (!Array.isArray(desiredEquips)) return false
  return desiredEquips.some(list => Array.isArray(list))
}

/**
 * Resolve `byInstance` entries into `masterId` using `equipsMap` so comparison works
 * even when the caller stored instance IDs (like `sparkle-backup`).
 */
function resolveMasterIds(desired, equipsMap = {}) {
  return desired.map(entry => {
    if (entry.masterId > 0 || !entry.instanceId) return entry
    const inst = equipsMap[entry.instanceId] || equipsMap[String(entry.instanceId)]
    return {
      ...entry,
      masterId: inst ? Math.max(0, Number(inst.api_slotitem_id) || 0) : 0,
    }
  })
}

/**
 * Plan the equipment changes for a fleet.
 *
 * @param {object} input
 * @param {number} input.deckId
 * @param {number[]} input.ships 6-slot ship ids (or current deck ship ids)
 * @param {Array<Array<number|object>|null>} input.desiredEquips per-slot desired equipment; `null`/`undefined` = leave ship untouched
 * @param {function(number): object|null} input.shipLookup returns ship object with `api_slot`, `slotCount`, `equipType`, `name`
 * @param {Array} input.inventory `equipment.inventory({ forDeck })`
 * @param {object} input.equipsMap `info.equips`
 * @param {object} [input.options] `{ byInstance, allowStripIdle, clearExtra }`
 */
function planDeckLoadout(input) {
  const ships = (input.ships || []).slice(0, 6)
  const desiredEquips = Array.isArray(input.desiredEquips) ? input.desiredEquips : []
  const shipLookup = input.shipLookup || (() => null)
  const inventory = Array.isArray(input.inventory) ? input.inventory : []
  const equipsMap = input.equipsMap || {}
  const options = { allowStripIdle: true, byInstance: false, ...(input.options || {}) }

  const deckMembers = new Set(ships.map(Number).filter(id => id > 0))
  const claimed = new Set()
  const warnings = []
  const steps = []

  // First pass: mark items already kept in their exact desired slots on the target ships
  // so another ship in the same fleet never steals an item that is already in the right place.
  const preEvaluated = []
  for (let slotIndex = 0; slotIndex < ships.length; slotIndex += 1) {
    const shipId = Number(ships[slotIndex]) || 0
    const rawDesired = desiredEquips[slotIndex]
    if (!shipId || !Array.isArray(rawDesired)) {
      preEvaluated.push({ slotIndex, shipId, managed: false })
      continue
    }
    const ship = shipLookup(shipId)
    if (!ship) {
      warnings.push(`第 ${slotIndex + 1} 号位找不到舰娘 #${shipId}`)
      preEvaluated.push({ slotIndex, shipId, managed: false })
      continue
    }
    const current = shipCurrentSlots(ship, equipsMap)
    const desired = resolveMasterIds(
      normalizeDesiredEquips(rawDesired, current.length, { byInstance: options.byInstance }),
      equipsMap,
    )
    const normalCount = current.length
    // Slot 6 of a saved plan always maps to the separate expansion picker (-1).
    // No target means leave the expansion alone, including for older presets — so its current
    // item stays on the ship.  When slot 6 IS specified it is appended to `current` below and
    // claimed only if the desired item matches; claiming it here regardless locked the donor's
    // copy out of the deck: 雪風改二 holding the only #240 in its expansion while 時雨改三 wanted
    // it in its own reported 「缺少可用装备」 even though the holder was giving it up.
    if (!rawDesired[6] && ship.api_slot_ex > 0) claimed.add(ship.api_slot_ex)
    if (rawDesired[6]) {
      // An expansion-only edit must not empty the ordinary slots on a newly selected ship.
      if (!rawDesired.slice(0, 6).some(Boolean)) {
        for (const cur of current) desired[cur.slot] = { ...cur }
      }
      if (equipment.expansionOpen(ship)) {
        const ex = resolveMasterIds(normalizeDesiredEquips([rawDesired[6]], 1, options), equipsMap)[0]
        if (ex.masterId) {
          const instanceId = Math.max(0, ship.api_slot_ex)
          const masterId = Number(equipsMap[instanceId]?.api_slotitem_id) || 0
          current.push({ slot: 6, instanceId, masterId })
          desired.push({ ...ex, slot: 6 })
        }
      } else warnings.push('舰娘 #' + shipId + ' 未确认已开孔，跳过补强增设')
    }
    const exactMatch = current.every((cur, idx) => {
      const want = desired[idx]
      if (!want) return true
      if (want.instanceId && options.byInstance) return cur.instanceId === want.instanceId
      return cur.masterId === want.masterId
    })
    if (exactMatch) {
      for (const cur of current) {
        if (cur.instanceId) claimed.add(cur.instanceId)
      }
    } else {
      for (let idx = 0; idx < current.length; idx += 1) {
        const cur = current[idx]
        const want = desired[idx]
        if (!want || !want.masterId) continue
        const matched = options.byInstance && want.instanceId
          ? cur.instanceId === want.instanceId
          : cur.masterId === want.masterId
        if (matched && cur.instanceId) claimed.add(cur.instanceId)
      }
    }
    preEvaluated.push({ slotIndex, shipId, ship, managed: true, current, desired, normalCount, exactMatch })
  }

  // A teammate is not a wall.  What it still needs for its own target loadout is off limits; the
  // rest is free to move, because the same pass will take it out of that slot anyway.  Refusing
  // every teammate made a one-copy radar unusable: 武蔵 held the only FuMO25 while the plan wanted
  // it on 妙高, so the slot reported 「缺少可用装备」 even though the item was right there.
  //
  // Reserved = the instances a deck member still needs, by master id, counting the copies it keeps
  // in place (`claimed`).  A ship whose loadout is not being touched keeps everything.
  const untouched = new Set(preEvaluated.filter(p => !p.managed && p.shipId).map(p => Number(p.shipId)))
  const reserved = new Set()
  for (const item of preEvaluated) {
    if (!item.managed) continue
    const need = new Map()
    for (const want of item.desired) {
      if (want && want.masterId) need.set(want.masterId, (need.get(want.masterId) || 0) + 1)
    }
    for (const cur of item.current) {
      if (!cur.instanceId || !need.get(cur.masterId) || !claimed.has(cur.instanceId)) continue
      need.set(cur.masterId, need.get(cur.masterId) - 1)
    }
    for (const cur of item.current) {
      const left = need.get(cur.masterId) || 0
      if (!cur.instanceId || left <= 0 || claimed.has(cur.instanceId)) continue
      reserved.add(cur.instanceId)
      need.set(cur.masterId, left - 1)
    }
  }

  for (const item of preEvaluated) {
    if (!item.managed) continue
    if (item.exactMatch) {
      steps.push({
        slotIndex: item.slotIndex,
        shipId: item.shipId,
        shipName: item.ship.displayName || item.ship.name || `#${item.shipId}`,
        slotCount: item.normalCount,
        changed: false,
        useUnsetAll: false,
        slots: item.desired.map((want, idx) => ({
          slot: want.slot,
          action: 'keep',
          masterId: want.masterId,
          instanceId: item.current[idx] ? item.current[idx].instanceId : 0,
          fromShip: 0,
        })),
      })
      continue
    }

    const slotPlans = []
    let changeCount = 0
    let removeCount = 0

    for (let idx = 0; idx < item.current.length; idx += 1) {
      const cur = item.current[idx]
      const want = item.desired[idx]
      const slot = cur.slot
      if (!want || want.masterId === 0) {
        if (cur.masterId > 0) {
          changeCount += 1
          removeCount += 1
          slotPlans.push({ slot, action: 'remove', masterId: 0, instanceId: 0, fromShip: 0, name: '（卸下）' })
        } else {
          slotPlans.push({ slot, action: 'keep', masterId: 0, instanceId: 0, fromShip: 0, name: '（空）' })
        }
        continue
      }

      const alreadyMatched = options.byInstance && want.instanceId
        ? cur.instanceId === want.instanceId
        : cur.masterId === want.masterId
      if (alreadyMatched) {
        slotPlans.push({
          slot,
          action: 'keep',
          masterId: cur.masterId,
          instanceId: cur.instanceId,
          level: cur.level,
          alv: cur.alv,
          fromShip: 0,
        })
        continue
      }

      // Find an available physical instance:
      // 1) exact instanceId if requested
      // 2) warehouse (holder === 0)
      // 3) currently held by this same ship (other slot) or idle ship if allowStripIdle
      const candidates = inventory.filter(inv => {
        if (claimed.has(inv.instanceId)) return false
        if (slot === 6 && (inv.masterId !== want.masterId || inv.holder === item.shipId || !equipment.canMountExpansion(item.ship, inv))) return false
        // forDeck inventory also marks teammates available.  A teammate may give up an item only
        // when its own target loadout does not need it (`reserved`), and only while it is being
        // re-equipped at all (`untouched` keeps everything).  Taking a needed item would leave the
        // teammate short, which is the failure this guard exists for — not the act of sharing.
        if (inv.holder !== item.shipId && deckMembers.has(Number(inv.holder))) {
          if (untouched.has(Number(inv.holder)) || reserved.has(inv.instanceId)) return false
        }
        if (want.instanceId && options.byInstance && inv.instanceId === want.instanceId) {
          return inv.holder === 0 || inv.holder === item.shipId || (options.allowStripIdle && inv.available)
        }
        if (inv.masterId !== want.masterId) return false
        if (inv.holder === 0 || inv.holder === item.shipId) return true
        return options.allowStripIdle && inv.available
      })

      candidates.sort((a, b) => {
        if (want.instanceId) {
          const ea = a.instanceId === want.instanceId ? 0 : 1
          const eb = b.instanceId === want.instanceId ? 0 : 1
          if (ea !== eb) return ea - eb
        }
        const ha = a.holder === 0 ? 0 : a.holder === item.shipId ? 1 : deckMembers.has(Number(a.holder)) ? 3 : 2
        const hb = b.holder === 0 ? 0 : b.holder === item.shipId ? 1 : deckMembers.has(Number(b.holder)) ? 3 : 2
        if (ha !== hb) return ha - hb
        return (b.level || 0) - (a.level || 0) || (b.alv || 0) - (a.alv || 0) || a.instanceId - b.instanceId
      })

      const picked = candidates[0] || null
      if (!picked) {
        const label = `#${want.masterId}`
        const slotLabel = slot === 6 ? '补强增设' : `第 ${idx + 1} 槽`
        warnings.push(`${item.ship.name || `#${item.shipId}`} ${slotLabel}缺少可用装备 ${label}`)
        slotPlans.push({ slot, action: 'missing', masterId: want.masterId, instanceId: 0, fromShip: 0, name: label })
        continue
      }

      if (slot !== 6 && !canMountItem(item.ship, picked)) {
        warnings.push(`${item.ship.name || `#${item.shipId}`} 无法装备 ${picked.name}`)
        slotPlans.push({
          slot,
          action: 'missing',
          masterId: want.masterId,
          instanceId: 0,
          fromShip: 0,
          name: picked.name,
        })
        continue
      }

      claimed.add(picked.instanceId)
      changeCount += 1
      slotPlans.push({
        slot,
        action: 'equip',
        masterId: picked.masterId,
        instanceId: picked.instanceId,
        level: picked.level || 0,
        alv: picked.alv || 0,
        name: picked.name,
        fromShip: picked.holder && picked.holder !== item.shipId ? picked.holder : 0,
      })
    }

    // If multiple slots need changing (or we need to clear items and have items to equip),
    // clearing the ship once with 全解除 avoids slot-swap confusion.
    const hasChanges = slotPlans.some(s => s.action === 'equip' || s.action === 'remove')
    const hasSameShipSwap = slotPlans.some(
      s => s.action === 'equip' && item.current.some(cur => cur.instanceId === s.instanceId && cur.slot !== s.slot),
    )
    // Clearing is destructive and the slots marked `keep` are never written back, so it is only
    // safe when nothing on the ship has to survive: a `keep` slot that still holds an item would
    // be stripped and then left empty.  Measured with the old rule: a ship whose slot 1 already
    // matched would have lost it, because slot 1 was `keep` while slot 3 was `remove`.
    const keepWithEquip = slotPlans.some(s => s.action === 'keep' && s.instanceId > 0)
    const useUnsetAll = hasChanges && !(item.ship.api_slot_ex > 0) && !keepWithEquip && (removeCount > 0 || changeCount > 1 || hasSameShipSwap)

    steps.push({
      slotIndex: item.slotIndex,
      shipId: item.shipId,
      shipName: item.ship.displayName || item.ship.name || `#${item.shipId}`,
      slotCount: item.normalCount,
      changed: hasChanges,
      useUnsetAll,
      slots: slotPlans,
    })
  }

  return {
    needsChange: steps.some(step => step.changed),
    steps,
    warnings,
    missingCount: steps.reduce((sum, s) => sum + s.slots.filter(p => p.action === 'missing').length, 0),
  }
}

/**
 * Predict the 改装 equipment picker rows for one ship.
 *
 * KanColle Phase 2 stacks identical unequipped items `(masterId, level, alv)` into
 * one row.  The order mirrors the 改装 picker: equip type (`api_type[2]`) first, then
 * the catalogue index (`api_sortno`), then `masterId`, then improvement level
 * descending.  `stack: false` yields one row per physical instance, which is what the
 * game actually draws; the default groups identical items for the plan preview.
 */
function pickerRowsForShip(ship, inventory, options = {}) {
  const includeEquipped = Boolean(options.includeEquipped)
  const stack = options.stack !== false
  const mountable = (inventory || []).filter(item => {
    if (!item) return false
    // The picker is either/or, not additive: with 他艦装備中 off it lists only free
    // equipment, and with it on it lists only equipment held by other ships.  Mixing
    // the two (as this used to) made every row index wrong in the deprive path.
    const held = Number(item.holder) > 0
    if (includeEquipped ? !held : held) return false
    if (!canMountItem(ship, item)) return false
    return true
  })

  if (!stack) {
    // The 改装 picker lists **one row per equipment instance** (ten identical
    // 12cm単装砲 occupy ten rows), ordered by equip type first, then by the
    // catalogue index, then by instance.  Getting the type first is what makes
    // the row numbers line up: a pure `api_sortno` sort interleaves types, so
    // page 4 held torpedoes where the game shows anti-air guns.
    return mountable
      .slice()
      .sort(
        (a, b) =>
          (a.equipType || 0) - (b.equipType || 0) ||
          (a.sortNo || 0) - (b.sortNo || 0) ||
          a.masterId - b.masterId ||
          (b.level || 0) - (a.level || 0) ||
          (b.alv || 0) - (a.alv || 0) ||
          a.instanceId - b.instanceId,
      )
      .map(item => ({
        masterId: item.masterId,
        level: item.level || 0,
        alv: item.alv || 0,
        equipType: item.equipType || 0,
        sortNo: item.sortNo || 0,
        name: item.name,
        holder: item.holder || 0,
        instanceIds: [item.instanceId],
        count: 1,
      }))
  }

  const groups = new Map()
  for (const item of mountable) {
    const key = includeEquipped
      ? `${item.masterId}:${item.level || 0}:${item.alv || 0}:${item.holder || 0}`
      : `${item.masterId}:${item.level || 0}:${item.alv || 0}`
    const existing = groups.get(key)
    if (existing) {
      existing.instanceIds.push(item.instanceId)
      existing.count += 1
      continue
    }
    groups.set(key, {
      masterId: item.masterId,
      level: item.level || 0,
      alv: item.alv || 0,
      equipType: item.equipType || 0,
      sortNo: item.sortNo || 0,
      name: item.name,
      holder: includeEquipped ? item.holder || 0 : 0,
      instanceIds: [item.instanceId],
      count: 1,
    })
  }

  return Array.from(groups.values()).sort(
    (a, b) =>
      (a.equipType || 0) - (b.equipType || 0) ||
      (a.sortNo || 0) - (b.sortNo || 0) ||
      a.masterId - b.masterId ||
      (b.level || 0) - (a.level || 0) ||
      (b.alv || 0) - (a.alv || 0) ||
      (a.holder || 0) - (b.holder || 0),
  )
}

/** Find the 0-based row index in `pickerRowsForShip()` for a target slot item. */
function findPickerTarget(rows, target) {
  if (!Array.isArray(rows) || !target || !target.masterId) return -1
  if (target.instanceId) {
    const byInst = rows.findIndex(row => row.instanceIds && row.instanceIds.includes(Number(target.instanceId)))
    if (byInst >= 0) return byInst
  }
  const byExact = rows.findIndex(
    row =>
      row.masterId === Number(target.masterId) &&
      (target.level === undefined || row.level === Number(target.level || 0)),
  )
  if (byExact >= 0) return byExact
  return rows.findIndex(row => row.masterId === Number(target.masterId))
}

/** Find the 0-based row index of whatever item `poi` actually observed in the slot. */
function findObservedRowIndex(rows, observed) {
  if (!Array.isArray(rows) || !observed || !observed.masterId) return -1
  const exact = rows.findIndex(
    row =>
      row.masterId === Number(observed.masterId) &&
      row.level === Number(observed.level || 0) &&
      row.alv === Number(observed.alv || 0),
  )
  if (exact >= 0) return exact
  const byLevel = rows.findIndex(
    row => row.masterId === Number(observed.masterId) && row.level === Number(observed.level || 0),
  )
  if (byLevel >= 0) return byLevel
  return rows.findIndex(row => row.masterId === Number(observed.masterId))
}

module.exports = {
  canMountItem,
  normalizeDesiredEquips,
  shipCurrentSlots,
  hasManagedEquips,
  planDeckLoadout,
  pickerRowsForShip,
  findPickerTarget,
  findObservedRowIndex,
}
