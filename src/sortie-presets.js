'use strict'

/**
 * Saved sortie configurations: store / load / export / import.
 *
 * A preset captures the **entire** `sortie` settings block — world, map, fleet,
 * rotation, formation, node plan, branch points, drop targets, morale, retreat
 * rules, every parameter.  Loading a preset replaces the current sortie settings
 * wholesale, so a player can keep one configuration per map and switch between
 * them with a single click instead of re-entering a dozen fields.
 *
 * The export format carries a human-readable summary alongside the raw data, so
 * an exported file is self-documenting without needing to load it back.
 */

const FORMAT = 'poi-plugin-kan-auto/sortie-presets'
const VERSION = 1

/**
 * Build a one-line description of a sortie config, for the preset list and export.
 *
 * @param {object} sortie the sortie settings block
 * @returns {string}
 */
function describe(sortie) {
  if (!sortie || typeof sortie !== 'object') return ''
  const world = Number(sortie.world) || 1
  const mapIndex = Number(sortie.mapIndex) || 0
  const mapId = sortie.mapId || `${world}-${mapIndex + 1}`
  const fleet = Number(sortie.fleet) || 1
  const runs = Number(sortie.runs) || 0
  const moraleMin = Number(sortie.moraleMin) || 0
  const formationNames = ['', '単縦', '複縦', '輪形', '梯形', '単横']
  const nodes = Array.isArray(sortie.nodes) ? sortie.nodes : []
  const formations = nodes.map(node => formationNames[node?.formation] || formationNames[1])
  const formation = new Set(formations).size > 1 ? '逐点阵型' : formations[0] || formationNames[1]
  const dropTargets = sortie.dropTargets ? ` · 捞:${sortie.dropTargets}` : ''
  const retreat = Number(sortie.retreatAfterNode) > 0 ? ` · ${sortie.retreatAfterNode}场撤退` : ''
  const boss = sortie.bossStop || {}
  const bossRank = String(boss.rank || 'off').toLowerCase()
  const bossLabel =
    bossRank === 'arrive' ? '到达' : ['s', 'a', 'b'].includes(bossRank) ? `${bossRank.toUpperCase()}胜` : ''
  const bossStop = bossLabel ? ` · Boss${bossLabel}×${Math.max(1, Number(boss.count) || 1)}` : ''
  const rotation = Array.isArray(sortie.rotation) && sortie.rotation.length
    ? ` · 轮换${sortie.rotation.length}条`
    : ''
  const branch = sortie.branch && sortie.branch.enabled ? ' · 能動分歧' : ''
  const farm = sortie.autoResupply === false ? '' : ' · 自动补给'
  const smokeNodes = (Array.isArray(sortie.nodes) ? sortie.nodes : [])
    .map((entry, index) => (entry && entry.smoke === true ? index + 1 : 0))
    .filter(Boolean)
  const smoke = smokeNodes.length ? ` · 拉烟${smokeNodes.join('/')}` : ''
  return `${mapId} · 第${fleet}队 · ${formation}` +
    ` · ${runs || '∞'}次 · 士气≥${moraleMin}${dropTargets}${retreat}${bossStop}${rotation}${branch}${farm}${smoke}`
}

/**
 * Serialise presets to an export string.
 *
 * @param {object} presets `{ name: sortieConfig }`
 * @returns {string} JSON
 */
function toExport(presets) {
  const out = {}
  for (const name of Object.keys(presets || {})) {
    const entry = presets[name]
    if (!entry || typeof entry !== 'object') continue
    out[name] = {
      ...entry,
      _summary: describe(entry),
    }
  }
  return JSON.stringify(
    { type: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), presets: out },
    null,
    2,
  )
}

/**
 * Parse exported text (or a bare `{ name: config }` map) into preset entries.
 *
 * @param {string} text
 * @returns {object} `{ name: sortieConfig }`
 */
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
  if (!presets || typeof presets !== 'object') throw new Error('找不到出击方案数据')

  const out = {}
  for (const name of Object.keys(presets)) {
    const entry = presets[name]
    if (!entry || typeof entry !== 'object') continue
    // strip the summary field — it's metadata, not a setting
    const clean = { ...entry }
    delete clean._summary
    out[name] = clean
  }
  if (!Object.keys(out).length) throw new Error('出击方案数据为空')
  return out
}

/**
 * Merge imported presets, renaming on collision so nothing is overwritten.
 *
 * @param {object} existing current presets
 * @param {object} incoming parsed import
 * @returns {object}
 */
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

module.exports = { FORMAT, VERSION, describe, toExport, parse, merge }
