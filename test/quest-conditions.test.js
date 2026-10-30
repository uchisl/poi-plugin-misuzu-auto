'use strict'

/**
 * Quest completion conditions.
 *
 * The player states what a quest needs; the plugin decides whether the current setup satisfies it.
 * These tests pin the syntax and the answers, because a condition that silently mis-parses would
 * either accept a quest that can never finish or skip one that could.
 */

const assert = require('assert')
const qc = require('../src/quest-conditions')

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`  FAIL ${name}`)
    console.error(`       ${err && err.message}`)
    process.exitCode = 1
  }
}

console.log('parsing the setting')

test('one quest per line, colon separated', () => {
  const table = qc.parse('410: 远征110\n411: 远征37|38')
  assert.strictEqual(table.get(410).join(), '远征110')
  assert.strictEqual(table.get(411).join(), '远征37|38')
})

test('comments and blank lines are ignored', () => {
  const table = qc.parse('# 这是注释\n\n410: 远征110\n')
  assert.deepStrictEqual([...table.keys()], [410])
})

test('several conditions on one line are comma separated', () => {
  const table = qc.parse('433: 远征110, 出击1-5')
  assert.deepStrictEqual(table.get(433), ['远征110', '出击1-5'])
})

test('the separators people actually type all work', () => {
  assert.deepStrictEqual(qc.parse('410：远征110').get(410), ['远征110'])
  assert.deepStrictEqual(qc.parse('410: 远征110，出击1-5').get(410), ['远征110', '出击1-5'])
})

test('an empty setting means no conditions at all', () => {
  assert.strictEqual(qc.parse('').size, 0)
  assert.strictEqual(qc.parse(undefined).size, 0)
})

test('a "410" setting is read as a quest number, not a range', () => {
  // 410: means quest 410; the parser must not read the digits on the left as a condition
  const table = qc.parse('410: 远征110')
  assert.ok(table.has(410))
  assert.ok(!table.has(1))
})

console.log('the current configuration')

test('expeditions are read from the assignments', () => {
  const config = { expedition: { assign: { 2: 2, 3: 5, 4: 6 } } }
  assert.deepStrictEqual([...qc.assignedMissions(config)].sort((a, b) => a - b), [2, 5, 6])
})

test('the map is read from the sortie settings', () => {
  assert.strictEqual(qc.currentMap({ sortie: { world: 1, mapIndex: 4 } }), '1-5')
  assert.strictEqual(qc.currentMap({ sortie: { world: 2, mapIndex: 0 } }), '2-1')
  assert.strictEqual(qc.currentMap({}), '1-1')
})

console.log('checking one condition')

const at15 = { expedition: { assign: { 2: 2, 3: 5, 4: 6 } }, sortie: { world: 1, mapIndex: 4 } }
const at23 = { expedition: { assign: { 2: 37, 3: 5, 4: 6 } }, sortie: { world: 2, mapIndex: 2 } }

test('a specific expedition must be running', () => {
  assert.strictEqual(qc.checkOne('远征5', at15).ok, true)
  assert.strictEqual(qc.checkOne('远征37', at15).ok, false)
})

test('either one of a listed expedition counts', () => {
  // 东京急行 is 37 or 38 depending on the variant; requiring one of them would be wrong half the time
  assert.strictEqual(qc.checkOne('远征37|38', at23).ok, true)
  assert.strictEqual(qc.checkOne('远征37|38', at15).ok, false)
})

test('a specific map must be the one configured', () => {
  assert.strictEqual(qc.checkOne('出击1-5', at15).ok, true)
  assert.strictEqual(qc.checkOne('出击2-1', at15).ok, false)
})

test('出击W-x accepts any map in that world', () => {
  // Bd7 wants a boss victory somewhere in 2-1..2-5, so pinning one map would be wrong most of the time
  assert.strictEqual(qc.checkOne('出击2-x', at23).ok, true)
  assert.strictEqual(qc.checkOne('出击2-x', at15).ok, false)
  assert.strictEqual(qc.checkOne('出击1-x', at15).ok, true)
})

test('the reason names what is wrong', () => {
  const bad = qc.checkOne('远征110', at15)
  assert.match(bad.why, /110/)
  assert.match(bad.why, /2\/5\/6/, 'and lists what is actually running')
})

test('resupply and docking are always satisfied', () => {
  // the plugin resupplies and docks before every sortie, so a quest about them always progresses
  assert.strictEqual(qc.checkOne('补给', at15).ok, true)
  assert.strictEqual(qc.checkOne('入渠', at15).ok, true)
})

test('exercises and the factory never are', () => {
  assert.strictEqual(qc.checkOne('演习', at15).ok, false)
  assert.strictEqual(qc.checkOne('工厂', at15).ok, false)
})

test('an unknown word counts as unsatisfied', () => {
  // accepting a quest that can never finish costs a slot until it expires; skipping costs nothing
  const r = qc.checkOne('随便什么', at15)
  assert.strictEqual(r.ok, false)
  assert.match(r.why, /不认识/)
})

console.log('deciding whether to accept')

test('a quest with no condition is accepted', () => {
  const table = qc.parse('')
  assert.strictEqual(qc.allowQuest(999, table, at15).ok, true)
})

test('all conditions on a line must hold', () => {
  const table = qc.parse('433: 远征37, 出击2-3')
  assert.strictEqual(qc.allowQuest(433, table, at23).ok, true)
  assert.strictEqual(qc.allowQuest(433, table, at15).ok, false)
})

test('one failing condition is enough to skip', () => {
  const table = qc.parse('410: 远征110')
  assert.strictEqual(qc.allowQuest(410, table, at15).ok, false)
})

console.log('a realistic table')

test('the sortie quests resolve the way the maps do', () => {
  // taken from the quest data: each needs a boss victory in a particular area
  const table = qc.parse(
    [
      '226: 出击2-x',
      '229: 出击4-x',
      '241: 出击3-3|3-4|3-5',
      '242: 出击4-4',
      '243: 出击5-2',
      '261: 出击1-5',
    ].join('\n'),
  )
  const accepted = []
  for (let no = 226; no <= 261; no += 1) {
    if (table.has(no) && qc.allowQuest(no, table, at15).ok) accepted.push(no)
  }
  // at 1-5 only Bw10 (#261) can progress
  assert.deepStrictEqual(accepted, [261])
})

test('switching the map changes which quests qualify', () => {
  const table = qc.parse('226: 出击2-x\n261: 出击1-5')
  assert.strictEqual(qc.allowQuest(226, table, at15).ok, false)
  assert.strictEqual(qc.allowQuest(226, table, at23).ok, true)
})

test('a union of maps works for a multi-map quest', () => {
  // 241 covers 3-3, 3-4 or 3-5 — the same either-or mechanism, applied to maps
  const table = qc.parse('241: 出击3-3|3-4|3-5')
  const at34 = { expedition: { assign: {} }, sortie: { world: 3, mapIndex: 3 } }
  assert.strictEqual(qc.allowQuest(241, table, { sortie: { world: 3, mapIndex: 2 } }).ok, true, '3-3')
  assert.strictEqual(qc.allowQuest(241, table, at34).ok, true, '3-4')
})

console.log('the built-in table')

test('the eight quests that need a specific map or expedition are covered', () => {
  const qr = require('../src/quest-requirements')
  assert.deepStrictEqual(qr.covered().sort((a, b) => a - b), [226, 229, 241, 242, 243, 261, 410, 411])
})

test('a sortie quest only passes on its own area', () => {
  const qr = require('../src/quest-requirements')
  const table = qr.merge(qc.parse(''))
  const at15 = { sortie: { world: 1, mapIndex: 4 } }
  const at23 = { sortie: { world: 2, mapIndex: 2 } }
  // Bd7 wants 2-1..2-5
  assert.strictEqual(qc.allowQuest(226, table, at15).ok, false)
  assert.strictEqual(qc.allowQuest(226, table, at23).ok, true)
  // Bw10 wants 1-5
  assert.strictEqual(qc.allowQuest(261, table, at15).ok, true)
  assert.strictEqual(qc.allowQuest(261, table, at23).ok, false)
})

test('the expedition quests accept either 東京急行 variant', () => {
  const qr = require('../src/quest-requirements')
  const table = qr.merge(qc.parse(''))
  const t37 = { expedition: { assign: { 2: 37 } }, sortie: { world: 1, mapIndex: 0 } }
  const t38 = { expedition: { assign: { 2: 38 } }, sortie: { world: 1, mapIndex: 0 } }
  const other = { expedition: { assign: { 2: 2 } }, sortie: { world: 1, mapIndex: 0 } }
  assert.strictEqual(qc.allowQuest(410, table, t37).ok, true)
  assert.strictEqual(qc.allowQuest(410, table, t38).ok, true, '東京急行(弐) counts too')
  assert.strictEqual(qc.allowQuest(410, table, other).ok, false)
})

test('a player line overrides the built-in one', () => {
  const qr = require('../src/quest-requirements')
  const table = qr.merge(qc.parse('261: 任意'))
  const at15 = { sortie: { world: 1, mapIndex: 4 } }
  // the built-in said 1-5; 任意 removes the requirement, so any map passes
  assert.strictEqual(qc.allowQuest(261, table, at15).ok, true)
  assert.strictEqual(qc.allowQuest(261, table, { sortie: { world: 9, mapIndex: 0 } }).ok, true)
})

test('an empty setting still leaves the built-in table in force', () => {
  const qr = require('../src/quest-requirements')
  const table = qr.merge(qc.parse(''))
  assert.strictEqual(table.size, 8)
})

test('a quest the table does not cover is unaffected', () => {
  const qr = require('../src/quest-requirements')
  const table = qr.merge(qc.parse(''))
  // Bd1 is "win once anywhere" — no requirement, so it is accepted on any configuration
  assert.strictEqual(qc.allowQuest(201, table, { sortie: { world: 7, mapIndex: 0 } }).ok, true)
})
console.log(`\n${passed} tests passed`)
