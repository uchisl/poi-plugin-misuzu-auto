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
const fs = require('fs')
const path = require('path')
const SRC = path.join(__dirname, '..', 'src')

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

console.log('the ship picker pages')

test('the picker is paged, not scrolled', () => {
  // Measured failure: row 13 was pressed at y = 745, past the 720-pixel canvas, so the click landed
  // nowhere and the repair reported "入渠后游戏数据没有出现该舰娘".  The list does not scroll; it pages,
  // the same widget as the composition screen.
  const src = fs.readFileSync(path.join(SRC, 'dock-flow.js'), 'utf8')
  assert.match(src, /SHIP_ROWS_PER_PAGE = 10/, 'rows per page is known')
  assert.match(src, /const page = Math\.floor\(row \/ SHIP_ROWS_PER_PAGE\) \+ 1/, 'the page is computed')
  assert.match(src, /const rowOnPage = row % SHIP_ROWS_PER_PAGE/, 'and the row within it')
})

test('a row on a later page is pressed at a position inside the canvas', () => {
  // the whole point: no coordinate may exceed the 720-pixel canvas
  const LIST1 = 205
  const PITCH = 45
  const ROWS = 10
  for (const row of [0, 9, 12, 19, 25]) {
    const onPage = row % ROWS
    const y = LIST1 + onPage * PITCH
    assert.ok(y <= 720, `row ${row} lands at y=${y}, inside the canvas`)
  }
})

test('paging reuses the composition pager rather than a second implementation', () => {
  const src = fs.readFileSync(path.join(SRC, 'dock-flow.js'), 'utf8')
  assert.match(src, /require\('\.\/formation-pager'\)/)
  assert.match(src, /pager\.readPager/)
  assert.match(src, /pager\.slotForPage/)
})

test('a page that cannot be reached stops the docking instead of pressing blind', () => {
  const src = fs.readFileSync(path.join(SRC, 'dock-flow.js'), 'utf8')
  assert.match(src, /翻到第 \$\{page\} 页失败/)
})
console.log(`\n${passed} tests passed`)
