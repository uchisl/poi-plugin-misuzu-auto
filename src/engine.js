'use strict'

const { Emitter, parseClock, minutesOfDay, fmtClock } = require('./util')
const { log } = require('./log')
const { settings } = require('./settings')
const { evaluateAll } = require('./tasks')
const factoryFlow = require('./factory-flow')
const domain = require('./domain')
const learn = require('./learn')
const applyFleet = require('./apply-fleet')
const expeditionFlow = require('./expedition-flow')
const dockFlow = require('./dock-flow')
const formationFlow = require('./formation-flow')
const remodelFlow = require('./remodel-flow')
const modernizeFlow = require('./modernize-flow')
const questFlow = require('./quest-flow')
const sortieFlow = require('./sortie-flow')
const bossWatch = require('./boss-watch')
const sparkleFlow = require('./sparkle-flow')
const resupplyFlow = require('./resupply-flow')
const practiceFlow = require('./practice-flow')
const uiAnchors = require('./ui-anchors')
const gameFilter = require('./game-filter')
const poi = require('./poi')
const bridge = require('./bridge')

/**
 * The scheduler.  One tick per second:
 *   - bail out when the master switch is off, when paused, outside the schedule
 *     window, while a flow is running, or during an error backoff;
 *   - collect proposals from the tasks and execute the most important one.
 *
 * The engine is deliberately dumb: all game knowledge lives in the tasks.
 */

const TICK_MS = 1200

/**
 * How often the port is re-read while automation is idle.
 *
 * Morale recovers on a timer — +3 every three minutes, capped at 49 — but poi's copy of it only moves
 * when the client fetches the port.  Sitting on the 母港 therefore shows a stale number, and the player
 * had to press refresh themselves every five minutes to see the truth.  A 出撃 round trip makes the
 * client refetch, which is what this schedules.
 *
 * Five minutes matches the cadence the player was already using by hand, and it is slower than the
 * recovery tick, so a refresh always shows something new.
 */
const PORT_REFRESH_MS = 5 * 60 * 1000

class Engine {
  constructor() {
    this.emitter = new Emitter()
    this.timer = null
    this.counters = { sortieRuns: 0, sparkleRuns: 0, farmCycles: 0, materialCycles: 0, actions: 0, errors: 0 }
    /** When the port was last re-read, so a refresh is not repeated needlessly. */
    this.lastPortRefreshAt = 0
    /**
     * When the port first became idle, or 0 while something is happening.
     *
     * The refresh is meant for a client that is *sitting* at the port: morale recovers on a timer and
     * poi's copy of it goes stale.  Timing it from the last refresh was the wrong clock — a session
     * that keeps doing things never idles, yet still hit the five-minute mark and got a refresh it did
     * not need.  What matters is uninterrupted idleness, so this records the start of it and any
     * activity clears it.
     */
    this.idleSince = 0
    this.cooldowns = {}
    this.backoffUntil = 0
    this.lastError = ''
    this.lastRun = null
    this.lastProposal = null
    this.nextTickAt = 0
    this.startedAt = 0
    /** true while an anchor flow is clicking; the tick gate reads it */
    this.flowBusy = false
    this.sparkleActive = false
    /** deck:mission keys already warned about, so the log does not repeat forever */
    this.warned = new Set()
    this.composeWarned = new Set()
    /** deck:mission -> failed 自動編成 attempts (a failed compose may be retried, up to a cap) */
    this.composeTries = new Map()
  }

  subscribe(fn) {
    return this.emitter.subscribe(fn)
  }

  notify() {
    this.emitter.emit(this.getStatus())
  }

  getStatus() {
    const cfg = settings.get()
    return {
      master: Boolean(cfg.master),
      scheduleActive: this.inScheduleWindow(),
      runningFlow: this.flowBusy,
      counters: { ...this.counters },
      bossStop: bossWatch.snapshot(),
      backoffUntil: this.backoffUntil,
      backoffLeft: Math.max(0, this.backoffUntil - Date.now()),
      lastError: this.lastError,
      lastRun: this.lastRun,
      lastProposal: this.lastProposal,
      nextTickAt: this.nextTickAt,
      hasGame: Boolean(bridge.getGameWebContents()),
    }
  }

  /** Reset per-session counters (called when the user (re)starts automation). */
  resetCounters() {
    this.counters = { sortieRuns: 0, sparkleRuns: 0, farmCycles: 0, materialCycles: 0, actions: 0, errors: 0 }
    bossWatch.reset()
    this.cooldowns = {}
    this.backoffUntil = 0
    this.lastError = ''
    this.notify()
  }

  inScheduleWindow(now = new Date()) {
    const schedule = settings.get().schedule || {}
    if (!schedule.enabled) return true
    const days = Array.isArray(schedule.days) ? schedule.days : [0, 1, 2, 3, 4, 5, 6]
    if (!days.includes(now.getDay())) return false
    const from = parseClock(schedule.from)
    const to = parseClock(schedule.to)
    if (from === null || to === null) return true
    const current = minutesOfDay(now)
    if (from === to) return true
    if (from < to) return current >= from && current < to
    // overnight window, e.g. 22:00 -> 06:00
    return current >= from || current < to
  }

  start() {
    if (this.timer) return
    poi.installBus()
    // Track which fleet is at sea.  The panel needs this to show the ships that are
    // actually at risk rather than whatever happens to be in the first fleet.
    sortieFlow.installSortieWatcher()
    this.startedAt = Date.now()
    this.timer = setInterval(() => {
      this.tick().catch(err => log.error(`调度器异常：${err && err.stack ? err.stack : err}`))
    }, TICK_MS)
    log.info('调度器已启动')
    this.notify()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    // the idle clock describes a running session; carrying it across a stop would let a refresh fire
    // the moment the scheduler is switched back on
    this.idleSince = 0
    log.info('调度器已停止')
    this.notify()
  }

  /** Feed the learner with the deck states (durations, mission ids). */
  /**
   * Is it time to re-read the port?
   *
   * Only while the 周回出击 task is enabled — that is the player's instruction: the refresh exists to
   * keep the morale and HP shown for a farming run current, and pressing 出撃 for its own sake on an
   * idle client is just noise.
   *
   * And only when no other flow is driving the client, because the refresh is two clicks.
   *
   * @param {object} cfg
   * @returns {boolean}
   */
  shouldRefreshPort(cfg) {
    if (factoryFlow.ownsClient(cfg)) return false
    if (!(cfg.sortie && cfg.sortie.enabled)) return false
    // the client must have been idle the whole time, not merely five minutes since the last refresh
    if (!this.idleSince) return false
    if (Date.now() - this.idleSince < PORT_REFRESH_MS) return false
    if (Date.now() - this.lastPortRefreshAt < PORT_REFRESH_MS) return false
    if (require('./sortie-flow').isBusy() || require('./sortie-flow').currentSortieDeck()) return false
    for (const flow of [
      require('./formation-flow'),
      require('./remodel-flow'),
      require('./modernize-flow'),
      require('./sparkle-flow'),
      require('./quest-flow'),
      require('./dock-flow'),
      require('./resupply-flow'),
      require('./expedition-flow'),
      // the pre-sortie helpers press port buttons too, and the refresh is scheduled from here while a
      // repair is asked for by a sortie — measured overlapping once, the refresh walking out of the
      // dock screen the repair had just opened
      require('./preflight'),
    ]) {
      if (typeof flow.isBusy === 'function' && flow.isBusy()) return false
    }
    return true
  }

  syncLearnedState() {
    const cfg = settings.get()
    const deckIds = (cfg.expedition && cfg.expedition.fleets) || []
    for (const deckId of deckIds) {
      const deck = domain.getDeck(deckId)
      if (!deck) continue
      const mission = poi.fleetMission(deck)
      if (!mission.id) continue
      learn.recordDeckMission(deckId, mission.id, mission.state, mission.remain)
    }
  }

  async tick() {
    this.nextTickAt = Date.now() + TICK_MS
    try {
      await this.tickInner()
    } catch (err) {
      // A throwing tick would silently kill automation (the interval keeps firing
      // but every pass dies).  Report once per failure and keep going.
      const message = err && err.message ? err.message : String(err)
      this.lastError = `${fmtClock(Date.now())} 调度异常：${message}`
      log.error(`调度循环异常：${message}`)
      this.notify()
    }
  }

  async tickInner() {
    const cfg = settings.get()
    try {
      this.syncLearnedState()
    } catch (err) {
      // learned stats are a nicety; never let them stop the engine
      log.warn(`记录远征统计失败：${err && err.message}`)
    }

    // The in-game page filter is page-side only — it wraps two of the client's own list filters
    // and never presses anything — so it runs before the master switch: a player who keeps
    // automation off still wants the 編成 list to show the ships they picked.  It also has to
    // survive a game page reload, which is what re-injecting from the remembered plan does.
    try {
      await gameFilter.tick()
    } catch (err) {
      log.debug(`游戏内筛选同步失败：${err && err.message}`)
    }

    if (!cfg.master) {
      this.notify()
      return
    }

    // A tick fires every 1.2s but one dispatch takes ~20s, so without this gate the
    // scheduler started a fresh dispatch while the previous one was still clicking —
    // several flows fought over the same buttons, each dismissing what the other had
    // just opened.
    if (this.flowBusy) {
      this.notify()
      return
    }
    if (Date.now() < this.backoffUntil) {
      this.notify()
      return
    }
    // The cooldown has elapsed, so the client had time to recover: start the
    // failure streak over.  Without this reset the counter only ever grows, and
    // once it reaches `stopAfterErrors` the master switch is turned off on the
    // next failure — which is why the switch appeared to turn itself off again
    // and again after a single bad patch.
    this.counters.errors = 0
    if (!this.inScheduleWindow()) {
      this.notify()
      return
    }
    if (!bridge.getGameWebContents()) {
      this.lastProposal = { taskId: 'idle', label: '等待游戏页面…' }
      this.notify()
      return
    }

    // Never act while a fleet is at sea.
    //
    // Every task in the list assumes the client is sitting at the 母港: they press 出撃, 遠征,
    // 入渠 and 任務, which are simply not on screen mid-sortie.  Left running, each attempt
    // failed, the failure counter climbed to `stopAfterErrors`, and the engine turned the
    // master switch off on its own — which is what happened while a sortie was being tested by
    // hand.  The sortie flow itself owns the client until it returns the fleet home, so the
    // engine waits.
    const recoverPractice = cfg.practice?.enabled && practiceFlow.canRecover()
    if (sortieFlow.isBusy() || sortieFlow.currentSortieDeck() || (practiceFlow.battleOpen() && !recoverPractice)) {
      this.lastProposal = { taskId: 'idle', label: '舰队出击中，等待回港' }
      this.notify()
      return
    }
    // The same applies to every other flow that drives the client: they each open screens and
    // press buttons, and two of them doing it at once fight over the same clicks.  Measured:
    // while the formation flow was filling a slot, the engine decided the client was at the 母港
    // and pressed 出撃 and 遠征 mid-composition, which corrupted the fleet and made the slot
    // write fail.
    const busyFlow = [
      ['编队', formationFlow],
      ['改装', remodelFlow],
      ['工厂日常', factoryFlow],
      ['近代化改修', modernizeFlow],
      ['刷闪', sparkleFlow],
      ['任务', questFlow],
      ['入渠', dockFlow],
      ['补给', resupplyFlow],
      // 遠征 belongs here for the same reason as the rest: dispatch, recall and collecting a
      // report all open screens and press port buttons.  Left out, the engine could collect a
      // report while a composition was writing a slot — the report covers the port, so the
      // composition's next press dismissed it instead of pressing the button.  Its lock goes
      // stale after two minutes, so a flow that died cannot wedge the engine.
      ['远征', expeditionFlow],
      // 特殊出击（刷喷火 / 刷资材）is the most intrusive flow there is — it reloads the whole game page —
      // so nothing else may run while it does.  Both maps share the same flow singleton, so one label
      // covers either one and a quest or expedition cannot fight the reload for the client.
      ['特殊出击', require('./farm-flow')],
    ].find(entry => typeof entry[1].isBusy === 'function' && entry[1].isBusy())
    if (busyFlow) {
      this.lastProposal = { taskId: 'idle', label: `${busyFlow[0]}流程进行中，等待` }
      this.notify()
      return
    }


    if (recoverPractice) {
      this.lastProposal = { taskId: 'practice', label: '继续处理演习战斗或结算', flow: { type: 'practice', recovery: true } }
      this.notify()
      await this.runProposal(this.lastProposal)
      return
    }
    const { proposals } = await this.collectProposals()

    this.lastProposal = proposals[0] || null
    this.notify()
    // Nothing left to do.  The engine deliberately does *not* tidy up by pressing
    // 「母港」 here: the user (or a flow driven from outside the engine, or a manual
    // click) may be halfway through a screen, and a background click yanks them out
    // of it.  Each flow already returns to the port when it finishes, so there is
    // nothing to repair — the tidy-up only ever caused damage.
    if (!proposals.length) {
      if (factoryFlow.ownsClient(settings.get())) {
        this.idleSince = 0
        this.lastProposal = { taskId: 'dailyCraft', label: '工厂日常等待下一步，其他流程已暂停' }
        this.notify()
        return
      }
      // Nothing to do: this is the moment for housekeeping.  The refresh presses 出撃 and 母港, so it
      // must be last in line — at the top of the tick it outranked the tasks, and it blocked a repair
      // that a sortie was waiting on.  Here it can only run when nothing else wants the client.
      // nothing to do this tick: start or continue the idle clock
      if (!this.idleSince) this.idleSince = Date.now()
      if (this.shouldRefreshPort(cfg)) {
        this.lastPortRefreshAt = Date.now()
        // restart the clock, so a refresh is not followed by another one five minutes later for the
        // same uninterrupted stretch
        this.idleSince = Date.now()
        try {
          await require('./preflight').refreshPortState()
        } catch (err) {
          // a failed refresh is not worth an error count: the next tick tries again
          log.debug(`刷新母港状态失败：${err && err.message}`)
        }
        this.notify()
      }
      return
    }

    // Something is about to happen, so this is not an idle client any more.  The clock restarts from the
    // next quiet tick — which is exactly the "idle for five minutes" the refresh is meant for.
    this.idleSince = 0

    const proposal = proposals[0]
    await this.runProposal(proposal)
  }

  /**
   * Evaluate the task list once, with the same context for the normal tick and for the expedition
   * window a farm cycle hands over.  The login check needs a screenshot, so it is resolved *before*
   * the (purely synchronous) evaluation and handed in as a plain boolean.
   */
  async collectProposals() {
    const cfg = settings.get()
    const now = Date.now()
    const notStarted = await expeditionFlow.gameNotStarted().catch(() => false)
    const proposals = evaluateAll({
      settings: cfg,
      counters: this.counters,
      now,
      practiceProgress: practiceFlow.readProgress(),
      state: { sparkleBusy: Boolean(this.sparkleActive) || sparkleFlow.isBusy() },
      // tasks can ask whether the anchors their flow needs are calibrated, so they
      // only propose an anchor-driven action when it can actually run
      anchorsReady: name => uiAnchors.ready(name),
      gameNotStarted: notStarted,
      // The formation flow needs no calibrated anchors: every position it uses was
      // measured from the client, and it verifies each placement against poi's data.
      // The flag exists so the old "write a draft and let the player apply it"
      // behaviour still applies if the flow is ever disabled.
      formationReady: true,
      remodelReady: remodelFlow.readiness().ok,
      modernizeReady: modernizeFlow.readiness().ok,
      // Same idea for quests: the quest screen's layout is fixed and measured, and what
      // each row holds is read from the client rather than off the screen, so no anchors
      // have to be calibrated for it either.
      questReady: true,
      // The sortie flow uses measured coordinates too, and refuses to run if any are
      // missing, so it needs no calibration of its own.
      sortieReady: true,
      // 刷闪 drives 1-1 through the same sortie flow, so it needs no calibration either.
      sparkleReady: true,
      // "already told the user about this" sets, so a permanently failing deck does
      // not repeat the same warning every tick
      warned: this.warned,
      composeWarned: this.composeWarned,
    }).filter(proposal => (this.cooldowns[proposal.taskId] || 0) <= now)
    return { proposals, notStarted }
  }

  /**
   * The short window between two 特殊出击 cycles.
   *
   * A farm loop reloads the client and can run for hours; while it owns the engine's single-action
   * lock, an expedition that comes home just sits there with its report covering the port.  The farm
   * flow calls this after every cycle, while it has paused but not released its own lock, so the
   * ordinary expedition tasks get to refresh, collect and dispatch before the next sortie starts.
   * Everything goes through `runProposalInner` — the same flow, cooldowns and error handling as a
   * normal tick — but the engine's `flowBusy` gate stays held by the farm flow, so no tick can slip in
   * and start a second action.  刷闪, 编队 and other port-driving tasks are deliberately excluded.
   */
  async runExpeditionGap() {
    if (!settings.get().master) return { ran: [], reason: '总开关已关闭' }
    if (sortieFlow.isBusy() || sortieFlow.currentSortieDeck()) {
      return { ran: [], reason: '舰队出击中' }
    }
    if (expeditionFlow.isBusy()) return { ran: [], reason: '远征流程进行中' }

    const { proposals, notStarted } = await this.collectProposals()
    if (notStarted) return { ran: [], reason: '游戏尚未进入' }

    const gapTasks = new Set(['expedition-refresh', 'expedition-recall', 'expedition-dispatch'])
    const todo = proposals.filter(proposal => gapTasks.has(proposal.taskId))
    const ran = []
    for (const proposal of todo) {
      // each flow reads the live settings too, so a switch flipped mid-window stops the rest
      if (!settings.get().master || factoryFlow.ownsClient(settings.get())) break
      if (Date.now() < this.backoffUntil) break
      if (expeditionFlow.isBusy()) break
      // eslint-disable-next-line no-await-in-loop
      await this.runProposalInner(proposal)
      ran.push(proposal.taskId)
    }
    return { ran }
  }

  async runProposal(proposal) {
    // hard stop: whatever routed us here, nothing may touch the game while the
    // master switch is off
    const live = settings.get()
    if (!live.master) {
      log.warn('总开关已关闭，已阻止本次操作')
      throw new Error('总开关已关闭')
    }
    // one action at a time: the tick fires far more often than a flow takes
    if (this.flowBusy) {
      log.warn('上一个流程还在执行，跳过本次提案')
      return
    }
    this.flowBusy = true
    try {
      await this.runProposalInner(proposal)
    } finally {
      this.flowBusy = false
    }
  }

  async runProposalInner(proposal) {
    // Settings may have changed since evaluation. Check before composition too.
    const live = settings.get()
    if (factoryFlow.ownsClient(live) && !['dailyCraft', 'game-start'].includes(proposal.taskId)) return
    if (proposal.taskId === 'dailyCraft' && !factoryFlow.ownsClient(live)) return
    const isSparkle = proposal.taskId === 'expedition-sparkle'
    if (isSparkle) {
      this.sparkleActive = true
      const pair = (proposal.meta && proposal.meta.pair) || null
      if (pair) {
        log.info(
          `刷闪：${pair.target.name}（旗舰、士气 ${pair.target.cond}）+ ${pair.escort.name}，1-1 刷闪`,
        )
      }
    }
    try {
      // composition changes go through the single "一键应用配队" entry point
      if (proposal.compose) {
        applyFleet.apply(
          proposal.compose.deckId,
          proposal.compose.composition,
          { shipName: id => (domain.candidateShips().find(s => Number(s.id) === Number(id)) || {}).name },
        )
      }
      // flows navigate the UI themselves, verifying each step against the client
      if (proposal.flow) {
        const flow = proposal.flow
        const result =
          flow.type === 'farm' || flow.type === 'farmMaterials'
            ? await require('./farm-flow').runFarm({
                map: flow.type === 'farmMaterials' ? 'material' : 'spray',
                // 0 means "keep going until stopped"; the task has already capped it by the setting
                maxCycles: flow.maxCycles,
              })
            : flow.type === 'sparkle'
            ? await sparkleFlow.run({
                deckId: flow.deckId,
                needed: flow.needed,
                runs: flow.runs,
              })
            : flow.type === 'sortie'
            ? await sortieFlow.runSortie({
                fleetId: flow.fleetId,
                mapIndex: flow.mapIndex,
                // the world tab has to travel with the map index: the map grid shows whichever world
                // is selected, and without this the engine's runs went to world 1 every time
                world: flow.world,
                formationId: flow.formationId,
                runsWanted: flow.runsWanted,
                // The per-node plan and the night policy belong here too.  They were missing, so every
                // engine-driven run arrived with no policy at all and the night battle was declined
                // with "未设置夜战策略" no matter what the panel had ticked — the setting existed, was
                // read by nobody on this path.
                nodes: flow.nodes,
                policy: flow.policy,
                nodeBudget: flow.nodeBudget,
                // the morale *floor*; the flow measures the fleet itself
                condFloor: flow.condFloor,
                // percent below which a ship is repaired before sailing
                repairBelow: flow.repairBelow,
                // per-ship thresholds (percent by ship id), overriding the fleet value
                repairPerShip: flow.repairPerShip,
                useBucket: flow.useBucket,
                // optional time bar: long repairs get a bucket, short ones wait (省桶)
                bucketRepairMinutes: flow.bucketRepairMinutes,
                minFreeSlots: flow.minFreeSlots,
              })
            : flow.type === 'questChain'
              ? await require('./quest-chain').runStep()
            : flow.type === 'idleQuest'
              ? await require('./idle-quest').runStep(flow.no)
            : flow.type === 'quest'
              ? await questFlow.runOne({ maxAccept: flow.maxAccept })
            : flow.type === 'compose'
              ? await applyFleet.applyComposition(
                  flow.deckId,
                  { ships: flow.shipIds, equips: flow.equips },
                  { equipOptional: true, ignoreEmptyWithoutRemove: true },
                )
            : flow.type === 'equip'
              ? await remodelFlow.applyDeckEquipment(flow.deckId, flow.equips, {
                  ignoreEmptyWithoutRemove: Boolean(flow.ignoreEmptyWithoutRemove),
                })
            : flow.type === 'modernize'
              ? await modernizeFlow.runModernize(flow.plan, { manual: Boolean(flow.manual) })
            : flow.type === 'sortieRepair'
            ? await require('./preflight').repairFleet(flow.deckId, {
                threshold: (Number(flow.thresholdPercent) || 50) / 100,
                // per-ship thresholds (percent by ship id) for this repair pass
                perShip: flow.repairPerShip
                  ? Object.fromEntries(
                      Object.entries(flow.repairPerShip).map(([id, pct]) => [Number(id), Number(pct) / 100]),
                    )
                  : null,
                readBucketPolicy: require('./preflight').readBucketPolicy,
                useSpeedup: flow.useBucket !== false,
                // optional time bar: long repairs get a bucket, short ones wait (省桶)
                bucketRepairMinutes: Number(flow.bucketRepairMinutes) || 0,
                // this task only exists to get an automatically-sortied fleet sailing; it may borrow
                // the player's fourth dock, but only after slots 1–3 are occupied
                includeReserve: true,
                // never wait here: a timed repair can be hours, and blocking the engine for that long
                // would stall every other task.  Putting the ships in the docks is the job; they finish
                // on the game's own timer, and the sortie task will find them repaired.
                waitForRepair: false,
                allowPending: true,
              })
            : flow.type === 'dockRefresh'
              ? await dockFlow.refreshDockState()
              : flow.type === 'repair'
                ? await dockFlow.repairAll(flow.threshold, this.counters)
              : flow.type === 'resupply'
                ? await expeditionFlow.resupply(flow.deckId)
                : flow.type === 'gameStart'
                  ? await expeditionFlow.clickGameStart()
                  : flow.type === 'refresh'
                    ? await expeditionFlow.refreshExpeditionState()
                    : flow.type === 'recall'
                      ? await expeditionFlow.recall(flow.deckId)
                    : flow.type === 'practice'
                      ? await practiceFlow.run(flow.recovery === true)
                    : flow.type === 'dispatchAll'
                      // the whole batch in one flow, so nothing else can take the port between two
                      // dispatches and leave a fleet idle
                      ? await expeditionFlow.dispatchAll(flow.batch)
                      : flow.type === 'factoryPickup'
                        ? await factoryFlow.collectPending()
                      : flow.type === 'dailyCraft'
                        ? await require('./factory-flow').runStep({ manual: Boolean(flow.manual) })
                      : await expeditionFlow.dispatch(flow.deckId, flow.missionId)
        // A sortie can end by reloading the client: the 進撃 cross-check found a 大破 that the
        // battle arithmetic missed, and the safe move is to take the fleet home without touching
        // the next screen.  Nothing else restarts the game, so it is done here — forget the old
        // session first, or poi's surviving store keeps reporting fleets and the login is skipped.
        if (result.ok && result.action === 'reload') {
          log.warn(`出击中止并重新载入游戏：${result.reason || ''}`)
          poi.forgetSession()
          const reloaded = await bridge
            .reloadGame()
            .catch(err => ({ ok: false, reason: err.message }))
          if (!reloaded.ok) throw new Error(`重新载入游戏失败：${reloaded.reason}`)
          await new Promise(resolve => setTimeout(resolve, 10000))
          const logged = await expeditionFlow
            .clickGameStart(10, 3000)
            .catch(err => ({ ok: false, reason: err.message }))
          if (!logged.ok) log.warn(`重新载入后登录失败：${logged.reason || '未知原因'}`)
          this.counters.actions += 1
          this.lastRun = { taskId: proposal.taskId, label: proposal.label, at: Date.now(), ok: true }
          this.cooldowns[proposal.taskId] = Date.now() + (proposal.cooldownMs || 3000)
          this.notify()
          return
        }
        if (!result.ok) throw new Error(result.reason || '流程执行失败')
        // The daily 開發/建造 chain has non-blocking wait steps: while a build runs the step stays
        // put, so this tick did nothing and must not be counted as an action or advance anything.
        if (result.waiting) {
          this.lastRun = { taskId: proposal.taskId, label: proposal.label, at: Date.now(), ok: true }
          this.cooldowns[proposal.taskId] = Date.now() + 60000
          return
        }
        this.counters.actions += 1
        this.counters.errors = 0
        // Count runs from what the flow actually did.  These used to live in the record-and-replay
        // branch, so flow-driven sorties never advanced `sortieRuns` — the panel always showed 0
        // and the "次数上限" check in the sortie task never fired.
        if (proposal.taskId === 'sortie') this.counters.sortieRuns += 1
        if (proposal.taskId === 'expedition-compose' && proposal.meta) {
          this.composeTries.delete(`${proposal.meta.deckId}:${proposal.meta.missionId}`)
        }
        if (proposal.taskId === 'sparkle' && result && result.runs) this.counters.sparkleRuns += Number(result.runs) || 0
        if (proposal.taskId === 'farm' && result && result.cycles) this.counters.farmCycles += Number(result.cycles) || 0
        if (proposal.taskId === 'farmMaterials' && result && result.cycles) {
          this.counters.materialCycles += Number(result.cycles) || 0
        }
        if (isSparkle) this.reportSparkle(proposal)
        // A configured run budget is a goal, not a pause.  The task stops proposing when the counter
        // reaches it, but the switch stayed on and the panel kept showing 启用 — turning the switch off
        // here makes the completion visible and matches what the drop and Boss rules already do.
        const liveCfg = settings.get()
        if (proposal.taskId === 'sortie') {
          this.disableIfFinished('sortie', this.counters.sortieRuns, Number(liveCfg.sortie.runs) || 0, '周回出击')
        }
        if (proposal.taskId === 'farm') {
          this.disableIfFinished(
            'farm',
            this.counters.farmCycles,
            Number(liveCfg.farm && liveCfg.farm.maxCycles) || 0,
            '刷喷火',
          )
        }
        if (proposal.taskId === 'farmMaterials') {
          this.disableIfFinished(
            'farmMaterials',
            this.counters.materialCycles,
            Number(liveCfg.farmMaterials && liveCfg.farmMaterials.maxCycles) || 0,
            '刷资材',
          )
        }
        // The 開發/建造 chain has a fixed end: the last step (submitting Fd5) switches it off and
        // clears the progress, so the next enable starts from Fd1 again.
        if (proposal.taskId === 'dailyCraft' && result && result.done) {
          const factory = require('./factory-flow')
          log.info('开发建造日常：全部完成，已自动关闭开关')
          settings.update(current => ({
            ...current,
            dailyCraft: { ...(current.dailyCraft || {}), enabled: false },
          }))
          factory.reset()
        }
        // A wanted drop ends the sortie task.  The flow has already retreated and come home; leaving
        // the switch on made the very next tick propose another sortie, so the player kept farming
        // long after the ship was in the dock.  Switch automation off and say why in the log.
        if (proposal.taskId === 'sortie' && result && (result.action === 'drop' || result.drop)) {
          const name = (result.drop && result.drop.name) || ''
          log.info(`捞到目标${name ? `「${name}」` : ''}，已自动关闭出击开关`)
          settings.update(current => ({
            ...current,
            sortie: { ...current.sortie, enabled: false },
          }))
        }
        // A reached Boss condition ends the sortie task the same way a wanted drop does.  Reset the
        // progress here so turning the switch back on starts a fresh count instead of stopping
        // again on the next tick with the already-satisfied total.
        if (proposal.taskId === 'sortie' && result && result.action === 'bossStop') {
          log.info(`${result.reason || 'Boss 停止条件已达成'}，已自动关闭出击开关`)
          settings.update(current => ({
            ...current,
            sortie: { ...current.sortie, enabled: false },
          }))
          bossWatch.reset()
        }
        this.lastRun = { taskId: proposal.taskId, label: proposal.label, at: Date.now(), ok: true }
        this.cooldowns[proposal.taskId] = Date.now() + (proposal.cooldownMs || 3000)
        this.notify()
        return
      }
      // A proposal with no flow has no clicking to do besides the composition itself —
      // e.g. "编队方案就绪" (writes a draft) or a restore after sparkling.  Apply-fleet
      // was already called at the top; here we just close the action out.
      if (proposal.clearBackup) applyFleet.takeBackup(proposal.clearBackup)
      this.counters.actions += 1
      this.counters.errors = 0
      this.lastRun = { taskId: proposal.taskId, label: proposal.label, at: Date.now(), ok: true }
      this.cooldowns[proposal.taskId] = Date.now() + (proposal.cooldownMs || 2000)
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      // A refusal because the switch is off is not a failure: counting it would
      // march the counter towards `stopAfterErrors` and take the switch down for
      // a user who simply turned automation off.
      if (message === '总开关已关闭') {
        this.lastProposal = { taskId: 'idle', label: '总开关已关闭' }
        this.notify()
        return
      }
      this.counters.errors += 1
      this.lastError = `${fmtClock(Date.now())} ${message}`
      this.lastRun = { taskId: proposal.taskId, label: proposal.label, at: Date.now(), ok: false, message }
      // An expedition auto-compose that failed half-way must not block its deck for the rest of the
      // session.  `composeWarned` is set when the plan is proposed, so one failure left the fleet in
      // whatever partial state the flow reached (measured: fleet 4 with 4 of its 5 ships and 2 of
      // its 3 drum carriers), the requirement check kept failing, and 遠征 21 was skipped silently
      // forever — neither the warning nor another compose was ever produced.  Retry after the
      // error backoff, up to a small cap so a plan that cannot be applied does not loop.
      if (proposal.taskId === 'expedition-compose' && proposal.meta) {
        const key = `${proposal.meta.deckId}:${proposal.meta.missionId}`
        const tries = (this.composeTries.get(key) || 0) + 1
        this.composeTries.set(key, tries)
        if (tries <= 3) {
          this.composeWarned.delete(key)
          this.warned.delete(key)
        } else {
          log.warn(`远征 ${proposal.meta.missionId} 自动编成连续失败 ${tries} 次，已暂停自动编成（修改编成或重载插件后重试）`)
        }
      }
      const safety = settings.get().safety || {}
      const backoff = Number(safety.errorBackoff) || 60000
      this.backoffUntil = Date.now() + backoff
      // Also cool down this specific task.  The global backoff is consulted first
      // on every tick, but a task-scoped cooldown keeps a retry from re-running the
      // same navigation a moment later, which is how one physical step could end
      // up performed twice.
      this.cooldowns[proposal.taskId] = Date.now() + backoff
      log.error(`执行失败，冷却 ${Math.round(backoff / 1000)}s：${message}`)
      if (this.counters.errors >= (Number(safety.stopAfterErrors) || 3)) {
        settings.update(current => ({ ...current, master: false }))
        log.error('连续失败次数过多，已自动关闭总开关')
      }
    } finally {
      if (isSparkle) this.sparkleActive = false
    }
    this.notify()
  }

  /**
   * Switch a task off once its configured run budget has been reached.
   *
   * The task itself declines to propose more work at that point, which stops the clicks but leaves the
   * panel's 启用 switch lit.  Clearing it here makes "done" unambiguous and stops a later cooldown from
   * appearing to restart a finished task.
   *
   * @param {string} taskId settings key to clear
   * @param {number} done what the engine counted
   * @param {number} wanted 0 means unlimited
   * @param {string} label log label
   * @returns {boolean}
   */
  disableIfFinished(taskId, done, wanted, label) {
    if (!(wanted > 0) || done < wanted) return false
    log.info(`${label}已完成 ${done} 次，已自动关闭开关`)
    settings.update(current => ({
      ...current,
      [taskId]: { ...current[taskId], enabled: false },
    }))
    return true
  }

  /**
   * Log what one sparkle run achieved.
   *
   * Progress is not stored: the task re-reads morale every tick, so the "queue"
   * is always derived from the current state (highest level unsparkled first).
   */
  reportSparkle(proposal) {
    const meta = proposal.meta || {}
    const pair = meta.pair
    if (!pair) return
    let cond = null
    try {
      const ship = domain.candidateShips().find(item => Number(item.id) === Number(pair.target.id))
      cond = ship ? Number(ship.cond) : null
    } catch (_) {
      /* best effort */
    }
    const sparkled = cond !== null && cond >= 50
    log.info(
      `刷闪完成一次：${pair.target.name} 士气 ${pair.target.cond}${cond !== null ? ` → ${cond}` : ''}` +
        (sparkled ? '，已闪，换下一位' : '，未闪，继续'),
    )
  }

  /** Run a flow right now, ignoring the master switch (used by panel buttons). */
  async runManual(flow, label) {
    if (!flow || !flow.flow) throw new Error('无效的手动操作')
    if (!settings.get().master) throw new Error('总开关已关闭')
    if (this.flowBusy) throw new Error('已有操作在执行中')
    if (factoryFlow.ownsClient(settings.get()) && flow.taskId !== 'dailyCraft') {
      throw new Error('工厂日常进行中，请先关闭开发建造日常')
    }
    await this.runProposal({ taskId: flow.taskId || 'manual', label: label || flow.label || '手动操作', flow: flow.flow })
    this.counters.actions += 1
    this.notify()
  }
}

const engine = new Engine()

module.exports = { engine, Engine, TICK_MS }
