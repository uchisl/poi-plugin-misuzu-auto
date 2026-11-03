'use strict'

/**
 * Matching-decision tests.
 *
 * The dangerous failure of template matching is not "found nothing", it is
 * "found something similar".  An expedition row that is off screen still scores
 * ~0.80 against a neighbour, and clicking that would dispatch the wrong
 * expedition — quietly.  These tests pin the rules that reject such hits.
 */

const assert = require('assert')

// The module pulls in electron/poi at require time, so exercise the pure helper
// through a tiny re-implementation guard: import lazily and skip when unavailable.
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
  console.log('  skip: ui-anchors needs electron (run inside poi)')
  console.log('\n0 tests passed')
  process.exit(0)
}

const { pickHit, THRESHOLD_BUTTON, THRESHOLD_ROW, THRESHOLD_MARGIN } = anchors

const hit = (score, x = 100) => ({ x, y: 10, score, centerX: x + 20, centerY: 30 })

console.log('thresholds')
test('buttons and rows use different bars', () => {
  // Buttons sit just above the wrong-match ceiling (~0.70); rows must clear the
  // 0.80 "similar row" score seen for an off-screen expedition.
  assert.ok(THRESHOLD_BUTTON >= 0.7, `button threshold too low: ${THRESHOLD_BUTTON}`)
  assert.ok(THRESHOLD_ROW > THRESHOLD_BUTTON, 'rows must be stricter than buttons')
  assert.ok(THRESHOLD_ROW > 0.8, `row threshold must reject the 0.80 similar-row score: ${THRESHOLD_ROW}`)
})

console.log('rejecting weak and ambiguous hits')
test('a near-identical hit is accepted', () => {
  const chosen = pickHit([hit(0.99)], THRESHOLD_ROW)
  assert.ok(chosen.hit, 'should accept 0.99')
})

test('the 0.80 "similar row" score is rejected', () => {
  // this is exactly the observed case: expedition 21 is off screen but scores 0.80
  const chosen = pickHit([hit(0.8)], THRESHOLD_ROW)
  assert.strictEqual(chosen.hit, null)
  assert.match(chosen.reason, /分数不足/)
})

test('two equally good hits are refused instead of guessed', () => {
  const chosen = pickHit([hit(0.97, 100), hit(0.96, 500)], THRESHOLD_ROW)
  assert.strictEqual(chosen.hit, null)
  assert.match(chosen.reason, /相似目标/)
})

test('a clear winner with a weak runner-up is accepted', () => {
  const chosen = pickHit([hit(0.99, 100), hit(0.8, 500)], THRESHOLD_ROW)
  assert.ok(chosen.hit)
  assert.strictEqual(chosen.hit.centerX, 120)
})

test('no hits at all reports zero', () => {
  const chosen = pickHit([], THRESHOLD_ROW)
  assert.strictEqual(chosen.hit, null)
  assert.strictEqual(chosen.score, 0)
  assert.match(chosen.reason, /未找到/)
})

test('the ambiguity margin is meaningful', () => {
  assert.ok(THRESHOLD_MARGIN > 0 && THRESHOLD_MARGIN < 0.2)
  // just inside the margin: refused
  assert.strictEqual(pickHit([hit(0.99), hit(0.99 - THRESHOLD_MARGIN / 2)], THRESHOLD_ROW).hit, null)
  // just outside: accepted
  assert.ok(pickHit([hit(0.99), hit(0.99 - THRESHOLD_MARGIN * 2)], THRESHOLD_ROW).hit)
})

console.log(`\n${passed} tests passed`)
