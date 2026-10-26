'use strict'

/**
 * Anchor-map consistency checks.
 *
 * These do not touch the game: they only assert that the flow's required anchors
 * exist in the catalogue and that the ones which must stay *optional* really are.
 * The expensive, real-game verification is done separately by driving the UI; this
 * file catches the wiring mistakes that would otherwise only show up as a mysterious
 * "缺少校准锚点" at 3am.
 */

const assert = require('assert')

let anchors = null
try {
  anchors = require('../src/ui-anchors')
} catch (_) {
  anchors = null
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

if (!anchors) {
  console.log('  skip: ui-anchors needs @electron/remote (run inside poi)')
  console.log('\n0 tests passed')
  process.exit(0)
}

const flow = require('../src/expedition-flow')

/** Look a catalogue entry up by name, including the dynamically generated ones. */
const entry = name => anchors.catalogEntry(name)

console.log('required anchors')
test('every required expedition anchor is in the catalogue', () => {
  for (const name of Object.values(flow.REQUIRED)) {
    assert.ok(entry(name), `${name} must be calibratable`)
  }
})

test('the report button is optional so recall does not block dispatch', () => {
  const report = entry('expedition.report')
  assert.ok(report, 'expedition.report must be in the catalogue')
  assert.strictEqual(report.optional, true, 'uncalibrated report must not block other flows')
})

test('the port home button is optional too', () => {
  const home = entry('port.home')
  assert.ok(home)
  assert.strictEqual(home.optional, true)
})

test('the supply button is optional (not every confirm screen has it)', () => {
  const supply = entry('expedition.resupply')
  assert.ok(supply)
  assert.strictEqual(supply.optional, true)
})

console.log('generated anchors')
test('mission rows are generated for any expedition id', () => {
  for (const id of [2, 5, 21, 37, 142]) {
    const row = entry(`expedition.mission${id}`)
    assert.ok(row, `mission${id} must be generated`)
    assert.strictEqual(row.row, true, 'mission rows must be searched, not clicked blindly')
  }
})

test('sea-area tabs are generated for all six sectors', () => {
  const areas = require('../src/data/expedition-areas')
  for (const area of areas.AREAS) {
    const tab = entry(areas.areaAnchor(area.key))
    assert.ok(tab, `${area.key} tab must be generated`)
    assert.notStrictEqual(tab.row, true, 'a tab is a button, not a scrollable row')
  }
})

test('the six port buttons are all calibratable', () => {
  for (const name of ['port.sortie', 'port.formation', 'port.supply', 'port.remodel', 'port.dock', 'port.factory']) {
    assert.ok(entry(name), `${name} must be in the catalogue`)
  }
})

console.log('navigation wiring')
test('the port step presses 出撃 and the submenu step presses 遠征', () => {
  assert.strictEqual(flow.actionFor('port').anchor, flow.REQUIRED.portSortie)
  assert.strictEqual(flow.actionFor('sortieMenu').anchor, flow.REQUIRED.expeditionEntry)
})

test('the flow helper for a fleet tab matches the catalogue naming', () => {
  assert.strictEqual(flow.fleetAnchor(3), 'expedition.fleet3')
  assert.ok(entry(flow.fleetAnchor(3)))
})

test('the flow helper for a mission row matches the catalogue naming', () => {
  assert.strictEqual(flow.missionAnchor(21), 'expedition.mission21')
  assert.ok(entry(flow.missionAnchor(21)))
})

console.log(`\n${passed} tests passed`)
