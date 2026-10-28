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

  // The drop is reported in one of two shapes, depending on the client version and on whether the
  // battle was a normal or a combined one:
  //
  //   api_get_ship: { api_ship_id, api_name }   — the object form
  //   api_ship_id + api_ship_name               — the flat form
  //
  // Only the first was read.  When this client sent the second, the watcher saw "no drop" for every
  // battle: the log said 等待 johnston forever while the ship was already in the dock.  Both shapes are
  // accepted rather than guessing which one this client uses.
  const nested = packet.api_get_ship
  let id = 0
  let name = ''

  if (nested && typeof nested === 'object') {
    id = Number(nested.api_ship_id) || 0
    name = String(nested.api_name || '').trim()
  }
  if (!name) {
    // the flat form; api_ship_name may also arrive as an object with the name inside
    const flat = packet.api_ship_name
    name =
      typeof flat === 'string'
        ? flat.trim()
        : String((flat && (flat.api_name || flat.name)) || '').trim()
    if (!id) id = Number(packet.api_ship_id) || 0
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
  poi.onResponse(detail => {
    const path = String((detail && detail.path) || '')
    if (!path.endsWith('battleresult')) return
    if (!wanted.length) return
    const body = (detail && detail.body) || {}
    const result = readResult(body)
    if (!result.dropped) {
      // Say something the first time a result arrives with no recognisable drop, listing the keys so a
      // renamed field shows up in the log instead of as a farm that quietly never stops.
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
