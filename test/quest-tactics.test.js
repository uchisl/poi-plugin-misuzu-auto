'use strict'

const assert = require('assert')
const { composition } = require('../src/quest-brainoff')
const { sortieOptions } = require('../src/quest-chain')
const { atCell, forBattle, fromPlan } = require('../src/quest-tactics')
const { decideNightFight, formationForNode } = require('../src/sortie-plan')
const branch = require('../src/branch-point')
const boss = require('../src/boss-watch')

const q = { code: 'Bw9', map: '5-2' }
const raw = {
  map: '5-2', ships: [{ rosterId: 10, slots: [null] }],
  formations: { default: 1, nodes: { C: 3, I: 3, L: 3 } },
  nightNodes: { E: true, O: false }, bossNight: true,
}
const plan = composition(q, { plans: [raw], activeIndex: 0 }, { cells: { 8: 'I', 4: 'X' }, bossNode: 'O' })
const options = sortieOptions(q, plan)
const maps = { '5-2': { route: { 4: ['B', 'C'], 9: ['C', 'E'], 13: ['F', 'O'], 22: ['D', 'C'] } } }

function battle(node, cell, bossCell, formation, night) {
  const response = { path: '/kcsapi/api_req_map/next', body: { api_no: cell, api_event_id: bossCell ? 5 : 4 } }
  branch.noteResponse(response)
  boss.noteMap(response)
  const o = forBattle({ ...options, node }, branch.position().cell, boss.bossHere(), maps)
  assert.strictEqual(formationForNode(o, node), formation)
  assert.strictEqual(decideNightFight(o).action, night ? 'night' : 'noNight')
}

// A non-battle arrival must not shift the formation or night policy by one.
branch.noteResponse({ path: '/kcsapi/api_req_map/start', body: { api_no: 2, api_event_id: 2 } })
battle(1, 4, false, 3, false)
battle(2, 9, false, 1, true)
battle(3, 13, true, 1, false)
battle(2, 22, false, 3, false)
battle(2, 8, false, 3, false)
battle(2, 99, false, 1, false)
battle(3, 99, true, 1, false)
assert.deepStrictEqual(options.nodes, [])
assert.strictEqual(atCell(fromPlan({ map: '2-5', bossNight: true }), 99, true).night, true)
assert.strictEqual(atCell(fromPlan({ map: '2-5', bossNight: false }), 99, true).night, false)
assert.deepStrictEqual(atCell(fromPlan({ map: '1-5' }), null, true), { letter: '', formation: 5, night: false })
assert.throws(() => fromPlan({ ...raw, formations: { default: 6 } }), /不支持的阵型/)
console.log('quest tactics tests passed')
