'use strict'

/**
 * Import / export of fleet presets: round-trip, name fallback, unknown entries
 * and collision handling.
 */

const assert = require('assert')
const fp = require('../src/fleet-presets')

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

const ships = [
  { id: 137, name: '阿武隈改二' },
  { id: 177, name: 'Верный' },
  { id: 6, name: '睦月改二' },
]
const equips = [
  { masterId: 122, name: '10cm連装高角砲+高射装置' },
  { masterId: 27, name: '13号対空電探' },
]

const deps = {
  shipById: id => ships.find(s => s.id === id) || null,
  shipByName: name => ships.find(s => s.name === name) || null,
  equipByMasterId: id => equips.find(e => e.masterId === id) || null,
  equipByName: name => equips.find(e => e.name === name) || null,
}

const presets = {
  远征编成: {
    fleetId: 2,
    ships: [137, 177, 0, 0, 0, 0],
    equips: [[122, 27], [122]],
  },
}

console.log('export')
test('export carries ids and names', () => {
  const text = fp.toExport(presets, {
    shipName: id => (ships.find(s => s.id === id) || {}).name || '',
    equipName: id => (equips.find(e => e.masterId === id) || {}).name || '',
  })
  const data = JSON.parse(text)
  assert.strictEqual(data.type, fp.FORMAT)
  assert.strictEqual(data.version, fp.VERSION)
  assert.strictEqual(data.presets['远征编成'].fleetId, 2)
  assert.deepStrictEqual(data.presets['远征编成'].ships[0], { id: 137, name: '阿武隈改二' })
  assert.deepStrictEqual(data.presets['远征编成'].equips[0][0], { masterId: 122, name: '10cm連装高角砲+高射装置' })
})

console.log('round trip')
test('expansion stays at index 6 across export and import', () => {
  const text = fp.toExport({ ex: { ships: [137], equips: [[122, 0, 0, 0, 0, 0, 27]] } })
  const row = fp.resolve(fp.parse(text), deps).presets.ex.equips[0]
  assert.strictEqual(row[6], 27)
  assert(!row[1])
})
test('export → parse → resolve restores the preset', () => {
  const text = fp.toExport(presets, {
    shipName: id => (ships.find(s => s.id === id) || {}).name || '',
    equipName: id => (equips.find(e => e.masterId === id) || {}).name || '',
  })
  const parsed = fp.parse(text)
  const { presets: restored, stats } = fp.resolve(parsed, deps)
  assert.deepStrictEqual(restored['远征编成'].ships, [137, 177, 0, 0, 0, 0])
  assert.deepStrictEqual(restored['远征编成'].equips[0], [122, 27])
  assert.strictEqual(stats.ships, 2)
  assert.strictEqual(stats.equips, 3)
  assert.strictEqual(stats.shipsMissing, 0)
})

console.log('fallbacks')
test('falls back to the ship name when the id changed', () => {
  const parsed = fp.parse(
    JSON.stringify({
      type: fp.FORMAT,
      version: 1,
      presets: { A: { fleetId: 1, ships: [{ id: 99999, name: '睦月改二' }], equips: [] } },
    }),
  )
  const { presets: restored, stats } = fp.resolve(parsed, deps)
  assert.strictEqual(restored.A.ships[0], 6, 'should find 睦月改二 by name')
  assert.strictEqual(stats.shipsMissing, 0)
})
test('counts entries that cannot be resolved', () => {
  const parsed = fp.parse(
    JSON.stringify({
      type: fp.FORMAT,
      version: 1,
      presets: { A: { fleetId: 1, ships: [{ id: 99999, name: '不存在的舰' }], equips: [[{ masterId: 8888, name: '不存在的装备' }]] } },
    }),
  )
  const { presets: restored, stats } = fp.resolve(parsed, deps)
  assert.strictEqual(restored.A.ships[0], 0)
  assert.strictEqual(stats.shipsMissing, 1)
  assert.strictEqual(stats.equipsMissing, 1)
})
test('accepts the legacy bare-id format', () => {
  const parsed = fp.parse(JSON.stringify({ 老方案: { fleetId: 3, ships: [137, 177], equips: [[122]] } }))
  const { presets: restored } = fp.resolve(parsed, deps)
  assert.deepStrictEqual(restored['老方案'].ships.slice(0, 2), [137, 177])
  assert.deepStrictEqual(restored['老方案'].equips[0], [122])
})

console.log('validation')
test('rejects empty input', () => {
  assert.throws(() => fp.parse(''), /内容为空/)
})
test('rejects broken json', () => {
  assert.throws(() => fp.parse('{oops'), /不是合法的 JSON/)
})
test('rejects a payload without presets', () => {
  assert.throws(() => fp.parse('{"foo":1}'), /找不到方案数据|方案数据为空/)
})

console.log('merge')
test('renames on collision instead of overwriting', () => {
  const merged = fp.merge({ A: { ships: [1] } }, { A: { ships: [2] }, B: { ships: [3] } })
  assert.ok(merged.A)
  assert.ok(merged['A (2)'])
  assert.deepStrictEqual(merged.B.ships, [3])
})

console.log(`\n${passed} tests passed`)
