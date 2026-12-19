'use strict'

const assert = require('node:assert/strict')
const poi = require('../src/poi')
const data = require('../src/quest-data')
const { TASKS } = require('../src/tasks')
const quest = TASKS.find(task => task.id === 'quest')
const ctx = { questReady: true, settings: { quest: { enabled: true, skipQuests: 'Bd4' } } }
const daily = { api_no: 303, api_type: 1, api_category: 3, api_state: 1 }
const store = { activeCapacity: 6, activeNum: 0, activeQuests: {} }
const originalNow = Date.now
const originalQuests = poi.getQuests
const reset = Date.parse('2026-12-21T04:00:00+08:00')
let now = reset - 6 * 3600000
try {
  Date.now = () => now
  poi.getQuests = () => store
  data.resetCache()
  data.remember([daily])
  data.deferAcceptance(303)
  assert.equal(quest.evaluate(ctx), null)
  now = reset - 1
  assert.equal(quest.evaluate(ctx), null)
  assert.ok(data.ageMs() > 0)

  // A stale full slot count must not prevent a new board read.
  store.activeNum = 6
  now = reset
  assert.equal(quest.evaluate(ctx).meta.action, 'first-look')
  assert.deepEqual(data.known(), [])
  assert.deepEqual(data.acceptanceSkips('Bd4'), [211])
  data.remember(null)
  assert.equal(quest.evaluate(ctx).meta.action, 'first-look')
  store.activeNum = 0
  data.remember([daily])
  assert.deepEqual(quest.evaluate(ctx).meta, { action: 'accept', questNo: 303 })
  data.remember([{ ...daily, api_state: 2 }])
  now += 20 * 3600000
  assert.equal(quest.evaluate(ctx), null)

  // A manual visit or another flow may receive the new list before the scheduler ticks.
  now += 2 * 86400000
  data.remember([{ api_no: 212, api_type: 5, api_category: 2, api_state: 1 }])
  assert.deepEqual(data.known().map(q => q.no), [212])
  assert.deepEqual(quest.evaluate(ctx).meta, { action: 'accept', questNo: 212 })
  now += 86400000
  data.remember([])
  assert.equal(quest.evaluate(ctx), null)
} finally {
  Date.now = originalNow
  poi.getQuests = originalQuests
  data.resetCache()
}
