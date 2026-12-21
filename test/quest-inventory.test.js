'use strict'

const assert = require('assert')
const { forQuest, withTrainees } = require('../src/quest-inventory')
const { liveServices, resolvePlan } = require('../src/quest-chain')
const poi = require('../src/poi')
const remodel = require('../src/remodel-flow')

const scout = { id: 239, alv: 7 }
const spare = { id: 239, alv: 3 }
const unique = { id: 42 }
const port = {
  warehouse: [spare, scout, unique],
  ships: [
    { inDock: true, equips: [null, scout], exEquip: unique },
    { inDock: false, equips: [spare] },
  ],
}
assert.deepStrictEqual(forQuest(port).warehouse, [spare, unique])
assert.strictEqual(port.warehouse.length, 3)
assert.deepStrictEqual(forQuest({ ...port, ships: port.ships.map(s => ({ ...s, inDock: true })) }).warehouse, [unique])
assert.deepStrictEqual(forQuest({ ...port, warehouse: [scout], allWarehouse: [scout, spare] }).warehouse, [])

async function main() {
  const services = liveServices()
  const ships = [{ rosterId: 1, name: 'A' }, { rosterId: 2, name: 'A' }, { rosterId: 3, name: 'B' }]
  const roster = { ships, shipByRosterId: new Map(ships.map(s => [s.rosterId, s])) }
  const rules = { mustIncludeResolver: () => ({ keyOf: new Map([['A', 1]]), missing: [], isMust: s => s.name === 'A' }) }
  assert.deepStrictEqual(withTrainees(roster, [2], rules).ships.map(s => s.rosterId), [2, 3])
  assert.throws(() => withTrainees(roster, [1, 2], rules), /多个版本/)
  assert.throws(() => withTrainees(roster, [4], rules), /不在港区/)
  ships[1].inDock = true
  assert.throws(() => withTrainees(roster, [2], rules), /入渠/)
  const q = { map: '4-1', no: 999, rank: 'B' }
  const plan = { ships: [1, 2], equips: [[0, 0, 239], [0, 0, 239]], rate: 95.6 }
  services.optimize = async () => plan
  poi.getShips = () => ({ 1: { api_nowhp: 50 }, 2: { api_nowhp: 50 } })
  poi.getFleets = poi.getDockStatus = () => []
  for (const cached of [true, false]) {
    assert.throws(() => services.validate({ ...q, trainees: [3] }, plan, cached), /指定练级/)
    assert.throws(() => services.validate({ ...q, trainees: [2, 1] }, plan, cached), /旗舰/)
  }
  let cached = false
  const cache = { get: () => null, set: () => { cached = true } }
  const run = () => resolvePlan(q, services, cache, () => true, () => {})
  remodel.previewLoadout = () => ({ plan: { missingCount: 1, warnings: ['第 3 槽缺少可用装备 #239'] } })
  assert.match((await run()).reason, /#239/)
  assert.strictEqual(cached, false)
  remodel.previewLoadout = () => ({ plan: { missingCount: 0 }, donors: new Map() })
  assert.doesNotThrow(() => services.validate({ ...q, trainees: [1, 2] }, plan))
  assert.strictEqual((await run()).plan, plan)
  assert.strictEqual(cached, true)
}

main().catch(err => { console.error(err); process.exitCode = 1 })
