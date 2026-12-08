'use strict'

/**
 * Daily 開發 / 建造 / 解体 chain (quests Fd1–Fd5).
 *
 * The whole chain is a fixed list of steps.  Each engine tick runs exactly one step and
 * advances only on success, so a construction that takes minutes simply leaves the step
 * in place (it reports `waiting`) instead of blocking the engine.
 *
 * All coordinates are measured from the live client at 1200x720; the 工廠 hub is reached
 * from the port's 表示 → 工廠 buttons.
 */

const bridge = require('./bridge')
const poi = require('./poi')
const pacing = require('./pacing')
const { log } = require('./log')
const { sleep } = require('./util')

/** Measured coordinates. */
const UI = {
  portShow: { gx: 600, gy: 650 },
  portFactory: { gx: 394, gy: 509 },
  hub: {
    construct: { gx: 311, gy: 249 },
    scrapShips: { gx: 333, gy: 369 },
    develop: { gx: 311, gy: 488 },
    scrapEquips: { gx: 311, gy: 607 },
  },
  /** 選択 on the first two build docks (the other two are not purchased). */
  docks: [
    { gx: 922, gy: 260 },
    { gx: 922, gy: 379 },
  ],
  /** 開発開始 / 建造開始, bottom-right of both screens. */
  start: { gx: 1044, gy: 650 },
  /** 集中開発 / 高速建造 dropdown, bottom-centre. */
  toggle: { gx: 689, gy: 577 },
  scrap: {
    sortNew: { gx: 861, gy: 163 },
    selectAll: { gx: 278, gy: 163 },
    rowX: 278,
    rowYs: [163, 211, 260, 309, 358, 406, 455, 504, 553, 601],
    confirm: { gx: 1044, gy: 645 },
    dialogTap: { gx: 600, gy: 600 },
  },
}

const BUSY_STALE_MS = 300000
let busyUntil = 0
let manualRun = false

function isBusy() {
  return Date.now() < busyUntil
}
function takeLock() {
  busyUntil = Date.now() + BUSY_STALE_MS
}
function releaseLock() {
  busyUntil = 0
}

async function tap(point, label) {
  bridge.assertNotStopped()
  if (!point || !Number.isFinite(point.gx) || !Number.isFinite(point.gy)) {
    throw new Error(`工廠坐标缺失：${label}`)
  }
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual: manualRun })
  await bridge.hoverAway().catch(() => {})
  return point
}

function kdock() {
  const list = poi.getStore('info.constructions')
  return Array.isArray(list) ? list : []
}

/**
 * Build-dock state.
 *
 * - `empty`: 未登録 — `api_state` 0 and no completion time
 * - `building`: a completion time is set and the dock is not flagged complete
 * - `complete`: `api_state` 2 (a finished ship waiting to be received)
 */
function dockStates() {
  return kdock().map(dock => {
    const state = Number(dock.api_state)
    const completeAt = Number(dock.api_complete_time) || 0
    if (state === 2) return 'complete'
    if (completeAt > 0) return 'building'
    return 'empty'
  })
}

function freeDockIndex() {
  const states = dockStates()
  return states.findIndex(state => state === 'empty')
}

function anyBuilding() {
  return dockStates().some(state => state === 'building')
}

/** Enter the 工廠 screen from the port. */
async function goToFactory() {
  const expeditionFlow = require('./expedition-flow')
  if (!(await expeditionFlow.portIsShowing().catch(() => false))) {
    const home = await expeditionFlow.returnToPort().catch(err => ({ ok: false, reason: err && err.message }))
    if (!home.ok) return { ok: false, reason: `回到母港失败：${home.reason || ''}` }
  }
  // The port menu is hidden behind 表示; pressing it when already shown lands on empty space.
  await tap(UI.portShow, '母港「表示」')
  await pacing.pause(700)
  await tap(UI.portFactory, '「工廠」')
  await pacing.pause(1800)
  return { ok: true }
}

/** 開発 once (or three at once with 集中開発). */
async function develop(options = {}) {
  const concentrated = options.concentrated === true
  const timeoutMs = Number(options.timeoutMs) || 20000
  await tap(UI.hub.develop, '「開発」')
  await pacing.pause(1500)
  if (concentrated) {
    await tap(UI.toggle, '集中開発')
    await pacing.pause(900)
  }
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/createitem'),
    timeoutMs,
  )
  response.catch(() => {})
  await tap(UI.start, '「開発開始」')
  try {
    await response
    log.info(concentrated ? '集中開発（3 次）已执行' : '開発 1 次已执行')
    return { ok: true }
  } catch (_) {
    return { ok: false, reason: '没有收到開発响应（api_req_kousyou/createitem）' }
  }
}

/** 建造 one ship on the first free dock. */
async function construct(options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 20000
  const free = freeDockIndex()
  if (free < 0) return { ok: false, reason: '没有空闲建造渠' }
  const point = UI.docks[free] || UI.docks[0]
  await tap(point, `建造渠 ${free + 1}「選択」`)
  await pacing.pause(1500)
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/createship'),
    timeoutMs,
  )
  response.catch(() => {})
  await tap(UI.start, '「建造開始」')
  try {
    await response
    log.info(`建造已开始（渠 ${free + 1}）`)
    return { ok: true }
  } catch (_) {
    return { ok: false, reason: '没有收到建造响应（api_req_kousyou/createship）' }
  }
}

/**
 * 解体 the newest `count` ships.
 *
 * The 解体 list is sorted by 新着順 (the NEW column); the newest ships are the first rows,
 * which are the ones just built.
 */
async function scrapNewest(count, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 20000
  const n = Math.max(1, Math.min(10, Number(count) || 2))
  await tap(UI.hub.scrapShips, '「解体」')
  await pacing.pause(1800)
  // Re-assert the 新着順 order; pressing the header is idempotent when it is already NEW.
  await tap(UI.scrap.sortNew, '按新着排序')
  await pacing.pause(800)
  for (let i = 0; i < n; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await tap({ gx: UI.scrap.rowX, gy: UI.scrap.rowYs[i] }, `选择第 ${i + 1} 行`)
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(400)
  }
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/destroyship'),
    timeoutMs,
  )
  response.catch(() => {})
  await tap(UI.scrap.confirm, '「解体する」')
  await pacing.pause(1200)
  // A confirmation dialog covers the list; dismiss it so the flow can leave.
  await tap(UI.scrap.dialogTap, '确认解体')
  await pacing.pause(1000)
  try {
    await response
    log.info(`已解体最新 ${n} 艘`)
    return { ok: true, count: n }
  } catch (_) {
    return { ok: false, reason: '没有收到解体响应（api_req_kousyou/destroyship）' }
  }
}

/** Locate a quest object by number. */
function questByNo(no) {
  const questData = require('./quest-data')
  return questData.known().find(item => Number(item.no) === Number(no)) || null
}

/** Accept one quest by number, then leave the quest screen. */
async function acceptByNo(no) {
  const questFlow = require('./quest-flow')
  const fresh = await questFlow.refreshQuestList()
  if (!fresh.ok) return { ok: false, reason: fresh.reason }
  const quest = questByNo(no)
  if (!quest) return { ok: false, reason: `未知任务 #${no}` }
  const spot = questFlow.locate(fresh.quests, quest)
  if (!spot) return { ok: false, reason: `任务列表里没有 #${no}` }
  const tabRead = await questFlow.readTab(spot.tab)
  if (!tabRead.ok) return { ok: false, reason: tabRead.reason }
  const local = tabRead.quests
    .filter(item => Number(item.type) === Number(quest.type))
    .findIndex(item => Number(item.no) === Number(no))
  const result = await questFlow.acceptQuest(quest, local < 0 ? 0 : local)
  await questFlow.leaveQuestScreen()
  return result
}

/** Claim one quest's reward by number, then leave the quest screen. */
async function claimByNo(no) {
  const questFlow = require('./quest-flow')
  const fresh = await questFlow.refreshQuestList()
  if (!fresh.ok) return { ok: false, reason: fresh.reason }
  const quest = questByNo(no)
  if (!quest) return { ok: false, reason: `未知任务 #${no}` }
  const spot = questFlow.locate(fresh.quests, quest)
  if (!spot) return { ok: false, reason: `任务列表里没有 #${no}` }
  const tabRead = await questFlow.readTab(spot.tab)
  if (!tabRead.ok) return { ok: false, reason: tabRead.reason }
  const local = tabRead.quests
    .filter(item => Number(item.type) === Number(quest.type))
    .findIndex(item => Number(item.no) === Number(no))
  const result = await questFlow.claimReward(quest, local < 0 ? 0 : local)
  await questFlow.leaveQuestScreen()
  return result
}

/**
 * The chain, in the order the player described it.
 *
 * `wait` steps are non-blocking: while a build is still running they report `waiting` and
 * the engine retries the same step on a later tick.
 */
const CHAIN = [
  { key: 'fd1-accept', label: '接取 FD1', run: () => acceptByNo(605) },
  { key: 'fd1-develop', label: '開発 1 次', run: () => develop({ concentrated: false }) },
  { key: 'fd1-claim', label: '提交 FD1', run: () => claimByNo(605) },

  { key: 'fd2-accept', label: '接取 FD2', run: () => acceptByNo(606) },
  { key: 'fd2-build', label: '建造 1 艘', run: () => construct() },
  { key: 'fd2-claim', label: '提交 FD2', run: () => claimByNo(606) },

  { key: 'fd3-accept', label: '接取 FD3', run: () => acceptByNo(607) },
  { key: 'fd3-develop3', label: '集中開発 3 次', run: () => develop({ concentrated: true }) },
  { key: 'fd3-claim', label: '提交 FD3', run: () => claimByNo(607) },

  { key: 'fd4-accept', label: '接取 FD4', run: () => acceptByNo(608) },
  { key: 'fd4-build1', label: '建造 1 艘（先）', run: () => construct() },
  {
    key: 'fd4-wait',
    label: '等待两艘建造完成',
    run: () => (anyBuilding() ? { ok: true, waiting: true, reason: '还有建造在进行' } : { ok: true }),
  },
  { key: 'fd4-build2', label: '再建造 1 艘', run: () => construct() },
  { key: 'fd4-build3', label: '再建造 1 艘', run: () => construct() },
  { key: 'fd4-claim', label: '提交 FD4', run: () => claimByNo(608) },

  { key: 'fd5-accept', label: '接取 FD5', run: () => acceptByNo(609) },
  { key: 'fd5-scrap', label: '解体最新 2 艘', run: () => scrapNewest(2) },
  { key: 'fd5-claim', label: '提交 FD5', run: () => claimByNo(609) },
]

let stepIndex = 0

function progress() {
  return { index: stepIndex, total: CHAIN.length, step: CHAIN[stepIndex] ? CHAIN[stepIndex].key : null, done: stepIndex >= CHAIN.length }
}

function reset() {
  stepIndex = 0
}

/**
 * Run the current step.  One step per call; advance only on success.
 *
 * @returns {Promise<{ok: boolean, waiting?: boolean, done?: boolean, step?: string, reason?: string}>}
 */
async function runStep(options = {}) {
  if (isBusy()) return { ok: false, reason: '工廠日常流程已在执行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }
  if (stepIndex >= CHAIN.length) return { ok: true, done: true }
  takeLock()
  manualRun = Boolean(options.manual)
  try {
    const step = CHAIN[stepIndex]
    const entered = await goToFactory()
    if (!entered.ok) return { ok: false, step: step.key, reason: entered.reason }
    const result = await step.run()
    if (result && result.waiting) {
      log.info(`工廠日常：${step.label}（${result.reason || '等待中'}）`)
      return { ok: true, waiting: true, step: step.key, reason: result.reason }
    }
    if (!result || !result.ok) {
      log.warn(`工廠日常：${step.label} 失败 —— ${(result && result.reason) || '未知原因'}`)
      return { ok: false, step: step.key, reason: (result && result.reason) || '未知原因' }
    }
    log.info(`工廠日常：${step.label} 完成`)
    stepIndex += 1
    return { ok: true, step: step.key, done: stepIndex >= CHAIN.length }
  } finally {
    releaseLock()
    manualRun = false
  }
}

module.exports = {
  UI,
  CHAIN,
  isBusy,
  goToFactory,
  develop,
  construct,
  scrapNewest,
  acceptByNo,
  claimByNo,
  dockStates,
  freeDockIndex,
  anyBuilding,
  runStep,
  reset,
  progress,
}
