'use strict'

/**
 * Watch battle results for a ship the player is farming.
 *
 * The drop is reported by the client itself: `api_req_sortie/battleresult` carries an `api_get_ship`
 * object with the new ship's `api_ship_id` and `api_name` when something dropped.  That makes this a
 * data problem, not a vision problem — no screenshot, no template, no guessing from a "GET" label.
 *
 * The player types one or more names into the panel; a name matches when the dropped ship's name
 * *contains* it, so `初霜` finds 初霜改 and 初霜改二 as well.  That is what someone farming a ship
 * wants: any form of it counts.  Matching is exact-substring rather than fuzzy on purpose — a false
 * positive stops the farm and is worse than a false negative, which only costs another run.
 */

const poi = require('./poi')
const log = require('./log').log

/** Names the player is farming, normalised. */
let wanted = []
/** What has dropped so far this session, newest last. */
const seen = []
/** Set when a wanted ship has dropped; the sortie flow checks it and retreats. */
let hit = null
let installed = false

/**
 * Normalise a ship name for comparison.
 *
 * Full-width and half-width characters are mixed freely in ship names, and the client reports the
 * name with the kai suffix attached.  Lowercasing and dropping spaces is enough: the comparison is a
 * substring test, so the suffix does not need removing.
 *
 * @param {string} name
 * @returns {string}
 */
function normalise(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\s+/g, '')
}

/**
 * Set the names to watch for.
 *
 * @param {string|string[]} names one name, or a list, or a comma/space separated string
 * @returns {string[]} the parsed list
 */
function setTargets(names) {
  const list = Array.isArray(names) ? names : String(names || '').split(/[,，、\s]+/)
  wanted = list.map(normalise).filter(Boolean)
  hit = null
  if (wanted.length) log.info(`掉落识别：等待 ${wanted.join('、')}`)
  return wanted.slice()
}

/** What is being watched for. */
function targets() {
  return wanted.slice()
}

/**
 * Did any of the watched names drop?
 *
 * @returns {{name: string, id: number, run: number, at: number}|null}
 */
function dropHit() {
  return hit ? { ...hit } : null
}

/** Forget the current hit, so the next run can find another one. */
function clearHit() {
  hit = null
}

/** Everything that has dropped since the targets were set, for the panel to show. */
function drops() {
  return seen.slice()
}

/**
 * Does this dropped name match anything the player wants?
 *
 * @param {string} name
 * @returns {string|null} the target that matched
 */
function matchedTarget(name) {
  const haystack = normalise(name)
  if (!haystack) return null
  return wanted.find(needle => haystack.includes(needle)) || null
}

/**
 * Read one battle result packet.
 *
 * Exported so it can be tested without a client: the shape is the whole contract.
 *
 * @param {object} body the packet body
 * @returns {{dropped: {id: number, name: string}|null, matched: string|null}}
 */
function readResult(body) {
  const packet = body || {}

  // Measured on this client, 23:15:52, from a real drop:
  //
  //   "api_get_ship": {
  //     "api_ship_id": 43,
  //     "api_ship_type": "駆逐艦",
  //     "api_ship_name": "時雨",          ← the name lives here
  //     "api_ship_getmes": "..."
  //   }
  //
  // So the field is `api_ship_name`, not `api_name`.  Reading `api_name` returned undefined for every
  // battle, `readResult` reported "no drop", and the farm ran on for hours after the ship was in the
  // dock.  Note also that a top-level `api_ship_id` is an *array* (our own fleet's ids), so it is only
  // trusted inside `api_get_ship`.
  const nested = packet.api_get_ship
  let id = 0
  let name = ''

  if (nested && typeof nested === 'object') {
    id = Number(nested.api_ship_id) || 0
    // both spellings, in case another client version uses the shorter one
    name = String(nested.api_ship_name || nested.api_name || '').trim()
  }
  if (!name) {
    // A flat form, for completeness: the drop reported at the top level.  Only a string or a nested
    // object is accepted — an array is our own fleet, never a drop.
    const flat = packet.api_ship_name
    if (typeof flat === 'string') name = flat.trim()
    else if (flat && typeof flat === 'object' && !Array.isArray(flat)) {
      name = String(flat.api_ship_name || flat.api_name || '').trim()
      if (!id) id = Number(flat.api_ship_id) || 0
    }
  }

  if (!name) return { dropped: null, matched: null }
  return { dropped: { id, name }, matched: matchedTarget(name) }
}

/**
 * Start listening.  Safe to call more than once.
 */
function install() {
  if (installed) return
  installed = true

  // The roster as it was before the fight, per result.  Used only when the packet carries no field we
  // recognise — see below.
  let rosterBefore = null

  poi.onResponse(detail => {
    const path = String((detail && detail.path) || '')
    if (!path.endsWith('battleresult')) return
    if (!wanted.length) return

    const body = (detail && detail.body) || {}
    const result = readResult(body)

    if (!result.dropped) {
      // Nothing recognisable in the packet.  Do not give up on the drop: compare the roster against a
      // snapshot taken before this fight, and treat a new ship as the drop.  This is the fallback that
      // keeps the feature working when the packet's field names change, which is exactly what happened
      // once already — the farm ran for hours after the ship was in the dock.
      const found = newShipSince(rosterBefore)
      if (found) {
        const matched = matchedTarget(found.name)
        seen.push({ id: found.id, name: found.name, at: Date.now(), matched, via: 'roster' })
        if (seen.length > 50) seen.shift()
        if (matched) {
          hit = { name: found.name, id: found.id, target: matched, at: Date.now() }
          log.info(`掉落识别：捞到「${found.name}」（目标 ${matched}，按舰娘名单变化判断），本场战斗后停止出击`)
        }
        return
      }
      if (!install.reported) {
        install.reported = true
        log.info(`战斗结果里没有掉落字段（键：${Object.keys(body).join(',')}）`)
      }
      return
    }

    seen.push({ ...result.dropped, at: Date.now(), matched: result.matched })
    if (seen.length > 50) seen.shift()
    if (!result.matched) {
      log.debug(`掉落：${result.dropped.name}（不是目标）`)
      return
    }
    // one line the player can act on, and a reason for the sortie loop to stop after this node
    hit = { name: result.dropped.name, id: result.dropped.id, target: result.matched, at: Date.now() }
    log.info(`掉落识别：捞到「${result.dropped.name}」（目标 ${result.matched}），本场战斗后停止出击`)
  })

  // Snapshot the roster *before* each fight.  Taken after the result it would already contain the drop
  // and the diff below would always be empty — the fallback would never fire, which is worse than not
  // having it, because it looks like it is working.
  poi.onResponse(detail => {
    const path = String((detail && detail.path) || '')
    // a new node, a new fight: either is early enough, and both arrive before `battleresult`
    if (!/api_req_map\/(start|next)$/.test(path) && !/battle$/.test(path)) return
    rosterBefore = rosterIds()
  })
  // and keep one from now, in case the first result arrives before any battle packet
  rosterBefore = rosterIds()
}

/** Every owned ship's `{id, name}`, keyed by roster id. */
function rosterIds() {
  const ships = poi.getShips() || {}
  // `info.ships` carries stats, not names: the name lives in the master table, keyed by `api_ship_id`.
  // Reading `api_name` off the roster entry therefore returned nothing, and the fallback could never
  // match — it would have found a new id and then discarded it for having no name.
  const master = poi.getStore('const.$ships') || {}
  const out = new Map()
  for (const key of Object.keys(ships)) {
    const ship = ships[key]
    if (!ship) continue
    const id = Number(ship.api_id) || Number(key) || 0
    if (!id) continue
    const masterId = Number(ship.api_ship_id) || 0
    const entry = masterId ? master[masterId] || master[String(masterId)] : null
    const name = String((entry && entry.api_name) || ship.api_name || '').trim()
    out.set(id, { id, name })
  }
  return out
}

/**
 * A ship that appeared since the snapshot.
 *
 * Only used as a fallback for a packet we cannot read, so it errs towards silence: it needs exactly one
 * new id, because a port refetch can also add ships for other reasons (a quest reward, a remodel) and
 * guessing there would stop a farm for no reason.
 *
 * @param {Map<number, {id: number, name: string}>|null} before
 * @returns {{id: number, name: string}|null}
 */
function newShipSince(before) {
  if (!before) return null
  const now = rosterIds()
  const added = []
  for (const [id, ship] of now) {
    if (!before.has(id)) added.push(ship)
  }
  if (added.length !== 1) return null
  // the name is the only thing we have to match on; the master store is what carries it
  if (!added[0].name) return null
  return added[0]
}

module.exports = {
  setTargets,
  targets,
  dropHit,
  clearHit,
  drops,
  matchedTarget,
  readResult,
  normalise,
  install,
}
