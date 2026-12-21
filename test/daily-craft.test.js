'use strict'

/**
 * Tests for the daily 開發/建造/解体 chain.
 *
 * The step order is the whole specification, so it is pinned literally.  The dock-state
 * helpers are pure once `info.constructions` is stubbed, and the wiring (settings default,
 * task, engine dispatch, panel switch) is asserted against the sources.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')

function stub(file, exports) {
  const target = path.join(SRC, file)
  require.cache[target] = { id: target, filename: target, loaded: true, exports }
}

let kdock = []
stub('poi.js', {
  getStore: key => (key === 'info.constructions' ? kdock : {}),
  getShips: () => ({}),
  onceResponse: () => Promise.reject(new Error('stub')),
})
stub('bridge.js', {
  assertNotStopped() {},
  clickGameDirect: async (gx, gy) => {
    if (gx === 870 && gy === 154) global.__sortPresses += 1
  },
  hoverAway: async () => {},
  getGameWebContents: () => null,
})
stub('pacing.js', { pause: async () => {} })
stub('log.js', { log: { info() {}, warn() {}, error() {}, debug() {} } })
stub('util.js', { sleep: async () => {} })
// vision stubs: __newSortActive=null → no template (unknown), true → NEW matched,
// false → not NEW. __sortPresses counts clicks made by ensureNewSort.
global.__newSortActive = null
global.__sortPresses = 0
stub(path.join('vision', 'capture.js'), {
  loadTemplate: () => (global.__newSortActive === null ? null : {}),
  capture: async () => ({ image: {} }),
  getGameWebContents: () => null,
})
stub(path.join('vision', 'match.js'), {
  match: () => {
    if (global.__newSortActive === true) return [{ x: 850, y: 148, score: 0.99 }]
    // simulate the sort reaching NEW after N presses
    if (global.__newSortActive === 'after-press' && global.__sortPresses >= global.__newSortAfterPresses) {
      return [{ x: 850, y: 148, score: 0.99 }]
    }
    return []
  },
})
global.__quests = []
stub('quest-data.js', {
  STATE: { UNSELECTED: 1, IN_PROGRESS: 2, COMPLETED: 3 },
  known: () => global.__quests,
  label: q => `#${q.no}`,
})
stub('settings.js', { settings: { get: () => ({ master: false }) } })
let refreshCalls = 0
let leaveCalls = 0
// __freshQuests / __tabQuests let one test hand the flow an exact board — the stub below is
// call-count based, which cannot express "this quest is simply not there".
// __questOpen answers `screenOpen()`: true means 任務 is up and a step may reuse it.
global.__freshQuests = null
global.__tabQuests = null
global.__questOpen = false
stub('quest-flow.js', {
  refreshQuestList: async () => {
    refreshCalls += 1
    if (global.__freshQuests) return { ok: true, quests: global.__freshQuests }
    if (refreshCalls === 1) {
      // resume(): Fd3 still unaccepted so detection lands on fd3-accept.
      return { ok: true, quests: [{ no: 607, state: 1, type: 3 }] }
    }
    // acceptByNo / claimByNo: Fd3 達成, Fd4 available.
    return {
      ok: true,
      quests: [
        { no: 607, state: 3, type: 3 },
        { no: 608, state: 1, type: 3 },
      ],
    }
  },
  leaveQuestScreen: async () => {
    leaveCalls += 1
    global.__questOpen = false
  },
  currentBoard: async () => global.__questOpen ? { ok: true, quests: global.__tabQuests } : null,
  locate: () => ({ tab: 'daily' }),
  readTab: async () => ({
    ok: true,
    quests: global.__tabQuests || [
      { no: 607, state: 3, type: 3 },
      { no: 608, state: 1, type: 3 },
    ],
  }),
  acceptQuest: async () => ({ ok: true }),
  claimReward: async () => ({ ok: true }),
})

const factory = require('../src/factory-flow')

let passed = 0
const pending = []
function test(name, fn) {
  const result = fn()
  if (result && typeof result.then === 'function') {
    pending.push(
      result
        .then(() => {
          passed += 1
          console.log(`  ok  ${name}`)
        })
        .catch(err => {
          console.error(`FAIL  ${name}`)
          throw err
        }),
    )
    return
  }
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('the chain order')
test('Fd1 → Fd5 runs in the order the player described', () => {
  assert.deepStrictEqual(
    factory.CHAIN.map(step => step.key),
    [
      'fd1-accept',
      'fd1-develop',
      'fd1-claim',
      'fd2-accept',
      'fd2-build',
      'fd2-claim',
      'fd3-accept',
      'fd3-develop3',
      'fd3-claim',
      'fd4-accept',
      'fd4-build1',
      'fd4-speedup',
      'fd4-wait',
      'fd4-receive',
      'fd4-build2',
      'fd4-build3',
      'fd4-claim',
      'fd5-accept',
      'fd5-scrap',
      'fd5-claim',
    ],
  )
})

test('the chain has 20 steps and ends with submitting Fd5', () => {
  assert.strictEqual(factory.CHAIN.length, 20)
  assert.strictEqual(factory.CHAIN[factory.CHAIN.length - 1].key, 'fd5-claim')
})

test('Fd3 uses 集中開発 and Fd1 does not', () => {
  const develop = factory.develop.toString()
  assert.match(develop, /concentrated/)
  // the chain entries carry the flag explicitly
  assert.match(factory.CHAIN.find(s => s.key === 'fd1-develop').run.toString(), /concentrated: false/)
  assert.match(factory.CHAIN.find(s => s.key === 'fd3-develop3').run.toString(), /concentrated: true/)
})

test('Fd4 waits, receives, then builds the last two', () => {
  const keys = factory.CHAIN.map(step => step.key)
  assert.ok(keys.indexOf('fd4-build1') < keys.indexOf('fd4-wait'))
  assert.ok(keys.indexOf('fd4-wait') < keys.indexOf('fd4-receive'))
  assert.ok(keys.indexOf('fd4-receive') < keys.indexOf('fd4-build2'))
  assert.ok(keys.indexOf('fd4-build2') < keys.indexOf('fd4-build3'))
})

console.log('dock state')
// kdock api_state verified against the live client 2026-12-08:
//   -1/0 = 未登録, 2 = 開発中 (building), 3 = 建造完了 (complete).
test('empty / building / complete are told apart', () => {
  kdock = [
    { api_id: 1, api_state: 0, api_complete_time: 0 },
    { api_id: 2, api_state: 2, api_complete_time: Date.now() + 60000 },
    { api_id: 3, api_state: 3, api_complete_time: 0 },
    { api_id: 4, api_state: -1, api_complete_time: 0 },
  ]
  assert.deepStrictEqual(factory.dockStates(), ['empty', 'building', 'complete', 'empty'])
})

test('api_state 2 is building, not complete (the FD4 speedup bug)', () => {
  // The old code read 2 as complete, so speedupDocks saw no building dock and skipped.
  kdock = [{ api_id: 1, api_state: 2, api_complete_time: Date.now() + 60000 }]
  assert.strictEqual(factory.dockStates()[0], 'building')
  assert.strictEqual(factory.anyBuilding(), true)
})

test('freeDockIndex picks the first 未登録 dock', () => {
  kdock = [
    { api_id: 1, api_state: 2, api_complete_time: Date.now() + 60000 },
    { api_id: 2, api_state: 0, api_complete_time: 0 },
  ]
  assert.strictEqual(factory.freeDockIndex(), 1)
})

test('docks without a measured 選択 point do not count as free', () => {
  // Live 2026-12-15: docks 1 and 2 建造完了, docks 3 and 4 unpurchased (api_state -1, reads as empty).
  // An unsliced search returned 2, which has no UI point, and 建造 gave up with 「没有空闲建造渠」.
  kdock = [
    { api_id: 1, api_state: 3, api_complete_time: 0 },
    { api_id: 2, api_state: 3, api_complete_time: 0 },
    { api_id: 3, api_state: -1, api_complete_time: 0 },
    { api_id: 4, api_state: -1, api_complete_time: 0 },
  ]
  assert.strictEqual(factory.UI.docks.length, 2)
  assert.strictEqual(factory.freeDockIndex(), -1)
})

test('anyBuilding is true for a building dock, false once it is complete', () => {
  kdock = [{ api_id: 1, api_state: 2, api_complete_time: Date.now() + 60000 }]
  assert.strictEqual(factory.anyBuilding(), true)
  kdock = [{ api_id: 1, api_state: 3, api_complete_time: 0 }]
  assert.strictEqual(factory.anyBuilding(), false)
})

test('progress starts at step 1 and reset returns to it', () => {
  factory.reset()
  const p = factory.progress()
  assert.strictEqual(p.index, 0)
  assert.strictEqual(p.total, 20)
  assert.strictEqual(p.done, false)
})

console.log('mid-state detection')
test('a completed but unsubmitted Fd1 resumes at its claim step', () => {
  global.__quests = [{ no: 605, state: 3 }]
  factory.reset()
  assert.strictEqual(factory.detectStage(), 2)
  assert.strictEqual(factory.CHAIN[2].key, 'fd1-claim')
})

test('an in-progress Fd1 resumes at its action step', () => {
  global.__quests = [{ no: 605, state: 2 }]
  assert.strictEqual(factory.detectStage(), 1)
})

test('an unaccepted Fd1 resumes at its accept step', () => {
  global.__quests = [{ no: 605, state: 1 }]
  assert.strictEqual(factory.detectStage(), 0)
})

test('a collected Fd1 moves on to Fd2', () => {
  global.__quests = [{ no: 606, state: 1 }]
  assert.strictEqual(factory.detectStage(), 3)
  assert.strictEqual(factory.CHAIN[3].key, 'fd2-accept')
})

test('Fd4 with BOTH docks building resumes at the speedup (right after build1)', () => {
  global.__quests = [{ no: 608, state: 2 }]
  kdock = [
    { api_id: 1, api_state: 2, api_complete_time: Date.now() + 60000 },
    { api_id: 2, api_state: 2, api_complete_time: Date.now() + 60000 },
  ]
  const idx = factory.detectStage()
  assert.strictEqual(factory.CHAIN[idx].key, 'fd4-speedup')
  kdock = []
})

test('Fd4 with ONE dock building does NOT resume into the speedup (build2/build3)', () => {
  // 高速建造 is only for the first build.  After 收取, build2/build3 leave a single dock
  // building; resuming there must not re-run the speedup step.
  global.__quests = [{ no: 608, state: 2 }]
  kdock = [
    { api_id: 1, api_state: 2, api_complete_time: Date.now() + 60000 },
    { api_id: 2, api_state: 0, api_complete_time: 0 },
  ]
  const idx = factory.detectStage()
  assert.notStrictEqual(factory.CHAIN[idx].key, 'fd4-speedup')
  kdock = []
})

test('an empty quest board is not read as "all done"', () => {
  // After a client reload the board is empty until 任務 is opened; that must start from Fd1,
  // not switch the chain off.
  global.__quests = []
  assert.strictEqual(factory.detectStage(), 0)
})

test('a populated board with every Fd collected reports done', () => {
  global.__quests = [{ no: 999, state: 2 }]
  assert.strictEqual(factory.detectStage(), factory.CHAIN.length)
})

console.log('wiring')
test('settings defaults 开发建造日常 to off', () => {
  const src = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(src, /dailyCraft:\s*\{\s*enabled:\s*false/)
})

test('the task exists and uses the dailyCraft flow', () => {
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  assert.match(src, /id:\s*'dailyCraft'/)
  assert.match(src, /type:\s*'dailyCraft'/)
})

test('the engine dispatches the flow and handles its wait steps', () => {
  const src = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  assert.match(src, /flow\.type === 'dailyCraft'/)
  assert.match(src, /result\.waiting/)
  assert.match(src, /factory\.reset\(\)/)
})

test('the panel exposes the switch', () => {
  const src = fs.readFileSync(path.join(SRC, 'ui', 'panel.js'), 'utf8')
  assert.match(src, /dailyCraft\.enabled/)
})

test('accept/claim never fall back to row 0', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  // The old fallback `local < 0 ? 0 : local` pressed row 0 when the quest was not in the tab,
  // which accepted whatever daily happened to be first.
  assert.doesNotMatch(src, /local < 0 \? 0 : local/)
  assert.match(src, /分类里找不到/)
  assert.match(src, /skipped: 'in-progress'/)
  assert.match(src, /skipped: 'already-collected'/)
})

test('the general quest pass stands aside while the chain runs', () => {
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const questBlock = src.slice(src.indexOf("id: 'quest'"), src.indexOf("id: 'quest'") + 900)
  assert.match(questBlock, /dailyCraft/)
  assert.match(questBlock, /return null/)
})

test('the chain task outranks the general quest pass', () => {
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const craftPriority = Number(src.slice(src.indexOf("id: 'dailyCraft'")).match(/priority:\s*(\d+)/)[1])
  const questPriority = Number(src.slice(src.indexOf("id: 'quest'")).match(/priority:\s*(\d+)/)[1])
  assert.ok(craftPriority > questPriority, `${craftPriority} should outrank ${questPriority}`)
})

test('an accept must really be 進行中 before the chain advances', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  assert.match(src, /STEP_GUARDS/)
  assert.match(src, /result\.state !== 'in-progress'/)
  assert.match(src, /未进入下一步/)
})

test('claims are not guarded on the possibly-stale store state', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const guards = src.slice(src.indexOf('const STEP_GUARDS'), src.indexOf('}', src.indexOf('const STEP_GUARDS')))
  assert.doesNotMatch(guards, /claim/)
  // a successful collect must advance even if known() still reports COMPLETED for a moment
  assert.match(src, /Claims are deliberately not guarded/)
})

test('a failed refresh starts from step 1 instead of reporting done', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  assert.match(src, /任务列表刷新失败，从第 1 步开始/)
  assert.match(src, /if \(!fresh\.ok\)/)
})

test('runStep does not enter the factory on its own', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const runStepSrc = src.slice(src.indexOf('async function runStep'), src.indexOf('module.exports'))
  // The factory entry belongs to the factory actions, not to the step runner.
  assert.doesNotMatch(runStepSrc, /await goToFactory\(\)/)
})

test('quest-flow exports every helper the chain calls', () => {
  const questSrc = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const exported = questSrc.slice(questSrc.indexOf('module.exports = {'))
  const factorySrc = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const called = [...factorySrc.matchAll(/questFlow\.(\w+)\(/g)].map(m => m[1])
  assert.ok(called.length > 0, 'the chain calls quest-flow helpers')
  for (const name of new Set(called)) {
    assert.ok(exported.includes(name), `quest-flow must export ${name}`)
  }
})

test('the factory popup is dismissed at the player-given point, not blind ground', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  // (900,430) is empty ground on 工廠 and could land on a build dock; the player's dismiss
  // point for the result popup is (300,180).
  assert.doesNotMatch(src, /900,\s*gy:\s*430/)
  assert.match(src, /300,\s*gy:\s*180/)
  assert.match(src, /顶部「任務」/)
})

console.log('speedup calibration')
test('the speedup confirm button uses the measured 「はい」 position (719,583)', () => {
  assert.deepStrictEqual(factory.UI.speedupConfirm, { gx: 719, gy: 583 })
  // the old blind (600,600) confirm point must be gone
  assert.doesNotMatch(
    fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8'),
    /确认高速建造'\).catch\(\(\) => \{\}\)/,
  )
})

test('speedup presses the confirm dialog and verifies the dock completed', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function speedupDocks'), src.indexOf('/** Locate a quest'))
  assert.match(fn, /tap\(UI\.speedupConfirm, '高速建造确认「はい」'\)/)
  assert.match(fn, /dockStates\(\)\[index\] === 'building'/)
  // no longer silently skips without clicking when there is a dock in state 2
  assert.match(fn, /states\[i\] === 'building'/)
})

test('a missed speedchange response falls through to the dock-state check', () => {
  // Live 2026-12-08: the dock flipped 2→3 but the response timed out; that must not be
  // reported as a failure.  The response catch block may not contain an early return.
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function speedupDocks'), src.indexOf('/** Locate a quest'))
  assert.doesNotMatch(fn, /没有收到高速建造响应/)
  const catchBlock = fn.slice(fn.indexOf('await response'), fn.indexOf("dockStates()[index] === 'building'"))
  assert.doesNotMatch(catchBlock, /return \{ ok: false \}/)
})

test('the quest screen returns to port via the measured 戻る button', () => {
  // Measured box: x 2–165, y 652–717 → centre (84,685).  (60,685) and (100,695) are both inside
  // it too; the presses that "missed" there were being eaten by the 任務 screen's artwork, which
  // leaveFactory now dismisses on purpose before pressing.
  assert.deepStrictEqual(factory.UI.questReturn, { gx: 84, gy: 685 })
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function leaveFactory'), src.indexOf('/** 開発 once'))
  assert.match(fn, /tap\(UI\.questReturn, '任务页「戻る」'\)/)
  // no longer relies on the flaky (100,695) edge point
  assert.doesNotMatch(fn, /gx: 100, gy: 695/)
})

console.log('scrap sort calibration')
// These async cases share mock globals, so they must run strictly in sequence.
test('ensureNewSort: leave an already-NEW list untouched, cycle a non-NEW list, give up after 4', async () => {
  // already NEW → no press
  global.__newSortActive = true
  global.__sortPresses = 0
  let r = await factory.ensureNewSort()
  assert.strictEqual(r.ok, true)
  assert.strictEqual(r.already, true)
  assert.strictEqual(global.__sortPresses, 0, 'must not re-sort an already-NEW list')

  // non-NEW → press until NEW matches, then stop
  global.__newSortActive = 'after-press'
  global.__newSortAfterPresses = 3
  global.__sortPresses = 0
  r = await factory.ensureNewSort()
  assert.strictEqual(r.ok, true)
  assert.strictEqual(r.presses, 3)
  assert.strictEqual(global.__sortPresses, 3, 'stops as soon as NEW matches')

  // never NEW → give up after 4 presses
  global.__newSortActive = false
  global.__sortPresses = 0
  r = await factory.ensureNewSort()
  assert.strictEqual(r.ok, false)
  assert.strictEqual(global.__sortPresses, 4)
  global.__newSortActive = null
})

test('the sort header uses the measured NEW-cycle point (870,154)', () => {
  assert.deepStrictEqual(factory.UI.scrap.sort, { gx: 870, gy: 154 })
})

console.log('scrap rows')
test('no 解体 row point lands on the 「全選択」 header checkbox', () => {
  // Live 01:19, the player's report: 「解体任务 解体两个 为什么解体一页」.  The old rowYs[0] was 163,
  // four pixels above the first row (209) and exactly on the header checkbox, which selects all ten
  // rows — so 「解体 2 艘」 scrapped a page and still logged 「已解体最新 2 艘」.
  const rows = factory.UI.scrap.rowYs
  const header = factory.UI.scrap.selectAll
  for (const gy of rows) {
    assert.ok(Math.abs(gy - header.gy) > 8, `row y=${gy} 与「全選択」(${header.gy}) 重叠`)
  }
  // Measured on the live screen: checkboxes 44.4 px apart, first row at 209.
  assert.strictEqual(rows[0], 209, 'the first row is the first row, not the header')
  for (let i = 1; i < rows.length; i += 1) {
    const gap = rows[i] - rows[i - 1]
    assert.ok(gap >= 40 && gap <= 49, `第 ${i + 1} 行间距 ${gap} 不在 40–49 之间`)
  }
})

test('scrapNewest refuses to run if a row point overlaps the header checkbox', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function scrapNewest'), src.indexOf('高速建造 every dock'))
  assert.match(fn, /onSelectAll/, 'the overlap is checked before any press')
  assert.match(fn, /拒绝执行/, 'and refuses instead of scrapping a page')
  // The number that actually left is compared with the number asked for.
  assert.match(fn, /scrapped: gone/, 'the real count is reported back')
  assert.match(fn, /解体数量不对/, 'a mismatch is a warning, not a silent success')
})

console.log('receive calibration')
test('receive points are the measured ship / GET tag centers', () => {
  // Aim at the GET tag in each row, clear of the moving ship sprite.
  assert.deepStrictEqual(factory.UI.receive[0], { gx: 935, gy: 265 })
  assert.deepStrictEqual(factory.UI.receive[1], { gx: 935, gy: 384 })
})

test('the dock must empty and the hub must reappear after each receipt', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function collectOne'), src.indexOf('/** 解体'))
  assert.match(fn, /api_state\) === 0\) return waitForReceiveHub\(null, true\)/)
  assert.match(fn, /dockStates\(\)\[index\] !== 'complete'/)
})

test('retry only a missed press, never a confirmed getship', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function collectOne'), src.indexOf('async function receiveCompleted'))
  assert.match(fn, /attempt <= 2/)
  assert.match(fn, /if \(received\) return \{ ok: false/)
  assert.ok(fn.indexOf('await waitForReceiveHub(index)') < fn.indexOf('await tap(UI.receive[index]'))
})

test('a completed dock resumes FD4 at the receive step, not another build', () => {
  global.__quests = [{ no: 608, state: 2 }]
  kdock = [
    { api_id: 1, api_state: 3, api_complete_time: 0 },
    { api_id: 2, api_state: 0, api_complete_time: 0 },
  ]
  const idx = factory.detectStage()
  assert.strictEqual(factory.CHAIN[idx].key, 'fd4-receive')
  kdock = []
})

console.log('collected-at-accept jump')
test('an already-completed Fd is submitted at its accept step and the chain jumps to the next Fd', async () => {
  // The player's case: the chain reaches fd3-accept while Fd3 is already 達成.  The accept step
  // must submit it and go straight to fd4-accept — never re-accept Fd3 and never run 集中開発.
  global.__quests = [
    { no: 607, state: 1, type: 3 },
    { no: 608, state: 1, type: 3 },
  ]
  refreshCalls = 0
  factory.reset()

  const first = await factory.runStep({ manual: true })
  assert.strictEqual(first.ok, true, first.reason)
  assert.strictEqual(first.step, 'fd3-accept')
  assert.strictEqual(first.skipped, 'collected')
  assert.strictEqual(first.done, false)
  // fd3-claim is index 8; the next step must be fd4-accept (index 9), not fd3-develop3.
  assert.strictEqual(factory.progress().index, 9)
  assert.strictEqual(factory.progress().step, 'fd4-accept')

  // The following tick must accept Fd4 rather than loop back to Fd3.
  const second = await factory.runStep({ manual: true })
  assert.strictEqual(second.ok, true, second.reason)
  assert.strictEqual(second.step, 'fd4-accept')
  assert.strictEqual(factory.progress().step, 'fd4-build1')
})

test('an Fd that is gone from the board is skipped, and the chain still reaches the next one', () =>
  // Declared last, and deliberately deferred: every async test in this file mutates the same
  // stubs, and a test body runs synchronously up to its first `await`.  Setting `__quests` here
  // while the previous test was still in flight is exactly how this one first failed (the older
  // test read this board and resumed at fd1-claim).  Wait for the earlier ones to settle first.
  Promise.all(pending.slice()).then(async () => {
  // Live 01:06 — the player's report: 「fd3 已经完成 没有提交，进行日常工厂任务时提示 fd2 接取不到」.
  // Fd1 had just been submitted, Fd2 had been submitted earlier so #606 was no longer on the board
  // at all, and the accept step failed with 「任务列表里没有 #606」.  The engine then put the whole
  // chain on a 60 s cooldown, and Fd3 — 達成未提交, the one the player was actually waiting for —
  // was never collected.  "Not on the board" means there is nothing to accept today, not an error.
  global.__quests = [
    { no: 605, state: 3, type: 1 },
    { no: 606, state: 3, type: 1 },
    { no: 607, state: 3, type: 1 },
  ]
  // The board as the client really has it: #606 is gone, #607 is 達成.
  global.__freshQuests = [
    { no: 605, state: 3, type: 1 },
    { no: 607, state: 3, type: 1 },
  ]
  global.__tabQuests = [
    { no: 605, state: 3, type: 1 },
    { no: 607, state: 3, type: 1 },
  ]
  refreshCalls = 0
  factory.reset()
  try {
    const claim1 = await factory.runStep({ manual: true })
    assert.strictEqual(claim1.ok, true, claim1.reason)
    assert.strictEqual(claim1.step, 'fd1-claim')
    assert.strictEqual(factory.progress().step, 'fd2-accept')

    const missing = await factory.runStep({ manual: true })
    assert.strictEqual(missing.ok, true, `#606 缺席不该失败：${missing.reason}`)
    assert.strictEqual(missing.step, 'fd2-accept')
    assert.strictEqual(missing.skipped, 'collected', 'reported as done so the guard jumps over 建造/提交')
    // fd2-claim is index 5, so the next step is fd3-accept (6) — never fd2-build.
    assert.strictEqual(factory.progress().index, 6)
    assert.strictEqual(factory.progress().step, 'fd3-accept')

    // And the next tick must submit Fd3 instead of failing again.
    const claim3 = await factory.runStep({ manual: true })
    assert.strictEqual(claim3.ok, true, claim3.reason)
    assert.strictEqual(claim3.step, 'fd3-accept')
    assert.strictEqual(claim3.skipped, 'collected')
    assert.strictEqual(factory.progress().step, 'fd4-accept')
  } finally {
    global.__freshQuests = null
    global.__tabQuests = null
  }
  }),
)

test('consecutive quest steps share one visit to 任務', () =>
  // The player's complaint: 「为什么一直进任务界面 不能一次性做完再去么」.  Measured 01:12–01:14 the
  // chain opened 任務 and went back to the port four times in a row (提交 FD1 → 接取 FD2 → 接取 FD3
  // → 接取 FD4) for what is one pass over the list.  Deferred for the same reason as the test above.
  Promise.all(pending.slice()).then(async () => {
    // The cached board still lists #606 (its `seen` copy lags); the client's real list does not.
    // That mismatch is exactly the live situation the skip was written for.
    global.__quests = [
      { no: 605, state: 3, type: 1 },
      { no: 606, state: 3, type: 1 },
      { no: 607, state: 3, type: 1 },
      { no: 608, state: 1, type: 1 },
    ]
    global.__freshQuests = null
    global.__tabQuests = [
      { no: 605, state: 3, type: 1 },
      { no: 607, state: 3, type: 1 },
      { no: 608, state: 1, type: 1 },
    ]
    global.__questOpen = true
    refreshCalls = 0
    leaveCalls = 0
    factory.reset()
    try {
      // fd1-claim → fd2-accept (#606 gone) → fd3-accept (#607 達成, submitted here)
      const a = await factory.runStep({ manual: true })
      assert.strictEqual(a.step, 'fd1-claim')
      // 1 = `resume()`'s own refresh, which has to happen before the stage can be decided.
      assert.strictEqual(refreshCalls, 1, 'the claim itself reuses the open screen')
      assert.strictEqual(leaveCalls, 0, 'and it stays open: the next step needs it too')

      const b = await factory.runStep({ manual: true })
      assert.strictEqual(b.step, 'fd2-accept')
      assert.strictEqual(b.skipped, 'collected')
      assert.strictEqual(refreshCalls, 1, 'still no second visit')
      assert.strictEqual(leaveCalls, 0, 'a skipped Fd keeps the screen: the next Fd needs it')

      const c = await factory.runStep({ manual: true })
      assert.strictEqual(c.step, 'fd3-accept')
      assert.strictEqual(c.skipped, 'collected')
      assert.strictEqual(refreshCalls, 1, 'four quest steps, one visit')
      assert.strictEqual(leaveCalls, 0, 'and FD4 is accepted in the same visit')

      const d = await factory.runStep({ manual: true })
      assert.strictEqual(d.step, 'fd4-accept')
      assert.strictEqual(refreshCalls, 1, 'four quest steps, one visit')
      // fd4-build1 is next and that needs 工廠, so this is where the visit ends.
      assert.strictEqual(leaveCalls, 1, 'left exactly once, at the end of the run')
      assert.strictEqual(global.__questOpen, false)
      assert.strictEqual(factory.progress().step, 'fd4-build1')
    } finally {
      global.__freshQuests = null
      global.__tabQuests = null
      global.__questOpen = false
    }
  }),
)

Promise.all(pending)
  .then(() => {
    console.log('leaving the factory after a 開発')
function leaveFactoryBody() {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const at = src.indexOf('async function leaveFactory')
  return src.slice(at, src.indexOf('async function waitForQuestScreen'))
}

test('the 任務 screen artwork is dismissed before 「戻る」 is pressed', () => {
  // The artwork paints over everything the moment the list arrives and eats the next press
  // wherever it lands.  Measured twice: 戻る at (60,685) did nothing, and the same point worked a
  // moment later — because the failed press had dismissed the artwork.  Relying on that meant the
  // exit only worked because of the retry at the end.
  const body = leaveFactoryBody()
  const art = body.indexOf('QUEST_DISMISS_TAP')
  const back = body.indexOf('UI.questReturn')
  assert.ok(art > 0, 'the artwork is dismissed explicitly')
  assert.ok(back > 0, 'and 戻る is still pressed')
  assert.ok(art < back, 'in that order')
})

test('「任務」 opening is verified, and the retry stays on blank artwork', () => {
  const body = leaveFactoryBody()
  assert.match(body, /waitForQuestScreen/, 'the questlist is the proof the press landed')
  // The 開発結果 page has its 「帰」 button in the bottom-right corner — which on the 工廠 hub is
  // inside the dock column.  So the retry repeats (300,180), blank on every factory screen,
  // instead of reaching for that corner.
  assert.doesNotMatch(body, /1133|resultReturn|帰「/, 'no press at the 帰 corner')
  assert.ok(body.indexOf('关闭工廠弹窗（重试）') > 0, 'the retry repeats the blank point')
})

test('「戻る」 is aimed at the measured centre of the button', () => {
  // Measured box: x 2–165, y 652–717.
  assert.deepStrictEqual(factory.UI.questReturn, { gx: 84, gy: 685 })
})

console.log('the 集中開発 switch is read off the screen, not assumed')
/**
 * A 1200×720 frame filled with the 開発 screen's paper colour, so a test can paint one
 * control onto it and ask the detector what it sees.
 */
function paperFrame() {
  const frame = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }
  for (let i = 0; i < frame.data.length; i += 4) {
    frame.data[i] = 229
    frame.data[i + 1] = 211
    frame.data[i + 2] = 195
    frame.data[i + 3] = 255
  }
  return frame
}

function paint(frame, x0, y0, x1, y1, [r, g, b]) {
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const o = (y * frame.width + x) * 4
      frame.data[o] = r
      frame.data[o + 1] = g
      frame.data[o + 2] = b
    }
  }
}

/** The switch as the client draws it: measured box 622–758 × 578–610. */
function switchFrame(on) {
  const frame = paperFrame()
  const body = on ? [34, 143, 144] : [65, 65, 65]
  paint(frame, 622, 579, 758, 607, body)
  // the label sits in the middle of the capsule and covers about half its height
  paint(frame, 664, 586, 730, 600, on ? [250, 245, 240] : [200, 200, 200])
  // the knob: bright either way, at the right end when off and the left end when on
  paint(frame, on ? 628 : 730, 581, on ? 652 : 754, 605, [200, 240, 240])
  return frame
}

test('the off switch is recognised, and pressing its centre lands inside the capsule', () => {
  const read = factory.findConcentrateSwitch(switchFrame(false))
  assert.strictEqual(read.ok, true, read.reason)
  assert.strictEqual(read.on, false)
  assert.ok(read.gx > 622 && read.gx < 758, `click x ${read.gx} inside the capsule`)
  assert.ok(read.gy > 578 && read.gy < 610, `click y ${read.gy} inside the capsule`)
})

test('the on switch is recognised — it is a teal capsule, not a grey one', () => {
  // The two states look nothing alike (dark grey + 「使用しない」 vs teal + 「集中開発」), so a single
  // template or a fixed coordinate cannot serve both.  Colour is what tells them apart.
  const read = factory.findConcentrateSwitch(switchFrame(true))
  assert.strictEqual(read.ok, true, read.reason)
  assert.strictEqual(read.on, true)
})

test('a screen without the switch is reported as missing, not clicked blind', () => {
  const read = factory.findConcentrateSwitch(paperFrame())
  assert.strictEqual(read.ok, false)
  assert.ok(/没有|不像|看不清/.test(read.reason), read.reason)
})

test('a grey band that is the wrong shape is not mistaken for the switch', () => {
  // Measured on the 母港: a grey stretch of the port artwork in the same band matched "flat dark
  // grey" and produced a box 177 wide and 55 tall.  The switch is 137×31, so a press there would
  // have been a stray click on the port — exactly what this recognition is meant to prevent.
  const frame = paperFrame()
  paint(frame, 555, 566, 743, 620, [65, 65, 65])
  const read = factory.findConcentrateSwitch(frame)
  assert.strictEqual(read.ok, false)
  assert.match(read.reason, /高度|宽度|不像/)
})

test('建造 collects finished ships first when no dock is empty', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function construct'), src.indexOf('// Both the hub and the ship reveal'))
  const collectAt = fn.indexOf('receiveCompleted(')
  const failAt = fn.indexOf("reason: '没有空闲建造渠'")
  assert.match(fn, /dockStates\(\)\.slice\(0, UI\.receive\.length\)\.includes\('complete'\)/)
  assert.ok(collectAt >= 0 && failAt > collectAt, 'collect before refusing for lack of a free dock')
  assert.ok(fn.indexOf('freeDockIndex()') < collectAt, 'only after the first free-dock check fails')
  assert.match(fn, /waitForFactoryHub\(\)/, 'stays on the hub receiveCompleted left it on')
})

test('開発 sets the mode explicitly and never presses the old blind coordinate', () => {
  const src = fs.readFileSync(path.join(SRC, 'factory-flow.js'), 'utf8')
  const develop = src.slice(src.indexOf('async function develop'), src.indexOf('async function construct'))
  assert.match(develop, /setConcentrate\(concentrated\)/, 'the mode is set from the screen state')
  assert.doesNotMatch(develop, /UI\.toggle/, 'the blind press is gone')
  assert.doesNotMatch(src, /toggle: \{ gx: 689, gy: 577 \}/, 'and so is the coordinate that missed')
  // (689,577) sat one pixel above the capsule's top edge (578) and hit the gap
  assert.match(src, /concentrateBand/, 'the search band replaced it')
})

console.log(`\n${passed} tests passed`)
  })
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
