'use strict'

/**
 * 大破 guard tests: the check that stops a sortie macro from advancing with a
 * heavily damaged ship (the only way a ship can sink).
 */

const assert = require('assert')
const guard = require('../src/guard')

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

const ship = (name, hp, maxHp) => ({ name, hp, maxHp })

console.log('taiha detection')
test('a healthy fleet passes', () => {
  const result = guard.findTaiha([ship('时雨', 30, 31), ship('吹雪', 15, 15)])
  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.taiha.length, 0)
})
test('25% or below counts as 大破', () => {
  assert.strictEqual(guard.findTaiha([ship('时雨', 8, 32)]).ok, false)
  assert.strictEqual(guard.findTaiha([ship('时雨', 7, 32)]).ok, false)
  // just above the line is fine
  assert.strictEqual(guard.findTaiha([ship('时雨', 9, 32)]).ok, true)
})
test('reports every damaged ship, worst first', () => {
  const result = guard.findTaiha([ship('A', 4, 32), ship('B', 8, 32), ship('C', 30, 32)])
  assert.strictEqual(result.taiha.length, 2)
  assert.strictEqual(result.taiha[0].name, 'A')
  assert.strictEqual(result.worst.name, 'A')
})
test('ignores empty slots and zero max HP', () => {
  assert.strictEqual(guard.findTaiha([ship('A', 0, 0), null, ship('B', 20, 20)]).ok, true)
})
test('describes the damaged ships', () => {
  const result = guard.findTaiha([ship('时雨', 6, 31)])
  assert.strictEqual(guard.describe(result.taiha), '时雨 6/31')
})

console.log('battle response detection')
test('recognises day and night battle results', () => {
  assert.strictEqual(guard.isBattleResponse('/kcsapi/api_req_battle_midnight/battle'), true)
  assert.strictEqual(guard.isBattleResponse('/kcsapi/api_req_sortie/battleresult'), true)
  assert.strictEqual(guard.isBattleResponse('/kcsapi/api_req_combined_battle/sp_midnight'), true)
  assert.strictEqual(guard.isBattleResponse('/kcsapi/api_port/port'), false)
  assert.strictEqual(guard.isBattleResponse(''), false)
})

console.log(`\n${passed} tests passed`)
