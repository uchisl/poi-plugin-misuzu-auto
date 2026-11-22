'use strict'

/**
 * Boss-result stop rule.
 *
 * Two halves are pinned here: the pure rule (which grades count, how many are needed) and the
 * wiring (the boss cell comes from the client's map packet, the grade from battleresult, and
 * reaching the target switches the sortie task off).  A regression in either half would either
 * stop the farm too early or never stop it at all.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const boss = require('../src/boss-watch')
const presets = require('../src/sortie-presets')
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

function read(file) {
  return fs.readFileSync(path.join(SRC, file), 'utf8')
}

console.log('Boss 结果停止：胜级读取')

test('reads the grade from api_winrank', () => {
  assert.strictEqual(boss.readRank({ api_winrank: 'S' }), 'S')
  assert.strictEqual(boss.readRank({ api_winrank: 'A' }), 'A')
  assert.strictEqual(boss.readRank({ api_winrank: 'B' }), 'B')
})

test('tolerates a decorated grade and the alternate keys', () => {
  assert.strictEqual(boss.readRank({ api_winrank: 'S勝利' }), 'S')
  assert.strictEqual(boss.readRank({ api_winrank: ' b胜利 ' }), 'B')
  assert.strictEqual(boss.readRank({ api_win_rank: 'A' }), 'A')
  assert.strictEqual(boss.readRank({ api_result_rank: 'B' }), 'B')
})

test('a missing grade is empty, not a false match', () => {
  assert.strictEqual(boss.readRank({}), '')
  assert.strictEqual(boss.readRank({ api_winrank: null }), '')
  assert.strictEqual(boss.readRank(null), '')
})

console.log('Boss 结果停止：Boss 节点识别')

test('the client marks a boss cell with api_event_id 5 on map packets', () => {
  assert.strictEqual(boss.BOSS_EVENT_ID, 5)
  const at = boss.noteMap({
    path: '/kcsapi/api_req_map/next',
    body: { api_no: 12, api_event_id: 5 },
  })
  assert.deepStrictEqual({ cell: at.cell, boss: at.boss }, { cell: 12, boss: true })
  assert.strictEqual(boss.bossHere(), true)
})

test('ordinary cells clear the flag, so a 道中 fight is never counted', () => {
  boss.noteMap({ path: '/kcsapi/api_req_map/start', body: { api_no: 2, api_event_id: 3 } })
  assert.strictEqual(boss.bossHere(), false)
  boss.noteMap({ path: '/kcsapi/api_req_map/next', body: { api_no: 6, api_event_id: 0 } })
  assert.strictEqual(boss.bossHere(), false)
  // cell data is the other shape the client uses
  boss.noteMap({
    path: '/kcsapi/api_req_map/next',
    body: { api_cell_data: { api_cell_id: 9, api_event_id: 5 } },
  })
  assert.strictEqual(boss.bossHere(), true)
})

test('unrelated packets leave the last cell alone; reset clears it for a new run', () => {
  boss.noteMap({ path: '/kcsapi/api_req_map/next', body: { api_no: 12, api_event_id: 5 } })
  assert.strictEqual(boss.noteMap({ path: '/kcsapi/api_req_sortie/battle', body: {} }), null)
  assert.strictEqual(boss.bossHere(), true)
  boss.resetPosition()
  assert.strictEqual(boss.bossHere(), false)
})

console.log('Boss 结果停止：条件与次数')

test('the panel values normalise to the four conditions', () => {
  assert.strictEqual(boss.normaliseRank('off'), 'off')
  assert.strictEqual(boss.normaliseRank('arrive'), 'arrive')
  assert.strictEqual(boss.normaliseRank('到达'), 'arrive')
  assert.strictEqual(boss.normaliseRank('B胜'), 'B')
  assert.strictEqual(boss.normaliseRank('a'), 'A')
  assert.strictEqual(boss.normaliseRank('S'), 'S')
  assert.strictEqual(boss.normaliseRank({ rank: 'S' }), 'S')
})

test('off never counts, even on the boss', () => {
  boss.configure({ rank: 'off', count: 1 })
  const result = boss.record({ rank: 'S', boss: true })
  assert.strictEqual(result.counted, false)
  assert.strictEqual(result.satisfied, false)
  assert.strictEqual(boss.hit(), null)
})

test('arrive counts any grade but ignores ordinary nodes', () => {
  boss.configure({ rank: 'arrive', count: 2 })
  assert.strictEqual(boss.record({ rank: 'C', boss: false }).counted, false)
  assert.strictEqual(boss.record({ rank: 'C', boss: true }).counted, true)
  assert.strictEqual(boss.record({ boss: true }).counted, true)
  assert.strictEqual(boss.hit().hits, 2)
})

test('a grade rule only counts that grade and stops at the requested count', () => {
  boss.configure({ rank: 'S', count: 2 })
  assert.strictEqual(boss.record({ rank: 'A', boss: true }).satisfied, false)
  assert.strictEqual(boss.record({ rank: 'S', boss: true }).satisfied, false)
  assert.strictEqual(boss.hit(), null)
  const second = boss.record({ rank: 'S', boss: true })
  assert.strictEqual(second.satisfied, true)
  assert.strictEqual(second.hits, 2)
  assert.strictEqual(boss.hit().label, 'S胜')
})

test('grades are inclusive: S counts towards A and B, A towards B', () => {
  boss.configure({ rank: 'A', count: 5 })
  assert.strictEqual(boss.record({ rank: 'S', boss: true }).counted, true, 'S satisfies A胜')
  assert.strictEqual(boss.record({ rank: 'A', boss: true }).hits, 2, 'both grades share one counter')
  assert.strictEqual(boss.record({ rank: 'B', boss: true }).counted, false, 'B is below A')
  assert.strictEqual(boss.record({ rank: 'C', boss: true }).counted, false)
  for (let i = 0; i < 3; i += 1) boss.record({ rank: 'S', boss: true })
  assert.strictEqual(boss.snapshot().hits, 5)
  assert.strictEqual(boss.hit().hits, 5, 'five A-or-better victories stop the farm')
  boss.configure({ rank: 'B', count: 1 })
  for (const grade of ['B', 'A', 'S']) {
    boss.reset()
    assert.strictEqual(boss.record({ rank: grade, boss: true }).counted, true, `${grade} satisfies B胜`)
  }
  boss.reset()
  boss.configure({ rank: 'S', count: 1 })
  assert.strictEqual(boss.record({ rank: 'A', boss: true }).counted, false, 'S胜 is strict')
  assert.strictEqual(boss.record({ rank: 'S', boss: true }).counted, true)
  boss.reset()
})

test('changing the rule starts fresh; changing it back does not reuse progress', () => {
  boss.configure({ rank: 'S', count: 3 })
  boss.record({ rank: 'S', boss: true })
  assert.strictEqual(boss.snapshot().hits, 1)
  boss.configure({ rank: 'S', count: 2 })
  assert.strictEqual(boss.snapshot().hits, 0, 'a different target is a new session')
  boss.configure({ rank: 'S', count: 2 })
  boss.record({ rank: 'S', boss: true })
  assert.strictEqual(boss.snapshot().hits, 1, 'unchanged settings keep progress')
  boss.reset()
  assert.strictEqual(boss.snapshot().hits, 0)
  assert.strictEqual(boss.hit(), null)
})

console.log('Boss 结果停止：流程接线')

const settingsSrc = read('settings.js')
const sortieSrc = read('sortie-flow.js')
const engineSrc = read('engine.js')
const panelSrc = read('ui/panel.js')
const presetSrc = read('sortie-presets.js')

test('the setting defaults to off', () => {
  assert.match(settingsSrc, /bossStop: \{ rank: 'off', count: 1 \}/)
})

test('the flow reads the rule, subscribes to map packets and reads the grade from battleresult', () => {
  assert.match(sortieSrc, /bossWatch\.configure\(/)
  assert.match(sortieSrc, /bossWatch\.install\(\)/)
  assert.match(sortieSrc, /bossWatch\.resetPosition\(\)/)
  assert.match(sortieSrc, /if \(RESULT_PATHS\.some[\s\S]{0,260}rank = bossWatch\.readRank\(detail\.body\)/)
  assert.match(sortieSrc, /boss = bossWatch\.bossHere\(\) \|\| boss/)
  assert.match(sortieSrc, /return \{ \.\.\.settled, entry: next\.state \}/, 'the flags reach the node result')
})

test('the boss flag, not the last fight, decides what is counted', () => {
  const recordAt = sortieSrc.indexOf('bossWatch.record(')
  const portAt = sortieSrc.indexOf("if (battle.outcome === 'port')")
  const dropAt = sortieSrc.indexOf('dropWatch.dropHit()')
  assert.ok(recordAt > 0 && recordAt < portAt && recordAt < dropAt, 'decided before the run ends')
  const body = sortieSrc.slice(recordAt - 300, recordAt + 200)
  assert.match(body, /battle\.boss &&/, 'only a cell the client marked as boss')
  assert.doesNotMatch(sortieSrc, /bossWatch\.record\([\s\S]{0,120}boss: false/, 'never counts a normal node')
  assert.match(sortieSrc, /bossResult\.counted \? '' : '（不计入）'/, 'non-matching grades are marked in the log')
})

test('a satisfied rule reports bossStop and retreats only if a choice is still offered', () => {
  const at = sortieSrc.indexOf('bossWatch.record(')
  const body = sortieSrc.slice(at, at + 1500)
  assert.match(body, /bossResult\.satisfied/, 'the decision uses the accumulated count')
  assert.match(body, /action: 'bossStop'/, 'and reports the special action')
  assert.match(body, /battle\.outcome === 'choice'/, 'retreat when 進撃/撤退 is still up')
  assert.match(body, /SORTIE_UI\.retreat/, 'using the ordinary retreat button')
})

test('the engine switches the task off and clears progress', () => {
  assert.match(engineSrc, /result\.action === 'bossStop'/)
  const at = engineSrc.indexOf("result.action === 'bossStop'")
  const body = engineSrc.slice(at, at + 500)
  assert.match(body, /sortie: \{ \.\.\.current\.sortie, enabled: false \}/)
  assert.match(body, /bossWatch\.reset\(\)/)
  assert.match(engineSrc, /bossStop: bossWatch\.snapshot\(\)/, 'the panel can show progress')
})

test('the panel exposes the four conditions and a count', () => {
  assert.match(panelSrc, /sortie\.bossStop\.rank/)
  assert.match(panelSrc, /sortie\.bossStop\.count/)
  for (const label of ['不检测', '到达', 'B胜', 'A胜', 'S胜']) {
    assert.ok(panelSrc.includes(`label: '${label}'`), `dropdown has ${label}`)
  }
  assert.match(panelSrc, /已达成 \$\{Number\(bossProgress\.hits\)/)
  assert.ok(panelSrc.includes('B胜含B/A/S，A胜含A/S，S胜只算S'), 'the panel spells out inclusive ranks')
})

test('the saved-preset summary mentions the rule', () => {
  const summary = presets.describe({
    world: 2,
    mapIndex: 3,
    fleet: 1,
    formation: 1,
    moraleMin: 49,
    bossStop: { rank: 'S', count: 2 },
  })
  assert.match(summary, /BossS胜×2/)
  assert.strictEqual(presets.describe({ bossStop: { rank: 'off', count: 3 } }).includes('Boss'), false)
})

console.log(`\n${passed} tests passed`)
