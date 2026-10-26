'use strict'

/**
 * Daihatsu (大発動艇) bonus tests.
 * Reference: https://zh.kcwiki.cn/wiki/大发动艇收益
 */

const assert = require('assert')
const daihatsu = require('../src/daihatsu')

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

const dai = (level = 0) => ({ kind: 'daihatsu', bonus: 0.05, level })
const toku = (level = 0) => ({ kind: 'tokudai', bonus: 0.05, level })

console.log('base bonus')
test('4 daihatsu reach the 20% cap', () => {
  const result = daihatsu.bonusFor([dai(), dai(), dai(), dai()])
  assert.strictEqual(result.base, 0.2)
  assert.strictEqual(result.special, 0)
  assert.strictEqual(result.total, 0.2)
})
test('more than 4 still caps the base at 20%', () => {
  const result = daihatsu.bonusFor([dai(), dai(), dai(), dai(), dai()])
  assert.strictEqual(result.base, 0.2)
  assert.strictEqual(result.capped, true)
})
test('3 daihatsu give 15%', () => {
  assert.ok(Math.abs(daihatsu.bonusFor([dai(), dai(), dai()]).base - 0.15) < 1e-9)
})

console.log('tokudai special bonus')
test('a single tokudai adds 2%', () => {
  const result = daihatsu.bonusFor([toku()])
  assert.ok(Math.abs(result.special - 0.02) < 1e-9)
  assert.ok(Math.abs(result.total - 0.07) < 1e-9)
})
test('4 tokudai with 4 daihatsu reach the 26% special case', () => {
  const result = daihatsu.bonusFor([toku(), toku(), toku(), toku(), dai(), dai(), dai(), dai()])
  assert.strictEqual(result.base, 0.2)
  assert.ok(Math.abs(result.special - 0.06) < 1e-9)
  assert.ok(Math.abs(result.total - 0.26) < 1e-9)
})
test('3 tokudai + 3 daihatsu follow the table', () => {
  const result = daihatsu.bonusFor([toku(), toku(), toku(), dai(), dai(), dai()])
  assert.strictEqual(result.base, 0.2)
  assert.ok(Math.abs(result.special - 0.054) < 1e-9)
})

console.log('repair bonus')
test('full repair stars add 2% on top of a capped base', () => {
  const items = [dai(10), dai(10), dai(10), dai(10)]
  const result = daihatsu.bonusFor(items)
  assert.ok(Math.abs(result.repair - 0.02) < 1e-9)
  assert.ok(Math.abs(result.total - 0.22) < 1e-9)
})
test('the theoretical maximum is 28%', () => {
  const items = [toku(10), toku(10), toku(10), toku(10), dai(10), dai(10), dai(10), dai(10)]
  const result = daihatsu.bonusFor(items)
  assert.ok(Math.abs(result.total - 0.28) < 1e-9, `expected 28%, got ${result.total}`)
})
test('no equipment means no bonus', () => {
  const result = daihatsu.bonusFor([])
  assert.strictEqual(result.total, 0)
})

console.log('classification')
test('recognises daihatsu and tokudai by name', () => {
  const a = daihatsu.classify({ api_name: '大発動艇', api_type: [9, 19, 24, 25, 0] })
  const b = daihatsu.classify({ api_name: '特大発動艇', api_type: [9, 19, 24, 25, 0] })
  assert.strictEqual(a.kind, 'daihatsu')
  assert.strictEqual(b.kind, 'tokudai')
})
test('ignores the 11th tank regiment variant (no expedition bonus)', () => {
  assert.strictEqual(daihatsu.classify({ api_name: '特大発動艇+戦車第11連隊', api_type: [9, 19, 24, 25, 0] }), null)
})
test('excludes the 89th tank / landing party variant from planning', () => {
  // it shares the 大発動艇 prefix but is a 2% land-combat item, not a 5% daihatsu
  assert.strictEqual(
    daihatsu.classify({ api_name: '大発動艇(八九式中戦車&陸戦隊)', api_type: [9, 19, 24, 25, 0] }),
    null,
  )
  assert.strictEqual(
    daihatsu.classify({ api_name: '特大発動艇+戦車第11連隊', api_type: [9, 19, 24, 25, 0] }),
    null,
  )
  // plain ones are still recognised
  assert.strictEqual(daihatsu.classify({ api_name: '大発動艇', api_type: [9, 19, 24, 25, 0] }).kind, 'daihatsu')
})
test('excludes the special-type landing boats (内火艇) from planning', () => {
  assert.strictEqual(daihatsu.classify({ api_name: '特二式内火艇', api_type: [9, 19, 46, 25, 0] }), null)
  assert.strictEqual(daihatsu.classify({ api_name: '特四式内火艇', api_type: [9, 19, 46, 25, 0] }), null)
  // a 46-type item that is not an 内火艇 is not recognised either
  assert.strictEqual(daihatsu.classify({ api_name: '謎の上陸装備', api_type: [9, 19, 46, 25, 0] }), null)
})
test('ignores unrelated equipment', () => {
  assert.strictEqual(daihatsu.classify({ api_name: '12.7cm連装砲', api_type: [1, 1, 1, 1, 0] }), null)
})

console.log('ship capability')
test('looks ships up by name, not by ship type', () => {
  // the game reports equip type 24 as 0 for every DD/CL, so the table decides
  assert.strictEqual(daihatsu.canCarry({ name: '球磨改二丁' }), true)
  assert.strictEqual(daihatsu.canCarry({ name: '球磨改' }), false)
  assert.strictEqual(daihatsu.canCarry({ name: '睦月改二' }), true)
  assert.strictEqual(daihatsu.canCarry({ name: '睦月' }), false)
  assert.strictEqual(daihatsu.canCarry({}), false)
})

console.log(`\n${passed} tests passed`)
