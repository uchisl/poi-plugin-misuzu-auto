'use strict'

/**
 * 能動分岐 coordinates + cell-to-letter lookup for the regular maps.
 *
 * The client announces a branch (`api_select_route`) with cell numbers, never with node letters
 * or screen coordinates.  To click the direction a plan asks for we need both:
 *
 *   - cell -> node letter: poi's live `fcd.map[map].route[cell] = [from, to]` when available,
 *     falling back to the embedded KC3 edges table (same `[from, to]` shape, built from the same
 *     game data).  `cell` is the `api_no` the fleet arrived on; `api_select_cells` are the
 *     outgoing cell ids, so `route[cell][1]` is the node the fleet stands on and
 *     `route[choice][1]` is the node each direction leads to.
 *   - (map, from letter, to letter) -> click point: the centre of the destination node's icon on
 *     the 1200x720 game canvas (same convention as kcauto's `MapNode.select` and the tap
 *     coordinates used elsewhere in this plugin).
 *
 * Data lives in `data/branch-coords.json` (7 maps / 12 branch nodes / 24 options).  Only the maps
 * that actually carry a branch are included.  Never throws: a missing map or unknown cell just
 * means "no automatic direction", and the caller falls back to the manual `sortie.branch` points.
 */

const DATA = require('./data/branch-coords.json')

/** "5-6-2" / "World 5-6" / "5-6" -> "5-6" */
function baseMap(mapId) {
  const id = String(mapId == null ? '' : mapId).trim().replace(/^World\s+/i, '')
  const match = /^(\d+)-(\d+)/.exec(id)
  return match ? match[1] + '-' + match[2] : id
}

function cellNumber(cell) {
  const id = Number(cell)
  return Number.isInteger(id) && id > 0 ? id : 0
}

/**
 * Which node letter does a cell id stand for?
 *
 * @param {string} mapId any map id, e.g. "4-5", "5-6-2"
 * @param {number} cell api_no / api_select_cells entry
 * @param {object} [fcd] poi's `fcd.map` store
 * @returns {string} upper-case letter or '' when unknown
 */
function letterAt(mapId, cell, fcd) {
  const base = baseMap(mapId)
  const data = DATA.maps && DATA.maps[base]
  if (!data) return ''
  const id = cellNumber(cell)
  if (!id) return ''

  // Live poi map data wins: it matches the client the player is actually running.
  const full = String(mapId == null ? '' : mapId).trim()
  for (const key of [full, base]) {
    const route = fcd && fcd[key] && fcd[key].route && fcd[key].route[id]
    if (Array.isArray(route) && typeof route[1] === 'string' && route[1].trim()) {
      return route[1].trim().toUpperCase()
    }
  }
  const edge = data.edges && data.edges[String(id)]
  if (Array.isArray(edge) && typeof edge[1] === 'string' && edge[1].trim()) {
    return edge[1].trim().toUpperCase()
  }
  return ''
}

/** The directions a branch node offers, e.g. ["B", "D"], or [] when it is not a branch node. */
function branchOptions(mapId, from) {
  const data = DATA.maps && DATA.maps[baseMap(mapId)]
  const options = data && data.branches && data.branches[String(from || '').toUpperCase()]
  return Array.isArray(options) ? options.slice() : []
}

/** Does this map carry any 能動分岐 at all? */
function hasBranches(mapId) {
  const data = DATA.maps && DATA.maps[baseMap(mapId)]
  return Boolean(data && data.branches && Object.keys(data.branches).length)
}

/** Normalise a routeChoices map ({ A: "d" } -> { A: "D" }), dropping unusable entries. */
function normalizeRouteChoices(routeChoices) {
  const out = {}
  if (!routeChoices || typeof routeChoices !== 'object' || Array.isArray(routeChoices)) return out
  for (const [from, to] of Object.entries(routeChoices)) {
    const key = String(from == null ? '' : from).trim().toUpperCase()
    const value = typeof to === 'string' ? to.trim().toUpperCase() : ''
    if (key && value) out[key] = value
  }
  return out
}

/** The click point of the target node icon for from -> to, or null when that is not a branch. */
function branchSpot(mapId, from, to) {
  const data = DATA.maps && DATA.maps[baseMap(mapId)]
  if (!data) return null
  const src = String(from || '').toUpperCase()
  const dst = String(to || '').toUpperCase()
  if (!branchOptions(mapId, src).includes(dst)) return null
  const spot = data.nodes && data.nodes[dst]
  if (!Array.isArray(spot) || spot.length < 2) return null
  const x = Number(spot[0])
  const y = Number(spot[1])
  const canvas = DATA.canvas || { width: 1200, height: 720 }
  if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || x >= canvas.width || y <= 0 || y >= canvas.height) return null
  return { x, y, from: src, to: dst }
}

/**
 * Resolve the press a planned route asks for at the branch the fleet is standing on.
 *
 * @param {object} input
 * @param {string} input.map map id ("4-5", "5-6-2", ...)
 * @param {number} input.cell the cell reported for the branch point (api_no)
 * @param {number[]} [input.choices] the cells the client offered (api_select_cells)
 * @param {object} [input.routeChoices] the plan's route choices, e.g. { A: "D" }
 * @param {object} [input.fcd] poi's `fcd.map` store
 * @returns {{ok: true, cell: number, x: number, y: number, from: string, to: string, offered: string[]}
 *          | {ok: false, reason: string}}
 */
function routePick(input) {
  const { map, cell, choices, routeChoices, fcd } = input || {}
  const base = baseMap(map)
  const data = DATA.maps && DATA.maps[base]
  if (!data) return { ok: false, reason: `${base || '未知海域'} 没有能动分歧坐标数据` }
  const route = normalizeRouteChoices(routeChoices)
  if (!Object.keys(route).length) return { ok: false, reason: '方案没有指定分歧路线' }
  const id = cellNumber(cell)
  const from = id ? letterAt(base, id, fcd) : ''
  if (!from) return { ok: false, reason: `无法识别 cell ${cell == null ? '?' : cell} 对应的节点` }
  const to = route[from]
  if (!to) return { ok: false, reason: `方案的分歧路线里没有节点 ${from}` }
  const spot = branchSpot(base, from, to)
  if (!spot) return { ok: false, reason: `${base} 节点 ${from} 没有通往 ${to} 的分支` }

  // If the client's offered cells resolve to letters, the target must be one of them; otherwise
  // the plan and the live screen disagree (wrong map/node mapping) and a blind press would pick
  // the wrong road.  Unresolvable offers are not treated as a mismatch (an old edges table may
  // miss a cell, while the target coordinate is still unambiguous from the topology).
  const offered = (Array.isArray(choices) ? choices : [])
    .map(c => letterAt(base, c, fcd))
    .filter(Boolean)
  if (offered.length && !offered.includes(to)) {
    return { ok: false, reason: `${from} 现场可选 ${offered.join('/')}，不含方案目标 ${to}` }
  }
  return { ok: true, cell: id, x: spot.x, y: spot.y, from, to, offered }
}

module.exports = {
  DATA,
  baseMap,
  letterAt,
  branchOptions,
  hasBranches,
  normalizeRouteChoices,
  branchSpot,
  routePick,
}
