'use strict'

/**
 * Battle HP arithmetic.
 *
 * This is the file that decides whether the 大破 guard can see a damaged ship, and getting it
 * wrong is how a fleet advances into a sinking.  The fixture is a real 5-3 first-node packet:
 * a night battle that opens the node, with one ship hit twice in the same attack.
 *
 * Measured bug: `api_damage[i]` is an array — one entry per hit — and only the first was read.
 * 足柄改 took 34 of its 51 damage, landing at 15/55 (27%) instead of 4/55 (7%), a hair above the
 * 25% line, so the guard saw a healthy fleet and the run advanced.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const bd = require('../src/battle-damage')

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

const recordPath = path.join(__dirname, 'fixtures', 'battle-5-3-node1.json.gz')
const hasFixture = fs.existsSync(recordPath)

function realPacket() {
  const raw = zlib.gunzipSync(fs.readFileSync(recordPath))
  return JSON.parse(raw.toString('utf8')).packet[0]
}

console.log('damage accounting')

test('every hit of a multi-hit attack counts', () => {
  // one attack, two hits, both on slot 2: 34 + 11
  const phase = { api_at_eflag: [1], api_df_list: [[2, 2]], api_damage: [[34, 11]] }
  assert.strictEqual(bd.shellingDamage(phase, 3)[2], 45)
})

test('hits spread over different ships are attributed separately', () => {
  const phase = { api_at_eflag: [1, 1], api_df_list: [[0], [1, 1]], api_damage: [[5], [3, 4]] }
  const taken = bd.shellingDamage(phase, 2)
  assert.strictEqual(taken[0], 5)
  assert.strictEqual(taken[1], 7)
})

test('our own attacks are ignored', () => {
  const phase = { api_at_eflag: [0, 1], api_df_list: [[0], [1]], api_damage: [[99], [7]] }
  const taken = bd.shellingDamage(phase, 2)
  assert.strictEqual(taken[0], 0, 'eflag 0 is us hitting them')
  assert.strictEqual(taken[1], 7)
})

test('the -1 padding the game uses is not negative damage', () => {
  const phase = { api_at_eflag: [1], api_df_list: [[1, -1, -1]], api_damage: [[6, -1, -1]] }
  assert.strictEqual(bd.shellingDamage(phase, 2)[1], 6, 'the real hit counts, the padding does not')
})

test('a scalar target and damage still work', () => {
  // older packets send single numbers rather than one-element arrays
  const phase = { api_at_eflag: [1], api_df_list: [1], api_damage: [9] }
  assert.strictEqual(bd.shellingDamage(phase, 2)[1], 9)
})

console.log('the real packet that went wrong')

test('足柄改 comes out at 4/55, not 15/55', () => {
  if (!hasFixture) return console.log('    (skipped: fixture missing)')
  const result = bd.fleetHpFromBattle(realPacket())
  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.hp[2], 4, 'sum of 34 + 11 + 6 + 0 damage')
  assert.strictEqual(result.taken[2], 51)
})

test('and is therefore 大破', () => {
  if (!hasFixture) return console.log('    (skipped: fixture missing)')
  const packet = realPacket()
  const result = bd.fleetHpFromBattle(packet)
  const ratio = result.hp[2] / packet.api_f_maxhps[2]
  assert.ok(ratio <= 0.25, `ratio ${ratio} must be at or below the 大破 line`)
})

test('the whole fleet matches what the next node reported', () => {
  // cross-check: the following node's own api_f_nowhps was [26,90,4,22,5,13]
  if (!hasFixture) return console.log('    (skipped: fixture missing)')
  assert.deepStrictEqual(bd.fleetHpFromBattle(realPacket()).hp, [26, 90, 4, 22, 5, 13])
})

console.log(`\n${passed} tests passed`)
