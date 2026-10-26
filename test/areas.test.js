'use strict'

/**
 * Sea-area derivation tests.
 *
 * The area of an expedition is not in the game API nor in ezexped, so it is
 * derived from the numbering.  These tests pin the mapping the user confirmed —
 * including the letter coded expeditions, where A1–A6 belong to 鎮守府海域.
 */

const assert = require('assert')
const areas = require('../src/data/expedition-areas')

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

console.log('numeric blocks')
test('1–8 is 鎮守府海域', () => {
  for (const id of [1, 5, 8]) assert.strictEqual(areas.areaName(id), '鎮守府海域')
})
test('9–16 is 南西諸島海域', () => {
  for (const id of [9, 12, 16]) assert.strictEqual(areas.areaName(id), '南西諸島海域')
})
test('17–24 is 北方海域', () => {
  for (const id of [17, 21, 24]) assert.strictEqual(areas.areaName(id), '北方海域')
})
test('25–32 is 西方海域', () => {
  for (const id of [25, 30, 32]) assert.strictEqual(areas.areaName(id), '西方海域')
})
test('33–40 is 南方海域', () => {
  for (const id of [33, 37, 38, 40]) assert.strictEqual(areas.areaName(id), '南方海域')
})
test('41–48 is 中部海域', () => {
  for (const id of [41, 44, 48]) assert.strictEqual(areas.areaName(id), '中部海域')
})

console.log('letter coded expeditions')
test('A1–A6 live in 鎮守府海域', () => {
  // the user confirmed this: the letter matches the block number
  for (let id = 100; id <= 105; id += 1) assert.strictEqual(areas.areaName(id), '鎮守府海域')
})
test('B1–B6 live in 南西諸島海域', () => {
  for (let id = 110; id <= 115; id += 1) assert.strictEqual(areas.areaName(id), '南西諸島海域')
})
test('D1–D3 live in 西方海域', () => {
  for (let id = 131; id <= 133; id += 1) assert.strictEqual(areas.areaName(id), '西方海域')
})
test('E1/E2 live in 中部海域', () => {
  assert.strictEqual(areas.areaName(141), '中部海域')
  assert.strictEqual(areas.areaName(142), '中部海域')
})

console.log('fallbacks')
test('an unknown id reports 未知海堢 and still yields every area to try', () => {
  assert.strictEqual(areas.areaName(999), '未知海域')
  const list = areas.areasFor(999)
  assert.strictEqual(list.length, areas.AREAS.length)
})
test('the derived area comes first, the rest follow', () => {
  const list = areas.areasFor(21)
  assert.strictEqual(list[0].name, '北方海域')
  assert.strictEqual(list.length, areas.AREAS.length)
  assert.strictEqual(new Set(list.map(a => a.key)).size, areas.AREAS.length)
})
test('anchors are named per area', () => {
  assert.strictEqual(areas.areaAnchor('area1'), 'expedition.area1')
})

console.log('sector-first lookup')
test('areaOf gives the tab to press before any search', () => {
  // the flow presses this tab first instead of scanning the wrong sector
  assert.strictEqual(areas.areaOf(21).key, 'area3')
  assert.strictEqual(areas.areaOf(2).key, 'area1')
  assert.strictEqual(areas.areaOf(5).key, 'area1')
  assert.strictEqual(areas.areaOf(37).key, 'area5')
  assert.strictEqual(areas.areaOf(142).key, 'area6')
  assert.strictEqual(areas.areaOf(999), null)
})
test('every expedition ezexped knows maps to a sector', () => {
  // an unmapped id would force the flow into the slow "scan every sector" path
  const ids = []
  for (let id = 1; id <= 48; id += 1) ids.push(id)
  for (let id = 100; id <= 105; id += 1) ids.push(id)
  for (let id = 110; id <= 115; id += 1) ids.push(id)
  for (let id = 131; id <= 133; id += 1) ids.push(id)
  ids.push(141, 142)
  const missing = ids.filter(id => !areas.areaOf(id))
  assert.deepStrictEqual(missing, [], `unmapped expeditions: ${missing.join(', ')}`)
})

console.log(`\n${passed} tests passed`)
