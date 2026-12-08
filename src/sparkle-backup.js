'use strict'

/**
 * Record the deck before sparkling and put it back afterwards.
 *
 * Grinding needs the target in the flagship slot with a throwaway escort behind it, which means
 * overwriting the deck.  Without this, a sparkle session would leave the fleet in whatever state
 * the last run left it — measured: a six-ship 4th fleet came out as one ship.
 *
 * The snapshot is taken from the client at the start and restored at the end.  It is held in
 * memory as well as written to `apply-fleet`'s backup store, so a crash mid-session still leaves
 * something to recover from by hand.
 */

const applyFleet = require('./apply-fleet')
const domain = require('./domain')
const formationFlow = require('./formation-flow')
const { log } = require('./log')

/**
 * Read a deck as a composition that can be written back.
 *
 * Equipment is read too: 編成 alone would restore the ships and silently strip whatever they were
 * carrying, which for an expedition fleet is worse than not restoring at all.
 *
 * @param {number} deckId
 * @returns {{deckId: number, ships: number[], equips: Array<Array<number>>, source: string}|null}
 */
function snapshot(deckId) {
  const deck = domain.getDeck(Number(deckId))
  if (!deck || !Array.isArray(deck.api_ship)) return null
  // The client marks an empty slot with -1, not 0.  `Number(id) || 0` keeps the -1 (it is truthy),
  // and a recovery that writes -1 back asks for a ship with that id — which does not exist, so the
  // whole restore failed with「列表顺序与假设差别过大」after a session that had emptied three slots.
  const ships = deck.api_ship.map(id => {
    const n = Number(id)
    return Number.isFinite(n) && n > 0 ? n : 0
  })
  // poi keeps each ship's equipment at info.ships, keyed by roster id
  const roster = require('./poi').getShips() || {}
  const perShip = ships.map(id => {
    if (!id) return []
    const ship = roster[id] || roster[String(id)]
    if (!ship || !Array.isArray(ship.api_slot)) return []
    const slots = ship.api_slot.map(slot => Number(slot) || 0).filter(Boolean)
    if (Number(ship.api_slot_ex)) slots.push(Number(ship.api_slot_ex))
    return slots
  })
  return {
    deckId: Number(deckId),
    ships,
    equips: perShip,
    source: `刷闪前备份 第 ${deckId} 舰队`,
    at: Date.now(),
  }
}

/**
 * Put a recorded composition back.
 *
 * @param {object} backup the result of `snapshot`
 * @param {{manual?: boolean}} [options]
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function restore(backup, options = {}) {
  if (!backup || !Array.isArray(backup.ships) || !backup.ships.length) {
    return { ok: false, reason: '没有可恢复的编队记录' }
  }
  // the deck may hold empty slots; writing zeros is what `applyDeck` uses to mean "leave empty"
  const ships = backup.ships.slice(0, 6)
  while (ships.length < 6) ships.push(0)
  log.info(`恢复第 ${backup.deckId} 舰队：${ships.filter(Boolean).length} 艘`)
  const result = await formationFlow.applyDeck(backup.deckId, ships, {
    manual: Boolean(options.manual),
    clearFirst: true,
  })
  if (!result.ok) return { ok: false, reason: result.reason }
  if (Array.isArray(backup.equips) && backup.equips.some(list => Array.isArray(list) && list.length)) {
    const remodelFlow = require('./remodel-flow')
    if (remodelFlow.readiness({ deckId: backup.deckId }).ok) {
      const equipRes = await remodelFlow
        .applyDeckEquipment(backup.deckId, backup.equips, {
          manual: Boolean(options.manual),
          byInstance: true,
          ignoreEmptyWithoutRemove: true,
        })
        .catch(err => ({ ok: false, reason: err.message }))
      if (!equipRes.ok) log.warn(`恢复第 ${backup.deckId} 舰队装备失败：${equipRes.reason}`)
    }
  }
  return { ok: true, placed: result.placed }
}

module.exports = { snapshot, restore }
