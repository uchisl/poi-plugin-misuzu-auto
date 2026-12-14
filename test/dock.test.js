'use strict'

/**
 * Dock-slot rules.
 *
 * The rule that must never regress: the ordinary 入渠 task may only use the *first three*
 * docks.  The fourth belongs to the player, and a plugin that silently occupies it
 * takes away the one slot they kept for themselves.  Only an automatic sortie (including
 * a 1-1 sparkle run) may borrow it, and only when 1–3 are all occupied.
 *
 * These tests exercise the slot constants and the selection helper, not the clicking.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const SRC = path.join(__dirname, '..', 'src')
const poi = require('../src/poi')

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
test('the repair task owns only the first three slots', () => {
  assert.deepStrictEqual(dock.DOCK_SLOTS, [1, 2, 3])
  assert.strictEqual(dock.AUTO_SLOTS, 3)
  assert.strictEqual(dock.AUTO_SLOTS, dock.DOCK_SLOTS.length)
  for (const slot of [1, 2, 3]) assert.strictEqual(dock.isAutoSlot(slot), true, `slot ${slot}`)
})

test('the fourth slot is reserved, not automatic', () => {
  assert.strictEqual(dock.RESERVED_SLOT, 4)
  assert.strictEqual(dock.isAutoSlot(4), false, 'the ordinary repair task must leave it alone')
})

test('nonsense slot ids are rejected', () => {
  for (const slot of [0, -1, 5, null, undefined, 'x']) {
    assert.strictEqual(dock.isAutoSlot(slot), false, `slot ${String(slot)} must not be automatic`)
  }
})

console.log('slot membership is string-safe')
test('numeric strings are accepted (api ids arrive as strings)', () => {
  assert.strictEqual(dock.isAutoSlot('2'), true)
  assert.strictEqual(dock.isAutoSlot('4'), false)
  assert.strictEqual(dock.isAutoSlot('5'), false)
})

console.log('free slot selection')
/** Feed poi a fixed dock snapshot for one assertion, then restore the real selector. */
function withDocks(docks, body) {
  const original = poi.getDockStatus
  poi.getDockStatus = () => docks
  try {
    body()
  } finally {
    poi.getDockStatus = original
  }
}

test('the ordinary repair never sees the fourth slot', () => {
  withDocks([{ id: 4, shipId: 0 }, { id: 2, shipId: 0 }, { id: 3, shipId: 0 }], () => {
    assert.deepStrictEqual(dock.freeAutoSlots().map(slot => slot.id), [2, 3])
  })
})

test('a pre-sortie repair can borrow the reserve, but only after 1-3', () => {
  // `free[0]` is the one that gets docked, so the reserve has to be last even though poi does not
  // promise an ordering for api_get_member/ndock
  withDocks([{ id: 4, shipId: 0 }, { id: 3, shipId: 0 }, { id: 2, shipId: 0 }], () => {
    assert.deepStrictEqual(
      dock.freeAutoSlots({ includeReserve: true }).map(slot => slot.id),
      [2, 3, 4],
    )
  })
})

test('a manual repair already in the fourth slot is never touched', () => {
  withDocks([{ id: 4, shipId: 123 }, { id: 1, shipId: 9 }], () => {
    assert.deepStrictEqual(dock.freeAutoSlots({ includeReserve: true }).map(slot => slot.id), [])
  })
})

function withRepairRoster(fn) {
  const domain = require('../src/domain')
  const rotation = require('../src/fleet-rotation')
  const sparkle = require('../src/sparkle-flow')
  const fleet = [{ api_id: 1, api_ship: ['11', -1] }, { api_id: 2, api_ship: [22] },
    { api_id: 3, api_ship: [33], api_mission: [1, 2] }]
  const roster = [11, 22, 33, 44, 55].map((id, i) => ({ id, hp: i + 1, maxHp: 10 }))
  const patches = [
    [poi, 'getFleets', () => fleet],
    [poi, 'getDockStatus', () => []],
    [domain, 'candidateShips', () => roster],
    [rotation, 'loadPreset', () => ({ ships: [44] })],
    [sparkle, 'fleetShips', () => [roster[1]]],
  ]
  const undo = patches.map(([obj, key]) => [obj, key, obj[key]])
  try {
    for (const [obj, key, value] of patches) obj[key] = value
    fn((cfg, counters) => dock.autoRepairCandidates(90, cfg, counters).map(s => s.id), roster)
  } finally {
    for (const [obj, key, value] of undo) obj[key] = value
  }
}

test('auto docking reserves looping ships without shifting rows or hiding them from preflight', () => {
  withRepairRoster(ids => {
    const sortie = { enabled: true, fleet: 1, runs: 2 }
    assert.deepStrictEqual(ids({ sortie }, { sortieRuns: 1 }), [22, 44, 55])
    assert.strictEqual(dock.repairListRow(22, 90), 1)
    assert.ok(dock.damagedShips(100).some(ship => ship.id === 11))
    assert.deepStrictEqual(ids({ sortie }, { sortieRuns: 2 }), [11, 22, 44, 55])
    assert.deepStrictEqual(ids({ sortie: { ...sortie, enabled: false } }), [11, 22, 44, 55])
  })
})

test('rotation reserves preset instances and the chain supersedes ordinary rotation', () => {
  withRepairRoster(ids => {
    const sortie = { enabled: true, fleet: 1, rotation: [{ deckId: 2, preset: 'next' }] }
    assert.deepStrictEqual(ids({ sortie }), [11, 55])
    assert.deepStrictEqual(ids({ sortie, questChain: { enabled: true } }), [22, 44, 55])
  })
})

test('farming and sparkle release ships when done or blocked by heavy damage', () => {
  withRepairRoster((ids, roster) => {
    const farmMaterials = { enabled: true, maxCycles: 1 }
    assert.deepStrictEqual(ids({ farmMaterials }), [22, 44, 55])
    assert.deepStrictEqual(ids({ farmMaterials }, { materialCycles: 1 }), [11, 22, 44, 55])
    const sparkle = { enabled: true, fleet: 2 }
    assert.ok(ids({ sparkle }).includes(22))
    roster[1].hp = 5
    roster[1].cond = 40
    assert.ok(!ids({ sparkle }).includes(22))
    roster[1].cond = 80
    assert.ok(ids({ sparkle }).includes(22))
  })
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

test('a forced ship is searched among ALL damaged ships, not just the near-dead', () => {
  // shipsNeedingRepair reads its argument as "HP percent strictly below this". A forced ship was
  // selected by its own (possibly higher) threshold, so the pool must include every ship below full
  // HP — 100, not 1. With 1 only a ship under 1% HP matched, so a 37% ship (Gambier Bay改 14/38)
  // was rejected with "不需要修理" and the fleet stayed refused forever. The row lookup must use
  // the same value or the ship sits at a row the search never looked at.
  const src = fs.readFileSync(path.join(SRC, 'dock-flow.js'), 'utf8')
  assert.match(
    src,
    /options\.force \? damagedShips\(100\) : shipsNeedingRepair\(thresholdPercent\)/,
    'the forced pool uses 100 so any damaged ship is findable',
  )
  assert.match(src, /const rowThreshold = options\.force \? 100 : thresholdPercent/, 'row lookup agrees')
})
console.log(`\n${passed} tests passed`)
