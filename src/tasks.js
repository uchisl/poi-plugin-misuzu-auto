'use strict'

const domain = require('./domain')
const fleet = require('./fleet')
const ezexped = require('./ezexped')
const sparkle = require('./sparkle')
const sparkleRun = require('./sparkle-run')
const sparkleFlow = require('./sparkle-flow')
const applyFleet = require('./apply-fleet')
const questData = require('./quest-data')
const questPlan = require('./quest-plan')
const expeditionFlow = require('./expedition-flow')
const dockFlow = require('./dock-flow')
const { fleetDraft } = require('./fleet-draft')
const { log } = require('./log')
const fleetRotation = require('./fleet-rotation')

/**
 * Decision layer: every task looks at the current game state and either stays
 * quiet or proposes one flow to run.  The engine executes at most one proposal
 * at a time, highest priority first.
 *
 * A proposal is `{ taskId, label, flow, cooldownMs, meta }`, where `flow` names
 * an anchor-driven routine the engine dispatches (plus `compose` for the few
 * proposals that only write a composition).
 */

/**
 * A composition plan in the shape the fleet page and `applyFleet` use.
 *
 * The plan carries rich picks (`{shipId, equipment: [{instanceId}]}`), while the
 * draft store wants bare ids: `{ ships: [id...6], equips: [[equipId...] x6] }`.
 * Slots are padded to six so an empty slot really clears what was there.
 */
function compositionFromPlan(plan) {
  const ships = []
  const equips = []
  const equipPlanItems = []
  for (let i = 0; i < 6; i += 1) {
    const pick = (plan.picks || [])[i]
    ships.push(pick ? Number(pick.shipId) || 0 : 0)
    const raw = (pick && pick.equipment) || []
    const slotEquips = raw
      .map(item => (item && item.masterId && item.type !== 'empty' && item.type !== 'missing' ? Number(item.masterId) : 0))
      .filter(Boolean)
    equips.push(slotEquips)
    // Preserve full slot items (masterId + instanceId) for remodel-flow, keeping empty slots as 0
    equipPlanItems.push(
      raw.map(item =>
        item && item.masterId && item.type !== 'empty' && item.type !== 'missing'
          ? { masterId: Number(item.masterId), instanceId: Number(item.instanceId) || 0 }
          : 0,
      ),
    )
  }
  return { ships, equips, equipPlanItems, source: `远征 ${plan.missionId} 方案` }
}

/**
 * Map a composition plan's picks back to live roster ships.
 *
 * The plan only carries ids and cached stats; morale has to be read fresh, and
 * the plan may reference ships that are not in any deck yet.
 */
function mapPlanShips(plan) {
  const byId = new Map(domain.candidateShips().map(ship => [Number(ship.id), ship]))
  return (plan && plan.picks ? plan.picks : [])
    .map(pick => byId.get(Number(pick.shipId)))
    .filter(Boolean)
}

/**
 * How long the dispatch waits for an expedition quest to be accepted.
 *
 * Long enough for the quest flow to open the screen, take one quest and finish its six-second cooldown;
 * short enough that a quest flow that cannot make progress does not hold expeditions hostage.
 */
const DISPATCH_HOLD_MS = 25000

/** When the dispatch started waiting, or 0. */
let dispatchHoldSince = 0

/**
 * Whether the "nothing to do" quest line has been logged since there was last something to do.
 *
 * A line per tick buries everything else — measured: seventeen identical lines in a row while four
 * quests were quietly running in the background.
 */
let questIdleSaid = false

/**
 * Is there an expedition quest on the board that this run could accept?
 *
 * Deliberately a plain reading of the board rather than a call into the planner: this only needs to
 * know whether waiting is worth it, and the planner would have to be re-run with the whole settings
 * context to answer.  An unaccepted 遠征-category daily or weekly is the signal.
 *
 * @param {object} ctx
 * @returns {boolean}
 */
function questWaitingToAccept(ctx) {
  const cfg = ctx.settings.quest
  if (!cfg || !cfg.enabled) return false
  const questData = require('./quest-data')
  const quests = questData.known()
  if (!quests.length) return false

  const conditions = require('./quest-conditions')
  const table = require('./quest-requirements').merge(conditions.parse(cfg.conditions))
  const skip = new Set(questData.parseQuestNumbers(cfg.skipQuests))

  return quests.some(quest => {
    if (!questData.ACCEPT_TYPES.includes(Number(quest.type))) return false
    if (Number(quest.category) !== EXPEDITION_CATEGORY) return false
    if (quest.state !== questData.STATE.UNSELECTED) return false
    if (skip.has(Number(quest.no))) return false
    return conditions.allowQuest(Number(quest.no), table, ctx.settings).ok
  })
}

/** `api_category` for 遠征, measured from the live board: #402 and #410 both carry 4. */
const EXPEDITION_CATEGORY = 4

const TASKS = [  /* ---------------------------- repair ---------------------------- */
  {
    id: 'repair-refresh',
    title: '入渠完成刷新',
    // Just after `game-start` (5) and before every expedition task: while a dock's timer
    // has run out the client still counts the ship as docked, so a free slot never
    // appears and no new repair can start.  It also matters to the expeditions, because
    // a ship that is really repaired but still shown as docked must not be dispatched.
    priority: 6,
    evaluate(ctx) {
      const finished = dockFlow.finishedSlots()
      if (!finished.length) return null
      return {
        taskId: 'repair-refresh',
        label: `入渠完成刷新（${finished.map(d => `栏位${d.id}`).join('/')}）`,
        flow: { type: 'dockRefresh' },
        cooldownMs: 15000,
        meta: { docks: finished.map(d => d.id) },
      }
    },
  },
  {
    id: 'repair',
    title: '入渠修理',
    // Deliberately *after* every expedition task.  Docking takes a ship out of service,
    // so it must never compete with a dispatch that needs that ship; expeditions are
    // handled first and docking only runs once they are all dealt with.
    priority: 45,
    evaluate(ctx) {
      const cfg = ctx.settings.repair
      if (!cfg.enabled) return null
      const candidates = dockFlow.autoRepairCandidates(cfg.hpThreshold, ctx.settings, ctx.counters)
      if (!candidates.length) return null
      // only the first three docks are used; the fourth is left to the player
      const free = dockFlow.freeAutoSlots()
      if (!free.length) return null

      // The 入渠 layout is fixed, so the flow uses measured coordinates — no calibration needed.
      const worst = candidates.slice().sort((a, b) => a.ratio - b.ratio)[0]
      return {
        taskId: 'repair',
        label: `入渠 ${worst.name}（${Math.round(worst.ratio)}%），空闲栏位 ${free.map(d => d.id).join('/')}`,
        flow: { type: 'repair', threshold: cfg.hpThreshold },
        cooldownMs: 2000,
        meta: { shipId: worst.id, docks: free.map(d => d.id) },
      }
    },
  },

  /* -------------------------- expedition -------------------------- */
  {
    id: 'game-start',
    title: '点击游戏开始',
    // highest priority: nothing else can happen until the game is actually running
    priority: 5,
    evaluate(ctx) {
      // Nothing about this depends on the expedition task being enabled: an unstarted game blocks
      // *every* function, so gating it behind one of them left the plugin sitting on the login screen
      // doing nothing while 周回出击 was switched on.  Any enabled feature needs the game running.
      const anyEnabled = Boolean(
        (ctx.settings.expedition && ctx.settings.expedition.enabled) ||
          (ctx.settings.sortie && ctx.settings.sortie.enabled) ||
          (ctx.settings.sparkle && ctx.settings.sparkle.enabled) ||
          (ctx.settings.repair && ctx.settings.repair.enabled) ||
          (ctx.settings.modernize && ctx.settings.modernize.enabled) ||
          (ctx.settings.dailyCraft && ctx.settings.dailyCraft.enabled) ||
          (ctx.settings.questChain && ctx.settings.questChain.enabled) ||
          (ctx.settings.practice && ctx.settings.practice.enabled) ||
          (ctx.settings.quest && ctx.settings.quest.enabled),
      )
      if (!anyEnabled) return null
      // a plain boolean resolved by the engine (it needs a screenshot to decide)
      if (!ctx.gameNotStarted) return null
      return {
        taskId: 'game-start',
        label: '点击登录页「開始」进入游戏',
        flow: { type: 'gameStart' },
        cooldownMs: 5000,
        meta: {},
      }
    },
  },
  {
    id: 'expedition-refresh',
    title: '刷新远征状态',
    // ahead of recall: the report cannot be collected until the client agrees the
    // fleet has come home
    priority: 15,
    evaluate(ctx) {
      const cfg = ctx.settings.expedition
      if (!cfg.enabled) return null
      const decks = domain.expeditionDecks(cfg.fleets)
      const due = decks.find(deck => deck.due)
      if (!due) return null
      return {
        taskId: 'expedition-refresh',
        label: `刷新远征状态：${due.name}（计时已归零）`,
        flow: { type: 'refresh' },
        cooldownMs: 8000,
        meta: { deckId: due.deckId },
      }
    },
  },
  {
    id: 'expedition-recall',
    title: '远征回收',
    priority: 20,
    evaluate(ctx) {
      const cfg = ctx.settings.expedition
      if (!cfg.enabled || !cfg.autoRecall) return null
      const decks = domain.expeditionDecks(cfg.fleets)
      const returned = decks.find(deck => deck.state === 2)
      if (!returned) return null
      return {
        taskId: 'expedition-recall',
        label: `回收远征：${returned.name}`,
        flow: { type: 'recall', deckId: returned.deckId },
        // long enough for the report screen and the port refetch to settle before the next deck is
        // considered; two seconds let two collections overlap and one of them lose
        cooldownMs: 4000,
        meta: { deckId: returned.deckId, missionId: returned.mission && returned.mission.id },
      }
    },
  },
  /* ----------------------------- sparkle -------------------------- */
  {
    id: 'expedition-sparkle',
    title: '刷闪',
    priority: 35,
    evaluate(ctx) {
      const cfg = ctx.settings.expedition
      const spark = cfg.sparkle || {}
      if (!cfg.enabled || !spark.enabled) return null
      if (!ctx.sparkleReady) return null
      if (ctx.state.sparkleBusy) return null
      const decks = domain.expeditionDecks(cfg.fleets)
      // Two fleets cannot share a ship, so plans are built in order and every
      // plan's picks are reserved for the next one.
      const reserved = new Set(domain.fleetRosterIds())
      for (const deck of decks) {
        if (deck.state !== 0) continue
        const assignment = (cfg.assign || {})[deck.deckId] || (cfg.assign || {})[String(deck.deckId)]
        const missionId = Number(assignment) || 0
        if (!missionId) continue
        if (!(cfg.gsAssign || {})[deck.deckId] && !(cfg.gsAssign || {})[String(deck.deckId)]) continue

        const req = ezexped.forExpedition(missionId)
        // Judge by the *planned* composition, not the ships currently sitting in
        // the deck: the deck may still hold a placeholder fleet, and only the
        // plan reflects who is actually going to run the expedition.
        const plan = fleet.plan(missionId, {
          excluded: Array.from(reserved),
          deckId: deck.deckId,
          greatSuccess: true,
        })
        for (const pick of plan.picks || []) reserved.add(Number(pick.shipId))
        const planned = mapPlanShips(plan)
        if (!planned.length) continue

        const { required } = sparkle.requiredFor(req, planned.length)
        if (!required) continue
        const now = sparkle.status(planned)
        const planComposition = fleetDraft.constructor.fromPlan(plan, `远征 ${missionId} 编成`)

        if (now.sparkled >= required) {
          // requirement met: put the expedition composition back
          const backup = applyFleet.peekBackup(deck.deckId)
          if (!backup) continue
          return {
            taskId: 'expedition-sparkle-restore',
            label: `刷闪完成，恢复第 ${deck.deckId} 舰队编成`,
            cooldownMs: 4000,
            compose: { deckId: deck.deckId, composition: backup },
            clearBackup: deck.deckId,
            meta: { deckId: deck.deckId, missionId, required, sparkled: now.sparkled },
          }
        }

        const pair =
          sparkle.buildPlan(planned, domain.candidateShips(), {
            needed: required,
            fleetIds: domain.fleetRosterIds(),
          })[0] || null
        if (!pair) continue

        // first run for this deck: remember the composition we must restore later
        if (!applyFleet.peekBackup(deck.deckId)) {
          applyFleet.saveBackup(deck.deckId, planComposition)
        }

        const sparkleDeck = Number(spark.deckId) || 1
        return {
          taskId: 'expedition-sparkle',
          label: `刷闪：${pair.target.name}（已闪 ${now.sparkled}/${required}）`,
          flow: {
            type: 'sparkle',
            deckId: sparkleDeck,
            needed: required,
            runs: Number(spark.maxRuns) || 0,
            moraleTarget: Number(spark.moraleTarget) || undefined,
          },
          meta: {
            deckId: deck.deckId,
            missionId,
            required,
            sparkled: now.sparkled,
            pair,
          },
        }
      }
    },
  },

  {
    id: 'expedition-dispatch',
    title: '远征派遣',
    priority: 40,
    evaluate(ctx) {
      const cfg = ctx.settings.expedition
      if (!cfg.enabled || !cfg.autoRedispatch) return null
      const decks = domain.expeditionDecks(cfg.fleets)

      // Collect first, dispatch second.  A report that has come back but not been collected leaves its
      // deck at state 2, which this task cannot use — and `expedition-recall` only clears one deck per
      // tick.  Dispatching in between means the idle decks queue up behind a backlog of reports that
      // nothing is draining fast enough.  `due` covers the same situation one step earlier: the timer
      // is done but the client has not noticed until the port is refetched.
      //
      // Only when collection is actually enabled: with autoRecall off nothing will ever drain those
      // decks, and yielding to a queue nobody serves would stall dispatching forever.
      if (cfg.autoRecall && decks.some(deck => deck.state === 2 || deck.due)) return null

      // Hold the dispatch while an expedition quest is still waiting to be accepted.
      //
      // Priority alone does not do this.  The quest task accepts one quest per tick and then sits out
      // its cooldown, and that gap is long enough for this task to step in — measured: the quest screen
      // was opened, #503 was taken by mistake, and six seconds later the fleets went out with the
      // expedition daily still unaccepted.  An 遠征 daily only counts dispatches made while it is
      // active, so the trip that just left is wasted for the quest that was about to ask for it.
      //
      // Only while the board actually holds something this run could accept: if there is nothing to
      // take, waiting would stall dispatching for no gain.  A short bound keeps a stuck quest flow from
      // blocking expeditions indefinitely — the quest task refreshes on its own schedule, and once
      // the hold runs out the dispatch goes ahead.
      if (questWaitingToAccept(ctx)) {
        dispatchHoldSince = dispatchHoldSince || Date.now()
        if (Date.now() - dispatchHoldSince < DISPATCH_HOLD_MS) {
          log.debug('还有远征任务没接，先不派远征')
          return null
        }
        log.warn('等待接取远征任务超时，先派远征')
      } else {
        dispatchHoldSince = 0
      }

      const ready = []
      for (const deck of decks) {
        if (deck.state !== 0) continue
        const assignment = (cfg.assign || {})[deck.deckId] || (cfg.assign || {})[String(deck.deckId)]
        const missionId = Number(assignment) || 0
        if (!missionId) continue
        const dispatchReady = expeditionFlow.readiness(deck.deckId, missionId)
        if (!dispatchReady.ok) continue
        // never dispatch a fleet that does not satisfy the expedition rules
        if (cfg.checkComposition !== false) {
          const wantGreat = Boolean((cfg.gsAssign || {})[deck.deckId])
          const check = fleet.checkDeck(deck.deckId, missionId, { greatSuccess: wantGreat })
          const blocked = !check.ok || (wantGreat && check.greatBlocking)
          if (blocked) {
            const why = (!check.ok ? check.problems : check.greatProblems).join('；')
            const key = `${deck.deckId}:${missionId}`
            if (!ctx.warned || !ctx.warned.has(key)) {
              if (ctx.warned) ctx.warned.add(key)
              log.warn(`远征 ${missionId} 条件不满足：${why}`)
            }
            // Automatic re-composition: the formation flow can now drive the 編成
            // screen itself, so the fix is applied instead of merely being written to
            // the 编队 page.  When the anchors are not ready the old behaviour is kept —
            // write the draft and let the player apply it.
            if (cfg.autoCompose && !ctx.composeWarned?.has(key)) {
              // Same exclusion set the panel plans with, so the fleet that gets applied is the
              // fleet the player was shown.  Free ships come first; a hull parked in another
              // fleet is borrowed only when nothing free can meet the expedition.
              const plan = fleet.plan(missionId, {
                deckId: deck.deckId,
                excluded: Array.from(domain.fleetRosterIds()),
                greatSuccess: wantGreat,
              })
              if (plan && plan.validation && plan.validation.ok) {
                if (ctx.composeWarned) ctx.composeWarned.add(key)
                const composition = compositionFromPlan(plan)
                const shipIds = composition.ships.filter(Boolean)
                if (ctx.formationReady && shipIds.length) {
                  return {
                    taskId: 'expedition-compose',
                    label: `自动编成：${deck.name} → 远征 ${missionId}`,
                    flow: {
                      type: 'compose',
                      deckId: deck.deckId,
                      shipIds,
                      equips: composition.equipPlanItems,
                    },
                    cooldownMs: 120000,
                    meta: { deckId: deck.deckId, missionId },
                  }
                }
                return {
                  taskId: 'expedition-compose',
                  label: `编队方案就绪：${deck.name} → 远征 ${missionId}`,
                  compose: { deckId: deck.deckId, composition },
                  cooldownMs: 60000,
                  meta: { deckId: deck.deckId, missionId },
                }
              }
            }
            continue
          }
        }
        ready.push({
          deckId: deck.deckId,
          missionId,
          name: deck.name,
        })
      }

      if (!ready.length) return null

      // Everything that can go out goes out in one run.  Returning one deck at a time left the client
      // free between dispatches, and the sortie took it — measured, deck 4 stayed idle because its
      // proposal was still inside the previous dispatch's cooldown when the sortie started.
      //
      // The whole batch is driven from the expedition screens in one pass.
      if (ready.length > 1) {
        return {
          taskId: 'expedition-dispatch',
          label: `派遣 ${ready.length} 个舰队：${ready.map(item => `${item.name}→#${item.missionId}`).join('、')}`,
          flow: { type: 'dispatchAll', batch: ready.map(item => ({ deckId: item.deckId, missionId: item.missionId })) },
          cooldownMs: 800,
          meta: { batch: ready.map(item => ({ deckId: item.deckId, missionId: item.missionId })) },
        }
      }

      const one = ready[0]
      return {
        taskId: 'expedition-dispatch',
        label: `派遣 ${one.name} → 远征 ${one.missionId}`,
        flow: { type: 'dispatch', deckId: one.deckId, missionId: one.missionId },
        // Short on purpose: the engine applies a cooldown after *success* too, so a long one lets the
        // sortie task (60) take the next tick while another fleet is still waiting to be sent out.
        cooldownMs: 800,
        meta: { deckId: one.deckId, missionId: one.missionId },
      }
    },
  },

  /* ----------------------------- quest ---------------------------- */
  {
    id: 'quest',
    title: '自动任务',
    // Below the login and the repairs, above the expedition group.
    //
    // The quest has to be accepted *before* the thing it is about happens: a daily that asks for a number
    // of expedition dispatches only counts the ones made while it is active, so accepting it after the
    // fleets have already gone out spends the dispatch for nothing.
    priority: 14,
    evaluate(ctx) {
      const cfg = ctx.settings.quest
      if (!cfg.enabled) return null
      // While the 開發/建造 chain runs it owns the quest screen: it accepts Fd1–Fd5 itself and has to
      // get those rows first, so the general pass stands aside rather than taking other dailies ahead
      // of it.
      const craft = ctx.settings.dailyCraft
      if (craft && craft.enabled) return null
      if (!ctx.questReady) return null

      const firstLook = !Number.isFinite(questData.ageMs())
      const quests = questData.known()

      // A finished quest is visible from poi's store without opening anything: the client keeps
      // `activeQuests` current, and a quest ready to collect reports state 3 there.
      //
      // The player's rule: the screen is opened to *do* something — collect a reward or accept a quest —
      // and for nothing else.  Re-opening it whenever the cached list aged out was noise; the accepted
      // quests finish in the background and the store reports them as they do.
      // A quest whose goals are all met is ready to collect, whatever `api_state` says — that field only
      // moves when the quest screen is opened, which is the thing this path is trying to avoid needing.
      //
      // `completed()` also insists the quest is one the player actually holds.  Checking the counters
      // alone is not enough: poi keeps goal records for quests that were never accepted, and one of them
      // sat at 30/30 — measured, `#404` has `state: undefined` but `mission_success: 30/30`, so the
      // counters said "claim me" and the flow opened the screen every ten seconds to find nothing.
      const claimable = firstLook ? [] : questData.completed()
      if (claimable.length) {
        const quest = claimable[0]
        return {
          taskId: 'quest',
          label: `领取奖励 ${questData.label(quest)}（${questData.typeName(quest)}·${questData.categoryName(quest)}）`,
          flow: { type: 'quest', maxAccept: 1 },
          cooldownMs: 8000,
          meta: { action: 'claim', questNo: quest.no },
        }
      }

      // Accepting needs a free slot and something on the board worth carrying, decided by the same
      // planner the flow uses so the two can never disagree.
      //
      // The board is only known after the screen has been opened once — poi's store carries the accepted
      // quests, not the full daily and weekly list — so the first look is part of accepting rather than a
      // separate kind of visit.
      const freeSlots = questData.freeSlots()
      const decision = firstLook ? null : questPlan.nextAction(quests, {
        freeSlots,
        maxAccept: Number(cfg.maxAccept) || 1,
        ...questData.acceptanceOptions(ctx.settings),
        // A quest is ready to collect when its counters are full *and* the player actually holds it.
        // The counters alone are not enough: poi keeps goal records for quests that were never
        // accepted, and one of them sat at 3/3 while `state` was 1 — measured, `#218`, which made this
        // path open the screen every thirty seconds to find nothing.
        meetsCollect: quest => questData.readyToCollect(quest.no),
      })

      if (!decision && !firstLook) {
        if (!questIdleSaid) {
          questIdleSaid = true
          log.debug('没有要接取或领取的任务，不打开任务界面')
        }
        return null
      }
      questIdleSaid = false

      const quest = decision && decision.quest
      return {
        taskId: 'quest',
        label: quest
          ? `接取 ${questData.label(quest)}（${questData.typeName(quest)}·${questData.categoryName(quest)}）`
          : '读取任务列表',
        flow: { type: 'quest', maxAccept: Number(cfg.maxAccept) || 1 },
        cooldownMs: 8000,
        meta: quest ? { action: decision.action, questNo: quest.no } : { action: 'first-look' },
      }
    },
  },


  /* ------------------------- standalone 刷闪 ------------------------ */
  {
    id: 'sparkle',
    title: '刷闪',
    // Above 周回出击: sparkling is a preparation step, and flying the map while the fleet is not
    // sparkled would waste the morale the grinding is meant to build.
    priority: 55,
    evaluate(ctx) {
      const cfg = ctx.settings.sparkle
      if (!cfg.enabled) return null
      if (!ctx.sparkleReady) return null
      if (ctx.state.sparkleBusy) return null

      const deckId = Number(cfg.fleet) || 1
      const ships = sparkleFlow.fleetShips(deckId)
      if (!ships.length) return null

      const needed = Number(cfg.needed) || 0
      const status = sparkleRun.sparkleStatus(ships)
      const target = needed > 0 ? needed : status.total
      if (status.sparkled.length >= target) return null

      const runsWanted = Number(cfg.runs) || 0
      if (runsWanted > 0 && ctx.counters.sparkleRuns >= runsWanted) return null

      // A hurt fleet must not grind 1-1: that is exactly where careless sparkling sinks ships.
      const check = guard.findTaiha(ships.map(ship => ({ name: ship.name, hp: ship.hp, maxHp: ship.maxHp })))
      if (check.taiha.length) {
        log.warn(`第 ${deckId} 舰队有大破，跳过刷闪`)
        return null
      }

      return {
        taskId: 'sparkle',
        label: `刷闪：第 ${deckId} 舰队 ${status.sparkled}/${target}`,
        flow: {
          type: 'sparkle',
          deckId,
          needed,
          runs: runsWanted,
          moraleTarget: Number(cfg.moraleTarget) || undefined,
        },
        // spinning; the flow itself decides when the fleet is done.
        cooldownMs: 5000,
        meta: { deckId, sparkled: status.sparkled, target },
      }
    },
  },

  /* -------------------------- modernize --------------------------- */
  {
    id: 'modernize',
    title: '近代化改修',
    // After expeditions & repairs, ahead of sortie so drops are consumed before sailing again.
    priority: 48,
    evaluate(ctx) {
      const cfg = ctx.settings.modernize
      if (!cfg || !cfg.enabled) return null
      if (!ctx.modernizeReady) return null
      const modernizePlan = require('./modernize-plan')
      const plan = modernizePlan.planNextAction(cfg)
      if (!plan || !plan.ok) return null
      return {
        taskId: 'modernize',
        label: `近代化改修：${plan.target.name}（素材 ${plan.batch.length} 艘）`,
        flow: { type: 'modernize', plan },
        cooldownMs: 12000,
        meta: { targetId: plan.target.id, batchCount: plan.batch.length },
      }
    },
  },

  /* ------------------------ sortie-repair ------------------------- */
  {
    id: 'sortie-repair',
    title: '出击前修理',
    // Ahead of the expeditions (15) but behind the roster-wide repair task (10): this one is about
    // the fleet that is about to sail, and it must not be starved by a long expedition rotation.
    priority: 12,
    evaluate(ctx) {
      const cfg = ctx.settings.sortie
      if (!cfg.enabled) return null

      // Why this task exists at all: the sortie task declines while morale is recovering, and it has to
      // — nothing but time fixes morale. But that early decline also stopped the repair from ever
      // running, because the repair lives inside the sortie flow. Measured: a fleet sat at Johnston
      // 3/17 for half an hour with the log empty, waiting on morale, when the ship could have been in
      // the dock the whole time.
      //
      // Same shape as the 大破 bug before it: anything that pre-empts the flow also pre-empts the
      // repair that the flow would have done. So the repair gets its own entry point, and it runs
      // whatever the morale is doing.
      const deckId = Number(cfg.fleet) || 1
      const percent = cfg.repairBelow === undefined ? 50 : Number(cfg.repairBelow)
      const perShipPercent = cfg.repairPerShip && typeof cfg.repairPerShip === 'object' ? cfg.repairPerShip : null
      const perShip = perShipPercent
        ? Object.fromEntries(
            Object.entries(perShipPercent).map(([id, pct]) => [Number(id), Number(pct) / 100]),
          )
        : null
      const anyPerShipRepair = perShip ? Object.values(perShip).some(v => v > 0) : false
      if (!(percent > 0) && !anyPerShipRepair) return null

      const damaged = require('./preflight').needRepair(deckId, { threshold: percent / 100, perShip })
      // A ship already in a dock is being repaired, so there is nothing to propose.  Without this the
      // task kept proposing the same fleet every few seconds while the timer ran, and the log filled
      // with "已在入渠中，跳过" — measured at one line every seven seconds for a 28-minute repair.
      const docked = new Set(
        (require('./poi').getDockStatus() || []).map(dock => Number(dock.shipId)).filter(Boolean),
      )
      const pending = damaged.filter(ship => !docked.has(Number(ship.id)))
      if (!pending.length) return null

      const names = pending.map(ship => `${ship.name} ${ship.hp}/${ship.maxHp}`).join('、')
      return {
        taskId: 'sortie-repair',
        label: `出击前修理：${names}`,
        flow: {
          type: 'sortieRepair',
          deckId,
          thresholdPercent: percent,
          repairPerShip: perShipPercent,
          useBucket: cfg.useBucket !== false,
          bucketRepairMinutes: Number(cfg.bucketRepairMinutes) || 0,
        },
        // long enough that a docking is not retried while the game is still animating it
        cooldownMs: 30000,
        meta: { ships: pending.map(ship => ship.id) },
      }
    },
  },

  /* -------------------------- 开发建造日常 -------------------------- */
  {
    id: 'factoryPickup',
    title: '收取日常建造',
    priority: 46,
    evaluate(ctx) {
      if (!ctx.settings.master || ctx.settings.dailyCraft?.enabled || ctx.gameNotStarted) return null
      const factory = require('./factory-flow')
      if (factory.isBusy() || !factory.duePickups().length) return null
      const poi = require('./poi')
      const sortie = require('./sortie-flow')
      if (sortie.isBusy() || sortie.currentSortieDeck()) return null
      const max = Number(poi.getBasic().api_max_chara)
      if (max > 0 && Object.keys(poi.getShips()).length >= max) return null
      return { taskId: 'factoryPickup', label: '收取日常建造', flow: { type: 'factoryPickup' }, cooldownMs: 15000 }
    },
  },
  {
    id: 'dailyCraft',
    title: '开发建造日常',
    // Above everything that touches the port: the chain navigates 任務 and 工廠 screens and
    // would cut into a sortie, so it only runs when nothing else is on the client.
    priority: 62,
    evaluate(ctx) {
      const cfg = ctx.settings.dailyCraft
      if (!cfg || !cfg.enabled) return null
      const factory = require('./factory-flow')
      if (factory.isBusy()) return null
      if (factory.progress().done) return null
      const sortieFlow = require('./sortie-flow')
      if (sortieFlow.isBusy() || sortieFlow.currentSortieDeck()) return null
      const p = factory.progress()
      return {
        taskId: 'dailyCraft',
        label: `开发建造日常（${Math.min(p.index + 1, p.total)}/${p.total}）`,
        flow: { type: 'dailyCraft' },
        // a build can take minutes; the waiting step re-proposes on its own cadence
        cooldownMs: 5000,
        meta: { step: p.step },
      }
    },
  },
  {
    id: 'farm',
    title: '偷资源',
    // Above 周回出击: the farming cycle is a sortie, so anything that would start an ordinary one has to
    // stand aside while it runs.  Below the expeditions and the quests, which are cheap and finish on
    // their own.
    priority: 58,
    evaluate(ctx) {
      const cfg = ctx.settings.farm
      if (!cfg || !cfg.enabled) return null
      const farmFlow = require('./farm-flow')
      if (farmFlow.isRunning()) return null
      if (!ctx.sortieReady) return null

      const runs = Number(cfg.maxCycles) || 0
      if (runs > 0 && ctx.counters.farmCycles >= runs) return null

      return {
        taskId: 'farm',
        label: '偷资源（2-1 打完第一场后刷新页面）',
        flow: {
          type: 'farm',
          maxCycles: runs > 0 ? Math.max(1, runs - (ctx.counters.farmCycles || 0)) : 0,
        },
        // A cycle reloads the page and logs back in, so it is measured in minutes, not seconds.  The
        // cooldown only has to keep the engine from proposing it twice in a row.
        cooldownMs: 15000,
        meta: { map: '2-1' },
      }
    },
  },

  /* -------------------------- 刷资材（2-4） -------------------------- */
  {
    id: 'farmMaterials',
    title: '刷资材',
    // Shares the farm-flow singleton with 刷喷火, so the two can never reload the client at once.
    priority: 58,
    evaluate(ctx) {
      const cfg = ctx.settings.farmMaterials
      if (!cfg || !cfg.enabled) return null
      const farmFlow = require('./farm-flow')
      if (farmFlow.isRunning()) return null
      if (!ctx.sortieReady) return null

      const runs = Number(cfg.maxCycles) || 0
      if (runs > 0 && (ctx.counters.materialCycles || 0) >= runs) return null

      return {
        taskId: 'farmMaterials',
        label: '刷资材（2-4 打完第一场后刷新页面）',
        flow: {
          type: 'farmMaterials',
          map: 'material',
          maxCycles: runs > 0 ? Math.max(1, runs - (ctx.counters.materialCycles || 0)) : 0,
        },
        cooldownMs: 15000,
        meta: { map: '2-4' },
      }
    },
  },

  {
    id: 'practice',
    title: '演习',
    priority: 47,
    evaluate(ctx) {
      if (!require('./practice-plan').planDue(ctx.settings.practice, ctx.practiceProgress, ctx.now)) return null
      return { taskId: 'practice', label: '进行本轮演习', flow: { type: 'practice' }, cooldownMs: 3000 }
    },
  },
  {
    id: 'questChain',
    title: '连续出击任务',
    priority: 55,
    evaluate(ctx) {
      const chain = ctx.settings.questChain
      if (!chain || !chain.enabled || !ctx.sortieReady || !ctx.questReady) return null
      return {
        taskId: 'questChain', label: chain.status || '连续出击任务',
        flow: { type: 'questChain' }, cooldownMs: 6000,
      }
    },
  },
  /* ---------------------------- sortie ---------------------------- */
  {
    id: 'idleQuest',
    title: '日周常空闲出击',
    priority: 90,
    evaluate(ctx) {
      if (!ctx.settings.quest?.idleSortie || !ctx.sortieReady || !ctx.questReady) return null
      const route = require('./idle-quest').next(ctx.settings)
      if (!route) return null
      return {
        taskId: 'idleQuest', label: '空闲出击 ' + route.code + ' · ' + route.map,
        flow: { type: 'idleQuest', no: route.no }, cooldownMs: 6000,
      }
    },
  },
  {
    id: 'sortie',
    title: '周回出击',
    priority: 60,
    evaluate(ctx) {
      const cfg = ctx.settings.sortie
      if (!cfg.enabled) return null
      if (!ctx.sortieReady) return null
      const runs = Number(cfg.runs) || 0
      if (runs > 0 && ctx.counters.sortieRuns >= runs) return null

      const stats = domain.fleetStats(cfg.fleet)
      if (!stats) return null
      // Morale is the only thing here that nothing but time fixes, so declining early is right —
      // but only when *no* fleet on the rotation list could sail.  Judging `cfg.fleet` alone was
      // measured as "rotation never happens": the configured fleet sat at 35 against a floor of 40,
      // so the task declined before `runSortie` was ever called and the second rotation entry —
      // whose fleet was rested and ready — was never considered.
      const moraleFloor = Number(cfg.moraleMin) || 0
      const rotationEntries = fleetRotation.rotationEntries(cfg)
      const anyReady = rotationEntries.length
        ? rotationEntries.some(entry => {
            // With a preset, the fleet will be rebuilt from it before sailing, so the morale that
            // matters is the morale of the ships *in the preset*, not the fleet currently showing.
            if (entry.preset) {
              const preset = fleetRotation.loadPreset(entry.preset)
              if (preset && preset.ships.length) {
                const conds = preset.ships
                  .map(id => sparkleFlow.shipById(id))
                  .filter(Boolean)
                  .map(ship => ship.cond)
                return conds.length && Math.min(...conds) >= moraleFloor
              }
            }
            const fleetStats = domain.fleetStats(entry.deckId)
            return Boolean(fleetStats) && fleetStats.minCond >= moraleFloor
          })
        : stats.minCond >= moraleFloor
      if (!anyReady) return null

      // Expeditions first: a sortie holds the client for a minute or more, and a fleet that is sitting
      // idle with a mission assigned should be sent out before that happens.  Relying on the dispatch
      // cooldown to order them does not work — a 3 s cooldown let the sortie take the next tick and
      // leave deck 4 un-dispatched; measured, and shortening it only narrowed the window.
      const expCfg = ctx.settings.expedition
      if (expCfg && expCfg.enabled && expCfg.autoRedispatch) {
        const expDecks = domain.expeditionDecks(expCfg.fleets)
        // Same test the dispatch task applies, not merely "state 0 with an assignment": a fleet whose
        // composition does not satisfy the mission will never be dispatched, and yielding to it forever
        // would stop the sortie for good.  Yielding only to a dispatch that can actually happen is what
        // keeps this from becoming a deadlock.
        const idleWithMission = expDecks.some(deck => {
          if (deck.state !== 0) return false
          const assign = (expCfg.assign || {})[deck.deckId] || (expCfg.assign || {})[String(deck.deckId)]
          const missionId = Number(assign) || 0
          if (!missionId) return false
          if (!expeditionFlow.readiness(deck.deckId, missionId).ok) return false
          if (expCfg.checkComposition !== false) {
            const check = fleet.checkDeck(deck.deckId, missionId, {
              greatSuccess: Boolean((expCfg.gsAssign || {})[deck.deckId]),
            })
            if (!check.ok) return false
          }
          return true
        })
        // a returned report also has to be collected before the long sortie takes over
        const waitingReport = expCfg.autoRecall && expDecks.some(deck => deck.state === 2 || deck.due)
        if (idleWithMission || waitingReport) return null
      }

      const deckId = Number(cfg.fleet) || 1
      // A fleet ship sitting in a dock used to make this task decline outright.  That guarded against
      // a stale HP snapshot being read as 大破 in the flow, but it also killed the whole sortie task —
      // including its rotation — while any one ship was in the dock, so a second rotation entry whose
      // ships were healthy never got a chance to sail.  The flow already filters docked ships out of
      // its 大破 judgement (checkFleet), so declining here is both redundant and harmful.  Let the
      // flow decide: beforeSortie handles the docked ship and the rotation can move to another entry.
      // Damage is deliberately *not* a reason to decline here.
      //
      // This check used to live here, and it made the repair step unreachable: a fleet with one ship
      // in 大破 was filtered out before the sortie flow was ever called, so the repair that would have
      // fixed it never ran, and the log repeated "有大破舰，跳过出击" once a second forever.
      //
      // "Never leave port with a 大破 fleet" is still enforced twice, but inside the flow, where the
      // repair can happen first: `preflight.beforeSortie` repairs, then `decideBeforeSortie` judges
      // the repaired numbers.  Declining here would pre-empt both.
      //
      // Morale is the opposite case: nothing but time fixes it, so declining early is right.

      return {
        taskId: 'sortie',
        label: `周回 ${cfg.mapId || '1-1'}（第 ${ctx.counters.sortieRuns + 1} 次）`,
        flow: {
          type: 'sortie',
          fleetId: deckId,
          world: Number(cfg.world) || 1,
          mapIndex: Number(cfg.mapIndex) || 0,
          formationId: Number(cfg.formation) || 1,
          runsWanted: runs,
          // the floor, not a reading: `runSortie` measures the fleet's own morale and compares
          // it against this.  Passing it as `minCond` made the flow compare the setting with
          // itself and refuse every fleet.
          condFloor: Number(cfg.moraleMin) || 0,
          // The per-node plan and the night policy.  Without them every engine-driven run
          // arrived with no policy and declined the night battle with "未设置夜战策略", on a map
          // whose nodes were all ticked.
          repairBelow: cfg.repairBelow === undefined ? 50 : Number(cfg.repairBelow),
          repairPerShip: cfg.repairPerShip,
          useBucket: cfg.useBucket !== false,
          bucketRepairMinutes: Number(cfg.bucketRepairMinutes) || 0,
          minFreeSlots: cfg.minFreeSlots === undefined ? 5 : Number(cfg.minFreeSlots),
          nodes: cfg.nodes,
          policy: 'perNode',
          nodeBudget: Number(cfg.nodeBudget) || 6,
        },
        cooldownMs: 6000,
        meta: { mapId: cfg.mapId, fleet: deckId },
      }
    },
  },
]

/**
 * Evaluate every task and return the proposals in priority order.
 *
 * One rule is enforced here rather than inside a single task: docking is suppressed
 * entirely while any expedition task is proposing work.  Priority alone would not do
 * it — the scheduler runs one proposal per tick, so a repair that merely sorts last
 * still gets picked on any tick where an expedition task is momentarily blocked.  The
 * requirement is stricter than that: expeditions first, docking only when there is
 * nothing left to do on the expedition side.
 */
function evaluateAll(ctx) {
  const proposals = []
  const factoryOnly = require('./factory-flow').ownsClient(ctx.settings)
  for (const task of TASKS) {
    // Reserve before evaluating other plans. When dailyCraft is cooling down
    // there must be no second proposal for the scheduler to fall back to.
    if (factoryOnly && task.id !== 'dailyCraft' && task.id !== 'game-start') continue
    // Keep the quest slots and first fleet reserved even during the chain's cooldown.
    if (!factoryOnly && ctx.settings.questChain && ctx.settings.questChain.enabled &&
        ['quest', 'dailyCraft', 'sortie', 'sortie-repair', 'sparkle', 'farm', 'farmMaterials', 'modernize', 'practice'].includes(task.id)) continue
    try {
      const proposal = task.evaluate(ctx)
      if (proposal) proposals.push({ ...proposal, priority: task.priority })
    } catch (err) {
      log.error(`任务 ${task.id} 评估失败：${err && err.message}`)
    }
  }

  // While the game is not running, nothing but the login click makes sense.  Applied once here rather
  // than in every task, because each task checking for itself is exactly how the expedition refresh
  // ended up proposing work on the login screen: it only looked at `expedition.enabled` and its own
  // anchors, both of which are satisfied before the game is up, and then pressed 母港 into a screen
  // that has no port on it.
  const playable = ctx.gameNotStarted
    ? proposals.filter(proposal => proposal.taskId === 'game-start')
    : proposals

  const expeditionBusy = playable.some(proposal => String(proposal.taskId).startsWith('expedition-'))
  const filtered = expeditionBusy ? playable.filter(proposal => proposal.taskId !== 'repair') : playable

  filtered.sort((a, b) => a.priority - b.priority)
  return filtered
}

module.exports = { TASKS, evaluateAll }
