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
  // `api_get_ship` is absent when nothing dropped, and sometimes present with a null value
  const ship = packet.api_get_ship
  if (!ship || typeof ship !== 'object') return { dropped: null, matched: null }
  const name = String(ship.api_name || '').trim()
  const id = Number(ship.api_ship_id) || 0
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
    const result = readResult((detail && detail.body) || {})
    if (!result.dropped) return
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
