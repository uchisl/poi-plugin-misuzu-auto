'use strict'

/**
 * Checks for drum planning on transport expeditions.
 *
 * Expedition 21 requires three ships carrying a drum just to *succeed*, and four drums across three
 * carriers for the great-success bonus.  Two separate bugs made the planner miss that, and both are
 * pinned here:
 *
 *   1. A ship's existing loadout was counted against it, so three of the five picked ships read as
 *      "no room for a drum" and only two carriers came out.  A composition replaces the loadout, so
 *      the whole rack is available.
 *   2. The composition stage ordered candidates by landing-craft capability first, which pushed
 *      ships with full racks to the front.  When drums are a success requirement the free rack has
 *      to win.
 */

const assert = require('assert')
const path = require('path')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const SRC = path.join(__dirname, '..', 'src')

/**
 * Load `compose` with poi stubbed out.
 *
 * The pure helpers are what these tests exercise; nothing here presses a button or reads the client.
 * `log` is left alone deliberately — `ezexped` reaches into its full surface (`info`, `warn`, …) and
 * a partial stub turns a missing expedition rule into a TypeError instead of a readable answer.
 */
function loadCompose() {
  const poiFile = path.join(SRC, 'poi.js')
  if (require('fs').existsSync(poiFile)) {
    const exports = { getStore: () => ({}), getShips: () => ({}), onResponse: () => () => {} }
    require.cache[poiFile] = { id: poiFile, filename: poiFile, loaded: true, exports }
  }
  return require(path.join(SRC, 'compose.js'))
}

const compose = loadCompose()

/** A destroyer-shaped ship. `slots` is the rack size; `used` what it currently carries. */
const ship = (id, slots, used = 0, stype = 2, name = `ship${id}`) => ({
  id,
  name,
  displayName: name,
  api_lv: 30,
  api_stype: stype,
  slotCount: slots,
  slotUsed: used,
  // type 30 (drum) mountable, several other types too
  equipType: { 1: 1, 5: 1, 12: 1, 14: 1, 15: 1, 21: 1, 30: 1, 33: 1, 36: 1, 37: 1, 39: 1, 43: 1, 54: 1 },
})

console.log('rack size, not empty slots')

test('a full rack can still take drums', () => {
  // the bug: `3/3 used` read as capacity 0, so the ship was skipped as a drum carrier entirely
  assert.strictEqual(compose.drumCapacity(ship(1, 3, 3)), 3, 'three slots, three drums')
  assert.strictEqual(compose.drumCapacity(ship(2, 3, 0)), 3, 'empty rack, same answer')
  assert.strictEqual(compose.drumCapacity(ship(3, 2, 2)), 2)
})

test('the plan may use every slot the ship has', () => {
  // `freeSlots` used to subtract the current loadout; a composition replaces it, so nothing is used
  assert.strictEqual(compose.freeSlots(ship(4, 4, 4)), 4)
  assert.strictEqual(compose.freeSlots(ship(5, 2, 0)), 2)
})

test('a ship that cannot mount type 30 has no drum capacity', () => {
  const noDrum = ship(6, 3, 0)
  noDrum.equipType = { 1: 1, 5: 1 } // guns and torpedoes only
  assert.strictEqual(compose.drumCapacity(noDrum), 0)
})

test('slot count falls back sensibly when the field is missing', () => {
  const bare = { id: 7, name: 'x', equipType: ship(7, 1).equipType, api_slot: [1, 2, 3] }
  assert.strictEqual(compose.drumCapacity(bare), 3, 'falls back to the api_slot array length')
})

console.log('the planner orders by rack when drums are required')

const solverSource = require('fs').readFileSync(path.join(SRC, 'solver.js'), 'utf8')

test('a success-level drum requirement outranks landing craft', () => {
  // `drums` / `drumCarriers` gate the expedition; missing them fails it outright
  assert.match(solverSource, /needSuccessDrumSlots = Number\(spec\.drums\) > 0 \|\| Number\(spec\.drumCarriers\) > 0/)
  const filler = solverSource.slice(solverSource.indexOf('const byFiller'))
  const firstCheck = filler.slice(0, 400)
  assert.ok(
    firstCheck.indexOf('needSuccessDrumSlots') < firstCheck.indexOf('daihatsuWanted'),
    'the slot check comes before the landing-craft preference',
  )
})

test('the composition order uses the same rule', () => {
  // `byCompo` is what the composition stage reads, so fixing only `byFiller` left the bug in place.
  // Its two inputs — `daihatsuPicks` and `rest` — are where the ordering is actually decided.
  const at = solverSource.indexOf('const byCompo')
  const before = solverSource.slice(Math.max(0, at - 1200), at)
  assert.match(before, /needSuccessDrumSlots/, 'the order accounts for the requirement')
  assert.match(before, /freeSlotOf/, 'and sorts by rack space')
  // both halves must be sorted by rack, not just the leftover pool
  const daihatsuHalf = before.slice(before.indexOf('daihatsuPicks ='))
  assert.match(daihatsuHalf, /freeSlotOf\(b\) - freeSlotOf\(a\)/, 'the landing-craft ships are re-sorted too')
})

test('a great-success-only target does not override landing craft', () => {
  // missing the bonus costs a percentage point, so a daihatsu-capable ship is still the better pick
  assert.match(solverSource, /needDrumSlots = needSuccessDrumSlots \|\| Number\(spec\.gsDrums\) > 0/,
    'the two strengths are distinguished')
})

console.log('the composition ends up satisfiable')

test('twenty-one needs three carriers and four drums', () => {
  // `successDrumTargets` answers from the ezexped plugin, which is not loaded in a bare node
  // process; the built-in table in `great-success` is the one that ships with the plugin.
  const great = require(path.join(SRC, 'great-success.js'))
  const rule = great.drumRequirement(21)
  assert.ok(rule, 'expedition 21 has a drum rule')
  assert.strictEqual(rule.ships, 3, 'three ships must carry a drum')
  assert.strictEqual(rule.drums, 4, 'four drums in total')
})

test('a hand-built pool of full-rack destroyers can meet it', () => {
  // five destroyers, all with their racks already full; the planner must still find three carriers
  const ships = [1, 2, 3, 4, 5].map(id => ship(id, 3, 3))
  const spec = {
    minShips: 5,
    compoOptions: [{ DD: 5 }],
    fsLevel: 0,
    fsTypeAbbr: null,
    levelSum: 0,
    morale: 0,
    totals: {},
    drums: 0,
    drumCarriers: 3,
    gsDrums: 4,
    gsDrumCarriers: 3,
    gsTypes: ['GSRateDrum', 'DrumCount'],
  }
  const drums = []
  for (let i = 0; i < 8; i += 1) {
    drums.push({ instanceId: 100 + i, masterId: 75, name: 'ドラム缶(輸送用)', isDrum: true, holder: 900 + i })
  }
  const result = compose.compose({
    missionId: 21,
    spec,
    ships,
    equipment: drums,
    options: { greatSuccess: true },
  })
  const carriers = result.picks.filter(pick => (pick.drums || 0) > 0).length
  assert.strictEqual(carriers, 3, `three carriers, got ${carriers}`)
  assert.strictEqual(result.drumsPlanned, 4, 'four drums in total')
  assert.strictEqual(result.warnings.filter(w => /桶不足/.test(w)).length, 0, 'nothing was reported short')
})

console.log(`\n${passed} tests passed`)
