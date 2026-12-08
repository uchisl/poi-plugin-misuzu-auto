'use strict'

/**
 * Unit tests for src/equip-plan.js:
 * mountability rules, loadout diffing, instance claiming, picker stacking/ordering,
 * and self-correction row lookup.
 */

const assert = require('assert')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const poiFile = path.join(SRC, 'poi.js')
require.cache[poiFile] = {
  id: poiFile,
  filename: poiFile,
  loaded: true,
  exports: {
    getStore: () => ({}),
    getShips: () => ({}),
    getFleets: () => [],
    onResponse: () => () => {},
  },
}

const equipPlan = require('../src/equip-plan')

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

const ddEquip = { 1: 1, 5: 1, 12: 1, 14: 1, 21: 1, 30: 1 }

function makeShip(id, name, slots, opts = {}) {
  return {
    id,
    name,
    displayName: name,
    api_stype: opts.stype || 2,
    api_slot: slots,
    slotCount: opts.slotCount || slots.length || 3,
    equipType: opts.equipType || ddEquip,
  }
}

function makeInv(instanceId, masterId, name, equipType, opts = {}) {
  return {
    instanceId,
    masterId,
    name,
    equipType,
    sortNo: opts.sortNo || equipType * 10,
    level: opts.level || 0,
    alv: opts.alv || 0,
    holder: opts.holder || 0,
    onFleetShip: Boolean(opts.onFleetShip),
    available: opts.available !== false,
  }
}

console.log('canMountItem')
test('normal equipment checks api_equip_type', () => {
  const dd = makeShip(1, '吹雪改二', [-1, -1, -1])
  assert.strictEqual(equipPlan.canMountItem(dd, { equipType: 30 }), true)
  assert.strictEqual(equipPlan.canMountItem(dd, { equipType: 3 }), false)
})

test('landing craft uses kcwiki table for DD/CL remodels', () => {
  const kasumi = makeShip(2, '霞改二', [-1, -1, -1])
  const fubuki = makeShip(3, '吹雪改二', [-1, -1, -1])
  assert.strictEqual(equipPlan.canMountItem(kasumi, { equipType: 24 }), true)
  assert.strictEqual(equipPlan.canMountItem(fubuki, { equipType: 24 }), false)
})

console.log('planDeckLoadout')
test('skips ships whose current slots already match desired masterIds', () => {
  const s1 = makeShip(10, '睦月改二', [101, 102, -1])
  const equipsMap = {
    101: { api_id: 101, api_slotitem_id: 75, api_level: 0 },
    102: { api_id: 102, api_slotitem_id: 68, api_level: 10 },
  }
  const inventory = [
    makeInv(101, 75, 'ドラム缶', 30, { holder: 10 }),
    makeInv(102, 68, '大発動艇', 24, { holder: 10, level: 10 }),
  ]
  const plan = equipPlan.planDeckLoadout({
    deckId: 2,
    ships: [10, 0, 0, 0, 0, 0],
    desiredEquips: [[75, 68, 0]],
    shipLookup: id => (id === 10 ? s1 : null),
    inventory,
    equipsMap,
  })
  assert.strictEqual(plan.needsChange, false)
  assert.strictEqual(plan.steps[0].changed, false)
})

test('prefers warehouse items over idle-ship items and never double-claims', () => {
  const s1 = makeShip(10, '霞改二', [-1, -1, -1])
  const s2 = makeShip(20, '大潮改二', [-1, -1, -1])
  const inventory = [
    makeInv(201, 75, 'ドラム缶', 30, { holder: 99, onFleetShip: false, available: true }),
    makeInv(202, 75, 'ドラム缶', 30, { holder: 0, level: 0 }),
    makeInv(203, 75, 'ドラム缶', 30, { holder: 0, level: 0 }),
  ]
  const plan = equipPlan.planDeckLoadout({
    deckId: 2,
    ships: [10, 20, 0, 0, 0, 0],
    desiredEquips: [[75], [75]],
    shipLookup: id => (id === 10 ? s1 : id === 20 ? s2 : null),
    inventory,
    equipsMap: {},
  })
  assert.strictEqual(plan.needsChange, true)
  const inst1 = plan.steps[0].slots[0].instanceId
  const inst2 = plan.steps[1].slots[0].instanceId
  assert.notStrictEqual(inst1, inst2, 'two ships never claim the same instance')
  assert.ok([202, 203].includes(inst1), 'warehouse item picked first')
  assert.ok([202, 203].includes(inst2), 'warehouse item picked first')
})

test('reports missing equipment when inventory is exhausted or on another active fleet', () => {
  const s1 = makeShip(10, '吹雪改二', [-1, -1, -1])
  const inventory = [
    makeInv(301, 75, 'ドラム缶', 30, { holder: 88, onFleetShip: true, available: false }),
  ]
  const plan = equipPlan.planDeckLoadout({
    deckId: 2,
    ships: [10, 0, 0, 0, 0, 0],
    desiredEquips: [[75]],
    shipLookup: () => s1,
    inventory,
    equipsMap: {},
  })
  assert.strictEqual(plan.missingCount, 1)
  assert.strictEqual(plan.steps[0].slots[0].action, 'missing')
  assert.strictEqual(plan.warnings.length, 1)
})

test('byInstance mode matches exact instanceIds for backup restoration', () => {
  const s1 = makeShip(10, '吹雪改二', [-1, -1, -1])
  const equipsMap = {
    401: { api_id: 401, api_slotitem_id: 75, api_level: 0 },
    402: { api_id: 402, api_slotitem_id: 75, api_level: 1 },
  }
  const inventory = [
    makeInv(401, 75, 'ドラム缶', 30, { holder: 0, level: 0 }),
    makeInv(402, 75, 'ドラム缶', 30, { holder: 0, level: 1 }),
  ]
  const plan = equipPlan.planDeckLoadout({
    deckId: 2,
    ships: [10, 0, 0, 0, 0, 0],
    desiredEquips: [[402]],
    shipLookup: () => s1,
    inventory,
    equipsMap,
    options: { byInstance: true },
  })
  assert.strictEqual(plan.steps[0].slots[0].instanceId, 402)
  assert.strictEqual(plan.steps[0].slots[0].masterId, 75)
})

test('flags useUnsetAll when removing or replacing multiple slots', () => {
  const s1 = makeShip(10, '吹雪改二', [501, 502, -1])
  const equipsMap = {
    501: { api_id: 501, api_slotitem_id: 2, api_level: 0 },
    502: { api_id: 502, api_slotitem_id: 2, api_level: 0 },
  }
  const inventory = [
    makeInv(501, 2, '12.7cm連装砲', 1, { holder: 10 }),
    makeInv(502, 2, '12.7cm連装砲', 1, { holder: 10 }),
    makeInv(503, 75, 'ドラム缶', 30, { holder: 0 }),
  ]
  const plan = equipPlan.planDeckLoadout({
    deckId: 2,
    ships: [10, 0, 0, 0, 0, 0],
    desiredEquips: [[75, 0, 0]],
    shipLookup: () => s1,
    inventory,
    equipsMap,
  })
  assert.strictEqual(plan.steps[0].useUnsetAll, true)
  assert.strictEqual(plan.steps[0].slots[1].action, 'remove')
})

console.log('pickerRowsForShip & self-correction')
test('stacks identical unequipped items and sorts by sortNo, masterId, level', () => {
  const kasumi = makeShip(10, '霞改二', [-1, -1, -1])
  const inv = [
    makeInv(1, 75, 'ドラム缶', 30, { sortNo: 75, level: 0, holder: 0 }),
    makeInv(2, 75, 'ドラム缶', 30, { sortNo: 75, level: 0, holder: 0 }),
    makeInv(3, 68, '大発動艇', 24, { sortNo: 68, level: 10, holder: 0 }),
    makeInv(4, 68, '大発動艇', 24, { sortNo: 68, level: 0, holder: 0 }),
    makeInv(5, 193, '特大発動艇', 24, { sortNo: 193, level: 0, holder: 55 }), // equipped elsewhere
    makeInv(6, 9, '46cm三連装砲', 3, { sortNo: 9, level: 0, holder: 0 }), // DD cannot mount
  ]
  const rows = equipPlan.pickerRowsForShip(kasumi, inv)
  assert.strictEqual(rows.length, 3)
  assert.deepStrictEqual(
    rows.map(r => `${r.masterId}:${r.level}x${r.count}`),
    ['68:10x1', '68:0x1', '75:0x2'],
  )
  assert.strictEqual(equipPlan.findPickerTarget(rows, { masterId: 75 }), 2)
  assert.strictEqual(equipPlan.findObservedRowIndex(rows, { masterId: 68, level: 0, alv: 0 }), 1)
})

console.log(`\n${passed} tests passed`)
