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

module.exports = { apply, nameOf, hasBackup, saveBackup, takeBackup, peekBackup, clearBackups, BACKUP_KEY }
