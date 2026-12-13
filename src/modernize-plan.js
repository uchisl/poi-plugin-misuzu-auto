'use strict'

/**
 * Modernization (近代化改修) ship inspection, category filtering, and fodder batch planning.
 *
 * Pure logic over poi's `info.ships` and `const.$ships` data (plus optional overrides for tests):
 *   - Computes remaining enhancement capacity per ship across the four stats:
 *     火力 (`firepower`), 雷装 (`torpedo`), 对空 (`antiAir`), 装甲 (`armor`).
 *   - Filters modernizable ships by category and search query (matching the ship-picker syntax).
 *   - Selects safe, efficient 1–5 ship fodder batches while protecting locked ships, locked
 *     equipment, fleet/docked ships, single copies, and Maruyu.
 */

const poi = require('./poi')
const shipTypes = require('./data/ship-types')
const pinyin = require('./data/ship-pinyin')

const MAX_BATCH = 5

const STAT_DEFS = [
  { key: 'firepower', label: '火力', short: '火', masterKey: 'api_houg', kyoukaIndex: 0, powupIndex: 0 },
  { key: 'torpedo', label: '雷装', short: '雷', masterKey: 'api_raig', kyoukaIndex: 1, powupIndex: 1 },
  { key: 'antiAir', label: '对空', short: '空', masterKey: 'api_tyku', kyoukaIndex: 2, powupIndex: 2 },
  { key: 'armor', label: '装甲', short: '甲', masterKey: 'api_souk', kyoukaIndex: 3, powupIndex: 3 },
]

const CATEGORIES = [
  { key: 'all', label: '全部' },
  ...STAT_DEFS.map(({ key, label, short }) => ({ key, label, short })),
]

const CATEGORY_ALIASES = {
  all: 'all',
  全部: 'all',
  firepower: 'firepower',
  火力: 'firepower',
  火: 'firepower',
  houg: 'firepower',
  torpedo: 'torpedo',
  雷装: 'torpedo',
  雷: 'torpedo',
  raig: 'torpedo',
  antiair: 'antiAir',
  对空: 'antiAir',
  対空: 'antiAir',
  空: 'antiAir',
  tyku: 'antiAir',
  armor: 'armor',
  装甲: 'armor',
  甲: 'armor',
  souk: 'armor',
}

/** Normalize category key or Chinese label to `'all' | 'firepower' | 'torpedo' | 'antiAir' | 'armor'`. */
function normalizeCategory(raw) {
  const s = String(raw || '').trim()
  if (!s) return 'all'
  return CATEGORY_ALIASES[s] || CATEGORY_ALIASES[s.toLowerCase()] || 'all'
}

/** KanColle modernization success gain for a summed `api_powup` input `i`. */
function expectedGain(rawSum) {
  const i = Math.max(0, Number(rawSum) || 0)
  if (i <= 0) return 0
  return i + Math.floor((i + 1) / 5)
}

/** KanColle partial-failure gain for a summed `api_powup` input `i`. */
function failureGain(rawSum) {
  const i = Math.max(0, Number(rawSum) || 0)
  if (i <= 0) return 0
  return Math.floor(0.5 * (i + Math.floor((i + 2) / 5)))
}

function readDataSource(override = {}) {
  const ships = override.ships || poi.getShips() || {}
  const masters = override.masters || poi.getStore('const.$ships') || {}
  const types = override.types || poi.getStore('const.$shipTypes') || {}
  const equips = override.equips || poi.getStore('info.equips') || {}
  const fleets = override.fleets || poi.getFleets() || []
  const docks = override.docks || (typeof poi.getDockStatus === 'function' ? poi.getDockStatus() : []) || []
  return { ships, masters, types, equips, fleets, docks }
}

function buildContext(data) {
  const deckOf = new Map()
  const sailingIds = new Set()
  for (const deck of data.fleets || []) {
    if (!deck) continue
    const deckId = Number(deck.api_id) || 0
    const mission = typeof poi.fleetMission === 'function' ? poi.fleetMission(deck) : { state: 0 }
    const isSailing = mission.state === 1 || mission.state === 2
    const list = Array.isArray(deck.api_ship) ? deck.api_ship : []
    for (let i = 0; i < list.length; i += 1) {
      const shipId = Number(list[i]) || 0
      if (shipId <= 0) continue
      deckOf.set(shipId, { deckId, slotIndex: i })
      if (isSailing) sailingIds.add(shipId)
    }
  }
  const dockedIds = new Set()
  for (const dock of data.docks || []) {
    const shipId = Number(dock && (dock.shipId !== undefined ? dock.shipId : dock.api_ship_id)) || 0
    if (shipId > 0) dockedIds.add(shipId)
  }
  return { deckOf, sailingIds, dockedIds }
}

function hasLockedEquipment(rawShip, equipsMap) {
  if (rawShip.api_locked_equip) return true
  const slots = Array.isArray(rawShip.api_slot) ? rawShip.api_slot.slice() : []
  if (Number(rawShip.api_slot_ex) > 0) slots.push(rawShip.api_slot_ex)
  for (const instId of slots) {
    const id = Number(instId) || 0
    if (id <= 0) continue
    const inst = equipsMap[id] || equipsMap[String(id)]
    if (inst && Number(inst.api_locked) === 1) return true
  }
  return false
}

/**
 * Inspect one owned ship and derive her modernization stats, fodder yield, and fleet status.
 */
function inspectShip(rawShip, master, equipsMap, ctx) {
  if (!rawShip) return null
  const id = Number(rawShip.api_id) || 0
  const mstId = Number(rawShip.api_ship_id) || 0
  if (!id || !mstId) return null
  const m = master || {}
  const stype = Number(m.api_stype) || 0
  const kyouka = Array.isArray(rawShip.api_kyouka) ? rawShip.api_kyouka : []
  const powupRaw = Array.isArray(m.api_powup) ? m.api_powup : []

  const stats = {}
  const powup = {}
  let totalRemaining = 0
  let totalPowup = 0

  for (const def of STAT_DEFS) {
    const pair = Array.isArray(m[def.masterKey]) ? m[def.masterKey] : [0, 0]
    const base = Number(pair[0]) || 0
    const max = Number(pair[1]) || 0
    const cap = Math.max(0, max - base)
    const added = Math.max(0, Number(kyouka[def.kyoukaIndex]) || 0)
    const remaining = Math.max(0, cap - added)
    stats[def.key] = { base, max, cap, added, remaining }
    totalRemaining += remaining

    const feed = Math.max(0, Number(powupRaw[def.powupIndex]) || 0)
    powup[def.key] = feed
    totalPowup += feed
  }

  const slotIds = (Array.isArray(rawShip.api_slot) ? rawShip.api_slot : []).filter(n => Number(n) > 0)
  const deckInfo = (ctx && ctx.deckOf && ctx.deckOf.get(id)) || null
  const name = m.api_name || rawShip.api_name || `#${id}`
  const yomi = m.api_yomi || ''

  return {
    id,
    mstId,
    name,
    yomi,
    lv: Number(rawShip.api_lv) || 0,
    stype,
    stypeAbbr: shipTypes.abbr(stype),
    stypeLabel: shipTypes.label(stype),
    sortId: Number(m.api_sort_id) || 0,
    sortNo: Number(m.api_sortno) || 0,
    locked: Boolean(Number(rawShip.api_locked)),
    lockedEquip: hasLockedEquipment(rawShip, equipsMap || {}),
    equippedCount: slotIds.length + (Number(rawShip.api_slot_ex) > 0 ? 1 : 0),
    deckId: deckInfo ? deckInfo.deckId : 0,
    slotIndex: deckInfo ? deckInfo.slotIndex : -1,
    sailing: Boolean(ctx && ctx.sailingIds && ctx.sailingIds.has(id)),
    docked: Boolean(ctx && ctx.dockedIds && ctx.dockedIds.has(id)),
    stats,
    powup,
    totalRemaining,
    totalPowup,
    canModernize: totalRemaining > 0,
  }
}

/** Build all inspected ships from poi's live store (or test data override). */
function listAllShips(override) {
  const data = readDataSource(override)
  const ctx = buildContext(data)
  const out = []
  for (const key of Object.keys(data.ships || {})) {
    const raw = data.ships[key]
    if (!raw) continue
    const master = data.masters[raw.api_ship_id] || data.masters[String(raw.api_ship_id)] || null
    const inspected = inspectShip(raw, master, data.equips, ctx)
    if (inspected) out.push(inspected)
  }
  return out
}

/** Does a ship match a category (`all` | `firepower` | `torpedo` | `antiAir` | `armor`)? */
function matchesCategory(ship, category) {
  const cat = normalizeCategory(category)
  if (!ship || !ship.canModernize) return false
  if (cat === 'all') return ship.totalRemaining > 0
  return Boolean(ship.stats && ship.stats[cat] && ship.stats[cat].remaining > 0)
}

/** Count modernizable ships in each category from a ship list. */
function countByCategory(ships, options = {}) {
  const base = filterShipsByFlags(ships, { ...options, category: null })
  const counts = { all: 0, firepower: 0, torpedo: 0, antiAir: 0, armor: 0 }
  for (const ship of base) {
    if (!ship.canModernize) continue
    counts.all += 1
    for (const def of STAT_DEFS) {
      if (ship.stats[def.key].remaining > 0) counts[def.key] += 1
    }
  }
  return counts
}

function haystack(ship) {
  return [ship.name, ship.stypeAbbr, shipTypes.name(ship.stype), pinyin.initialsOf(ship.name), `#${ship.id}`]
    .join(' ')
    .toLowerCase()
}

/** Match the search syntax of `ship-picker.js`: name substring, pinyin initials, stype abbr, Lv80+, #id. */
function filterByQuery(ships, query) {
  const raw = String(query || '').trim()
  if (!raw) return ships

  const levelMatch = /^lv\s*(\d+)\s*\+?$/i.exec(raw)
  if (levelMatch) {
    const min = Number(levelMatch[1]) || 0
    return ships.filter(ship => ship.lv >= min)
  }

  const needle = raw.toLowerCase().replace(/\s+/g, '')
  const isAscii = /^[a-z0-9#]+$/i.test(needle)
  return ships.filter(ship => {
    if (isAscii) {
      const initials = pinyin.initialsOf(ship.name)
      if (initials && initials.startsWith(needle)) return true
      const abbr = (ship.stypeAbbr || '').toLowerCase()
      if (abbr === needle) return true
      if (needle.startsWith('#') && String(ship.id) === needle.slice(1)) return true
    }
    return haystack(ship).includes(needle)
  })
}

function filterShipsByFlags(ships, options = {}) {
  let list = (ships || []).filter(ship => ship && ship.canModernize)
  if (options.category) {
    list = list.filter(ship => matchesCategory(ship, options.category))
  }
  if (options.lockedOnly) list = list.filter(ship => ship.locked)
  if (options.inFleetOnly) list = list.filter(ship => ship.deckId > 0)
  if (options.deckId) list = list.filter(ship => ship.deckId === Number(options.deckId))
  if (options.excludeSailing) list = list.filter(ship => !ship.sailing)
  if (options.excludeDocked) list = list.filter(ship => !ship.docked)
  if (options.query) list = filterByQuery(list, options.query)
  return list
}

function remainingFor(ship, category) {
  const cat = normalizeCategory(category)
  if (cat === 'all') return ship.totalRemaining
  return (ship.stats[cat] && ship.stats[cat].remaining) || 0
}

/**
 * Filter & sort modernizable ships for UI display or in-game filtering.
 *
 * @param {object} [options] `{ category, query, lockedOnly, inFleetOnly, deckId, excludeSailing, excludeDocked, sortBy, data }`
 */
function listModernizableShips(options = {}) {
  const all = options.ships || listAllShips(options.data)
  const cat = normalizeCategory(options.category)
  const filtered = filterShipsByFlags(all, { ...options, category: cat })
  const sortBy = options.sortBy || 'level'

  return filtered.slice().sort((a, b) => {
    if (sortBy === 'remaining') {
      return (
        remainingFor(b, cat) - remainingFor(a, cat) ||
        b.lv - a.lv ||
        a.sortId - b.sortId ||
        a.id - b.id
      )
    }
    if (sortBy === 'fleet') {
      const fa = a.deckId > 0 ? a.deckId * 10 + a.slotIndex : 999
      const fb = b.deckId > 0 ? b.deckId * 10 + b.slotIndex : 999
      return fa - fb || b.lv - a.lv || a.sortId - b.sortId || a.id - b.id
    }
    return b.lv - a.lv || remainingFor(b, cat) - remainingFor(a, cat) || a.sortId - b.sortId || a.id - b.id
  })
}

function isMaruyu(ship) {
  return Boolean(ship && (String(ship.name).includes('まるゆ') || String(ship.yomi) === 'まるゆ'))
}

function hullKey(ship) {
  return ship.yomi ? `yomi:${ship.yomi}` : `mst:${ship.mstId}`
}

/**
 * Find fodder ships safe to consume for modernization.
 *
 * Safety rules (strict by default):
 *   - Never locked ships (`api_locked`)
 *   - Never ships carrying locked equipment (`api_locked_equip` / locked slot items)
 *   - Never ships assigned to any fleet (1..4) or sitting in a repair dock
 *   - Never above `maxFodderLevel` (default 1)
 *   - Never Maruyu when `excludeMaruyu !== false`
 *   - Never the last owned copy of a hull when `protectSingleCopy !== false`
 */
function eligibleFodder(options = {}) {
  const all = options.ships || listAllShips(options.data)
  const maxLv = options.maxFodderLevel !== undefined ? Math.max(1, Number(options.maxFodderLevel) || 1) : 1
  const protectSingle = options.protectSingleCopy !== false
  const excludeMaruyu = options.excludeMaruyu !== false
  const skipEquipped = Boolean(options.skipEquipped)
  const excluded = new Set((options.excludeShipIds || []).map(Number).filter(n => n > 0))

  const hullCounts = new Map()
  for (const ship of all) {
    const key = hullKey(ship)
    hullCounts.set(key, (hullCounts.get(key) || 0) + 1)
  }

  // Track how many unlocked copies remain so protectSingleCopy never eats the last one in a batch.
  const reservedLastCopy = new Set()
  if (protectSingle) {
    const unlockedByHull = new Map()
    for (const ship of all) {
      if (ship.locked) continue
      const key = hullKey(ship)
      if (!unlockedByHull.has(key)) unlockedByHull.set(key, [])
      unlockedByHull.get(key).push(ship)
    }
    for (const [key, list] of unlockedByHull.entries()) {
      const total = hullCounts.get(key) || 0
      // Only need to keep one unlocked ship if no locked ship of that hull exists.
      if (total === list.length && list.length >= 1) {
        const keeper = list.slice().sort((a, b) => b.lv - a.lv || a.id - b.id)[0]
        if (keeper) reservedLastCopy.add(keeper.id)
      }
    }
  }

  return all
    .filter(ship => {
      if (ship.locked) return false
      if (ship.lockedEquip) return false
      if (ship.deckId > 0) return false
      if (ship.docked) return false
      if (excluded.has(ship.id)) return false
      if (ship.lv > maxLv) return false
      if (excludeMaruyu && isMaruyu(ship)) return false
      if (skipEquipped && ship.equippedCount > 0) return false
      if (reservedLastCopy.has(ship.id)) return false
      if (ship.totalPowup <= 0) return false
      return true
    })
    .sort((a, b) => a.lv - b.lv || a.totalPowup - b.totalPowup || a.sortId - b.sortId || a.id - b.id)
}

/**
 * The game's own default fodder list for the 改装 -> 近代化改修 picker (`Lv順` descending).
 * Includes every ship the game itself would list as selectable fodder so fallback row math stays aligned.
 */
function inGameFodderList(allShips, targetShipId) {
  return (allShips || [])
    .filter(ship => {
      if (!ship) return false
      if (ship.id === Number(targetShipId)) return false
      if (ship.locked) return false
      if (ship.lockedEquip) return false
      if (ship.deckId > 0) return false
      if (ship.docked) return false
      return true
    })
    .slice()
    .sort((a, b) => b.lv - a.lv || a.sortId - b.sortId || a.id - b.id)
}

/**
 * Select 1..5 fodder ships from `fodderPool` that best modernize `target`.
 */
function pickFodderBatch(target, fodderPool, options = {}) {
  if (!target || !target.canModernize) {
    return { ok: false, batch: [], fodderIds: [], reason: '目标舰娘已满改修' }
  }
  const cat = normalizeCategory(options.category)
  const onlyCat = Boolean(options.onlyCategoryFodder) && cat !== 'all'
  const minBatch = Math.max(1, Math.min(MAX_BATCH, Number(options.minBatchSize) || 1))

  const activeStats = (onlyCat ? [cat] : STAT_DEFS.map(d => d.key)).filter(
    key => target.stats[key] && target.stats[key].remaining > 0,
  )
  if (!activeStats.length) {
    return {
      ok: false,
      batch: [],
      fodderIds: [],
      reason: `${target.name} 的${cat === 'all' ? '全部属性' : STAT_DEFS.find(d => d.key === cat)?.label}已满`,
    }
  }

  const rawSum = { firepower: 0, torpedo: 0, antiAir: 0, armor: 0 }
  const currentGain = () => {
    const out = {}
    for (const key of activeStats) {
      out[key] = Math.min(target.stats[key].remaining, expectedGain(rawSum[key]))
    }
    return out
  }
  const allCapped = () => {
    const g = currentGain()
    return activeStats.every(key => g[key] >= target.stats[key].remaining)
  }

  const available = (fodderPool || []).filter(f => f && f.id !== target.id)
  const picked = []
  const usedIds = new Set()

  while (picked.length < MAX_BATCH && !allCapped()) {
    const cur = currentGain()
    let best = null
    let bestScore = -Infinity

    for (const f of available) {
      if (usedIds.has(f.id)) continue
      let marginal = 0
      let primaryMarginal = 0
      for (const key of activeStats) {
        const after = Math.min(target.stats[key].remaining, expectedGain(rawSum[key] + f.powup[key]))
        const delta = after - cur[key]
        marginal += delta
        if (cat !== 'all' && key === cat) primaryMarginal += delta
      }
      if (marginal <= 0) continue

      const waste = Math.max(0, f.totalPowup - marginal)
      // Prefer primary category contribution, then highest useful gain, then minimal wasted powup.
      const score = primaryMarginal * 100 + marginal * 20 - waste * 4 - f.lv * 0.5
      if (score > bestScore) {
        bestScore = score
        best = f
      }
    }

    if (!best) break
    picked.push(best)
    usedIds.add(best.id)
    for (const def of STAT_DEFS) rawSum[def.key] += best.powup[def.key]
  }

  if (!picked.length) {
    return { ok: false, batch: [], fodderIds: [], reason: `没有可提升 ${target.name} 所需属性的素材舰` }
  }
  if (picked.length < minBatch) {
    return {
      ok: false,
      batch: picked,
      fodderIds: picked.map(f => f.id),
      reason: `可用素材不足（当前 ${picked.length} 艘，设置至少 ${minBatch} 艘）`,
    }
  }

  const predictedGain = {}
  let totalGain = 0
  for (const def of STAT_DEFS) {
    const g = Math.min(target.stats[def.key].remaining, expectedGain(rawSum[def.key]))
    predictedGain[def.key] = g
    totalGain += g
  }

  return {
    ok: true,
    batch: picked,
    fodderIds: picked.map(f => f.id),
    predictedGain,
    rawSum,
    totalGain,
  }
}

/**
 * Resolve the next target ship and fodder batch according to `settings.modernize`.
 */
function planNextAction(cfg = {}, override) {
  const all = listAllShips(override)
  const byId = new Map(all.map(s => [s.id, s]))
  const cat = normalizeCategory(cfg.category)
  const scope = cfg.scope || 'queue'
  const workingDeck = Math.max(1, Math.min(4, Number(cfg.workingDeck) || 1))
  const autoComposeTarget = Boolean(cfg.autoComposeTarget)

  let candidates = []
  if (scope === 'queue') {
    const ids = Array.isArray(cfg.targetIds) ? cfg.targetIds.map(Number).filter(n => n > 0) : []
    candidates = ids.map(id => byId.get(id)).filter(Boolean)
    if (!candidates.length) {
      return { ok: false, reason: '待改修队列为空，请先筛选并加入目标舰娘' }
    }
  } else if (scope === 'fleets') {
    candidates = listModernizableShips({
      ships: all,
      category: cat,
      lockedOnly: cfg.lockedTargetsOnly !== false,
      inFleetOnly: true,
      excludeSailing: true,
      excludeDocked: true,
      sortBy: 'fleet',
    })
  } else {
    candidates = listModernizableShips({
      ships: all,
      category: cat,
      lockedOnly: cfg.lockedTargetsOnly !== false,
      inFleetOnly: !autoComposeTarget,
      excludeSailing: true,
      excludeDocked: true,
      sortBy: 'fleet',
    })
  }

  const eligibleTargets = candidates.filter(ship => !ship.sailing && !ship.docked && matchesCategory(ship, cat))
  if (!eligibleTargets.length) {
    return { ok: false, reason: '当前没有符合条件且可立即改修的目标舰娘' }
  }

  const targetIdsSet = new Set(eligibleTargets.map(s => s.id))
  const fodderPool = eligibleFodder({
    ships: all,
    maxFodderLevel: cfg.maxFodderLevel,
    protectSingleCopy: cfg.protectSingleCopy,
    excludeMaruyu: cfg.excludeMaruyu,
    skipEquipped: Boolean(cfg.skipEquippedFodder),
    excludeShipIds: Array.from(targetIdsSet),
  })

  if (!fodderPool.length) {
    return { ok: false, reason: '没有满足安全条件的可消耗素材舰' }
  }

  // Prefer targets already sitting in an idle fleet when auto-compose isn't needed.
  const ordered = eligibleTargets.slice().sort((a, b) => {
    const ia = a.deckId > 0 ? 0 : 1
    const ib = b.deckId > 0 ? 0 : 1
    return ia - ib
  })

  let lastReason = ''
  for (const target of ordered) {
    if (target.deckId <= 0 && !autoComposeTarget) {
      lastReason = `${target.name} 不在编队中（请编入第 1–4 舰队或开启自动编入）`
      continue
    }
    const batch = pickFodderBatch(target, fodderPool, {
      category: cat,
      onlyCategoryFodder: Boolean(cfg.onlyCategoryFodder),
      minBatchSize: cfg.minBatchSize,
    })
    if (!batch.ok) {
      lastReason = batch.reason
      continue
    }
    return {
      ok: true,
      target,
      batch: batch.batch,
      fodderIds: batch.fodderIds,
      predictedGain: batch.predictedGain,
      rawSum: batch.rawSum,
      totalGain: batch.totalGain,
      category: cat,
      needsCompose: target.deckId <= 0,
      workingDeck,
    }
  }

  return { ok: false, reason: lastReason || '没有可匹配的改修方案' }
}

module.exports = {
  MAX_BATCH,
  STAT_DEFS,
  CATEGORIES,
  normalizeCategory,
  expectedGain,
  failureGain,
  inspectShip,
  listAllShips,
  matchesCategory,
  countByCategory,
  filterByQuery,
  listModernizableShips,
  eligibleFodder,
  inGameFodderList,
  pickFodderBatch,
  planNextAction,
}
