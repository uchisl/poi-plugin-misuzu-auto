'use strict'

/**
 * Bridge to the `poi-plugin-ezexped` plugin.
 *
 * ezexped already encodes every expedition's success and great-success
 * requirements as data (`exped-reqs/world-*.es`, `great-success.es`), including
 * the letter coded ones (A1-A6, B1-B6, D1-D3, E1, E2) that the in-game API only
 * exposes as numeric ids 100+.
 *
 * Rather than duplicating (and slowly drifting from) that table, this plugin
 * reads ezexped's requirement objects directly and evaluates them against the
 * current fleet.  Everything degrades gracefully: when ezexped is missing or its
 * internals change shape, `available()` reports false and callers fall back to
 * the plugin's own rules.
 *
 * Requirement shape (produced by ezexped's `mk.*` helpers):
 *   { type: 'FSLevel', level: 40 }
 *   { type: 'ShipCount', count: 5 }
 *   { type: 'LevelSum', level: 200 }
 *   { type: 'AnyFleetCompo', compos: [{ CL: 1, DDorDE: 2 }, ...] }
 *   { type: 'FleetCompo', compos: {...} }
 *   { type: 'TotalFirepower', firepower: 300 }
 *   { type: 'TotalAntiAir', antiAir: 200 }
 *   { type: 'TotalAsw', asw: 200 }
 *   { type: 'TotalLos', los: 120 }
 *   { type: 'Morale', value: 28 }
 *   { type: 'DrumCount', count: 5 }
 *   { type: 'DrumCarrierCount', count: 3 }
 *   { type: 'GSRateNorm' } / { type: 'GSRateDrum', ... } / { type: 'GSRateFlag' }
 *   { type: 'AllSparkled' } / { type: 'GSHigherLevel' }
 */

const { log } = require('./log')

const PLUGIN_NAME = 'poi-plugin-ezexped'

/** Ship type abbreviations used by ezexped's composition rules. */
const STYPE_BY_ABBR = {
  DE: [1],
  DD: [2],
  CL: [3],
  CLT: [4],
  CA: [5],
  CAV: [6],
  CVL: [7],
  BB: [8, 9],
  FBB: [8],
  BBV: [10],
  CV: [11],
  CVB: [18],
  SS: [13],
  SSV: [14],
  AV: [16],
  LHA: [17],
  CT: [21],
  AO: [15],
  AS: [20],
  AR: [19],
}
/**
 * Pseudo types ezexped defines in `estype.es` beyond a single api_stype.
 *
 * `CVLike` / `SSLike` are the ones that bit expedition 35 (`CVLike:2, CA:1,
 * DD:1`): with `CVLike` unresolved the solver had no eligible carrier, so it
 * dropped the composition option and filled all six slots with destroyers.
 * Keep every member here in api_stype terms — the same numbers `stypes.json`
 * uses — so both the requirement check and the solver accept them.
 */
const COMPOSITE = {
  DDorDE: [2, 1],
  DDorCL: [2, 3],
  CVorCVL: [11, 7, 18],
  CVLike: [11, 7, 16, 18], // CV, CVL, AV, CVB — ezexped's CVLike
  SSLike: [13, 14], // SS, SSV — ezexped's SSLike
}

let cache = null
let failure = null

function pluginBase() {
  const root = typeof window !== 'undefined' ? window.PLUGIN_PATH : null
  if (!root) return null
  return `${root}\\node_modules\\${PLUGIN_NAME}`
}

function installed() {
  // eslint-disable-next-line global-require
  const fs = require('fs')
  const base = pluginBase()
  if (!base) return false
  try {
    return fs.existsSync(`${base}\\package.json`)
  } catch (_) {
    return false
  }
}

function version() {
  try {
    // eslint-disable-next-line global-require
    const fs = require('fs')
    const base = pluginBase()
    if (!base) return null
    return JSON.parse(fs.readFileSync(`${base}\\package.json`, 'utf8')).version
  } catch (_) {
    return null
  }
}

/** Load ezexped's requirement table (cached). */
function requirements() {
  if (cache) return cache
  if (failure) return null
  if (!installed()) {
    failure = '未安装 poi-plugin-ezexped'
    log.info('未检测到 poi-plugin-ezexped，使用插件内置的远征规则')
    return null
  }
  try {
    // poi installs a babel require hook, so the plugin's ES sources load here
    // eslint-disable-next-line global-require
    const mod = require(`${pluginBase()}\\exped-reqs\\index.es`)
    const table = mod && (mod.expedReqs || (mod.default && mod.default.expedReqs))
    if (!table || typeof table !== 'object') throw new Error('expedReqs 结构不符合预期')
    cache = table
    log.info(`已接入 poi-plugin-ezexped v${version()}：${Object.keys(table).length} 条远征需求`)
    return cache
  } catch (err) {
    failure = err && err.message ? err.message : String(err)
    log.warn(`接入 poi-plugin-ezexped 失败（${failure}），使用内置规则`)
    return null
  }
}

function available() {
  return Boolean(requirements())
}

/** Requirements for one expedition id, unwrapped from ezexped's `{ereq}` structs. */
function forExpedition(missionId) {
  const table = requirements()
  if (!table) return null
  const entry = table[String(missionId)] || table[missionId]
  if (!entry) return null
  const unwrap = list => (Array.isArray(list) ? list.map(item => (item && item.ereq ? item.ereq : item)) : [])
  return {
    id: entry.id,
    norm: unwrap(entry.norm),
    gs: unwrap(entry.gs),
    hasResupply: Boolean(entry.resupply),
    hasDlc: Boolean(entry.dlc),
  }
}

/** Identify which great-success family an expedition belongs to. */
function greatSuccessFamily(missionId) {
  const entry = forExpedition(missionId)
  if (!entry) return null
  for (const req of entry.gs) {
    if (req.type === 'GSRateDrum') return 'drum'
    if (req.type === 'GSRateFlag') return 'flagship'
    if (req.type === 'GSRateNorm') return 'normal'
  }
  return null
}

/**
 * Drum targets for the great-success bonus.
 *
 * `GSRateDrum` carries the bonus threshold as `{ min, max }` — `min` is how many
 * ships must carry a drum, `max` is the total drum count.  `DrumCount` in the
 * same list is the *success* requirement, which is what the game needs just to
 * succeed, so the great-success target is the larger of the two.
 */
function drumTargets(missionId) {
  const entry = forExpedition(missionId)
  if (!entry) return null
  let carriers = 0
  let drums = 0
  let sawDrumRule = false
  for (const req of entry.gs) {
    if (req.type === 'GSRateDrum') {
      sawDrumRule = true
      carriers = Math.max(carriers, Number(req.min) || 0)
      drums = Math.max(drums, Number(req.max) || 0)
    }
    if (req.type === 'DrumCarrierCount') carriers = Math.max(carriers, Number(req.count) || 0)
    if (req.type === 'DrumCount') drums = Math.max(drums, Number(req.count) || 0)
  }
  if (!sawDrumRule && !drums && !carriers) return null
  return { ships: carriers, drums }
}

/** Success-stage drum requirement (independent of great success). */
function successDrumTargets(missionId) {
  const entry = forExpedition(missionId)
  if (!entry) return null
  let carriers = 0
  let drums = 0
  for (const req of entry.norm) {
    if (req.type === 'DrumCarrierCount') carriers = Math.max(carriers, Number(req.count) || 0)
    if (req.type === 'DrumCount') drums = Math.max(drums, Number(req.count) || 0)
  }
  if (!carriers && !drums) return null
  return { ships: carriers, drums }
}

module.exports = {
  PLUGIN_NAME,
  STYPE_BY_ABBR,
  COMPOSITE,
  installed,
  version,
  available,
  requirements,
  forExpedition,
  greatSuccessFamily,
  drumTargets,
  successDrumTargets,
  failureReason: () => failure,
}
