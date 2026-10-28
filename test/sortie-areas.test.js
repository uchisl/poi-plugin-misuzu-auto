'use strict'

/**
 * Checks for the two additions the player asked for: switching worlds before picking a map, and
 * stopping when a wanted ship drops.
 *
 * Both have a trap that is worth pinning down, because neither fails loudly:
 *
 *   - the world tabs are not drawn in numeric order — 7-x sits fourth from the left, where a reader
 *     would expect 4-x.  Pressing by position with a numeric assumption sends the fleet to a map the
 *     player never chose, and every later step looks normal.
 *   - a drop is only reported once, inside `api_battle_result`.  Missing it means the farm keeps going
 *     past the ship it was waiting for, which is invisible until someone checks the dock.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const SRC = path.join(__dirname, '..', 'src')
const areas = require(path.join(SRC, 'data', 'sortie-areas.js'))
const drop = require(path.join(SRC, 'drop-watch.js'))

console.log('world tabs')

test('the drawn order is 1 2 3 7 4 5 6', () => {
  // 7-1 shipped after 6-1 and its tab was appended in the middle, so the row is not 1..7
  assert.deepStrictEqual(areas.worlds(), [1, 2, 3, 7, 4, 5, 6])
})

test('each world maps to the coordinate it was measured at', () => {
  const expected = { 1: 225, 2: 320, 3: 415, 7: 510, 4: 605, 5: 700, 6: 800 }
  for (const [world, gx] of Object.entries(expected)) {
    const tab = areas.worldTab(Number(world))
    assert.ok(tab, `world ${world} has a tab`)
    assert.strictEqual(tab.gx, gx, `world ${world} is at x=${gx}`)
    assert.strictEqual(tab.gy, 670)
  }
})

test('world 4 is the fifth tab, not the fourth', () => {
  // the specific mistake the layout invites: counting positions instead of reading the mapping
  const order = areas.worlds()
  assert.strictEqual(order[3], 7, 'the fourth tab is 7-x')
  assert.strictEqual(order[4], 4, 'the fifth tab is 4-x')
  assert.strictEqual(areas.worldTab(4).gx, 605)
})

test('an unknown world has no tab', () => {
  assert.strictEqual(areas.worldTab(8), null)
  assert.strictEqual(areas.worldTab(0), null)
})

console.log('maps inside a world')

test('the first four maps are on the first page', () => {
  for (let n = 1; n <= 4; n += 1) {
    assert.deepStrictEqual(areas.mapSlot(n), { page: 1, slot: n - 1 })
  }
})

test('anything beyond four needs a page turn', () => {
  assert.deepStrictEqual(areas.mapSlot(5), { page: 2, slot: 0 })
  assert.deepStrictEqual(areas.mapSlot(6), { page: 2, slot: 1 })
})

test('world 7 has no page-turn arrow', () => {
  // the client draws none there, so pressing where it would be lands on whatever is underneath
  assert.strictEqual(areas.hasPageTurn(7), false)
  for (const world of [1, 2, 3, 4, 5, 6]) {
    assert.strictEqual(areas.hasPageTurn(world), true, `world ${world} can page`)
  }
})

console.log('drop recognition')

test('a dropped ship is read from the battle result', () => {
  const body = { api_get_ship: { api_ship_id: 419, api_name: '初霜改二' } }
  const got = drop.readResult(body)
  assert.deepStrictEqual(got.dropped, { id: 419, name: '初霜改二' })
})

test('no drop means no ship', () => {
  // the field is simply absent when nothing dropped
  assert.deepStrictEqual(drop.readResult({}).dropped, null)
  assert.deepStrictEqual(drop.readResult({ api_get_ship: null }).dropped, null)
  assert.deepStrictEqual(drop.readResult(null).dropped, null)
})

test('a name matches any of its forms', () => {
  // the point of a substring test: farming 初霜 should also stop on 初霜改二
  drop.setTargets('初霜')
  assert.strictEqual(drop.matchedTarget('初霜'), '初霜')
  assert.strictEqual(drop.matchedTarget('初霜改'), '初霜')
  assert.strictEqual(drop.matchedTarget('初霜改二'), '初霜')
  assert.strictEqual(drop.matchedTarget('白露'), null)
})

test('several names can be listed at once', () => {
  const parsed = drop.setTargets('明石、大淀,秋月')
  assert.strictEqual(parsed.length, 3)
  assert.strictEqual(drop.matchedTarget('大淀'), '大淀')
  assert.strictEqual(drop.matchedTarget('秋月改'), '秋月')
})

test('an empty target list never matches', () => {
  drop.setTargets('')
  assert.strictEqual(drop.matchedTarget('初霜'), null)
  assert.strictEqual(drop.readResult({ api_get_ship: { api_ship_id: 1, api_name: '初霜' } }).matched, null)
})

test('the result carries which target matched', () => {
  drop.setTargets('初霜')
  const got = drop.readResult({ api_get_ship: { api_ship_id: 419, api_name: '初霜改二' } })
  assert.strictEqual(got.matched, '初霜')
})

test('the flat packet shape is understood too', () => {
  // Some clients report the drop as api_ship_id + api_ship_name rather than as api_get_ship.
  // Reading only the nested form made the watcher see "no drop" for every battle: the log said
  // 等待 johnston forever while the ship was already in the dock.
  drop.setTargets('johnston')
  const got = drop.readResult({ api_ship_id: 595, api_ship_name: 'Johnston' })
  assert.deepStrictEqual(got.dropped, { id: 595, name: 'Johnston' })
  assert.strictEqual(got.matched, 'johnston', 'and it matches case-insensitively')
})

test('a flat name that arrives as an object is still read', () => {
  drop.setTargets('johnston')
  const got = drop.readResult({ api_ship_name: { api_name: 'Johnston' } })
  assert.strictEqual(got.dropped && got.dropped.name, 'Johnston')
})

test('the nested form still wins when both are present', () => {
  drop.setTargets('johnston')
  const got = drop.readResult({
    api_get_ship: { api_ship_id: 1, api_name: 'Johnston' },
    api_ship_name: 'SomethingElse',
  })
  assert.strictEqual(got.dropped.name, 'Johnston')
})

console.log('the flow stops on a drop')

const sortie = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')

test('the sortie checks for a drop before advancing', () => {
  const at = sortie.indexOf('const drop = dropWatch.dropHit()')
  assert.ok(at > 0, 'the drop is checked')
  assert.match(sortie.slice(at, at + 500), /retreat/, 'and it retreats rather than advancing')
})

test('the drop check runs before the ordinary advance decision', () => {
  // a wanted ship in the dock ends the run regardless of how many nodes were still wanted
  const dropAt = sortie.indexOf('const drop = dropWatch.dropHit()')
  const decisionAt = sortie.indexOf('const decision = sortiePlan.decideAfterBattle')
  assert.ok(dropAt > 0 && decisionAt > 0 && dropAt < decisionAt, 'the drop is checked first')
})

test('the targets are armed from the settings at the start of every run', () => {
  // re-armed each run, so editing the field takes effect without restarting the plugin
  const at = sortie.indexOf('dropWatch.setTargets')
  assert.ok(at > 0, 'setTargets is called')
  assert.match(sortie.slice(Math.max(0, at - 400), at), /dropTargets/, 'from the configured names')
})

test('the world is pressed before a map card is chosen', () => {
  const worldAt = sortie.indexOf('sortieAreas.worldTab(world)')
  const cardAt = sortie.indexOf('await tap(spot.point')
  assert.ok(worldAt > 0, 'the tab is found')
  assert.ok(cardAt > worldAt, 'and pressed before the card')
})

console.log(`\n${passed} tests passed`)
