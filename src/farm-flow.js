const bridge = require('./bridge')
const { log } = require('./log')
const poi = require('./poi')
const pacing = require('./pacing')

/**
 * 偷资源（刷喷火）
 *
 * The trick, as the player described it: on 2-1 the first node is fought, and 進撃 leads through one
 * compass *before* the resource node and a second one *after* it.  By the time that second dial is up
 * the node's reward has already been credited, so restarting the client right there keeps the loot and
 * skips the battle that would follow.  The restart costs a fresh login, which the loop does itself.
 *
 * One cycle:
 *
 *   出撃 2-1 → 第一场战斗 → 進撃 → 罗盘#1（点它，通往资源点）
 *     → 资源点（自动结算）→ 罗盘#2（**不点**）→ 重新载入游戏 → 等 10 秒 → 重新登录 → 下一轮
 *
 * Why the second dial must not be tapped: tapping it advances to the next node and starts the battle
 * this whole exercise is avoiding.  `sortie-flow`'s normal wait taps every dial by design, so the
 * farming path has its own `waitForSecondCompass` that turns the first and only watches for the second.
 */

/** The map the player asked for: 2-1.  World 2, index 0 (2-1 is the first map of world 2). */
const FARM_MAP = { world: 2, mapIndex: 0 }

/**
 * How long to let the client restart before looking for the login button.
 *
 * Ten seconds is what the player specified, and it is also about how long the client takes to put the
 * login screen back up on this machine.
 */
const RELOAD_WAIT_MS = 10000

/** How long to keep waiting for the login screen before giving up on a cycle. */
const LOGIN_TIMEOUT_MS = 120000

let running = false
let stopRequested = false
let cycles = 0
let lastOutcome = null

function isRunning() {
  return running
}

/** The name the engine's busy check looks for. */
function isBusy() {
  return running
}

/**
 * Ask the loop to stop after the cycle it is in.
 *
 * The loop itself finishes the page reload and the login even when asked to stop, because leaving the
 * client on a reloaded page with nobody logged in is worse than taking ten more seconds.
 */
function requestStop(reason) {
  if (!running) return { ok: false, reason: '偷资源没有在运行' }
  stopRequested = true
  log.info(`偷资源将在本轮结束后停止${reason ? `（${reason}）` : ''}`)
  return { ok: true }
}

function status() {
  return { running, stopRequested, cycles, lastOutcome, map: FARM_MAP }
}

/**
 * Wait until the game page has come back and the client is logged in again.
 *
 * The fleet data is the proof, the same rule the rest of the plugin uses: `api_port/port` is sent only
 * after the game is entered, so fleets in hand mean the login is done.
 *
 * The catch is that poi's store survives the reload — measured, it still reported four fleets right
 * after the game canvas was restarted — so `getFleets()` alone would say "already logged in" and the
 * 開始 button would never be pressed.  The session flag is what makes the difference: `forgetSession()`
 * is called at the reload, so `getFleets()` reports nothing until this session's own `api_port/port`
 * arrives.
 *
 * @returns {Promise<{ok: boolean, reason?: string, taps?: number}>}
 */
async function waitForLogin() {
  const expeditionFlow = require('./expedition-flow')
  const deadline = Date.now() + LOGIN_TIMEOUT_MS
  while (Date.now() < deadline) {
    if ((poi.getFleets() || []).length) return { ok: true, taps: 0 }
    // eslint-disable-next-line no-await-in-loop
    const started = await expeditionFlow.gameNotStarted().catch(() => true)
    if (started) {
      // eslint-disable-next-line no-await-in-loop
      const clicked = await expeditionFlow.clickGameStart(4, 3000).catch(err => ({ ok: false, reason: err.message }))
      if (clicked.ok) return { ok: true, taps: clicked.taps }
      if (clicked.reason) log.warn(`登录尝试：${clicked.reason}`)
    }
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(2000)
  }
  return { ok: false, reason: '等待重新登录超时' }
}

/**
 * Run one cycle: sortie, stop at the compass, reload, log back in.
 *
 * @returns {Promise<{ok: boolean, action?: string, reason?: string}>}
 */
async function runOneCycle() {
  const sortieFlow = require('./sortie-flow')

  // The client has to be on the port before a sortie can begin; after a reload it is not.
  const expeditionFlow = require('./expedition-flow')
  if (!(await expeditionFlow.portIsShowing().catch(() => false))) {
    const home = await expeditionFlow.returnToPort().catch(err => ({ ok: false, reason: err.message }))
    if (!home.ok) return { ok: false, reason: `回到母港失败：${home.reason || ''}` }
  }

  // Clear whatever the port is wearing before aiming at its buttons.
  //
  // A fleet that came home during the reload leaves its report on the port, and the report swallows the
  // next press aimed at 補給 — which is exactly how a cycle died at 22:09: "点击「補給」后仍停在母港".
  // The task's own priority means the expedition flows will collect that report, but they are held off
  // while this flow is busy, so the report is still there when the cycle resumes.
  //
  // Passing `knownCovered` skips the "is anything there?" question, which no template can answer for an
  // expedition whose artwork it was not cut from.
  await expeditionFlow.clearPortOverlays({ knownCovered: true }).catch(() => {})

  const ran = await sortieFlow.runSortie({
    world: FARM_MAP.world,
    mapIndex: FARM_MAP.mapIndex,
    farmStop: true,
    // Both the resupply and the 大破 check stay on: the fleet still fights the first node, and a
    // damaged ship must not be dragged into another cycle.
    manual: false,
  })

  if (!ran.ok) return { ok: false, reason: ran.reason || '出击失败' }
  if (ran.action !== 'reload') {
    return { ok: false, reason: `没有走到资源点（结果 ${ran.action}${ran.reason ? `：${ran.reason}` : ''}）` }
  }

  // Past this point the reward is already banked, so nothing below may abort the reload: leaving the
  // client mid-sortie with no reload would lose the point of the cycle.
  // Forget the old session *before* the reload, or the store's surviving fleets make `getFleets()` report
  // "already logged in" and the 開始 button is never pressed.  Measured: four fleets were still reported
  // straight after the canvas restarted.
  poi.forgetSession()

  const reloaded = await bridge.reloadGame()
  if (!reloaded.ok) return { ok: false, reason: reloaded.reason }

  log.info(`已重新载入游戏，等待 ${RELOAD_WAIT_MS / 1000} 秒后重新登录`)
  await pacing.pause(RELOAD_WAIT_MS)

  const login = await waitForLogin()
  if (!login.ok) return { ok: false, reason: login.reason }
  log.info('重新登录完成')
  return { ok: true, action: 'cycle' }
}

/**
 * Loop the cycle until stopped.
 *
 * @param {{maxCycles?: number}} [options]
 */
async function runFarm(options = {}) {
  if (running) return { ok: false, reason: '偷资源已在运行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }

  const maxCycles = Number(options.maxCycles) > 0 ? Number(options.maxCycles) : Infinity
  running = true
  stopRequested = false
  cycles = 0
  lastOutcome = null
  log.info(`偷资源开始：地图 2-1，每轮打完第一场、过资源点后在第二个罗盘处重新载入游戏（最多 ${maxCycles === Infinity ? '不限' : maxCycles} 轮）`)

  try {
    while (!stopRequested && cycles < maxCycles) {
      cycles += 1
      log.info(`偷资源第 ${cycles} 轮`)
      // eslint-disable-next-line no-await-in-loop
      const outcome = await runOneCycle().catch(err => ({ ok: false, reason: err.message }))
      lastOutcome = outcome
      if (!outcome.ok) {
        log.warn(`偷资源第 ${cycles} 轮失败：${outcome.reason}`)
        return { ok: false, reason: outcome.reason, cycles }
      }
      // Between cycles the client has just logged in; give it a beat to settle before the next sortie.
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(3000)
    }
    log.info(`偷资源结束，共完成 ${cycles} 轮`)
    return { ok: true, cycles }
  } finally {
    running = false
    stopRequested = false
  }
}

module.exports = {
  FARM_MAP,
  RELOAD_WAIT_MS,
  isRunning,
  isBusy,
  requestStop,
  status,
  waitForLogin,
  runOneCycle,
  runFarm,
}
