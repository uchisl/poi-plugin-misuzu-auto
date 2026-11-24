const bridge = require('./bridge')
const { log } = require('./log')
const poi = require('./poi')
const pacing = require('./pacing')

/**
 * 特殊出击：刷喷火（2-1）与刷资材（2-4）
 *
 * The trick, as the player described it: the first node is fought, and 進撃 leads through one compass
 * *before* the resource node and a second one *after* it.  By the time that second dial is up the
 * node's reward has already been credited, so restarting the client right there keeps the loot and
 * skips the battle that would follow.  The restart costs a fresh login, which the loop does itself.
 *
 * One cycle:
 *
 *   出撃 2-1 / 2-4 → 第一场战斗 → 進撃 → 罗盘#1…#N（点它，通往资源点）
 *     → 资源点（自动结算）→ 罗盘#N+1（**不点**）→ 重新载入游戏 → 等 10 秒 → 重新登录 → 下一轮
 *
 * N is 1 on 2-1 and 2 on 2-4.  Why the last dial must not be tapped: tapping it advances to the next
 * node and starts the battle this whole exercise is avoiding.  `sortie-flow`'s normal wait taps every
 * dial by design, so the farming path has its own `waitForFarmCompass` that turns N and only watches
 * for N+1.
 */

/** 刷喷火：2-1。World 2, index 0 (the first map of world 2). */
const FARM_MAP = { world: 2, mapIndex: 0 }
/** 刷资材：2-4。World 2, index 3 (the fourth map of world 2). */
const MATERIAL_MAP = { world: 2, mapIndex: 3 }

/**
 * Both resource maps fight their first node in 単縦陣 (formation 1), whatever the ordinary
 * per-node plan says.  Repairing is also deliberately different here: anything under 25% is fixed
 * with a bucket before the run, so a 大破 ship never has to be left behind at the port.
 */
const FARM_FORMATION = 1
const FARM_REPAIR_BELOW = 25
const FARM_USE_BUCKET = true

const FARM_MAPS = {
  // 2-1: one road compass after 進撃, reload when the second appears.
  spray: { ...FARM_MAP, key: 'spray', id: '2-1', label: '刷喷火', compassTaps: 1, smoke: false, formation: FARM_FORMATION },
  // 2-4: two road compasses after 進撃, reload when the third appears.  Smoke is always on here.
  material: {
    ...MATERIAL_MAP,
    key: 'material',
    id: '2-4',
    label: '刷资材',
    compassTaps: 2,
    smoke: true,
    formation: FARM_FORMATION,
  },
}

/** Accept the task's short key, a raw map object, or nothing (the original 2-1 behaviour). */
function resolveMap(input) {
  if (!input) return FARM_MAPS.spray
  if (typeof input === 'string') return FARM_MAPS[input] || FARM_MAPS.spray
  if (typeof input === 'object' && Number.isFinite(Number(input.world))) {
    return {
      ...input,
      key: input.key || 'custom',
      id: input.id || `${input.world}-${Number(input.mapIndex) + 1}`,
      label: input.label || '特殊出击',
      compassTaps: Number(input.compassTaps) || 1,
      smoke: input.smoke === true,
      formation: Number(input.formation) || FARM_FORMATION,
    }
  }
  return FARM_MAPS.spray
}

/**
 * How long to let the client restart before looking for the login button.
 *
 * Ten seconds is what the player specified, and it is also about how long the client takes to put the
 * login screen back up on this machine.
 */
const RELOAD_WAIT_MS = 10000

/** How long to keep waiting for the login screen before giving up on a cycle. */
const LOGIN_TIMEOUT_MS = 120000

/**
 * How long to stand down after a retreat, so the repair task can mend the fleet.
 *
 * The farm flow holds the client for a whole cycle and the engine skips every other task while it does,
 * so without this pause the next cycle starts on the same damaged fleet, `runSortie` refuses, and the
 * two spin.  The wait is long enough for the engine's tick to pick up `sortie-repair` (priority 12) and
 * for a bucket repair to finish; a dock repair takes hours and the next cycle's own pre-sortie check
 * will simply hold off until it is done.
 */
const RETREAT_HOLD_MS = 30000

let running = false
let stopRequested = false
let cycles = 0
let lastOutcome = null
/** Which map the current loop is on; used in logs and in the stop message. */
let currentMap = FARM_MAPS.spray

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
  if (!running) return { ok: false, reason: '特殊出击没有在运行' }
  stopRequested = true
  log.info(`${currentMap.label}将在本轮结束后停止${reason ? `（${reason}）` : ''}`)
  return { ok: true }
}

function status() {
  return { running, stopRequested, cycles, lastOutcome, map: currentMap }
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
      const clicked = await expeditionFlow.clickGameStart(10, 3000).catch(err => ({ ok: false, reason: err.message }))
      if (clicked.ok) return { ok: true, taps: clicked.taps }
      if (clicked.reason) log.warn(`登录尝试：${clicked.reason}`)
    }
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(2000)
  }
  return { ok: false, reason: '等待重新登录超时' }
}

/**
 * Give the pending expedition work the time between two farm cycles.
 *
 * This flow owns the engine's single-action lock for a whole run, so an expedition returning mid-cycle
 * used to wait until the player stopped farming — and its report page stayed over the port, swallowing
 * the next 補給 press.  The engine already knows how to refresh, collect and dispatch; ask it to run just
 * those three tasks here instead of duplicating their rules.  The farm flow is still `running`, so no
 * scheduler tick can start another sortie in the middle of the window.
 */
async function yieldToExpedition() {
  const engine = require('./engine').engine
  const result = await engine
    .runExpeditionGap()
    .catch(err => ({ ran: [], reason: err && err.message ? err.message : String(err) }))
  if (result && result.reason) log.debug(`远征间隙未处理：${result.reason}`)
  if (result && result.ran && result.ran.length) {
    log.info(`特殊出击间隙已处理远征：${result.ran.join('、')}`)
  }
  return result
}

/**
 * Run one cycle: sortie, stop at the compass, reload, log back in.
 *
 * @returns {Promise<{ok: boolean, action?: string, reason?: string}>}
 */
async function runOneCycle(map) {
  const sortieFlow = require('./sortie-flow')
  const target = resolveMap(map)

  // The client has to be on the port before a sortie can begin; after a reload it is not.
  const expeditionFlow = require('./expedition-flow')

  // Clear whatever the port is wearing *before* asking whether it is showing.
  //
  // A fleet that came home during the previous cycle leaves its full-screen report over the port, and
  // `portIsShowing()` cannot see through it — measured: the flow called 母港 at a report page, failed to
  // recognise the port, and stayed stuck there while the next retry did the same.  Asking a template
  // first is no help either: the result-page patch only knows one expedition's artwork.  So tap the
  // harmless blank spot unconditionally, then let the navigation see a clean port.
  await expeditionFlow.clearPortOverlays({ knownCovered: true, tries: 6 }).catch(() => {})

  if (!(await expeditionFlow.portIsShowing().catch(() => false))) {
    const home = await expeditionFlow.returnToPort().catch(err => ({ ok: false, reason: err.message }))
    if (!home.ok) return { ok: false, reason: `回到母港失败：${home.reason || ''}` }
  }

  const ran = await sortieFlow.runSortie({
    world: target.world,
    mapIndex: target.mapIndex,
    farmStop: true,
    farmCompassTaps: target.compassTaps,
    farmLabel: target.label,
    // 2-4 always smokes; 2-1 explicitly stays smoke-free even if the ordinary sortie plan has ticks.
    smoke: target.smoke,
    // Both resource maps sail 単縦陣, regardless of what the ordinary per-node plan says.
    formation: target.formation,
    forceFormation: true,
    // The player's special rule: these two runs keep going after 大破.  `sortie-flow` reloads at once
    // if the formation screen shows up after 進撃, so the exception cannot drag the fleet into a real
    // battle unnoticed.
    allowTaihaAdvance: true,
    // Morale is not a gate for resource runs: the player wants them to sail at any 士气.
    ignoreMorale: true,
    // Special-sortie repair rule: anything under 25% is fixed before leaving, always with a bucket.
    repairBelow: FARM_REPAIR_BELOW,
    useBucket: FARM_USE_BUCKET,
    manual: false,
  })

  // A retreat is a normal ending, not a failure.
  //
  // `runSortie` answers `retreat` for the 大破 guard and for a player-requested retreat, and by the time
  // it does so the fleet is already back at the port with the client in a sane state.  Treating that as
  // an error stopped the whole farming loop — measured intent from the player: "如果大破没有进击 要正常处理
  // 撤退返回母港 修理之后继续出击".  The repair itself is not this flow's job: `sortie-repair` sits at
  // priority 12, well above `farm`'s 58, so the engine mends the fleet between cycles.
  if (!ran.ok) {
    // A 大破 that fired the emergency stop is the one case that must not loop: the whole plugin is halted
    // and the player has to take over.
    if (ran.action === 'abort') return { ok: false, reason: ran.reason || '大破，已紧急停止' }
    return { ok: false, reason: ran.reason || '出击失败' }
  }
  if (ran.action === 'retreat') {
    log.info(`本次出击撤退（${ran.reason || '大破'}）—— 舰队已回港，修好后再来`)
    return { ok: true, action: 'retreat', reason: ran.reason }
  }
  // The client took the fleet home on its own (end of map, or a node after the boss).  Nothing was
  // banked by reloading, but nothing is broken either, so the cycle counts and the loop carries on.
  if (ran.action === 'port') {
    log.info('本次出击走到终点回港，没有需要重载的时机')
    return { ok: true, action: 'port', reason: ran.reason }
  }
  // `skipped` means the pre-sortie check declined (morale, damage, slots).  Counting that as a failure
  // would stop the loop for something the engine is about to fix; the retreat hold gives it that chance.
  if (ran.action === 'skipped') {
    log.info(`没有出击（${ran.reason || '出击前检查未通过'}），等一轮再看`)
    return { ok: true, action: 'retreat', reason: ran.reason }
  }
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
  if (running) return { ok: false, reason: '特殊出击已在运行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }

  const target = resolveMap(options.map || options.mode)
  const maxCycles = Number(options.maxCycles) > 0 ? Number(options.maxCycles) : Infinity
  running = true
  currentMap = target
  stopRequested = false
  cycles = 0
  lastOutcome = null
  log.info(
    `${target.label}开始：地图 ${target.id}，単縦陣，低于 ${FARM_REPAIR_BELOW}% 用高速修复桶；` +
      `每轮打完第一场后点掉 ${target.compassTaps} 个罗盘，在第 ${target.compassTaps + 1} 个罗盘处重新载入游戏` +
      `（最多 ${maxCycles === Infinity ? '不限' : maxCycles} 轮）`,
  )

  try {
    while (!stopRequested && cycles < maxCycles) {
      cycles += 1
      log.info(`${target.label}第 ${cycles} 轮`)
      // eslint-disable-next-line no-await-in-loop
      const outcome = await runOneCycle(target).catch(err => ({ ok: false, reason: err.message }))
      lastOutcome = outcome
      if (!outcome.ok) {
        log.warn(`${target.label}第 ${cycles} 轮失败：${outcome.reason}`)
        return { ok: false, reason: outcome.reason, cycles }
      }

      // The port is free for a moment: let the engine's expedition refresh / recall / dispatch tasks
      // run here.  Otherwise a fleet returning during the cycle sits with its report over the port and
      // is never sent out again until the player stops farming.
      // eslint-disable-next-line no-await-in-loop
      await yieldToExpedition()

      if (outcome.action === 'retreat') {
        // The fleet is home but damaged, and this flow still holds the engine's lock between cycles.
        // Without a pause here the next cycle starts immediately, `runSortie` refuses on the same
        // damage, and the two spin against each other.  The wait gives the game time to repair; if the
        // ship is still unfit, the next cycle's own pre-sortie repair rule handles it.
        log.info('撤退后等待修复，再继续下一轮')
        // eslint-disable-next-line no-await-in-loop
        await pacing.pause(RETREAT_HOLD_MS)
        continue
      }

      // Between cycles the client has just logged in; give it a beat to settle before the next sortie.
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(3000)
    }
    log.info(`${target.label}结束，共完成 ${cycles} 轮`)
    return { ok: true, cycles, map: target.key }
  } finally {
    running = false
    stopRequested = false
  }
}

module.exports = {
  FARM_MAP,
  MATERIAL_MAP,
  FARM_MAPS,
  FARM_FORMATION,
  FARM_REPAIR_BELOW,
  FARM_USE_BUCKET,
  resolveMap,
  RELOAD_WAIT_MS,
  isRunning,
  isBusy,
  requestStop,
  status,
  waitForLogin,
  yieldToExpedition,
  runOneCycle,
  runFarm,
}
