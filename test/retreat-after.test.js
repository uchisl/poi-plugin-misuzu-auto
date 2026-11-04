'use strict'

/**
 * 打完 N 场撤退.
 *
 * The player's rule: some runs are worth exactly N fights and no more.  The danger this locks
 * down is ordering — the retreat has to be decided *before* 進撃 is pressed, because after that
 * press the fleet is committed to one more node.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')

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

const sortieSrc = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
const settingsSrc = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')

console.log('打完 N 场撤退')

test('the setting exists and defaults to never', () => {
  assert.match(settingsSrc, /retreatAfterNode: 0/, '0 means never retreat on count')
})

test('the check runs before 進撃 is pressed', () => {
  // the whole point: once 進撃 is pressed the fleet has already spent the next node
  const retreatAt = sortieSrc.indexOf('retreatAfterNode) || 0')
  const advanceAt = sortieSrc.indexOf("sortieUi.SORTIE_UI.advance, '「進撃」'")
  assert.ok(retreatAt > 0, 'the setting is read in the flow')
  assert.ok(advanceAt > 0, 'and the advance press is still there')
  assert.ok(retreatAt < advanceAt, 'the retreat is decided before the advance')
})

test('it retreats with the ordinary 撤退 press', () => {
  const at = sortieSrc.indexOf('retreatAfterNode) || 0')
  const body = sortieSrc.slice(at, at + 900)
  assert.match(body, /SORTIE_UI\.retreat/, 'it presses 撤退')
  assert.match(body, /portIsShowing/, 'and waits until the port is actually back')
  assert.match(body, /action: 'retreat'/, 'reporting a retreat, not a failure')
})

test('0 disables it', () => {
  const at = sortieSrc.indexOf('retreatAfterNode) || 0')
  const body = sortieSrc.slice(at, at + 200)
  assert.match(body, /retreatAfter > 0/, 'guarded on the setting being positive')
})

test('a wanted drop still wins over the count', () => {
  // both are retreats, but the drop is the better reason to report
  const dropAt = sortieSrc.indexOf('dropWatch.dropHit()')
  const retreatAt = sortieSrc.indexOf('retreatAfterNode) || 0')
  assert.ok(dropAt > 0, 'the drop check is there')
  assert.ok(dropAt < retreatAt, 'it is asked first')
})

test('the panel exposes an input for it', () => {
  const panelSrc = fs.readFileSync(path.join(SRC, 'ui', 'panel.js'), 'utf8')
  assert.match(panelSrc, /retreatAfterNode/, 'the field is wired')
  assert.match(panelSrc, /打完 N 场撤退/, 'and labelled')
})

console.log(`\n${passed} tests passed`)
