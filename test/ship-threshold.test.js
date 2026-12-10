'use strict'

/**
 * Per-ship repair thresholds.
 *
 * The sortie repair bar used to be one number for the whole fleet.  It is now overridable per
 * ship: `repairPerShip[shipId] = percent`.  These tests pin the two decisions that make that
 * work — which threshold a ship is judged against, and which ships that selects — because a
 * wrong number here either docks a healthy ship or sails a hurt one, and both are silent.
 */

const assert = require('assert')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')

function stub(file, exports) {
  const target = path.join(SRC, file)
  require.cache[target] = { id: target, filename: target, loaded: true, exports }
}

// Minimal client stubs: preflight only needs these at load time.  fleetShips is the one the
// threshold logic actually reads, so it is driven by a mutable fixture.
global.__ships = []
stub('domain.js', {
  shipCapacity: () => ({ known: true, current: 0, max: 300, free: 300 }),
  getDeckShips: () => [],
  deckShipIds: () => [],
})
stub('dock-flow.js', { RESERVED_SLOT: 4 })
stub('sparkle-run.js', {})
stub('log.js', { log: { info() {}, warn() {}, error() {}, debug() {} } })
stub('sortie-flow.js', {
  fleetShips: () => global.__ships,
  currentSortieDeck: () => null,
})

const preflight = require('../src/preflight')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('per-ship threshold selection')

test('thresholdFor: no override → the fleet threshold', () => {
  assert.strictEqual(preflight.thresholdFor({ id: 1 }, 0.5, null), 0.5)
  assert.strictEqual(preflight.thresholdFor({ id: 1 }, 0.5, {}), 0.5)
})

test('thresholdFor: an override wins for that ship only', () => {
  const perShip = { 7: 0.8 }
  assert.strictEqual(preflight.thresholdFor({ id: 7 }, 0.5, perShip), 0.8)
  // a different ship is untouched
  assert.strictEqual(preflight.thresholdFor({ id: 8 }, 0.5, perShip), 0.5)
})

test('thresholdFor: 0 means "never repair this ship"', () => {
  assert.strictEqual(preflight.thresholdFor({ id: 7 }, 0.5, { 7: 0 }), 0)
})

test('needRepair: uses each ship’s own threshold', () => {
  global.__ships = [
    { id: 1, name: 'A', hp: 40, maxHp: 100 }, // 0.40
    { id: 2, name: 'B', hp: 60, maxHp: 100 }, // 0.60
    { id: 3, name: 'C', hp: 30, maxHp: 100 }, // 0.30
  ]
  // fleet bar 50%: only A and C are below it
  let list = preflight.needRepair(1, { threshold: 0.5 })
  assert.deepStrictEqual(list.map(s => s.id).sort(), [1, 3])

  // raise B's own bar to 70% → B is now included too
  list = preflight.needRepair(1, { threshold: 0.5, perShip: { 2: 0.7 } })
  assert.deepStrictEqual(list.map(s => s.id).sort(), [1, 2, 3])

  // give A a 0 bar → A is never repaired, so it drops out
  list = preflight.needRepair(1, { threshold: 0.5, perShip: { 1: 0 } })
  assert.deepStrictEqual(list.map(s => s.id).sort(), [3])
})

test('needRepair: a per-ship threshold is attached for logging', () => {
  global.__ships = [{ id: 9, name: 'X', hp: 45, maxHp: 100 }]
  const list = preflight.needRepair(1, { threshold: 0.5, perShip: { 9: 0.9 } })
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].threshold, 0.9)
})

test('the fleet threshold still applies when no override is given', () => {
  global.__ships = [{ id: 1, name: 'A', hp: 49, maxHp: 100 }]
  assert.strictEqual(preflight.needRepair(1, { threshold: 0.5 }).length, 1)
  assert.strictEqual(preflight.needRepair(1, { threshold: 0.4 }).length, 0)
})

console.log('bucket-vs-wait by repair time')

const times = new Map([
  [1, { ms: 10 * 60 * 1000, minutes: 10 }], // short repair
  [2, { ms: 45 * 60 * 1000, minutes: 45 }], // long repair
])

test('no time bar → the fleet-wide useSpeedup decides for everyone', () => {
  assert.strictEqual(preflight.shipUsesBucket({ id: 1 }, times, { useSpeedup: true }), true)
  assert.strictEqual(preflight.shipUsesBucket({ id: 2 }, times, { useSpeedup: true }), true)
  assert.strictEqual(preflight.shipUsesBucket({ id: 1 }, times, { useSpeedup: false }), false)
  assert.strictEqual(preflight.shipUsesBucket({ id: 2 }, times, { useSpeedup: false }), false)
})

test('time bar → long repairs get a bucket, short ones wait (省桶)', () => {
  const opts = { bucketRepairMinutes: 30, useSpeedup: true }
  assert.strictEqual(preflight.shipUsesBucket({ id: 1 }, times, opts), false, '10 min < 30 → wait')
  assert.strictEqual(preflight.shipUsesBucket({ id: 2 }, times, opts), true, '45 min ≥ 30 → bucket')
})

test('time bar: a repair exactly at the bar uses a bucket', () => {
  const exact = new Map([[5, { ms: 30 * 60 * 1000, minutes: 30 }]])
  assert.strictEqual(preflight.shipUsesBucket({ id: 5 }, exact, { bucketRepairMinutes: 30 }), true)
})

test('time bar: no repair-time data falls back to the fleet switch', () => {
  assert.strictEqual(
    preflight.shipUsesBucket({ id: 99 }, times, { bucketRepairMinutes: 30, useSpeedup: true }),
    true,
  )
  assert.strictEqual(
    preflight.shipUsesBucket({ id: 99 }, times, { bucketRepairMinutes: 30, useSpeedup: false }),
    false,
  )
})

console.log(`\n${passed} tests passed`)
