'use strict'

const assert = require('node:assert/strict')
const poi = require('../src/poi')
const brainoff = require('../src/quest-brainoff')
const { settings } = require('../src/settings')
const { accountCache, planKey } = require('../src/quest-plan-cache')
const { runStep } = require('../src/quest-chain')
const q = require('../src/quest-catalog').lookup(261)

let owner = 'mock-a'
const ship = { api_id: 12, api_ship_id: 100, api_slot: [31], api_slotnum: 1, api_nowhp: 20, api_slot_ex: 32 }
const items = {
  31: { api_id: 31, api_slotitem_id: 42 },
  32: { api_id: 32, api_slotitem_id: 129 },
}
let dock = []
const deck = { api_id: 1, api_ship: [12] }
poi.getBasic = () => ({ api_member_id: owner })
poi.getShips = () => ({ 12: ship })
poi.getFleets = () => [deck]
poi.getQuests = () => ({})
poi.getDockStatus = () => dock
poi.getStore = key => key === 'info.equips' ? items : {}
const data = {}
settings.readData = (key, fallback) => data[key] ? JSON.parse(data[key]) : fallback
settings.writeData = (key, value) => { data[key] = JSON.stringify(value) }
let optimizations = 0
let sorties = 0
let rate = 95
brainoff.optimize = async task => {
  optimizations++
  return { ...brainoff.composition(task, {
    map: '1-5', ships: [{ rosterId: 12, slots: [{ masterId: 42 }], exSlot: { masterId: 129 } }],
    formations: { nodes: { A: 5 } }, nightNodes: { A: false },
  }), rate }
}
let action = 'active'
require('../src/quest-flow').syncTarget = async () => ({ ok: true, action })
require('../src/sortie-flow').runSortie = async options => {
  assert.equal(options.tactics.byNode.A, 5)
  assert.equal(options.tactics.nights.A, false)
  sorties++
  return { ok: true }
}
function restart() {
  settings.update(s => ({ ...s, master: true, questChain: {
    ...s.questChain, enabled: true, order: 'Bw10', index: 0, attempts: 0, session: s.questChain.session + 1,
  } }))
}

async function main() {
  assert.notEqual(planKey(q), planKey({ ...q, map: '2-5' }))
  assert.notEqual(planKey(q), planKey({ ...q, args: ['--healthy'] }))
  assert.notEqual(planKey(q), planKey({ ...q, key: 'second' }))
  restart()
  assert((await runStep()).ok)
  assert.equal(accountCache().count(), 1)
  action = 'claimed'
  assert.equal((await runStep()).action, 'claimed')
  action = 'active'
  restart()
  // Load a fresh runner with only the serialized settings available.
  delete require.cache[require.resolve('../src/quest-chain')]
  const step = require('../src/quest-chain').runStep
  assert((await step()).ok)
  assert.equal(optimizations, 1)
  assert.equal(sorties, 2)
  assert.match(settings.get().questChain.status, /复用缓存/)
  owner = 'mock-b'
  assert.equal(accountCache().count(), 0)
  owner = 'mock-a'
  // A replacement copy of the same equipment is valid.
  items[33] = { api_id: 33, api_slotitem_id: 42 }
  delete items[31]
  ship.api_slot = [33]
  assert((await step()).ok)
  assert.equal(optimizations, 1)
  rate = 20
  for (const invalidate of [
    () => { ship.api_ship_id++ },
    () => { ship.api_ship_id--; dock = [{ shipId: 12 }] },
    () => { dock = []; deck.api_mission = [1, 2] },
    () => { deck.api_mission = [0]; ship.api_slot_ex = 0 },
    () => { ship.api_slot_ex = 32; delete items[33] },
  ]) {
    restart()
    invalidate()
    assert.equal((await step()).action, 'skipped')
  }
  assert.equal(optimizations, 6)
  assert.equal(sorties, 3)
  accountCache().clear()
  restart()
  assert.equal((await step()).action, 'skipped')
  assert.equal(accountCache().count(), 0)
  console.log('Quest plan cache checks passed')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
