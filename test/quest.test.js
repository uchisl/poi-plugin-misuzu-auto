'use strict'

/**
 * Checks for the quest decision rules.
 *
 * These are pure, so the whole policy can be pinned down here.  The cases are drawn from
 * how the game actually behaves: six accepted slots, a completed quest holding one of them
 * until its reward is taken, and daily quests that are lost at reset while monthlies are
 * not.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const SRC = path.join(__dirname, '..', 'src')
const { plan, nextAction, compare } = require('../src/quest-plan')
const { STATE, normalise, label, typeName, categoryName, ACCEPT_TYPES, preferredCategories } = require('../src/quest-data')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

/** Build a quest in the shape the planner expects. */
function q(no, options = {}) {
  return {
    no,
    title: `任务${no}`,
    category: options.category === undefined ? 2 : options.category,
    type: options.type === undefined ? 1 : options.type,
    state: options.state === undefined ? STATE.UNSELECTED : options.state,
    progress: options.progress === undefined ? 0 : options.progress,
  }
}

console.log('normalising')

test('skip list resolves complete quest codes and ignores unknown suffixes', () => {
  const data = require('../src/quest-data')
  const unknown = []
  assert.deepStrictEqual(data.parseQuestNumbers('Bd7，bd7 #226、410; Bw10/Bad411', unknown), [226, 410, 261])
  assert.deepStrictEqual(unknown, ['Bad411'])
  const options = { freeSlots: 1, skip: data.acceptanceSkips('Bd7') }
  assert.strictEqual(nextAction([q(226)], options), null)
  assert.strictEqual(nextAction([q(226), q(410)], options).quest.no, 410)
  assert.strictEqual(nextAction([q(226, { state: STATE.COMPLETED })], options).action, 'claim')
})

test('the store shape and the API shape give the same quest', () => {
  const fromApi = normalise({ api_no: 404, api_title: 'A', api_category: 4, api_type: 2, api_state: 2, api_progress_flag: 1 })
  const fromStore = normalise({ no: 404, title: 'A', category: 4, type: 2, state: 2, progress: 1 })
  assert.deepStrictEqual(
    { no: fromApi.no, title: fromApi.title, category: fromApi.category, type: fromApi.type, state: fromApi.state },
    { no: fromStore.no, title: fromStore.title, category: fromStore.category, type: fromStore.type, state: fromStore.state },
  )
})

test('a wrapped entry keeps its detail', () => {
  const quest = normalise({ detail: { api_no: 7, api_state: 3, api_title: 'B' }, time: 1 })
  assert.strictEqual(quest.no, 7)
  assert.strictEqual(quest.state, STATE.COMPLETED)
  assert.strictEqual(quest.title, 'B')
})

test('a missing field never becomes NaN', () => {
  const quest = normalise({})
  assert.strictEqual(quest.no, 0)
  assert.strictEqual(quest.state, 0)
  assert.ok(Number.isFinite(quest.category))
})

test('names are readable and never empty', () => {
  assert.match(label({ no: 404, title: 'X' }), /#404 X/)
  assert.strictEqual(typeName({ type: 1 }), 'daily')
  assert.strictEqual(typeName({ type: 2 }), 'weekly')
  assert.strictEqual(typeName({ type: 3 }), 'monthly')
  assert.strictEqual(categoryName({ category: 3 }), '演習', 'measured: #303 is a 演習 quest')
})

console.log('ordering')

test('daily outranks weekly outranks monthly', () => {
  const daily = q(1, { type: 1 })
  const weekly = q(2, { type: 2 })
  const monthly = q(3, { type: 3 })
  const sorted = [monthly, weekly, daily].sort(compare)
  assert.deepStrictEqual(sorted.map(x => x.no), [1, 2, 3])
})

test('within a type, the tab order decides', () => {
  // 編成 (1) before 出撃 (2) before 遠征 (3)
  const a = q(10, { type: 1, category: 3 })
  const b = q(11, { type: 1, category: 1 })
  const c = q(12, { type: 1, category: 2 })
  assert.deepStrictEqual([a, b, c].sort(compare).map(x => x.no), [11, 12, 10])
})

test('the same type and category fall back to the number', () => {
  const a = q(300, { type: 2, category: 2 })
  const b = q(200, { type: 2, category: 2 })
  assert.deepStrictEqual([a, b].sort(compare).map(x => x.no), [200, 300])
})

console.log('planning')

test('completed quests are collected before anything is accepted', () => {
  const quests = [
    q(1, { state: STATE.UNSELECTED }),
    q(2, { state: STATE.COMPLETED }),
  ]
  const { claim, accept } = plan(quests, { freeSlots: 6 })
  assert.deepStrictEqual(claim.map(x => x.no), [2])
  assert.deepStrictEqual(accept.map(x => x.no), [1])
  assert.strictEqual(nextAction(quests, { freeSlots: 6 }).action, 'claim')
})

test('a full slate accepts nothing, but still collects', () => {
  // A completed quest occupies a slot, so with no room the only move is collecting.
  const quests = [q(1, { state: STATE.UNSELECTED }), q(2, { state: STATE.COMPLETED })]
  const { accept, claim } = plan(quests, { freeSlots: 0 })
  assert.deepStrictEqual(accept, [], 'nothing may be accepted with no free slot')
  assert.strictEqual(claim.length, 1)
})

test('accepting is capped by the free slots', () => {
  const quests = [q(1), q(2), q(3), q(4)]
  const { accept, waiting } = plan(quests, { freeSlots: 2 })
  assert.deepStrictEqual(accept.map(x => x.no), [1, 2])
  assert.deepStrictEqual(waiting.map(x => x.no), [3, 4])
})

test('the per-run cap keeps one tick from accepting everything', () => {
  const quests = [q(1), q(2), q(3)]
  const { accept, waiting } = plan(quests, { freeSlots: 6, maxAccept: 1 })
  assert.deepStrictEqual(accept.map(x => x.no), [1])
  assert.deepStrictEqual(waiting.map(x => x.no), [2, 3])
})

test('quests already in progress are never re-accepted', () => {
  const quests = [q(1, { state: STATE.IN_PROGRESS }), q(2, { state: STATE.UNSELECTED })]
  const { accept, claim } = plan(quests, { freeSlots: 6 })
  assert.deepStrictEqual(accept.map(x => x.no), [2])
  assert.deepStrictEqual(claim, [])
})

test('a veto predicate can exclude a quest', () => {
  const quests = [q(1), q(2), q(3)]
  const { accept } = plan(quests, { freeSlots: 6, allow: quest => quest.no !== 2 })
  assert.deepStrictEqual(accept.map(x => x.no), [1, 3])
})

test('nothing to do returns null', () => {
  const quests = [q(1, { state: STATE.IN_PROGRESS })]
  assert.strictEqual(nextAction(quests, { freeSlots: 6 }), null)
})

test('an empty list is handled', () => {
  assert.deepStrictEqual(plan([], { freeSlots: 6 }), { claim: [], accept: [], waiting: [] })
  assert.strictEqual(nextAction(null, { freeSlots: 6 }), null)
})

test('a completed quest is collected even when the slate is full', () => {
  // The real case this protects: six accepted quests, one of them finished.  Collecting
  // frees the slot, so it has to happen first or the queue stalls forever.
  const quests = [1, 2, 3, 4, 5].map(no => q(no, { state: STATE.IN_PROGRESS }))
  quests.push(q(6, { state: STATE.COMPLETED }))
  const action = nextAction(quests, { freeSlots: 0 })
  assert.ok(action, 'a finished quest must still produce an action')
  assert.strictEqual(action.action, 'claim')
  assert.strictEqual(action.quest.no, 6)
})
console.log('which quests to accept')

test('only daily and weekly quests are accepted', () => {
  // The one-shot quests are a fixed list the player works through deliberately; accepting them
  // automatically fills the six slots with quests nothing in this plugin finishes.
  const oneShots = [
    { no: 201, state: 1, type: 4, category: 1, title: 'a' },
    { no: 202, state: 1, type: 4, category: 2, title: 'b' },
  ]
  const decision = plan(oneShots, { freeSlots: 6, maxAccept: 1, types: ACCEPT_TYPES })
  assert.strictEqual(decision.accept.length, 0, 'one-shots are never accepted')
})

test('a monthly quest is not accepted either', () => {
  const monthlies = [{ no: 249, state: 1, type: 3, category: 2, title: 'm' }]
  assert.strictEqual(plan(monthlies, { freeSlots: 6, maxAccept: 1, types: ACCEPT_TYPES }).accept.length, 0)
})

test('quests matching a switched-on feature come first', () => {
  // an expedition quest is finished by running expeditions; with only 出击 on it would occupy a slot
  // until it expired
  const quests = [
    { no: 101, state: 1, type: 1, category: 2, title: 'sortie' },
    { no: 102, state: 1, type: 1, category: 4, title: 'expedition' },
  ]
  const expeditionFirst = plan(quests, {
    freeSlots: 6,
    maxAccept: 1,
    types: ACCEPT_TYPES,
    preferCategories: preferredCategories({ expedition: { enabled: true } }),
  })
  assert.strictEqual(expeditionFirst.accept[0].no, 102)

  const sortieFirst = plan(quests, {
    freeSlots: 6,
    maxAccept: 1,
    types: ACCEPT_TYPES,
    preferCategories: preferredCategories({ sortie: { enabled: true } }),
  })
  assert.strictEqual(sortieFirst.accept[0].no, 101)
})

test('the resupply category leads, because it is finished before a sortie', () => {
  const prefs = preferredCategories({ sortie: { enabled: true }, expedition: { enabled: true } })
  assert.strictEqual(prefs[0], 5, '補給 comes first')
  assert.ok(prefs.includes(4), '遠征 is there while expeditions run')
  assert.ok(prefs.includes(2), 'and 出撃 while sorties run')
  assert.ok(!prefs.includes(3), '演習 is not preferred when practice is off')
})

test('automatic practice accepts recurring quests and prefers them when enabled', () => {
  const { acceptanceOptions } = require('../src/quest-data')
  const board = [[303, 1], [304, 1], [302, 2], [318, 3], [333, 4], [334, 5]]
    .map(([no, type]) => q(no, { type, category: 3 }))
  const choices = (skipQuests, freeSlots = 6) => plan(board, {
    ...acceptanceOptions({ quest: { skipQuests } }), freeSlots,
  }).accept.map(item => item.no)
  assert.deepStrictEqual(choices(''), [303, 304, 302])
  assert.deepStrictEqual(choices('Cd1 cw1'), [304])
  assert.deepStrictEqual(choices('Cd2', 0), [])
  board.push(q(201))
  const options = acceptanceOptions({ practice: { enabled: true } })
  assert.strictEqual(nextAction(board, { ...options, freeSlots: 1 }).quest.no, 303)
})

test('date-limited dailies keep the full board row and do not enable unrelated type 5 quests', () => {
  const { acceptanceOptions, typeName } = require('../src/quest-data')
  const { locate } = require('../src/quest-flow')
  const board = [q(318, { type: 3 }), q(211, { type: 5 }), q(999, { type: 5 }),
    q(302, { type: 2, category: 3 }), q(212, { type: 5 })]
  const choices = skipQuests => plan(board, {
    ...acceptanceOptions({ quest: { skipQuests } }), freeSlots: 6,
  }).accept.map(item => item.no)
  assert.deepStrictEqual(choices(''), [211, 212, 302])
  assert.deepStrictEqual(choices('Bd4 bd6'), [302])
  assert.strictEqual(typeName(board[4]), 'daily')
  assert.deepStrictEqual(locate(board, board[4]), { tab: 'all', index: 4 })
  board[4].type = 1
  assert.deepStrictEqual(locate(board, board[4]), { tab: 'daily', index: 0 })
  assert.deepStrictEqual(choices('Bd4'), [212, 302])
})

test('automatic acceptance covers only recurring modernization goals and respects skips', () => {
  const { acceptanceOptions } = require('../src/quest-data')
  const board = [[701, 4], [702, 1], [703, 2], [704, 1], [705, 2]].map(([no, type]) =>
    ({ no, type, category: 7, state: STATE.UNSELECTED }))
  const choices = (skipQuests, freeSlots = 6) => plan(board, {
    ...acceptanceOptions({ quest: { skipQuests } }), freeSlots,
  }).accept.map(q => q.no)
  assert.deepStrictEqual(choices(''), [702, 703])
  assert.deepStrictEqual(choices('Gd1'), [703])
  assert.deepStrictEqual(choices('gw1 702'), [])
  assert.deepStrictEqual(choices('', 0), [])
  assert.deepStrictEqual(choices('', 1), [702])
  board.push({ no: 201, type: 1, category: 2, state: STATE.UNSELECTED })
  const options = acceptanceOptions({ modernize: { enabled: true }, sortie: { enabled: true } })
  assert.strictEqual(nextAction(board, { ...options, freeSlots: 1 }).quest.no, 702)
  board[1].state = STATE.IN_PROGRESS
  assert.strictEqual(nextAction(board, { ...options, freeSlots: 1 }).quest.no, 703)
})

test('nothing is preferred when nothing is switched on', () => {
  // and an empty preference list must not filter anything out — it only reorders
  assert.deepStrictEqual(preferredCategories({}), [])
  const quests = [{ no: 101, state: 1, type: 1, category: 2, title: 'x' }]
  assert.strictEqual(
    plan(quests, { freeSlots: 6, maxAccept: 1, types: ACCEPT_TYPES, preferCategories: [] }).accept.length,
    1,
  )
})


console.log('a row index comes from the tab, not from the whole board')

test('readTab hands back only the tab it opened', () => {
  // Measured: the client sends all 124 quests whatever tab was clicked, and returning that list whole
  // meant a row index taken from 124 entries was pressed against a tab showing six.  In the daily tab
  // #402 sits on row 3 but is entry 37 of the board, so the press landed on a different quest.
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function readTab')
  const body = src.slice(at, src.indexOf('async function pressRow', at))
  assert.match(body, /all\.filter\(quest => Number\(quest\.type\) === Number\(entry\.type\)\)/)
  assert.match(body, /return \{ ok: true, quests: local\(\) \}/)
})

test('locate reports a position within the tab', () => {
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('function locate')
  const body = src.slice(at, at + 900)
  assert.match(body, /const sameTab = quests\.filter/, 'it narrows to one type first')
  assert.match(body, /sameTab\.findIndex/, 'and indexes into that')
})

test('the daily tab and the board disagree about where #402 is', () => {
  // the concrete numbers behind the bug — these come from the live client
  const board = [
    ...Array.from({ length: 37 }, (_, i) => ({ no: 100 + i, type: 2 })),
    { no: 402, type: 1 },
  ]
  const daily = [
    { no: 201, type: 1 },
    { no: 303, type: 1 },
    { no: 402, type: 1 },
    { no: 503, type: 1 },
    { no: 605, type: 1 },
    { no: 702, type: 1 },
  ]
  assert.strictEqual(board.findIndex(q => q.no === 402), 37, 'in the whole board')
  assert.strictEqual(daily.findIndex(q => q.no === 402), 2, 'but row 3 of the daily tab')
  assert.strictEqual(daily[3].no, 503, 'row 4 is a different quest — the one that got accepted')
})

console.log('the accepted quest is checked, not just hoped for')

test('which quest changed is read from the board, not the response', () => {
  // api_req_quest/start carries only api_result and api_result_msg — no quest number.  An earlier
  // version read an api_quest_id field that does not exist, so that check never fired once.
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function acceptQuest')
  const body = src.slice(at, src.indexOf('async function claimReward', at))
  assert.match(body, /snapshotStates\(\)/, 'a snapshot is taken before the press')
  assert.match(body, /diffStates\(beforeSnapshot\)/, 'and compared afterwards')
  assert.ok(!body.includes('api_quest_id'), 'it no longer reads a field the client does not send')
  assert.match(body, /点错了行/, 'and says so plainly when they differ')
})

test('the comparison waits for the client to catch up first', () => {
  // reading the board the instant the response arrives sees nothing, because the state has not moved
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function acceptQuest')
  const body = src.slice(at, src.indexOf('async function claimReward', at))
  const waitAt = body.indexOf('waitForQuestState')
  const diffAt = body.indexOf('diffStates(beforeSnapshot)')
  assert.ok(waitAt > 0 && diffAt > 0)
  assert.ok(diffAt > waitAt, 'the diff comes after the wait')
})

test('a wanted quest that settled is not called a mis-press', () => {
  // something else on the board can change for its own reasons; only a wanted quest that did not move
  // means the press went elsewhere
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function acceptQuest')
  const body = src.slice(at, src.indexOf('async function claimReward', at))
  assert.match(body, /if \(settled\.ok\) \{/, 'success is checked before blaming the row')
})

console.log('a mis-press is undone, not just reported')

test('the wrong quest is cancelled from the 進行中 tab', () => {
  // It has moved to in-progress, so it is no longer in the tab it came from — cancelling has to happen
  // where it now is.
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function undoAndRelocate')
  const body = src.slice(at, src.indexOf('async function acceptQuest', at))
  assert.match(body, /await readTab\('inProgress'\)/, 'it switches to 進行中')
  assert.match(body, /await pressRow\(row, `取消 #/, 'and presses that row')
})

test('only one corrected attempt is made', () => {
  // a second wrong press would take another quest off the board for no reason
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function acceptQuest')
  const body = src.slice(at, src.indexOf('async function claimReward', at))
  assert.match(body, /acceptQuest\(quest, fixed\.index, \{ retry: false \}\)/, 'the retry is marked')
  assert.match(body, /if \(options\.retry === false\)/, 'and cannot recurse further')
})

test('the measured offset is reported, so a systematic error is visible', () => {
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function undoAndRelocate')
  const body = src.slice(at, src.indexOf('async function acceptQuest', at))
  assert.match(body, /const offset = inTab - pressedIndex/)
  assert.match(body, /偏移/)
})

test('the tab that has no type is not filtered into emptiness', () => {
  // '全部' and '進行中' carry type null; filtering by null returned nothing and the tab looked empty
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('const local = () => {')
  const body = src.slice(at, at + 400)
  assert.match(body, /if \(entry\.type === null \|\| entry\.type === undefined\) return all/)
})

console.log('the confirmation dialog is dismissed')

test('the confirm tap is where the player said', () => {
  const ui = fs.readFileSync(path.join(SRC, 'quest-ui.js'), 'utf8')
  const m = ui.match(/const QUEST_CONFIRM_TAP = \{ gx: (\d+), gy: (\d+) \}/)
  assert.ok(m, 'it is defined')
  assert.strictEqual(Number(m[1]), 600)
  assert.strictEqual(Number(m[2]), 600)
})

test('only a collect has a dialog to dismiss', () => {
  // Measured: accepting is a single press with nothing to confirm.  Tapping the confirm spot after an
  // accept would put a click into the list for no reason, which in a batch can land on a row.
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const claimAt = src.indexOf('async function claimReward')
  const acceptAt = src.indexOf('async function acceptQuest')
  const claimBody = src.slice(claimAt, acceptAt)
  const acceptBody = src.slice(acceptAt, src.indexOf('async function', acceptAt + 20))
  assert.match(claimBody, /await dismissConfirm\(\)/, 'after collecting')
  assert.ok(!acceptBody.includes('dismissConfirm'), 'never after accepting')
})

test('the dialog is dismissed straight after the press, not after the state check', () => {
  // The reward is only handed over once the dialog is dismissed, so the second tap is part of collecting.
  // Waiting for the state to settle first never got there: the quest sat at COMPLETED and the wait timed
  // out with "状态没有变成 null（当前 3）".
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function claimReward')
  const body = src.slice(at, src.indexOf('async function', at + 20))
  const pressAt = body.indexOf('pressRow')
  const dismissAt = body.indexOf('dismissConfirm()')
  const waitAt = body.indexOf('waitForQuestState')
  assert.ok(pressAt > 0 && dismissAt > pressAt, 'the dismissal follows the press')
  assert.ok(dismissAt < waitAt, 'and comes before the state check')
})

test('the dialog is given time to appear before it is pressed', () => {
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function dismissConfirm')
  const body = src.slice(at, at + 400)
  assert.match(body, /sleep\(questUi\.QUEST_CONFIRM_DELAY_MS\)/, 'it waits first')
  const ui = fs.readFileSync(path.join(SRC, 'quest-ui.js'), 'utf8')
  const m = ui.match(/const QUEST_CONFIRM_DELAY_MS = (\d+)/)
  assert.ok(m, 'the delay is defined')
  assert.ok(Number(m[1]) >= 1500, 'and long enough for the animation')
})

console.log(`\n${passed} tests passed`)
