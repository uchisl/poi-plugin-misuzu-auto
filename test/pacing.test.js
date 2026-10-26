'use strict'

/**
 * Checks for the aim offset and the wait spread.
 *
 * The distributions are sampled rather than inspected, because the whole point of the
 * module is statistical.  Each assertion is generous enough not to flake on a bad run
 * while still failing loudly if the shape is wrong.
 */

const assert = require('assert')
const pacing = require('../src/pacing')
const { settings } = require('../src/settings')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('aim offset')

test('a zero radius means an exact click', () => {
  for (let i = 0; i < 50; i += 1) {
    const { dx, dy } = pacing.jitterOffset(0)
    assert.strictEqual(dx, 0)
    assert.strictEqual(dy, 0)
  }
})

test('every offset stays inside the 10×10 box', () => {
  // 5 is the default radius, so the box is 10 game pixels wide: 5 either side.
  for (let i = 0; i < 5000; i += 1) {
    const { dx, dy } = pacing.jitterOffset(5)
    assert.ok(Math.abs(dx) <= 5, `dx out of box: ${dx}`)
    assert.ok(Math.abs(dy) <= 5, `dy out of box: ${dy}`)
  }
})

test('most clicks land near the centre, not spread evenly', () => {
  // A uniform offset would put only 25% of samples inside the inner half of the box.  The
  // centre-biased one puts roughly 47% there (two independent normals at sigma = r/2 each
  // land within r/2 with probability ~0.68, so ~0.68² ≈ 0.47).  The bar is set between
  // those two numbers with room for sampling noise, which makes the check both meaningful
  // and stable — an earlier version asked for > 0.5 and failed half the time.
  let within = 0
  const samples = 5000
  for (let i = 0; i < samples; i += 1) {
    const { dx, dy } = pacing.jitterOffset(5)
    if (Math.abs(dx) <= 2.5 && Math.abs(dy) <= 2.5) within += 1
  }
  const fraction = within / samples
  assert.ok(fraction > 0.38, `only ${fraction.toFixed(3)} of clicks landed in the inner half (uniform would be 0.25)`)
  assert.ok(fraction < 0.6, `${fraction.toFixed(3)} suggests clamping at the edges rather than a normal spread`)
})

test('the mean offset is centred on the target', () => {
  let sx = 0
  let sy = 0
  const samples = 5000
  for (let i = 0; i < samples; i += 1) {
    const { dx, dy } = pacing.jitterOffset(5)
    sx += dx
    sy += dy
  }
  // With 5000 samples of sigma 2.5 the standard error is ~0.035 px, so 0.5 is safe.
  assert.ok(Math.abs(sx / samples) < 0.5, `x drifts: ${(sx / samples).toFixed(3)}`)
  assert.ok(Math.abs(sy / samples) < 0.5, `y drifts: ${(sy / samples).toFixed(3)}`)
})

test('aim moves the point but keeps it in the box', () => {
  for (let i = 0; i < 200; i += 1) {
    const aimed = pacing.aim(600, 360, 5)
    assert.ok(Math.abs(aimed.gx - 600) <= 5)
    assert.ok(Math.abs(aimed.gy - 360) <= 5)
  }
})

test('a radius of 0 pins the aim to the exact point', () => {
  const aimed = pacing.aim(613, 320, 0)
  assert.strictEqual(aimed.gx, 613)
  assert.strictEqual(aimed.gy, 320)
})

console.log('wait spread')

test('waits are never shorter than the tuned base', () => {
  // The extra time is added, never taken away: every wait is a minimum that covers an
  // animation, and shortening one would bring back the flakiness the tuning removed.
  for (let i = 0; i < 2000; i += 1) {
    const ms = pacing.delayFor(1200, 0.5)
    assert.ok(ms >= 1200, `wait shrank to ${ms}`)
    assert.ok(ms <= Math.round(1200 * 1.5), `wait grew too far: ${ms}`)
  }
})

test('the waits actually vary', () => {
  const seen = new Set()
  for (let i = 0; i < 200; i += 1) seen.add(pacing.delayFor(1500, 0.5))
  assert.ok(seen.size > 50, `only ${seen.size} distinct waits in 200 draws`)
})

test('a spread of 0 gives the exact base', () => {
  for (let i = 0; i < 100; i += 1) assert.strictEqual(pacing.delayFor(900, 0), 900)
})

test('a zero base means no wait', () => {
  assert.strictEqual(pacing.delayFor(0), 0)
})

console.log('settings')

test('the defaults are a 10×10 aim box and some spread', () => {
  const safety = settings.get().safety
  assert.strictEqual(pacing.clickRadius(), 5, 'default radius must be half of a 10px box')
  const spread = pacing.intervalSpread()
  assert.ok(spread > 0 && spread < 1, `spread should be a sensible fraction, got ${spread}`)
})

test('a radius of 0 in the settings is honoured, not treated as missing', () => {
  const saved = settings.get().safety
  settings.update(current => ({ ...current, safety: { ...current.safety, clickRadius: 0 } }))
  try {
    assert.strictEqual(pacing.clickRadius(), 0)
    const aimed = pacing.aim(500, 500)
    assert.strictEqual(aimed.gx, 500)
    assert.strictEqual(aimed.gy, 500)
  } finally {
    settings.update(current => ({ ...current, safety: saved }))
  }
})

console.log(`\n${passed} tests passed`)
