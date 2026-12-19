'use strict'

/**
 * "一键应用配队" entry point.
 *
 * The game has no fleet / equipment API, so applying a composition really means
 * replaying recorded drag-and-drop steps.  That part is not implemented yet; the
 * sparkle flow (and later the expedition dispatch) is written against this
 * single entry point so that wiring it up later is a one-file change.
 *
 * Until then, `apply` records the requested composition where the fleet editor
 * can see it and logs exactly what would have been applied.
 */

const { fleetDraft } = require('./fleet-draft')
const { log } = require('./log')
const { settings } = require('./settings')

const BACKUP_KEY = 'sparkleBackup'

function nameOf(composition, resolvers = {}) {
  const ships = (composition && composition.ships) || []
  const shipName = resolvers.shipName || (() => '')
  const names = ships
    .map(id => Number(id) || 0)
    .filter(Boolean)
    .map(id => shipName(id) || `#${id}`)
  return names.length ? names.join(' / ') : '（空）'
}

/**
 * Apply a composition to a deck.
 *
 * @param {number} deckId target deck
 * @param {object} composition `{ ships: number[6], equips: number[][], source }`
 * @param {object} options `{ shipName(id) }` for readable logging
 * @returns {{ok: boolean, deckId: number, pending: boolean}}
 */
function apply(deckId, composition, options = {}) {
  const id = Number(deckId)
  if (!id) return { ok: false, deckId: 0, pending: false, reason: '无效舰队' }
  const entry = {
    ships: (composition && composition.ships ? composition.ships : []).slice(0, 6),
    equips: (composition && composition.equips ? composition.equips : []).slice(0, 6),
    source: (composition && composition.source) || '',
  }
  fleetDraft.setDeck(id, entry)
  const filled = entry.ships.filter(n => Number(n) > 0).length
  const equipCount = entry.equips.reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0)
  log.info(
    `[一键应用配队] 第 ${id} 舰队 ← ${nameOf(entry, options)}` +
      `（${filled} 舰 / ${equipCount} 装备${entry.source ? `，来源：${entry.source}` : ''}）` +
      '　※ 换装点击尚未实现，已记录到编队页',
  )
  return { ok: true, deckId: id, pending: true }
}

/** Is a composition recorded as "the one to restore later"? */
function hasBackup() {
  const data = settings.readData(BACKUP_KEY, {})
  return Boolean(data && typeof data === 'object' && Object.keys(data).length)
}

function saveBackup(deckId, composition) {
  const data = settings.readData(BACKUP_KEY, {}) || {}
  data[Number(deckId)] = {
    ships: (composition.ships || []).slice(),
    equips: (composition.equips || []).map(list => (list || []).slice()),
    source: composition.source || '',
    at: Date.now(),
  }
  settings.writeData(BACKUP_KEY, data)
  return data[Number(deckId)]
}

function takeBackup(deckId) {
  const data = settings.readData(BACKUP_KEY, {}) || {}
  const entry = data[Number(deckId)] || null
  if (entry) {
    delete data[Number(deckId)]
    settings.writeData(BACKUP_KEY, data)
  }
  return entry
}

function peekBackup(deckId) {
  const data = settings.readData(BACKUP_KEY, {}) || {}
  return data[Number(deckId)] || null
}

function clearBackups() {
  settings.writeData(BACKUP_KEY, {})
}

/**
 * Apply a composition (ships + optional equipment) to a deck through the UI flows.
 *
 * Places ships on the 編成 screen first, then mounts equipment on the 改装 screen
 * whenever `composition.equips` has managed slots and `remodel.*` anchors are ready.
 *
 * @param {number} deckId target deck
 * @param {object} composition `{ ships: number[], equips?: Array<Array<number|object>|null>, source?: string }`
 * @param {object} [options] `{ manual?, clearFirst?, applyEquips?, byInstance?, ignoreEmptyWithoutRemove?, equipOptional? }`
 */
async function applyComposition(deckId, composition, options = {}) {
  const id = Number(deckId)
  if (!id) return { ok: false, deckId: 0, reason: '无效舰队' }
  const ships = (composition && Array.isArray(composition.ships) ? composition.ships : []).slice(0, 6)
  const equips = composition && Array.isArray(composition.equips) ? composition.equips : null

  // Both flows put the plan up in the game page themselves — `applyDeck` for the ships, then
  // `applyDeckEquipment` for the loadout — so that every caller of either one gets the short,
  // plan-ordered list, not just this one.
  const formationFlow = require('./formation-flow')
  const shipRes = await formationFlow.applyDeck(id, ships, {
    manual: Boolean(options.manual),
    clearFirst: Boolean(options.clearFirst),
  })
  if (!shipRes.ok) return { ...shipRes, deckId: id, stage: 'formation' }

  const equipPlan = require('./equip-plan')
  if (options.applyEquips === false || !equipPlan.hasManagedEquips(equips)) {
    return { ...shipRes, deckId: id, equipChanged: 0 }
  }

  const remodelFlow = require('./remodel-flow')
  const equipRes = await remodelFlow.applyDeckEquipment(id, equips, {
    manual: Boolean(options.manual),
    repairUniqueHolders: options.repairUniqueHolders === true,
    current: options.current,
    byInstance: Boolean(options.byInstance),
    ignoreEmptyWithoutRemove: Boolean(options.ignoreEmptyWithoutRemove),
  })
  if (!equipRes.ok) {
    if (options.equipOptional && !equipRes.repairBlocked) {
      log.warn(`[一键应用配队] 第 ${id} 舰队舰娘已编成，但自动换装跳过：${equipRes.reason}`)
      return {
        ...shipRes,
        deckId: id,
        equipChanged: 0,
        equipSkipped: true,
        equipReason: equipRes.reason,
      }
    }
    return { ...equipRes, deckId: id, placed: shipRes.placed, stage: 'remodel' }
  }
  return {
    ok: true,
    deckId: id,
    placed: shipRes.placed,
    equipChanged: equipRes.changed || 0,
    warnings: equipRes.warnings || [],
    home: equipRes.home && !equipRes.skipped ? equipRes.home : shipRes.home,
  }
}

module.exports = {
  apply,
  applyComposition,
  nameOf,
  hasBackup,
  saveBackup,
  takeBackup,
  peekBackup,
  clearBackups,
  BACKUP_KEY,
}
