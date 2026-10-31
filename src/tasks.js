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

/**
 * Decision layer: every task looks at the current game state and either stays
 * quiet or proposes one macro run.  The engine executes at most one proposal at
 * a time, highest priority first.
 *
 * A proposal is `{ taskId, label, macro, cooldownMs, meta }`.
 * `macro` is a recorded macro object `{ id, name, steps }`.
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
  for (let i = 0; i < 6; i += 1) {
    const pick = (plan.picks || [])[i]
    ships.push(pick ? Number(pick.shipId) || 0 : 0)
    const slotEquips = ((pick && pick.equipment) || [])
      .map(item => (item && item.instanceId ? Number(item.instanceId) : 0))
      .filter(Boolean)
    equips.push(slotEquips)
  }
  return { ships, equips, source: `远征 ${plan.missionId} 方案` }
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
      // Every ship in the roster is a candidate, not just the ones in a deck: a ship
      // resting outside a fleet can be damaged too.  The *order* is the game's:
      // its repair list is sorted worst-damage first and the flow takes the first row.
      const candidates = dockFlow.shipsNeedingRepair(cfg.hpThreshold)
      if (!candidates.length) return null
      // only the first three docks are used; the fourth is left to the player
      const free = dockFlow.freeAutoSlots()
      if (!free.length) return null

      // Anchor-driven repair needs no macro and no calibration: the 入渠 layout is
      // fixed, so the flow uses measured coordinates.  A recorded macro is still
      // honoured as a fallback for anyone who prefers it.
      const canFlow = true
      if (!canFlow && !cfg.dockMacro) return null

      const worst = candidates.slice().sort((a, b) => a.ratio - b.ratio)[0]
      return {
        taskId: 'repair',
        label: `入渠 ${worst.name}（${Math.round(worst.ratio)}%），空闲栏位 ${free.map(d => d.id).join('/')}`,
        ...(canFlow
          ? { flow: { type: 'repair', threshold: cfg.hpThreshold } }
          : { macro: cfg.dockMacro }),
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
      if (!ctx.anchorsReady('port.home')) return null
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
      // Two ways to collect a report: an anchor-driven flow (no macro needed) or a
      // recorded macro.  The flow is preferred because it needs no recording.
      const canFlow = ctx.anchorsReady('expedition.report') && ctx.anchorsReady('port.home')
      if (!canFlow && !cfg.recallMacro) return null
      return {
        taskId: 'expedition-recall',
        label: `回收远征：${returned.name}`,
        ...(canFlow ? { flow: { type: 'recall', deckId: returned.deckId } } : { macro: cfg.recallMacro }),
        // long enough for the report screen and the port refetch to settle before the next deck is
        // considered; two seconds let two collections overlap and one of them lose
        cooldownMs: 4000,
        meta: { deckId: returned.deckId, missionId: returned.mission && returned.mission.id },
      }
    },
  },
  {
    id: 'expedition-resupply',
    title: '远征队补给',
    priority: 30,
    evaluate(ctx) {
      const cfg = ctx.settings.expedition
      if (!cfg.enabled || !cfg.autoResupply) return null
      // 補給 is pressed on the expedition confirm screen, right before 遠征開始, so
      // the dispatch flow already tops the fleet up.  A separate port-side pass is
      // unnecessary — and it used to fail with "找不到補給按钮" while standing in
      // the wrong screen.  Only an explicitly recorded macro still runs here.
      if (!cfg.resupplyMacro) return null
      const decks = domain.expeditionDecks(cfg.fleets)
      const idle = decks.filter(deck => deck.state === 0 && deck.stats && deck.stats.needsResupply)
      if (!idle.length) return null
      return {
        taskId: 'expedition-resupply',
        label: `补给：${idle[0].name}`,
        macro: cfg.resupplyMacro,
        cooldownMs: 2000,
        meta: { deckId: idle[0].deckId },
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
      // The built-in 1-1 flow needs no recording - sparkle-flow flies the map itself.
      if (!spark.macro && !ctx.sparkleReady) return null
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
            macro: spark.restoreMacro || null,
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
        // The built-in flow sorts out the 1-1 fleet itself, so it does not need the pair moved
        // into the sparkle deck first — that only exists for the macro path, where the recording
        // has to see the right ships in the right slots.
        const useMacro = Boolean(spark.macro)
        return {
          taskId: 'expedition-sparkle',
          label: `刷闪：${pair.target.name}${useMacro ? ` + ${pair.escort.name}` : ''}（已闪 ${now.sparkled}/${required}）`,
          ...(useMacro
            ? {
                macro: spark.macro,
                compose: {
                  deckId: sparkleDeck,
                  composition: {
                    ships: [pair.target.id, pair.escort.id, 0, 0, 0, 0],
                    equips: [[], [], [], [], [], []],
                    source: `刷闪 ${deck.name} #${missionId}`,
                  },
                },
              }
            : {
                flow: {
                  type: 'sparkle',
                  deckId: sparkleDeck,
                  needed: required,
                  runs: Number(spark.maxRuns) || 0,
                  moraleTarget: Number(spark.moraleTarget) || undefined,
                },
              }),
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
        // two ways to drive the expedition screen: calibrated anchors (default,
        // no macro needed) or a recorded macro as the fallback
        const anchorsReady =
          cfg.useAnchors !== false
            ? expeditionFlow.readiness(deck.deckId, missionId)
            : { ok: false, missing: [] }
        const macro = (cfg.macros || {})[missionId] || cfg.dispatchMacro
        if (!anchorsReady.ok && !macro) continue
        if (deck.stats && deck.stats.needsResupply && cfg.autoResupply && cfg.resupplyMacro) continue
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
              const plan = fleet.plan(missionId, { deckId: deck.deckId, greatSuccess: wantGreat })
              if (plan && plan.validation && plan.validation.ok) {
                if (ctx.composeWarned) ctx.composeWarned.add(key)
                const composition = compositionFromPlan(plan)
                const shipIds = composition.ships.filter(Boolean)
                if (ctx.formationReady && shipIds.length) {
                  return {
                    taskId: 'expedition-compose',
                    label: `自动编成：${deck.name} → 远征 ${missionId}`,
                    flow: { type: 'compose', deckId: deck.deckId, shipIds },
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
          anchorsReady,
          macro,
        })
      }

      if (!ready.length) return null

      // Everything that can go out goes out in one run.  Returning one deck at a time left the client
      // free between dispatches, and the sortie took it — measured, deck 4 stayed idle because its
      // proposal was still inside the previous dispatch's cooldown when the sortie started.
      //
      // Macros cannot be batched: they are a recorded click script for one deck.  With an anchor the
      // whole batch is driven from the expedition screens in one pass.
      const allAnchored = ready.every(item => item.anchorsReady.ok)
      if (allAnchored && ready.length > 1) {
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
        // anchors take precedence: no macro to record or keep in sync
        flow: one.anchorsReady.ok ? { type: 'dispatch', deckId: one.deckId, missionId: one.missionId } : null,
        macro: one.anchorsReady.ok ? null : one.macro,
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
    // Ahead of the expedition group (15-40), behind the login (5) and the repairs (10-12).
    //
    // The quest has to be accepted *before* the thing it is about happens: a daily that asks for a
    // number of expedition dispatches only counts the ones made while it is active, so accepting it
    // after the fleets have already gone out spends the dispatch for nothing.  Nothing depends on a
    // quest being accepted, which is why this used to sit at 50 — that reasoning is wrong exactly
    // because of the counting.
    priority: 14,
    evaluate(ctx) {
      const cfg = ctx.settings.quest
      if (!cfg.enabled) return null
      // A recorded macro is still honoured, but the anchor-driven flow needs nothing
      // recorded: it reads the quest list from the client and presses the row.
      if (!cfg.macro && !ctx.questReady) return null

      const quests = questData.known()
      const freeSlots = questData.freeSlots()
      const acceptTypes = questData.ACCEPT_TYPES

      // The player's stated conditions, checked against the live configuration: a quest whose
      // requirement this setup cannot meet is left on the board rather than filling a slot until it
      // expires.  410 needs a 東京急行 run, so it stays unaccepted while the expeditions are 2/5/6.
      const conditions = require('./quest-conditions')
      // the built-in table first, then whatever the player wrote — their line wins, and `N: 任意`
      // clears an entry the built-in table had
      const conditionTable = require('./quest-requirements').merge(conditions.parse(cfg.conditions))

      const decision = questPlan.nextAction(quests, {
        freeSlots,
        maxAccept: Number(cfg.maxAccept) || 1,
        // daily and weekly only: the one-shot quests are a list the player works through by hand,
        // and accepting them here just fills the six slots with quests nothing in this plugin finishes
        types: acceptTypes,
        // and only the categories the plugin can finish at all — 演習 quests would never progress
        categories: questData.USABLE_CATEGORIES,
        // categories that a switched-on feature will actually be working on, first
        preferCategories: questData.preferredCategories(ctx.settings),
        // a hard "never take this one"
        skip: questData.parseQuestNumbers ? questData.parseQuestNumbers(cfg.skipQuests) : [],
        // and the conditions, which can become true later
        meets: no => conditions.allowQuest(no, conditionTable, ctx.settings),
      })

      if (decision) {
        const quest = decision.quest
        const verb = decision.action === 'claim' ? '领取奖励' : '接取'
        return {
          taskId: 'quest',
          label: `${verb} ${questData.label(quest)}（${questData.typeName(quest)}·${questData.categoryName(quest)}）`,
          ...(cfg.macro ? { macro: cfg.macro } : { flow: { type: 'quest', maxAccept: Number(cfg.maxAccept) || 1 } }),
          cooldownMs: 6000,
          meta: { action: decision.action, questNo: quest.no },
        }
      }

      // Nothing to claim and nothing to accept among the dailies and weeklies.  Three different
      // situations live here and they must not be confused:
      //
      //   - nothing is known at all (a freshly started client, or a cache from a previous session) —
      //     "no daily quests" is not the same as "no daily quests left".  Look before concluding.
      //   - the list is out of date — the client only sends it when the screen is opened, so a stale
      //     cache looks exactly like a finished set.  Look again.
      //   - everything of that period really is finished or already collected — nothing to find, so
      //     re-opening the screen would only find the same nothing.  Stay out of it.
      const relevant = quests.filter(quest => acceptTypes.includes(Number(quest.type)))
      const openWork = relevant.filter(
        quest => quest.state === questData.STATE.UNSELECTED || quest.state === questData.STATE.COMPLETED,
      )

      // no free slot and nothing to claim means accepting is impossible this round; the accepted
      // quests finish in the background, so looking again achieves nothing
      const blocked = freeSlots <= 0
      const staleMs = Number(cfg.refreshMs) > 0 ? Number(cfg.refreshMs) : 10 * 60 * 1000
      const age = questData.ageMs()
      const stale = age > staleMs

      // An empty cache proves nothing on its own.  Measured: the client sends the *whole* board in one
      // `api_get_member/questlist` — 124 quests across all five categories, not one tab — but only when
      // the quest screen is opened.  Nothing listens for that until it happens, so before the first
      // opening `known()` holds two rows from the accepted-quest store and no daily or weekly at all.
      // Judging "全部完成" from that announced the message on a freshly started client whose dailies
      // were untouched.
      //
      // So the test is not "are there rows" but "have we ever looked".  `ageMs()` is Infinity until a
      // list has arrived; once one has, an empty daily/weekly set means there really is none.
      const unknown = !relevant.length || !Number.isFinite(age)
      if (unknown || stale) {
        return {
          taskId: 'quest',
          label: '刷新任务列表',
          ...(cfg.macro ? { macro: cfg.macro } : { flow: { type: 'quest', maxAccept: Number(cfg.maxAccept) || 1 } }),
          cooldownMs: 60000,
          meta: { action: 'refresh' },
        }
      }

      // there is still daily/weekly work on the board, or the slots are full, and the list is fresh —
      // a refresh would tell us nothing new for a while, and the accepted quests finish in the
      // background, so there is nothing to do this tick
      if (openWork.length || blocked) return null

      // every daily and weekly the client knows about is finished and collected: nothing to do until
      // the reset, so the quest screen is left alone entirely
      log.debug('日常与周常已全部完成，暂不打开任务界面')
      return null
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
      if (!(percent > 0)) return null

      const damaged = require('./preflight').needRepair(deckId, { threshold: percent / 100 })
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
          useBucket: cfg.useBucket !== false,
        },
        // long enough that a docking is not retried while the game is still animating it
        cooldownMs: 30000,
        meta: { ships: pending.map(ship => ship.id) },
      }
    },
  },

  /* ---------------------------- sortie ---------------------------- */
  {
    id: 'sortie',
    title: '周回出击',
    priority: 60,
    evaluate(ctx) {
      const cfg = ctx.settings.sortie
      if (!cfg.enabled) return null
      // A recorded macro still works, but the anchor-driven flow needs nothing recorded:
      // it walks the sortie screens itself and verifies each step against the client.
      if (!cfg.macro && !ctx.sortieReady) return null
      const runs = Number(cfg.runs) || 0
      if (runs > 0 && ctx.counters.sortieRuns >= runs) return null

      const stats = domain.fleetStats(cfg.fleet)
      if (!stats) return null
      if (stats.minCond < Number(cfg.moraleMin || 0)) return null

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
          const ready =
            expCfg.useAnchors !== false
              ? expeditionFlow.readiness(deck.deckId, missionId)
              : { ok: false }
          const hasMacro = Boolean((expCfg.macros || {})[missionId] || expCfg.dispatchMacro)
          if (!ready.ok && !hasMacro) return false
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

      // A fleet ship sitting in a dock is mid-repair: its HP in poi's snapshot is the pre-repair
      // number, so the flow would read it as 大破 and decline — measured as an endless loop of
      // "已在入渠中，跳过" + "不出击：出击前已是大破" once every seven seconds for the whole repair.
      // The ship is being handled; the right answer is to wait, not to keep asking.
      const deckId = Number(cfg.fleet) || 1
      const docked = new Set(
        (require('./poi').getDockStatus() || []).map(dock => Number(dock.shipId)).filter(Boolean),
      )
      const inDock = require('./sortie-flow')
        .fleetShips(deckId)
        .filter(ship => docked.has(Number(ship.id)))
      if (inDock.length) return null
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
        ...(cfg.macro
          ? { macro: cfg.macro }
          : {
              flow: {
                type: 'sortie',
                fleetId: deckId,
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
                world: Number(cfg.world) || 1,
                // percent; the flow repairs anything below this before the fleet sails
                repairBelow: cfg.repairBelow === undefined ? 50 : Number(cfg.repairBelow),
                useBucket: cfg.useBucket !== false,
                minFreeSlots: cfg.minFreeSlots === undefined ? 5 : Number(cfg.minFreeSlots),
                nodes: cfg.nodes,
                policy: 'perNode',
                nodeBudget: Number(cfg.nodeBudget) || 6,
              },
            }),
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
  for (const task of TASKS) {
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
