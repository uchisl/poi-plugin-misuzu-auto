'use strict'

const { FORMATIONS } = require('./sortie-ui')

function formationId(value) {
  const id = Number(value)
  if (!Number.isInteger(id) || !FORMATIONS[id]) throw new Error('brainoff 方案含不支持的阵型 #' + value)
  return id
}

function fromPlan(plan, result = {}) {
  const map = plan.map
  const formations = plan.formations || {}
  const defaultFormation = formationId(formations.default ?? (map === '1-5' ? 5 : 1))
  const byNode = {}
  const nights = {}
  for (const [node, id] of Object.entries(formations.nodes || {})) {
    byNode[node.trim().toUpperCase()] = formationId(id)
  }
  if (Array.isArray(plan.nightNodes)) {
    for (const node of plan.nightNodes) nights[String(node).trim().toUpperCase()] = true
  } else {
    for (const [node, enabled] of Object.entries(plan.nightNodes || {})) {
      if (typeof enabled === 'boolean') nights[node.trim().toUpperCase()] = enabled
    }
  }
  return {
    map, defaultFormation, byNode, nights,
    bossNight: typeof plan.bossNight === 'boolean' ? plan.bossNight : map !== '1-5',
    cells: result.cells || {}, bossNode: result.bossNode || '',
  }
}

// An API cell is a route edge. Multiple edges can lead to the same letter,
// and non-battle nodes make the battle number unsuitable as a lookup key.
function atCell(tactics, cell, boss, maps) {
  const base = tactics.map.split('-').slice(0, 2).join('-')
  const route = maps?.[tactics.map]?.route?.[cell] || maps?.[base]?.route?.[cell]
  const destination = Array.isArray(route) && typeof route[1] === 'string' ? route[1].trim() : ''
  const letter = String(destination || tactics.cells[cell] || (boss && tactics.bossNode) || '').toUpperCase()
  return {
    letter,
    formation: tactics.byNode[letter] ?? tactics.defaultFormation,
    night: tactics.nights[letter] ?? (boss ? tactics.bossNight : false),
  }
}

function forBattle(options, cell, boss, maps) {
  const nodes = []
  nodes[(Number(options.node) || 1) - 1] = atCell(options.tactics, cell, boss, maps)
  return { ...options, nodes, policy: 'perNode' }
}

module.exports = { fromPlan, atCell, forBattle }
