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

console.log('expedition 35 (CVLike:2 + CA:1 + DD:1)')
// 11 = CV, 7 = CVL, 16 = AV, 18 = CVB, 5 = CA, 2 = DD
const CA = 5
const AV = 16
const CVB = 18
const SS = 13
const SSV = 14
const EXP35 = { CVLike: 2, CA: 1, DD: 1 }

test('CVLike expands to CV/CVL/AV/CVB', () => {
  const groups = check.compoGroups(EXP35)
  const cvLike = groups.find(group => group.key === 'CVLike')
  assert.ok(cvLike, 'CVLike group must exist')
  assert.deepStrictEqual(cvLike.types.sort((a, b) => a - b), [7, 11, 16, 18])
  assert.strictEqual(cvLike.count, 2)
})

test('six destroyers do NOT qualify for expedition 35', () => {
  // the reported bug: auto-compose filled all six slots with DD
  assert.strictEqual(check.matchesCompo(fleet(DD, DD, DD, DD, DD, DD), EXP35), false)
})

test('2 CV + 1 CA + 1 DD qualifies for expedition 35', () => {
  assert.strictEqual(check.matchesCompo(fleet(CV, CV, CA, DD), EXP35), true)
})

test('CVL/AV/CVB count toward CVLike', () => {
  assert.strictEqual(check.matchesCompo(fleet(CVL, AV, CA, DD), EXP35), true)
  assert.strictEqual(check.matchesCompo(fleet(CVB, CV, CA, DD), EXP35), true)
})

test('SSLike expands to SS/SSV', () => {
  const groups = check.compoGroups({ SSLike: 4 })
  const ssLike = groups.find(group => group.key === 'SSLike')
  assert.deepStrictEqual(ssLike.types.sort((a, b) => a - b), [13, 14])
  assert.strictEqual(check.matchesCompo(fleet(SS, SSV, SS, SS), { SSLike: 4 }), true)
  assert.strictEqual(check.matchesCompo(fleet(DD, DD, DD, DD), { SSLike: 4 }), false)
})

console.log('solver resolves the same pseudo types as the check')
const solver = require('../src/solver')
test('solver.membersOf("CVLike") returns carriers, not destroyers', () => {
  assert.deepStrictEqual(solver.membersOf('CVLike').sort((a, b) => a - b), [7, 11, 16, 18])
  assert.deepStrictEqual(solver.membersOf('SSLike').sort((a, b) => a - b), [13, 14])
})

test('solver satisfiesCompo rejects 6DD for expedition 35', () => {
  const fleet35 = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, api_stype: DD }))
  assert.strictEqual(solver.satisfiesCompo(fleet35, EXP35), false)
})

test('solver satisfiesCompo accepts a real expedition-35 fleet', () => {
  const real = [CV, CV, CA, DD].map((api_stype, i) => ({ id: i + 1, api_stype }))
  assert.strictEqual(solver.satisfiesCompo(real, EXP35), true)
})

console.log(`\n${passed} tests passed`)
