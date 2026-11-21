'use strict'

/**
 * 刷闪 planner tests: requirement derivation, target ordering, escort choice and
 * progress bookkeeping.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const sparkle = require('../src/sparkle')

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

const ship = (id, name, lv, cond, stype = 2, locked = 0) => ({
  id,
  name,
  api_lv: lv,
  cond,
  api_stype: stype,
  api_locked: locked,
})

console.log('requirements')
test('AllSparkled needs the whole fleet sparkled', () => {
  const req = { gs: [{ type: 'GSRateNorm' }, { type: 'AllSparkled' }] }
  assert.strictEqual(sparkle.requiredFor(req, 4).required, 4)
  assert.strictEqual(sparkle.requiredFor(req, 6).required, 6)
})
test('drum-based great success still needs four sparkled ships', () => {
  // 21 / 37 / 38 / 44 / 24 / 40 / E2
  const req = { gs: [{ type: 'GSRateDrum', min: 4, max: 5 }, { type: 'DrumCount', count: 5 }] }
  assert.strictEqual(sparkle.requiredFor(req, 6).required, 4)
  assert.strictEqual(sparkle.requiredFor(req, 6).reason, '桶类，4 人闪')
})
test('rate-based great success asks for four', () => {
  assert.strictEqual(sparkle.requiredFor({ gs: [{ type: 'GSRateNorm' }] }, 6).required, 4)
})
test('flag based conditions do not trigger grinding', () => {
  // E1 style: the lever is not sparkle, so stay out of 1-1
  assert.strictEqual(sparkle.requiredFor({ gs: [{ type: 'GSRateFlag' }, { type: 'GSHigherLevel' }] }, 6).required, 0)
})
test('no gs terms means nothing to do', () => {
  assert.strictEqual(sparkle.requiredFor({ gs: [] }, 6).required, 0)
  assert.strictEqual(sparkle.requiredFor(null, 6).required, 0)
})

console.log('status')
test('counts sparkled ships and lists the rest by level', () => {
  const ships = [ship(1, 'A', 30, 60), ship(2, 'B', 90, 40), ship(3, 'C', 50, 49)]
  const result = sparkle.status(ships)
  assert.strictEqual(result.total, 3)
  assert.strictEqual(result.sparkled, 1)
  assert.deepStrictEqual(result.missing.map(s => s.name), ['B', 'C'])
  assert.strictEqual(result.need, 2)
})
test('cond 50 counts as sparkled', () => {
  assert.strictEqual(sparkle.isSparkled({ cond: 50 }), true)
  assert.strictEqual(sparkle.isSparkled({ cond: 49 }), false)
})

console.log('plan')
test('highest level target first, lowest level DD as escort', () => {
  const fleet = [ship(1, '高', 99, 30), ship(2, '中', 60, 30)]
  const pool = [
    ship(10, '低DD', 5, 40),
    ship(11, '中DD', 20, 40),
    ship(12, '驱逐但上锁', 1, 40, 2, 1),
    ship(13, '轻巡', 3, 40, 3),
  ]
  const steps = sparkle.buildPlan(fleet, pool, { needed: 2, fleetIds: new Set([1, 2]) })
  assert.strictEqual(steps.length, 2)
  assert.strictEqual(steps[0].target.name, '高')
  assert.strictEqual(steps[0].escort.name, '低DD')
  assert.strictEqual(steps[1].escort.name, '中DD', 'escort is not reused')
})
test('skips locked ships and ships already in a fleet', () => {
  const fleet = [ship(1, '目标', 90, 30)]
  const pool = [ship(12, '上锁', 1, 40, 2, 1), ship(13, '在队', 2, 40), ship(14, '可用', 3, 40)]
  const steps = sparkle.buildPlan(fleet, pool, { needed: 1, fleetIds: new Set([13]) })
  assert.strictEqual(steps[0].escort.name, '可用')
})
test('only sparkles as many as are still missing', () => {
  const fleet = [ship(1, 'A', 90, 60), ship(2, 'B', 80, 40)]
  const steps = sparkle.buildPlan(fleet, [ship(9, 'DD', 5, 40)], { needed: 2 })
  assert.strictEqual(steps.length, 1, 'one already sparkled, one left')
  assert.strictEqual(steps[0].target.name, 'B')
})
test('stops when no escort is available', () => {
  const fleet = [ship(1, 'A', 90, 30), ship(2, 'B', 80, 30)]
  const steps = sparkle.buildPlan(fleet, [], { needed: 2 })
  assert.strictEqual(steps.length, 0)
})

console.log('run bookkeeping')
test('advances only after the target is sparkled', () => {
  const run = new sparkle.SparkleRun([
    { target: { name: 'A' }, escort: { name: 'E1' } },
    { target: { name: 'B' }, escort: { name: 'E2' } },
  ])
  run.recordRun()
  assert.strictEqual(run.advance(false).target.name, 'A')
  assert.strictEqual(run.current.target.name, 'A')
  run.recordRun()
  run.advance(true)
  assert.strictEqual(run.current.target.name, 'B')
  run.recordRun()
  run.advance(true)
  assert.strictEqual(run.finished, true)
  assert.deepStrictEqual(run.summary(), { total: 2, done: 2, runs: 3, current: null })
})

console.log('solo fallback logs')
test('the solo-composition messages say 刷闪, not 刷红', () => {
  // the single-ship fallback is a sparkle run; a stale copy-paste label made the log look like a
  // different task had failed
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'sparkle-flow.js'), 'utf8')
  assert.doesNotMatch(src, /刷红/)
  assert.match(src, /刷闪单舰编成也失败/)
  assert.match(src, /刷闪单舰编成完成/)
})

console.log(`\n${passed} tests passed`)
