'use strict'

/**
 * Ship picker tests: the search box must find ships by name, pinyin initials,
 * ship type abbreviation and level, which is what makes the fleet editor usable
 * with 260+ ships.
 */

const assert = require('assert')
const { filterShips } = require('../src/ui/ship-picker')
const pinyin = require('../src/data/ship-pinyin')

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

function ship(id, name, stype, lv) {
  return { id, name, api_stype: stype, api_lv: lv, cond: 60, hp: 30, maxHp: 30, slotCount: 3, slotUsed: 0 }
}

const roster = [
  ship(1, '吹雪', 2, 40),
  ship(2, '睦月', 2, 32),
  ship(3, '長門', 8, 90),
  ship(4, '球磨', 3, 31),
  ship(5, '加賀', 11, 88),
  ship(6, 'Верный', 2, 99),
]

console.log('pinyin data')
test('generated initials exist for the roster names', () => {
  assert.strictEqual(pinyin.initialsOf('吹雪'), 'cx')
  assert.strictEqual(pinyin.initialsOf('睦月'), 'my')
  assert.strictEqual(pinyin.initialsOf('長門'), 'cm')
  assert.strictEqual(pinyin.initialsOf('不存在的舰'), '')
})

console.log('filtering')
test('empty query returns everything', () => {
  assert.strictEqual(filterShips(roster, '').length, roster.length)
})
test('matches a name substring', () => {
  const hits = filterShips(roster, '吹雪')
  assert.deepStrictEqual(hits.map(s => s.id), [1])
})
test('matches pinyin initials', () => {
  assert.deepStrictEqual(filterShips(roster, 'cx').map(s => s.id), [1])
  assert.deepStrictEqual(filterShips(roster, 'my').map(s => s.id), [2])
  assert.deepStrictEqual(filterShips(roster, 'CM').map(s => s.id), [3])
})
test('matches a ship type abbreviation', () => {
  const dd = filterShips(roster, 'dd')
  assert.ok(dd.length >= 3, `expected the DD ships, got ${dd.length}`)
  assert.ok(dd.every(s => s.api_stype === 2))
})
test('matches a level floor', () => {
  const hits = filterShips(roster, 'Lv80+')
  assert.deepStrictEqual(hits.map(s => s.id).sort((a, b) => a - b), [3, 5, 6])
})
test('matches a roster id', () => {
  assert.deepStrictEqual(filterShips(roster, '#4').map(s => s.id), [4])
})
test('returns nothing for a miss', () => {
  assert.strictEqual(filterShips(roster, 'zzzz').length, 0)
})

console.log(`\n${passed} tests passed`)
