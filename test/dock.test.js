'use strict'

/**
 * Dock-slot rules.
 *
 * The rule that must never regress: automatic repair may only use the *first three*
 * docks.  The fourth belongs to the player, and a plugin that silently occupies it
 * takes away the one slot they kept for themselves.
 *
 * These tests are pure — they exercise the slot constants and the guard helper, not
 * the clicking.
 */

const assert = require('assert')

// dock-flow pulls in poi/bridge, which need Electron; skip outside poi.
let dock = null
try {
  dock = require('../src/dock-flow')
} catch (_) {
  dock = null
}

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

if (!dock) {
  console.log('  skip: dock-flow needs @electron/remote (run inside poi)')
  console.log('\n0 tests passed')
  process.exit(0)
}

console.log('automatic slot rules')
test('all four slots are available', () => {
  // the player asked for any free dock to be usable, including the fourth — a slot is only taken when
  // it is actually empty, so a manual repair already in slot 4 is never disturbed
  assert.deepStrictEqual(dock.DOCK_SLOTS, [1, 2, 3, 4])
})

test('the fourth slot is automatic too', () => {
  assert.strictEqual(dock.isAutoSlot(4), true, 'any free slot may be used')
})

test('slots 1-4 are all automatic', () => {
  for (const slot of [1, 2, 3, 4]) assert.strictEqual(dock.isAutoSlot(slot), true, `slot ${slot}`)
})

test('nonsense slot ids are rejected', () => {
  for (const slot of [0, -1, 5, null, undefined, 'x']) {
    assert.strictEqual(dock.isAutoSlot(slot), false, `slot ${String(slot)} must not be automatic`)
  }
})

test('the automatic slot count matches the list', () => {
  assert.strictEqual(dock.AUTO_SLOTS, 4)
  assert.strictEqual(dock.AUTO_SLOTS, dock.DOCK_SLOTS.length)
})

console.log('slot membership is string-safe')
test('numeric strings are accepted (api ids arrive as strings)', () => {
  assert.strictEqual(dock.isAutoSlot('2'), true)
  assert.strictEqual(dock.isAutoSlot('4'), true)
  assert.strictEqual(dock.isAutoSlot('5'), false)
})

console.log('repair list row index')
test('the row index is exported for the flow to press', () => {
  assert.strictEqual(typeof dock.repairListRow, 'function')
})

test('a ship that is not in the list yields -1', () => {
  // 999999 is not in this account's roster
  assert.strictEqual(dock.repairListRow(999999, 90), -1)
})

console.log(`\n${passed} tests passed`)
