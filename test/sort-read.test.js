'use strict'

/**
 * Checks for reading the ship picker's sort mode.
 *
 * This module exists because the picker's row numbers only mean something relative to a known
 * order, and the order is up to the player.  Assuming it was 等级降序 is what wrote 阿武隈改二 into
 * a slot meant for 球磨改: the client was sorting by 新着, so every row index pointed two ships off.
 *
 * The scores below are measured — a full cycle of the button, read back every press.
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

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'formation-sort.js'), 'utf8')

console.log('the templates')

test('all six modes have a picture to match', () => {
  const dir = path.join(__dirname, '..', 'assets', 'sort')
  for (const mode of ['新着', '损伤', '时间', '疲劳', '等级', '舰种']) {
    assert.ok(fs.existsSync(path.join(dir, `${mode}.png`)), `assets/sort/${mode}.png`)
  }
})

test('the six pictures are all a button-sized crop', () => {
  // measured 73-77 x 34-41; anything wildly different means the wrong region was cropped
  const png = require('../src/vision/png')
  const dir = path.join(__dirname, '..', 'assets', 'sort')
  for (const mode of ['新着', '损伤', '时间', '疲劳', '等级', '舰种']) {
    const img = png.decode(fs.readFileSync(path.join(dir, `${mode}.png`)))
    assert.ok(img.width >= 60 && img.width <= 90, `${mode} width ${img.width}`)
    assert.ok(img.height >= 25 && img.height <= 50, `${mode} height ${img.height}`)
  }
})

test('the mode list matches the files on disk', () => {
  const listed = [...source.matchAll(/SORT_MODES = \[([^\]]+)\]/g)][0][1]
  const names = [...listed.matchAll(/'([^']+)'/g)].map(m => m[1])
  assert.strictEqual(names.length, 6, 'six modes')
  for (const name of names) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'sort', `${name}.png`)), `${name}.png exists`)
  }
})

console.log('the button')

test('the sort button is one measured point', () => {
  assert.match(source, /SORT_BUTTON = \{ gx: 1160, gy: 199 \}/)
})

test('six presses must be enough, so the loop is bounded', () => {
  // one press per mode; running past that means the button moved or the read is wrong
  assert.match(source, /MAX_PRESSES = SORT_MODES\.length \+ 1/)
})

console.log('the threshold')

test('the threshold clears every measured winner', () => {
  // winners measured across a full cycle: 1.000, 0.9995, 0.9942, 1.000, 1.000, 1.000
  const threshold = Number([...source.matchAll(/SORT_SCORE = ([\d.]+)/g)][0][1])
  assert.ok(threshold <= 0.994, `threshold ${threshold} must not reject the worst real match (0.9942)`)
})

test('the threshold rejects every measured runner-up', () => {
  // runner-ups measured: 0.574, 0.7534, 0.7366, 0.000, 0.7164, 0.7868
  const threshold = Number([...source.matchAll(/SORT_SCORE = ([\d.]+)/g)][0][1])
  assert.ok(threshold > 0.7868, `threshold ${threshold} must be above the best runner-up (0.7868)`)
})

test('an ambiguous reading is reported as unknown, not guessed', () => {
  assert.match(source, /mode: best\.score >= SORT_SCORE \? best\.mode : null/, 'below the threshold there is no answer')
})

console.log('the wanted order')

test('level sorting is the one this flow wants', () => {
  // it is the order `rosterOrder` reproduces, so a row index computed there means something
  assert.match(source, /WANTED_MODE = '等级'/)
})

test('the picker is corrected before a row number is used', () => {
  const flow = fs.readFileSync(path.join(__dirname, '..', 'src', 'formation-flow.js'), 'utf8')
  const openAt = flow.indexOf('const opened = await openPicker(i)')
  const sortAt = flow.indexOf('formationSort.forceSortMode')
  const placeAt = flow.indexOf('await placeShip(deckId, i, shipId')
  assert.ok(openAt > 0 && sortAt > openAt, 'the order is checked after the picker opens')
  assert.ok(placeAt > sortAt, 'and before any row is clicked')
})

test('a failed correction refuses to place the ship', () => {
  const flow = fs.readFileSync(path.join(__dirname, '..', 'src', 'formation-flow.js'), 'utf8')
  const block = flow.slice(flow.indexOf('const sorted = await formationSort.forceSortMode'))
  assert.match(block.slice(0, 300), /if \(!sorted\.ok\)/, 'the failure is checked')
  assert.match(block.slice(0, 400), /return \{ ok: false, placed, reason: sorted\.reason \}/, 'and stops the composition')
})

console.log(`\n${passed} tests passed`)
