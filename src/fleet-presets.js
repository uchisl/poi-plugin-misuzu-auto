'use strict'

/**
 * Import / export for saved fleet presets.
 *
 * A preset references ships by roster id and equipment by master id, both of
 * which are account specific.  The export therefore carries the *names* next to
 * the ids: importing on another account (or after a roster change) falls back to
 * matching by name, and anything that cannot be resolved is reported instead of
 * silently producing an empty slot.
 *
 * Pure logic — resolvers are injected so this is testable without poi.
 */

const FORMAT = 'poi-plugin-kan-auto/fleet-presets'
const VERSION = 1

/**
 * @param {object} presets internal presets `{ name: { fleetId, ships, equips } }`
 * @param {object} deps `{ shipName(id), equipName(masterId) }`
 */
function toExport(presets, deps = {}) {
  const shipName = deps.shipName || (() => '')
  const equipName = deps.equipName || (() => '')
  const out = {}
  for (const name of Object.keys(presets || {})) {
    const entry = presets[name] || {}
    out[name] = {
      fleetId: Number(entry.fleetId) || 1,
      ships: (entry.ships || []).map(id => {
        const n = Number(id) || 0
        return n ? { id: n, name: shipName(n) || '' } : null
      }),
      equips: (entry.equips || []).map(list =>
        (list || [])
          .map(id => {
            const n = Number(id) || 0
            return n ? { masterId: n, name: equipName(n) || '' } : null
          })
          .filter(Boolean),
      ),
    }
  }
  return JSON.stringify(
    { type: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), presets: out },
    null,
    2,
  )
}

/** Accepts either the exported format or a bare `{ name: preset }` map. */
function parse(text) {
  const raw = String(text || '').trim()
  if (!raw) throw new Error('内容为空')
  let data
  try {
    data = JSON.parse(raw)
  } catch (err) {
    throw new Error(`不是合法的 JSON：${err.message}`)
  }
  let presets = null
  if (data && typeof data === 'object' && data.type === FORMAT) {
    presets = data.presets
  } else if (data && typeof data === 'object' && data.presets && typeof data.presets === 'object') {
    presets = data.presets
  } else if (data && typeof data === 'object') {
    presets = data
  }
  if (!presets || typeof presets !== 'object') throw new Error('找不到方案数据')

  const out = {}
  for (const name of Object.keys(presets)) {
    const entry = presets[name]
    if (!entry || typeof entry !== 'object') continue
    out[name] = {
      fleetId: Number(entry.fleetId) || 1,
      ships: Array.isArray(entry.ships) ? entry.ships : [],
      equips: Array.isArray(entry.equips) ? entry.equips : [],
    }
  }
  if (!Object.keys(out).length) throw new Error('方案数据为空')
  return out
}

/**
 * Resolve the imported entries against the current account.
 *
 * @param {object} parsed output of `parse`
 * @param {object} deps
 *   `{ shipById(id), shipByName(name), equipByMasterId(id), equipByName(name) }`
 * @returns {{presets: object, stats: {ships: number, shipsMissing: number,
 *            equips: number, equipsMissing: number, presets: number}}}
 */
function resolve(parsed, deps = {}) {
  const shipById = deps.shipById || (() => null)
  const shipByName = deps.shipByName || (() => null)
  const equipByMasterId = deps.equipByMasterId || (() => null)
  const equipByName = deps.equipByName || (() => null)

  const stats = { ships: 0, shipsMissing: 0, equips: 0, equipsMissing: 0, presets: 0 }
  const presets = {}

  for (const name of Object.keys(parsed)) {
    const entry = parsed[name]
    const slots = new Array(6).fill(0)
    const equips = Array.from({ length: 6 }, () => [])

    ;(entry.ships || []).forEach((item, index) => {
      if (index >= 6) return
      let ship = null
      if (item && typeof item === 'object') {
        ship = shipById(Number(item.id)) || (item.name ? shipByName(String(item.name)) : null)
      } else if (item) {
        // legacy: bare roster id
        ship = shipById(Number(item))
      }
      if (ship) {
        slots[index] = Number(ship.id)
        stats.ships += 1
      } else if (item) {
        stats.shipsMissing += 1
      }
    })

    ;(entry.equips || []).forEach((list, shipIndex) => {
      if (shipIndex >= 6 || !Array.isArray(list)) return
      for (const item of list) {
        let equip = null
        if (item && typeof item === 'object') {
          equip = equipByMasterId(Number(item.masterId)) || (item.name ? equipByName(String(item.name)) : null)
        } else if (item) {
          equip = equipByMasterId(Number(item))
        }
        if (equip) {
          equips[shipIndex].push(Number(equip.masterId))
          stats.equips += 1
        } else if (item) {
          stats.equipsMissing += 1
        }
      }
    })

    presets[name] = { fleetId: entry.fleetId, ships: slots, equips }
    stats.presets += 1
  }

  return { presets, stats }
}

/** Merge imported presets, renaming on collision so nothing is overwritten. */
function merge(existing, incoming) {
  const out = { ...(existing || {}) }
  for (const name of Object.keys(incoming || {})) {
    let key = name
    let n = 2
    while (key in out) {
      key = `${name} (${n})`
      n += 1
    }
    out[key] = incoming[name]
  }
  return out
}

module.exports = { FORMAT, VERSION, toExport, parse, resolve, merge }
