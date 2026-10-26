'use strict'

/**
 * Composition matching tests.
 *
 * The bug these lock down: four destroyers used to "satisfy" expedition 5, whose
 * rules are *any one of* `CL×1 + DD/DE×2`, `DD×1 + DE×3`, `CT×1 + DE×2`,
 * `CVE×1 + DE×2`, `CVE×1 + DD×2`.  None of those is four destroyers — the old
 * matcher flattened the composition into per-type totals and then let unrelated
 * pseudo types (`DDorCL`) lend each other ships.
 */

const assert = require('assert')
const check = require('../src/requirement-check')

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

/** Build a fake fleet from Kancolle ship-type ids. */
const fleet = (...stypes) => stypes.map(api_stype => ({ api_stype }))

// 1 = DE, 2 = DD, 3 = CL, 7 = CVL, 11 = CV, 16 = AV, 21 = CT, 18 = CVB
const DE = 1
const DD = 2
const CL = 3
const CVL = 7
const CV = 11
const CT = 21
const CVE = 7 // escort carriers are CVL in the game data

console.log('expedition 5 (any of five compositions)')
const EXP5 = [{ CL: 1, DDorDE: 2 }, { DD: 1, DE: 3 }, { CT: 1, DE: 2 }, { CVE: 1, DE: 2 }, { CVE: 1, DD: 2 }]

test('four destroyers do NOT qualify', () => {
  // this is the reported bug: the panel showed 4xDD as satisfying the expedition
  assert.strictEqual(check.matchesCompo(fleet(DD, DD, DD, DD), EXP5[0]), false)
  assert.strictEqual(
    EXP5.filter(compo => check.matchesCompo(fleet(DD, DD, DD, DD), compo)).length,
    0,
    'no composition may accept four destroyers',
  )
})

test('1 CL + 3 DD qualifies via CL×1 + DD/DE×2', () => {
  assert.strictEqual(check.matchesCompo(fleet(CL, DD, DD, DD), EXP5[0]), true)
})

test('1 CL + 2 DD qualifies too (the DD/DE group is a minimum)', () => {
  assert.strictEqual(check.matchesCompo(fleet(CL, DD, DD), EXP5[0]), true)
})

test('1 DD + 3 DE qualifies via DD×1 + DE×3', () => {
  assert.strictEqual(check.matchesCompo(fleet(DD, DE, DE, DE), EXP5[1]), true)
})

test('1 CT + 2 DE qualifies via CT×1 + DE×2', () => {
  assert.strictEqual(check.matchesCompo(fleet(CT, DE, DE), EXP5[2]), true)
})

test('a light cruiser cannot stand in for a destroyer group', () => {
  // CL + DD + DD must NOT satisfy DD×1 + DE×3, which needs a real DD and 3 DE
  assert.strictEqual(check.matchesCompo(fleet(CL, DD, DD), EXP5[1]), false)
})

console.log('expedition 21 (strict CL×1 DD×4)')
test('1 CL + 4 DD qualifies', () => {
  assert.strictEqual(check.matchesCompo(fleet(CL, DD, DD, DD, DD), { CL: 1, DD: 4 }), true)
})

test('5 DD does not qualify', () => {
  assert.strictEqual(check.matchesCompo(fleet(DD, DD, DD, DD, DD), { CL: 1, DD: 4 }), false)
})

test('1 CL + 3 DD does not qualify (short one destroyer)', () => {
  assert.strictEqual(check.matchesCompo(fleet(CL, DD, DD, DD), { CL: 1, DD: 4 }), false)
})

console.log('ships are not double counted')
test('one ship cannot fill two groups', () => {
  // a single CL cannot be both the CL and part of a DD/DE group
  assert.strictEqual(check.matchesCompo(fleet(CL), { CL: 1, DDorDE: 1 }), false)
})

test('an empty requirement matches anything', () => {
  assert.strictEqual(check.matchesCompo(fleet(DD), {}), true)
})

console.log('compoGroups')
test('a composite key expands to its member types', () => {
  const groups = check.compoGroups({ DDorDE: 2, CL: 1 })
  assert.strictEqual(groups.length, 2)
  const ddOrDe = groups.find(group => group.key === 'DDorDE')
  assert.deepStrictEqual(ddOrDe.types.sort(), [DE, DD].sort())
  assert.strictEqual(ddOrDe.count, 2)
})

test('zero-count entries are dropped', () => {
  assert.strictEqual(check.compoGroups({ DD: 0, CL: 1 }).length, 1)
})

console.log(`\n${passed} tests passed`)
