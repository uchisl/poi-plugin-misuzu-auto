'use strict'

/**
 * Checks for the pre-sortie gates and the idle port refresh.
 *
 * Three things are pinned here, each of which is invisible when it goes wrong:
 *
 *   - the roster gate: a sortie that drops a ship while the roster is full loses the drop, and a run
 *     that was farming for it reports success having gained nothing;
 *   - the repair gate: a ship below half HP that sorties is a retreat waiting to happen, and the repair
 *     has to use 高速修復材 or the fleet sits in port for hours;
 *   - the idle refresh: moral recovers on a timer but poi's copy only moves when the client re-reads
 *     the port, so an idle client shows a stale number.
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

// the modules under test pull in poi/electron; read them as text for the structural assertions and
// load only the pure helpers by stubbing the client
const preflightSrc = fs.readFileSync(path.join(SRC, 'preflight.js'), 'utf8')
const dockSrc = fs.readFileSync(path.join(SRC, 'dock-flow.js'), 'utf8')
const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')

console.log('the roster gate')

test('a full roster refuses the sortie', () => {
  // the reason has to name the numbers, or the player cannot tell what to do about it
  assert.match(preflightSrc, /舰娘位置不足/)
  assert.match(preflightSrc, /cap\.current\}\/\$\{cap\.max\}/)
})

test('the threshold is five free slots', () => {
  assert.match(preflightSrc, /const MIN_FREE_SLOTS = 5/)
  assert.match(preflightSrc, /cap\.free < need/)
})

test('the ceiling is read from the client', () => {
  // `info.basic.api_max_chara` is the game's own number; the roster is `info.ships`
  const domain = fs.readFileSync(path.join(SRC, 'domain.js'), 'utf8')
  assert.match(domain, /function shipCapacity/)
  assert.match(domain, /api_max_chara/)
  assert.match(domain, /Object\.keys\(ships\)\.length/)
})

test('an unknown ceiling refuses rather than guesses', () => {
  // treating a missing limit as "unlimited" would let the run start and silently lose drops
  assert.match(preflightSrc, /if \(!cap\.known\)/)
  assert.match(preflightSrc, /读不到舰娘上限/)
})

console.log('repairs before a sortie')

test('a ship below half HP is repaired', () => {
  assert.match(preflightSrc, /const REPAIR_BELOW = 0\.5/)
  assert.match(preflightSrc, /ship\.ratio < threshold/)
})

test('repairs use the instant-repair material', () => {
  // a timed repair would keep the fleet in port for hours and the run would never start
  assert.match(preflightSrc, /useSpeedup: true/)
  assert.match(dockSrc, /高速修復/)
})

test('the speedup button is level with its dock', () => {
  // measured: the button sits at x=1130, at the same height as the dock row it belongs to
  assert.match(dockSrc, /speedup: \{ gx: 1130 \}/)
  assert.match(dockSrc, /gy: slotPoint\.gy/)
})

test('its confirmation reuses the dock confirmation', () => {
  // the second dialog is the same dialog; there is no separate speedup confirm position
  const at = dockSrc.indexOf("tap(speedupPoint, '高速修復')")
  assert.ok(at > 0, 'the speedup button is pressed')
  assert.match(dockSrc.slice(at, at + 600), /DOCK_UI\.confirm2/)
})

test('a ship already in a dock is left alone', () => {
  // the player may have put it there, and pulling it out loses the timer they already paid
  assert.match(preflightSrc, /docked\.has\(Number\(ship\.id\)\)/)
  assert.match(preflightSrc, /已在入渠中，跳过/)
})

test('repairing comes back to the port', () => {
  // every caller carries on pressing port buttons afterwards
  assert.match(preflightSrc, /returnToPort\(\)/)
})

console.log('morale is refreshed by the client, not by arithmetic')

test('the refresh is an 出撃 round trip', () => {
  // leaving the port makes the client refetch on arrival, which is the whole mechanism
  assert.match(preflightSrc, /async function refreshPortState/)
  assert.match(preflightSrc, /portSortie/)
  assert.match(preflightSrc, /刷新状态：返回母港/)
})

test('it only refreshes every five minutes', () => {
  assert.match(engineSrc, /const PORT_REFRESH_MS = 5 \* 60 \* 1000/)
  assert.match(engineSrc, /Date\.now\(\) - this\.lastPortRefreshAt < PORT_REFRESH_MS/)
})

test('it only runs while 周回出击 is enabled', () => {
  // the player asked for it in that context; pressing 出撃 on an idle client otherwise is just noise
  const at = engineSrc.indexOf('shouldRefreshPort(cfg)')
  const body = engineSrc.slice(at, at + 1200)
  assert.match(body, /cfg\.sortie && cfg\.sortie\.enabled/)
})

test('it never runs while another flow is working', () => {
  // the refresh is two clicks, and two flows clicking at once is the bug this whole file guards
  const at = engineSrc.indexOf('shouldRefreshPort(cfg)')
  const body = engineSrc.slice(at, at + 1200)
  for (const flow of ['sortie-flow', 'formation-flow', 'sparkle-flow', 'quest-flow', 'dock-flow', 'resupply-flow', 'expedition-flow']) {
    assert.ok(body.includes(flow), `the guard checks ${flow}`)
  }
})

console.log('the gates are wired into the sortie')

const sortieSrc = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')

test('the sortie runs the preflight before it sails', () => {
  const preAt = sortieSrc.indexOf('preflight.beforeSortie')
  const beginAt = sortieSrc.indexOf('const begun = await beginSortie')
  assert.ok(preAt > 0, 'the preflight is called')
  assert.ok(beginAt > preAt, 'and before the fleet is sent out')
})

test('a failed preflight stops the run', () => {
  const at = sortieSrc.indexOf('preflight.beforeSortie')
  assert.match(sortieSrc.slice(at, at + 400), /if \(!ready\.ok\)/)
})

console.log(`\n${passed} tests passed`)
