'use strict'

/**
 * 能動分岐 tests.
 *
 * Two rules carry the whole feature, and both were measured on a live 2-2 run before they were
 * written down:
 *
 *   1. Only `api_select_route` means "pick a direction".  Cells 4 and 7 of that run also
 *      reported `api_event_id: 6` with no route list — pressing there would have clicked the map
 *      for nothing.
 *   2. The press is the player's, per cell.  Nothing in the packets says which way to go.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const branch = require('../src/branch-point')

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

const mapPacket = body => ({ path: '/kcsapi/api_req_map/next', body })

console.log('arriving at a branch point')

test('api_select_route is what marks a branch point', () => {
  branch.reset()
  assert.strictEqual(branch.atBranchPoint(), false)
  // the real packet from the measured run: cell 15, offering 11 and 16
  branch.noteResponse(
    mapPacket({ api_no: 15, api_event_id: 6, api_event_kind: 2, api_select_route: { api_select_cells: [11, 16] } }),
  )
  assert.strictEqual(branch.atBranchPoint(), true)
  assert.deepStrictEqual(branch.choicesFor(), [11, 16])
  assert.strictEqual(branch.position().cell, 15)
})

test('an ordinary cell numbered 6 is not a branch point', () => {
  // measured: cells 4 and 7 reported event id 6 with no route list
  branch.reset()
  branch.noteResponse(mapPacket({ api_no: 7, api_event_id: 6, api_event_kind: 0 }))
  assert.strictEqual(branch.atBranchPoint(), false, 'event id alone is not enough')
})

test('only map packets are considered', () => {
  branch.reset()
  const noted = branch.noteResponse({
    path: '/kcsapi/api_port/port',
    body: { api_select_route: { api_select_cells: [1] } },
  })
  assert.strictEqual(noted, null)
  assert.strictEqual(branch.atBranchPoint(), false)
})

test('a newer cell replaces the older one', () => {
  branch.reset()
  branch.noteResponse({ path: '/kcsapi/api_req_map/start', body: { api_cell_data: { api_no: 4, api_event_id: 6 } } })
  assert.strictEqual(branch.position().cell, 4)
  branch.noteResponse(mapPacket({ api_no: 9, api_event_id: 4 }))
  assert.strictEqual(branch.position().cell, 9)
})

console.log('pressing the direction')

test('a press bound to the cell is used', () => {
  branch.reset()
  branch.noteResponse(
    mapPacket({ api_no: 15, api_event_id: 6, api_select_route: { api_select_cells: [11, 16] } }),
  )
  const press = branch.pressFor({ enabled: true, points: [{ cell: 15, x: 600, y: 640 }] })
  assert.strictEqual(press.x, 600)
  assert.strictEqual(press.y, 640)
  assert.strictEqual(press.exact, true)
})

test('an unbound press is the catch-all', () => {
  branch.reset()
  branch.noteResponse(
    mapPacket({ api_no: 15, api_event_id: 6, api_select_route: { api_select_cells: [11, 16] } }),
  )
  const press = branch.pressFor({ enabled: true, points: [{ cell: 0, x: 500, y: 620 }] })
  assert.strictEqual(press.x, 500)
  assert.strictEqual(press.exact, false)
})

test('a press bound to a different cell is not used', () => {
  branch.reset()
  branch.noteResponse(
    mapPacket({ api_no: 15, api_event_id: 6, api_select_route: { api_select_cells: [11, 16] } }),
  )
  // pressing a spot meant for another branch would take the wrong road
  assert.strictEqual(branch.pressFor({ enabled: true, points: [{ cell: 9, x: 600, y: 640 }] }), null)
})

test('the switch turns the whole thing off', () => {
  branch.reset()
  branch.noteResponse(
    mapPacket({ api_no: 15, api_event_id: 6, api_select_route: { api_select_cells: [11, 16] } }),
  )
  assert.strictEqual(branch.pressFor({ enabled: false, points: [{ cell: 15, x: 600, y: 640 }] }), null)
})

test('a press outside the 1200x720 canvas is refused', () => {
  assert.strictEqual(branch.validPoint({ x: 0, y: 300 }), false)
  assert.strictEqual(branch.validPoint({ x: 1200, y: 300 }), false)
  assert.strictEqual(branch.validPoint({ x: 600, y: 720 }), false)
  assert.strictEqual(branch.validPoint({ x: 600, y: 640 }), true)
  assert.strictEqual(branch.validPoint({ x: '', y: 640 }), false)
  assert.strictEqual(branch.validPoint(null), false)
})

console.log('timing')

test('the press waits five seconds after the caption appears', () => {
  // The prompt fades in; a press sent while it animates is swallowed.
  assert.strictEqual(branch.SETTLE_MS, 5000)
})

test('the next look happens ten seconds after the press', () => {
  // The player's number: the client needs that long to move the fleet and paint the next screen.
  assert.strictEqual(branch.RECHECK_MS, 10000)
})

test('the settle wait sits between the screen check and the press', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'branch-point.js'), 'utf8')
  const at = src.indexOf('async function chooseDirection')
  const body = src.slice(at, at + 2600)
  const checkAt = body.indexOf('captionOnScreen')
  const waitAt = body.indexOf('SETTLE_MS')
  const pressAt = body.indexOf('await tap(')
  assert.ok(checkAt > 0, 'it confirms the screen first')
  assert.ok(waitAt > checkAt, 'then waits')
  assert.ok(pressAt > waitAt, 'and only then presses')
})

test('the sortie flow waits the recheck interval rather than a short pause', () => {
  const flowSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  assert.match(flowSrc, /pacing\.pause\(branchPoint\.RECHECK_MS\)/, 'the ten-second wait is wired')
  assert.ok(
    !/pacing\.pause\(1200\)\s*\n\s*continue/.test(flowSrc),
    'the old 1.2 s pause between the press and the next look is gone',
  )
})

console.log('the caption on screen')

test('the caption template exists and the threshold sits in the measured gap', () => {
  const fs = require('fs')
  const path = require('path')
  const screen = require('../src/branch-screen')
  const file = path.join(__dirname, '..', 'assets', 'templates', 'branch-caption.png')
  assert.ok(fs.existsSync(file), 'template file')
  // measured on a live branch screen: 1.0000 true, 0.3037 for the best false position
  assert.ok(screen.CAPTION_SCORE > 0.5, 'well above the false positive')
  assert.ok(screen.CAPTION_SCORE <= 1, 'and reachable by a true match')
})

test('a missing frame is reported as not showing, not as an error', () => {
  const screen = require('../src/branch-screen')
  assert.strictEqual(screen.captionShowing(null).ok, false)
  assert.strictEqual(screen.captionShowing({}).ok, false)
})

test('the caption is read at its fixed spot, not searched for', () => {
  // Measured bug: `match()` was handed an already-prepared template, so it re-read float luma as
  // RGBA and the score was meaningless — a screen whose caption was plainly up scored nothing, and
  // the press never happened.  The check is now a fixed-point comparison, which also cannot latch
  // onto a look-alike elsewhere on the map.
  const screen = require('../src/branch-screen')
  assert.ok(screen.CAPTION_AT, 'the spot is declared')
  assert.strictEqual(screen.CAPTION_AT.x, 400, 'the region the player drew')
  assert.strictEqual(screen.CAPTION_AT.y, 600)
})

test('a frame cut from the live screen scores as a match', () => {
  // The fixture is a real 1200x720 capture taken at a branch point, so this exercises the same
  // path the flow does: decode, gray, compare at the fixed spot.
  const fs = require('fs')
  const path = require('path')
  const png = require('../src/vision/png')
  const screen = require('../src/branch-screen')
  const fixture = path.join(__dirname, 'fixtures', 'branch-frame.png')
  if (!fs.existsSync(fixture)) {
    console.log('    (skipped: no captured frame)')
    return
  }
  const frame = png.decode(fs.readFileSync(fixture))
  const result = screen.captionShowing(frame)
  assert.strictEqual(result.ok, true, `expected the caption, scored ${result.score}`)
  assert.ok(result.score >= screen.CAPTION_SCORE, `score ${result.score}`)
})

console.log(`\n${passed} tests passed`)
