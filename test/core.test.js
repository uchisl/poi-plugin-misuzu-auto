'use strict'

/**
 * Plain-node tests for the parts of the plugin that do not need poi/Electron.
 * Run: node test/core.test.js
 */

const assert = require('assert')
const path = require('path')

// minimal stand-in for poi's `window.config`
const storage = {}
global.window = {
  config: {
    get(key, fallback) {
      return key in storage ? storage[key] : fallback
    },
    set(key, value) {
      storage[key] = value
    },
  },
  addEventListener() {},
}

const { deepMerge, parseClock, fmtDuration, clamp } = require('../src/util')
const { settings } = require('../src/settings')
const { engine } = require('../src/engine')
const learn = require('../src/learn')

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

console.log('util')
test('deepMerge merges nested objects', () => {
  const out = deepMerge({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 9 } })
  assert.deepStrictEqual(out, { a: 1, b: { c: 9, d: 3 } })
})
test('deepMerge replaces arrays', () => {
  assert.deepStrictEqual(deepMerge({ a: [1, 2] }, { a: [3] }), { a: [3] })
})
test('parseClock', () => {
  assert.strictEqual(parseClock('22:30'), 1350)
  assert.strictEqual(parseClock('00:00'), 0)
  assert.strictEqual(parseClock('24:00'), null)
  assert.strictEqual(parseClock('nope'), null)
})
test('fmtDuration', () => {
  assert.strictEqual(fmtDuration(90 * 60000), '01:30:00')
  assert.strictEqual(fmtDuration(0), '00:00:00')
})
test('clamp', () => {
  assert.strictEqual(clamp(5, 0, 3), 3)
  assert.strictEqual(clamp('x', 1, 3), 1)
})

console.log('settings')
test('defaults are applied and persisted', () => {
  const cfg = settings.get()
  assert.strictEqual(cfg.master, false)
  // the master switch is the only thing standing between the plugin and the
  // game, so it must default to off
  assert.strictEqual(cfg.master, false)
  settings.update(current => ({ ...current, master: true }))
  assert.strictEqual(settings.get().master, true)
  settings.update(current => ({ ...current, master: false }))
  assert.ok(!('dryRun' in settings.get()), '演练模式已移除')
})

console.log('scheduler window')
test('always open when disabled', () => {
  settings.update(current => ({ ...current, schedule: { ...current.schedule, enabled: false } }))
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 3, 0)), true)
})
test('daytime window', () => {
  settings.update(current => ({
    ...current,
    schedule: { ...current.schedule, enabled: true, from: '09:00', to: '18:00', days: [0, 1, 2, 3, 4, 5, 6] },
  }))
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 10, 0)), true)
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 19, 0)), false)
})
test('overnight window', () => {
  settings.update(current => ({
    ...current,
    schedule: { ...current.schedule, enabled: true, from: '22:00', to: '06:00', days: [0, 1, 2, 3, 4, 5, 6] },
  }))
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 23, 30)), true)
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 5, 30)), true)
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 12, 0)), false)
})
test('weekday filter', () => {
  // 2026-01-01 is a Thursday (4)
  settings.update(current => ({
    ...current,
    schedule: { ...current.schedule, enabled: true, from: '00:00', to: '23:59', days: [4] },
  }))
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 1, 12, 0)), true)
  assert.strictEqual(engine.inScheduleWindow(new Date(2026, 0, 2, 12, 0)), false)
})
test('restore schedule', () => {
  settings.update(current => ({ ...current, schedule: { ...current.schedule, enabled: false } }))
})

console.log('expedition catalogue')
const catalogue = require('../src/data/expeditions')
test('catalogue is loaded from kcwiki values', () => {
  const all = catalogue.list()
  assert.ok(all.length >= 40, `expected >= 40 expeditions, got ${all.length}`)
  const five = catalogue.get(5)
  assert.strictEqual(five.name, '海上护卫任务')
  assert.strictEqual(five.minutes, 90)
  assert.strictEqual(five.fuel, 200)
  assert.strictEqual(five.ammo, 200)
  assert.strictEqual(five.steel, 20)
  assert.strictEqual(five.bauxite, 20)
  const perHour = catalogue.perHour(five)
  assert.ok(Math.abs(perHour.fuel - 133.3) < 0.5)
})

console.log('expedition recommendation')
test('ranks by resource gain per hour without any samples', () => {
  learn.reset()
  const rated = learn.recommend([0, 0, 0, 0])
  assert.ok(rated.rows.length > 30, 'table data alone should produce rows')
  assert.strictEqual(rated.rows.every(row => row.source === 'table'), true)
  // running order is by weighted score, which must be descending
  const scores = rated.rows.map(row => row.score)
  assert.deepStrictEqual(scores, scores.slice().sort((a, b) => b - a))
})
test('fuel-weighted ranking prefers fuel expeditions when fuel is low', () => {
  const lowFuel = learn.recommend([0, 200000, 200000, 200000])
  const top = lowFuel.rows[0]
  assert.ok(top.perHour.fuel > 0, 'top pick should yield fuel when fuel is the scarce resource')
})
test('allowed filter restricts the recommendation', () => {
  const rated = learn.recommend([0, 0, 0, 0], { allowed: '2,5' })
  assert.deepStrictEqual(
    rated.rows.map(row => row.id).sort((a, b) => a - b),
    [2, 5],
  )
})
test('measured samples override the table values', () => {
  learn.reset()
  const stats = settings.readData('learned', {})
  stats.decks = { 2: { missionId: 2, state: 2, startedAt: Date.now() - 30 * 60000, durationMs: 30 * 60000 } }
  settings.writeData('learned', stats)
  // a great success with daihatsu: much more than the table value of 100/30
  learn.recordMissionResult({
    path: '/kcsapi/api_req_mission/result',
    postBody: { api_deck_id: '2' },
    body: { api_material: [0, 400, 120, 0] },
  })
  const item = learn.merged(2)
  assert.strictEqual(item.source, 'measured')
  assert.strictEqual(item.per.ammo, 400)
  assert.strictEqual(item.per.steel, 120)
  assert.strictEqual(item.runs, 1)
})
test('assignment never repeats an expedition', () => {
  learn.reset()
  const picked = learn.suggestAssignment([0, 0, 0, 0], 3)
  assert.strictEqual(picked.length, 3)
  const ids = picked.map(row => row.id)
  assert.strictEqual(new Set(ids).size, 3)
})
test('reset clears learned data', () => {
  learn.reset()
  assert.strictEqual(Object.keys(learn.allExpeditionStats()).length, 0)
})

console.log(`\n${passed} tests passed`)
