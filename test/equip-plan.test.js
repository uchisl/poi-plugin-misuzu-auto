'use strict'

/**
 * Unit tests for src/equip-plan.js:
 * mountability rules, loadout diffing, instance claiming, picker stacking/ordering,
 * and self-correction row lookup.
 */

const assert = require('assert')
const fs = require('fs')
const os = require('os')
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

test('a teammate whose loadout is left untouched keeps its equipment', () => {
  // `null` means "leave this ship alone", so the drum stays on it and cannot be taken.
  const input = {
    ships: [10, 20], desiredEquips: [null, [75]],
    shipLookup: id => makeShip(id, '霞改二', [-1]),
    inventory: [makeInv(201, 75, 'ドラム缶', 30, { holder: 10, level: 10 })],
  }
  assert.strictEqual(equipPlan.planDeckLoadout(input).missingCount, 1)
  input.inventory.push(makeInv(202, 75, 'ドラム缶', 30, { holder: 99 }))
  assert.strictEqual(equipPlan.planDeckLoadout(input).steps[0].slots[0].instanceId, 202)
})

test('a teammate gives up equipment its own new loadout no longer uses', () => {
  // The only FuMO25 sits on 武蔵 while the plan wants it on 妙高.  武蔵's own loadout asks for a
  // different radar, so the copy is free to move — refusing it made the slot report "missing".
  const musashi = makeShip(10, '武蔵改二', [201, -1, -1])
  const myoko = makeShip(20, '妙高改二', [-1, -1, -1])
  const equipsMap = { 201: { api_id: 201, api_slotitem_id: 500, api_level: 0 } }
  const inventory = [
    makeInv(201, 500, 'FuMO25 レーダー', 12, { holder: 10 }),
    makeInv(202, 501, '22号対水上電探改四', 12, { holder: 0 }),
  ]
  const plan = equipPlan.planDeckLoadout({
    ships: [10, 20, 0, 0, 0, 0],
    desiredEquips: [[501], [500]],
    shipLookup: id => (id === 10 ? musashi : id === 20 ? myoko : null),
    inventory,
    equipsMap,
  })
  assert.strictEqual(plan.missingCount, 0, 'the teammate is a legal donor')
  assert.strictEqual(plan.steps[0].slots[0].instanceId, 202, '武蔵 gets the warehouse radar')
  const take = plan.steps[1].slots[0]
  assert.strictEqual(take.action, 'equip')
  assert.strictEqual(take.instanceId, 201)
  assert.strictEqual(take.fromShip, 10, 'the donor is named, so the executor can strip it')
})

test('a teammate gives up an expansion item its own new loadout no longer uses', () => {
  // 雪風改二 holds the only #240 in its expansion slot and is switching to 熟練見張員 while
  // 時雨改三 wants that #240 in its own expansion.  Claiming 雪風's current expansion item
  // unconditionally made 時雨 report 「缺少可用装备 #240」 even though the donor is in the deck.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-equip-exslot-'))
  try {
    const modDir = path.join(root, 'plugins-extra', 'node_modules', 'poi-plugin-brainoff')
    fs.mkdirSync(path.join(modDir, 'src', 'data'), { recursive: true })
    fs.writeFileSync(path.join(modDir, 'package.json'),
      JSON.stringify({ name: 'poi-plugin-brainoff', version: '1.6.0' }))
    fs.writeFileSync(path.join(modDir, 'src', 'data', 'portLoader.js'),
      'module.exports = { canEquipExSlotMaster: () => true }\n')
    const previous = global.window
    global.window = { APPDATA_PATH: root }
    try {
      const yukikaze = { ...makeShip(10, '雪風改二', [-1, -1, -1]), api_slot_ex: 2401 }
      const shigure = { ...makeShip(20, '時雨改三', [-1, -1, -1, -1]), slotCount: 4, api_slot_ex: 2402 }
      const equipsMap = {
        2401: { api_id: 2401, api_slotitem_id: 240, api_level: 0 },
        2402: { api_id: 2402, api_slotitem_id: 20, api_level: 4 },
      }
      const inventory = [
        makeInv(2401, 240, '22号対水上電探改四(後期調整型)', 12, { holder: 10 }),
        makeInv(2402, 20, '三式爆雷投射機', 15, { holder: 20, level: 4 }),
        makeInv(2501, 129, '熟練見張員', 39, { holder: 0 }),
      ]
      const lookup = id => (id === 10 ? yukikaze : id === 20 ? shigure : null)
      const move = equipPlan.planDeckLoadout({
        ships: [10, 20, 0, 0, 0, 0],
        desiredEquips: [[0, 0, 0, 0, 0, 0, 129], [0, 0, 0, 0, 0, 0, 240]],
        shipLookup: lookup,
        inventory,
        equipsMap,
      })
      assert.strictEqual(move.warnings.length, 0, 'no missing-equipment warning: ' + move.warnings.join('；'))
      assert.strictEqual(move.missingCount, 0)
      assert.strictEqual(move.steps[0].slots.find(s => s.slot === 6).masterId, 129)
      const take = move.steps[1].slots.find(s => s.slot === 6)
      assert.strictEqual(take.action, 'equip')
      assert.strictEqual(take.instanceId, 2401)
      assert.strictEqual(take.fromShip, 10, 'the teammate holding the radar is named as donor')

      // An unmentioned expansion slot is still left alone, so its copy stays reserved.
      const kept = equipPlan.planDeckLoadout({
        ships: [10, 20, 0, 0, 0, 0],
        desiredEquips: [[0, 0, 0], [0, 0, 0, 0, 0, 0, 240]],
        shipLookup: lookup,
        inventory,
        equipsMap,
      })
      assert.strictEqual(kept.missingCount, 1)
      assert.match(kept.warnings[0], /時雨改三 补强增设缺少可用装备 #240/)
    } finally {
      if (previous === undefined) delete global.window
      else global.window = previous
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a teammate keeps a copy its own loadout still needs, even in another slot', () => {
  // 武蔵 still wants its FuMO25 (moving it to slot 2), so 妙高 may not take the only copy.
  const musashi = makeShip(10, '武蔵改二', [201, -1, -1])
  const myoko = makeShip(20, '妙高改二', [-1, -1, -1])
  const equipsMap = { 201: { api_id: 201, api_slotitem_id: 500, api_level: 0 } }
  const plan = equipPlan.planDeckLoadout({
    ships: [10, 20, 0, 0, 0, 0],
    desiredEquips: [[0, 500], [500]],
    shipLookup: id => (id === 10 ? musashi : id === 20 ? myoko : null),
    inventory: [makeInv(201, 500, 'FuMO25 レーダー', 12, { holder: 10 })],
    equipsMap,
  })
  assert.strictEqual(plan.missingCount, 1)
  assert.strictEqual(plan.steps[1].slots[0].action, 'missing')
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
test('stacks identical unequipped items, ordered by equip type then sortNo', () => {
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

test('flat rows mirror the picker: one row per instance, equip type before sortNo', () => {
  // Measured against the live 改装 screen: page 1 is ten identical 12cm単装砲 (so the
  // list does NOT stack), and the anti-air guns (type 4) sit on page 4 while the
  // small guns (type 1) continue on page 6 — i.e. type is the primary key, not sortNo.
  // A landing craft (type 24, sortNo 68) therefore comes after a small gun with a
  // larger sortNo (5inch Mk.30, type 1, sortNo 284).
  const ship = makeShip(11, '満潮改二', [-1, -1, -1], {
    equipType: { 1: 1, 5: 1, 12: 1, 14: 1, 21: 1, 24: 1, 30: 1 },
  })
  const inv = [
    makeInv(101, 68, '大発動艇', 24, { sortNo: 68, holder: 0 }),
    makeInv(102, 68, '大発動艇', 24, { sortNo: 68, holder: 0 }),
    makeInv(103, 284, '5inch単装砲 Mk.30', 1, { sortNo: 284, holder: 0 }),
  ]
  const rows = equipPlan.pickerRowsForShip(ship, inv, { stack: false })
  assert.deepStrictEqual(rows.map(r => r.masterId), [284, 68, 68])
  assert.strictEqual(rows.filter(r => r.masterId === 68).length, 2, 'two 大发 are two rows')
  // first 大发 row is index 1 (page 1, row 2 of the flat list), not a merged row
  assert.strictEqual(equipPlan.findPickerTarget(rows, { masterId: 68 }), 1)
})

test('includeEquipped is a filter, not an addition: equipped-only vs free-only', () => {
  // The picker's 「他艦装備中」 toggle swaps the list; it never shows both at once.
  const ship = makeShip(12, '満潮改二', [-1, -1, -1], {
    equipType: { 1: 1, 5: 1, 12: 1, 14: 1, 21: 1, 24: 1, 30: 1 },
  })
  const inv = [
    makeInv(201, 68, '大発動艇', 24, { sortNo: 68, holder: 0 }), // free
    makeInv(202, 68, '大発動艇', 24, { sortNo: 68, holder: 55 }), // on another ship
    makeInv(203, 68, '大発動艇', 24, { sortNo: 68, holder: 77 }), // on another ship
  ]
  const freeRows = equipPlan.pickerRowsForShip(ship, inv, { stack: false })
  const heldRows = equipPlan.pickerRowsForShip(ship, inv, { stack: false, includeEquipped: true })
  assert.deepStrictEqual(freeRows.map(r => r.instanceIds[0]), [201])
  assert.deepStrictEqual(heldRows.map(r => r.instanceIds[0]).sort((a, b) => a - b), [202, 203])
})

test('甲標的 (type 22) uses the kcwiki exception list, not api_equip_type', () => {
  // api_equip_type reports 22 = 0 for every CL, yet a few can carry a midget submarine.
  const clEquip = { 1: 1, 2: 1, 4: 1, 5: 1, 10: 1, 12: 1, 13: 1, 14: 1, 15: 1, 17: 1, 20: 1, 21: 1, 23: 1, 29: 1, 30: 1 }
  const kohyoteki = makeInv(301, 41, '甲標的 甲型', 22, { sortNo: 41, holder: 0 })
  const yura = makeShip(54, '由良改二', [-1, -1, -1], { equipType: clEquip })
  const kuma = makeShip(15, '球磨改', [-1, -1, -1], { equipType: clEquip })
  const michishio = makeShip(637, '満潮改二', [-1, -1, -1], { equipType: ddEquip })
  assert.strictEqual(equipPlan.canMountItem(yura, kohyoteki), true, '由良改二 can carry 甲標的')
  assert.strictEqual(equipPlan.canMountItem(kuma, kohyoteki), false, 'a plain 球磨改 cannot')
  assert.strictEqual(equipPlan.canMountItem(michishio, kohyoteki), false, 'a destroyer cannot')
})

test('seaplane bomber/fighter (11/45) use the kcwiki exception list too', () => {
  const clEquip = { 1: 1, 2: 1, 4: 1, 5: 1, 10: 1, 12: 1, 13: 1, 14: 1, 15: 1, 17: 1, 20: 1, 21: 1, 23: 1, 29: 1, 30: 1 }
  const yura = makeShip(54, '由良改二', [-1, -1, -1], { equipType: clEquip })
  const kuma = makeShip(15, '球磨改', [-1, -1, -1], { equipType: clEquip })
  const late = makeInv(401, 291, 'Laté 298B', 11, { sortNo: 291, holder: 0 })
  const suisei = makeInv(402, 293, '二式水戦改', 45, { sortNo: 293, holder: 0 })
  assert.strictEqual(equipPlan.canMountItem(yura, late), true, '由良改二 can carry a seaplane bomber')
  assert.strictEqual(equipPlan.canMountItem(yura, suisei), true, 'and a seaplane fighter')
  assert.strictEqual(equipPlan.canMountItem(kuma, late), false, 'a plain 球磨改 cannot')
})

console.log('the per-ship equipability override (const.$equipShip)')
test('the override grants a type the ship-type default denies', () => {
  // 潜水母艦 迅鯨改: the type default says 2 (中口径主砲) = 0, but api_mst_equip_ship says
  // `2: null` — any 中口径主砲.  Judging by the type default alone dropped ~100 rows from the
  // picker model, which put every target 10 pages early and made 换装 click the wrong row.
  const store = { 'const.$equipShip': { 639: { api_equip_type: { 2: null, 15: [346, 347] } } } }
  const poiStub = require('../src/poi')
  const original = poiStub.getStore
  poiStub.getStore = name => store[name] || {}
  try {
    const jingei = makeShip(12094, '迅鯨改', [-1, -1, -1], {
      stype: 20,
      equipType: { 1: 0, 2: 0, 5: 1, 15: 0 },
    })
    jingei.mstId = 639
    assert.strictEqual(
      equipPlan.canMountItem(jingei, { equipType: 2, masterId: 4 }),
      true,
      'any 中口径主砲 is allowed by the override',
    )
    assert.strictEqual(
      equipPlan.canMountItem(jingei, { equipType: 15, masterId: 346 }),
      true,
      'a listed 爆雷 is allowed',
    )
    assert.strictEqual(
      equipPlan.canMountItem(jingei, { equipType: 15, masterId: 999 }),
      false,
      'an unlisted 爆雷 is denied',
    )
    assert.strictEqual(
      equipPlan.canMountItem(jingei, { equipType: 3, masterId: 7 }),
      false,
      'a type the override never mentions is denied',
    )
  } finally {
    poiStub.getStore = original
  }
})

test('the master id is resolved from the roster when the record only has the instance id', () => {
  // domain.candidateShips() used to drop the master id, so `equipShipOverride` looked up key 0,
  // found nothing and silently fell back to the ship-type default — the model then listed 464 rows
  // where the game shows 579, and the flow clicked page 36 for an item on page 46.
  const store = { 'const.$equipShip': { 639: { api_equip_type: { 2: null } } } }
  const poiStub = require('../src/poi')
  const originalStore = poiStub.getStore
  const originalShips = poiStub.getShips
  poiStub.getStore = name => store[name] || {}
  poiStub.getShips = () => ({ 12094: { api_id: 12094, api_ship_id: 639 } })
  try {
    const bare = makeShip(12094, '迅鯨改', [-1, -1, -1], { stype: 20, equipType: { 1: 0, 2: 0 } })
    assert.strictEqual(
      equipPlan.canMountItem(bare, { equipType: 2, masterId: 4 }),
      true,
      'the roster fills in the missing master id',
    )
  } finally {
    poiStub.getStore = originalStore
    poiStub.getShips = originalShips
  }
})

console.log(`\n${passed} tests passed`)
