'use strict'

const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const plan = require('../src/practice-plan')
const catalog = require('../src/quest-catalog')
const { evaluateAll } = require('../src/tasks')
const { DEFAULTS } = require('../src/settings')
const ui = require('../src/practice-ui')
const png = require('../src/vision/png')

const at = value => Date.parse(value + '+08:00')
for (const boundary of ['2026-12-15T02:00:00', '2026-12-15T14:00:00', '2026-12-16T02:00:00']) {
  const time = at(boundary)
  assert.equal(plan.windowAt(time - 1).next, time)
  assert.equal(plan.windowAt(time).key, plan.windowAt(time - 1).key + 1)
  assert.equal(plan.windowAt(time).next, time + 12 * 3600000)
}
const time = at('2026-12-15T04:00:00')
const { key, next } = plan.windowAt(time)
const config = { enabled: true, mode: 'fixed', fixedShips: [1, 2] }
const completed = { key, completed: true, opponents: [1, 2, 3, 4, 5] }
assert.equal(plan.planDue(config, completed, next - 1), false)
assert.equal(plan.planDue(config, completed, next), true)
assert.equal(plan.planDue({ ...config, enabled: false }, completed, next), false)
const progress = { key, completed: false, opponents: [5], settledQuest: 303 }
assert.equal(plan.planDue({ enabled: true, mode: 'quest', questNo: 303 }, progress, time), false)
assert.equal(plan.planDue({ enabled: true, mode: 'quest', questNo: 304 }, progress, time), true)
assert.deepEqual(plan.progressAt(progress, key + 1).opponents, [])

const body = { api_list: Array.from({ length: 5 }, (_, i) => ({ api_enemy_id: 100 + i, api_state: i })) }
assert.deepEqual(plan.opponents(body).filter(row => row.state === 0), [{ id: 100, state: 0, index: 0 }])
assert.equal(plan.opponents({ api_list: [] }), null)
assert.equal(plan.opponents({ api_list: body.api_list.map(item => ({ ...item, api_state: null })) }), null)
assert.equal(plan.opponents({ api_list: body.api_list.map(item => ({ ...item, api_enemy_id: 100 })) }), null)

const roster = Array.from({ length: 8 }, (_, i) => ({
  api_id: i + 1, api_ship_id: i + 11, api_lv: 90 - i, current: i < 3, type: i < 3 ? 'escort' : 'other',
}))
const adapter = {
  familyOf: ship => ship.api_ship_id,
  testSelector: (selector, ship) => !selector.type || selector.type === ship.type,
  validFleet(rules, ships) {
    return rules.every(rule => rule.positions.every(pos => this.testSelector(pos.selector, ships[0])) &&
      rule.groups.every(g => ships.filter(ship => this.testSelector(g.selector, ship)).length >= g.min))
  },
}
const rules = [{
  positions: [{ role: 'flagship', selector: { type: 'escort' } }],
  groups: [{ selector: { type: 'escort' }, min: 2 }],
  forbidden: [], size: { min: 6, max: 6 },
}]
const selected = plan.trainingFleet(roster, [4, 5, 6, 7, 8], rules, adapter)
assert.equal(selected.length, 6)
assert.equal(selected[0].type, 'escort')
assert.equal(selected.filter(ship => ship.type === 'other').length, 4, 'maximizes trainees after satisfying requirements')
assert.deepEqual(plan.fixedFleet([5, 1, 7], roster).map(ship => ship.api_id), [5, 1, 7])
assert.throws(() => plan.fixedFleet([1, 99], roster), /当前不可用/)
assert.equal(catalog.practiceQuest(369).choice, true)
assert.equal(catalog.practiceQuest(369).rules[0].groups[0].min, 4)
assert.equal(catalog.practiceQuest(303).rules.length, 0)
// 2026-11 saury exercise quests: missing from the external catalog, built in here.
assert.equal(catalog.practiceQuest(381).code, '2611Cw1')
assert.equal(catalog.practiceQuest(381).rules[0].groups[0].min, 3)
assert.equal(catalog.practiceQuest(386).code, '2611Cw2')
assert.equal(catalog.practiceQuest(386).rules[0].positions[0].role, 'flagship')
assert.equal(catalog.practiceQuest(386).rules[0].groups[0].min, 3)
const byMaster = new Map((catalog.load().ships || []).map(s => [s.masterId, s]))
const fleet = ids => ids.map(id => ({
  api_ship_id: id,
  master: { api_stype: byMaster.get(id)?.typeId, api_ctype: byMaster.get(id)?.classId },
}))
assert.equal(catalog.validFleet(catalog.practiceQuest(381).rules, fleet([421, 132, 625, 11])), true)
assert.equal(catalog.validFleet(catalog.practiceQuest(381).rules, fleet([421, 132, 11, 12])), false)
// flagship must be one of the listed ships; the fleet only needs 4 ships in total
assert.equal(catalog.validFleet(catalog.practiceQuest(386).rules, fleet([943, 11, 12, 13])), true)
assert.equal(catalog.validFleet(catalog.practiceQuest(386).rules, fleet([1003, 11, 12, 13])), true)
assert.equal(catalog.validFleet(catalog.practiceQuest(386).rules, fleet([943, 11, 12])), false)
assert.equal(catalog.validFleet(catalog.practiceQuest(386).rules, fleet([11, 44, 96, 479, 15, 12])), false)
// the pre-2026-11-24 flagship list (第四号海防艦) is no longer accepted
assert.equal(catalog.validFleet(catalog.practiceQuest(386).rules, fleet([637, 11, 12, 13])), false)
// Exercise quests the game list knows but the catalog does not show up by their live title and
// are refused until rules are written for them.
const questData = require('../src/quest-data')
questData.remember([{ api_no: 999, api_title: '新演习任务', api_category: 3, api_type: 2, api_state: 1 }])
assert(catalog.practiceQuests().some(q => q.no === 999 && q.live && q.title === '新演习任务'))
assert.throws(() => catalog.practiceQuest(999), /还没有编成规则/)
questData.forget()
assert(!catalog.practiceQuests().some(q => q.no === 999))

function enabledTasks(state, now, extras = {}) {
  return evaluateAll({
    settings: { ...DEFAULTS, practice: config, ...extras },
    now, practiceProgress: state, state: {}, counters: {}, warned: new Set(),
  }).map(item => item.taskId)
}
assert(enabledTasks(completed, next).includes('practice'))
assert(!enabledTasks(completed, next - 1).includes('practice'))
assert(!enabledTasks(completed, next, { questChain: { enabled: true } }).includes('practice'))

const frame = name => png.decode(fs.readFileSync(path.join(__dirname, 'fixtures', `practice-${name}.png`)))
assert(ui.locate(frame('menu'), 'entry'))
assert(ui.locate(frame('list'), 'list'))
assert(ui.locate(frame('challenge'), 'challenge'))
assert(!ui.locate(frame('list'), 'challenge'))
assert.equal(ui.fleetTabs(frame('fleet')).active, 1)
assert(ui.startButton(frame('fleet')))
const disabled = frame('fleet')
for (let i = 0; i < disabled.data.length; i += 4) {
  disabled.data[i] = disabled.data[i + 1] = disabled.data[i + 2] =
    Math.round((disabled.data[i] + disabled.data[i + 1] + disabled.data[i + 2]) / 3)
}
assert(!ui.startButton(disabled), 'grey start is disabled')
assert.deepEqual(ui.opponentPoint(4), { gx: 385, gy: 624 })
assert.equal(ui.opponentPoint(5), null)
console.log('Practice refresh, lineup and screen checks passed')
