'use strict'

/**
 * Everything that has to be true before a fleet may leave port.
 *
 * Three separate gates, all of them cheap, all of them things that otherwise surface as a confusing
 * failure much later:
 *
 *   - **Ships in the dock.** A ship below half HP that sorties is a retreat waiting to happen, and a
 *     retreat costs the whole run. Repairing first is strictly better, and instant repair makes it
 *     affordable — a timed repair would keep the fleet in port for hours, so the repair uses
 *     高速修復材.
 *   - **Roster room.** A sortie that drops a ship when the roster is full simply loses the drop. If
 *     the player is farming a particular ship, "the run succeeded and gained nothing" is the worst
 *     possible outcome, so the flow refuses to start with too few free slots.
 *   - **Morale.** Not a gate here, but the numbers are read fresh: morale recovers on a timer, so a
 *     value cached at the start of a session is wrong within minutes.
 */

const domain = require('./domain')
const dockFlow = require('./dock-flow')
const sparkleRun = require('./sparkle-run')
const sortieFlow = require('./sortie-flow')
const sortiePlan = require('./sortie-plan')
const { log } = require('./log')

/**
 * Are the pre-sortie helpers driving the client?
 *
 * The refresh and the repair both press port buttons, and they run from different places — the engine
 * schedules the refresh on a timer while a sortie asks for a repair — so without a lock they overlapped:
 * measured, the refresh opened 出撃 at 03:25:06, a repair started at 03:25:07, and the refresh pressed
 * 母港 at 03:25:09, walking out of the dock screen the repair had just opened.
 *
 * One flag for both, because they share the same buttons.
 */
let preflightRunning = null

/** A ship at or below this fraction of its HP is repaired before the sortie. */
const REPAIR_BELOW = 0.5

/**
 * How many free roster slots are needed before a sortie is allowed.
 *
 * Five is the player's number. A map can drop one ship per node and a full run visits up to six, so
 * anything less risks losing the drop the run was made for.
 */
const MIN_FREE_SLOTS = 5

/**
 * Is there room in the roster for the ships a run might bring back?
 *
 * @param {{minFree?: number}} [options]
 * @returns {{ok: boolean, current: number, max: number, free: number, reason?: string}}
 */
function rosterRoom(options = {}) {
  // 0 is a deliberate "do not check": some players would rather keep going and clean up later, which
  // is a real trade-off rather than a mistake to guard against
  const configured = options.minFree === undefined ? MIN_FREE_SLOTS : Number(options.minFree)
  if (configured === 0) {
    const c = domain.shipCapacity()
    return { ok: true, current: c.current, max: c.max, free: c.free, skipped: true }
  }
  const need = configured > 0 ? configured : MIN_FREE_SLOTS
  const cap = domain.shipCapacity()
  if (!cap.known) {
    // The ceiling is in `info.basic`, which the client sends with the port. If it is missing we are
    // not looking at a healthy session, and guessing either way is worse than saying so.
    return { ok: false, current: cap.current, max: 0, free: 0, reason: '读不到舰娘上限（info.basic 缺失）' }
  }
  if (cap.free < need) {
    return {
      ok: false,
      current: cap.current,
      max: cap.max,
      free: cap.free,
      reason: `舰娘位置不足：${cap.current}/${cap.max}，只剩 ${cap.free} 个（出击需要 ${need} 个空位）`,
    }
  }
  return { ok: true, current: cap.current, max: cap.max, free: cap.free }
}

/**
 * Which ships to dock, given how long the fleet will be waiting anyway.
 *
 * The run is going to sit in port until the worst ship is repaired, so any ship whose own repair
 * fits inside that wait is free to send along: it adds no waiting at all.  Measured on a real fleet —
 *
 *   Johnston      2/17   42 min   (below the 26% threshold, so it must be docked)
 *   対馬改        8/17   31 min   (above the threshold, but shorter than 42)
 *   能美          4/9     7 min   (same)
 *
 * Docking only Johnston wastes 31 and 7 minutes of a wait that is already being paid for.
 *
 * Only applies when the repair is timed.  With 高速修復材 each docking is instant and independent,
 * so "free because we are waiting anyway" is meaningless — the set stays exactly the ships that need
 * it.
 *
 * @param {number} deckId
 * @param {{threshold: number, useSpeedup?: boolean}} options
 * @returns {{required: Array, free: Array}} `required` must be docked; `free` rides along
 */
function planDocking(deckId, options = {}) {
  const threshold = Number(options.threshold) || REPAIR_BELOW
  const perShip = options.perShip || null
  const ships = sortieFlow.fleetShips(deckId)
  const required = ships.filter(
    ship =>
      Number(ship.maxHp) > 0 &&
      Number(ship.hp) / Number(ship.maxHp) < thresholdFor(ship, threshold, perShip),
  )
  if (!required.length) return { required: [], free: [] }

  // instant repair: the set is exactly what needs it
  if (options.useSpeedup !== false) return { required, free: [] }

  // the wait is set by the longest repair among the ships that must be docked
  const times = repairTimes(deckId)
  const requiredIds = new Set(required.map(ship => Number(ship.id)))
  const longest = required.reduce((max, ship) => {
    const info = times.get(Number(ship.id))
    return Math.max(max, info ? info.ms : 0)
  }, 0)
  if (!(longest > 0)) return { required, free: [] }

  const extra = ships.filter(ship => {
    const id = Number(ship.id)
    if (requiredIds.has(id)) return false
    // a full-health ship has nothing to repair
    if (Number(ship.hp) >= Number(ship.maxHp)) return false
    const info = times.get(id)
    if (!info || !(info.ms > 0)) return false
    // strictly shorter, so a tie is not docked on a guess
    return info.ms < longest
  })

  return { required, free: extra }
}

/**
 * Each ship's repair time, from the client.
 *
 * `api_ndock_time` is computed by the game itself and carried on the ship record, so there is no
 * formula to reproduce and no way to disagree with what the dock will actually show.
 *
 * @param {number} deckId
 * @returns {Map<number, {ms: number, minutes: number}>}
 */
function repairTimes(deckId) {
  const poi = require('./poi')
  const ships = poi.getShips() || {}
  const wanted = new Set(sortieFlow.fleetShips(deckId).map(ship => Number(ship.id)))
  const out = new Map()
  for (const key of Object.keys(ships)) {
    const ship = ships[key]
    if (!ship) continue
    const id = Number(ship.api_id) || Number(key) || 0
    if (!wanted.has(id)) continue
    const ms = Number(ship.api_ndock_time) || 0
    out.set(id, { ms, minutes: Math.round(ms / 60000) })
  }
  return out
}

/**
 * The threshold a ship is judged against.
 *
 * A per-ship override wins over the fleet-wide `threshold` (both are fractions here; the panel
 * stores percentages and divides by 100 on the way in).  A per-ship value of 0 means "never
 * repair this one before a sortie", which is a real choice for a throwaway ship.  Without an
 * override the fleet threshold applies, so existing behaviour is unchanged.
 *
 * @param {{id: number}} ship
 * @param {number} threshold fleet-wide fraction
 * @param {Object<number, number>} [perShip] ship id → fraction override
 * @returns {number}
 */
function thresholdFor(ship, threshold, perShip) {
  const id = Number(ship.id)
  if (perShip && Object.prototype.hasOwnProperty.call(perShip, id)) {
    const own = Number(perShip[id])
    return Number.isFinite(own) ? own : threshold
  }
  return threshold
}

/**
 * Whether one ship is finished instantly with a bucket or left to the game timer.
 *
 * With a positive `bucketRepairMinutes`, a ship whose repair takes at least that many minutes gets a
 * bucket; a shorter one waits on the timer (the 省桶 rule). When the client has no repair time for
 * the ship (not damaged, or a stale snapshot) fall back to the fleet-wide `useSpeedup` flag rather
 * than guessing. With no time bar the fleet-wide flag decides for everyone, as before.
 *
 * @param {{id: number}} ship
 * @param {Map<number, {ms: number, minutes: number}>} times repair times from the client
 * @param {{useSpeedup?: boolean, bucketRepairMinutes?: number}} options
 * @returns {boolean}
 */
function shipUsesBucket(ship, times, options = {}) {
  const minutes = Number(options.bucketRepairMinutes) || 0
  if (!(minutes > 0)) return options.useSpeedup !== false
  const info = times.get(Number(ship.id))
  if (!info || !(info.ms > 0)) return options.useSpeedup !== false
  return info.ms >= minutes * 60 * 1000
}

/**
 * Ships in this fleet that should be repaired before it sails.
 *
 * Read from poi's own snapshot, so it is the client's numbers rather than an estimate.
 *
 * @param {number} deckId
 * @param {{threshold?: number, perShip?: Object<number, number>}} [options]
 *   `perShip` maps ship id → fraction, overriding `threshold` for that ship (0 = never repair).
 * @returns {Array<{id: number, name: string, hp: number, maxHp: number, ratio: number, threshold: number}>}
 */
function needRepair(deckId, options = {}) {
  const threshold = Number(options.threshold) || REPAIR_BELOW
  const perShip = options.perShip || null
  return sortieFlow
    .fleetShips(deckId)
    .filter(ship => Number(ship.maxHp) > 0)
    .map(ship => ({ ...ship, ratio: Number(ship.hp) / Number(ship.maxHp) }))
    .map(ship => ({ ...ship, threshold: thresholdFor(ship, threshold, perShip) }))
    .filter(ship => ship.ratio < ship.threshold)
}

/**
 * Repair the damaged ships of a fleet with instant repair, then come back to the port.
 *
 * The fleet is docked one ship at a time because that is how the screen works: a dock holds one ship,
 * and the instant-repair button is level with the dock it belongs to. Ships already sitting in a dock
 * are counted as handled — the player may have put them there, and pulling them out would be rude and
 * would also lose the timer they already paid.
 *
 * @param {number} deckId
 * @param {{threshold?: number, perShip?: Object<number, number>, useSpeedup?: boolean, bucketRepairMinutes?: number, manual?: boolean, maxShips?: number, includeReserve?: boolean}} [options]
 *   `includeReserve` is opt-in: only an automatic sortie (or its 1-1 sparkle run) may borrow the
 *   fourth dock, and even then only when 1–3 are occupied.  The standalone 入渠 task never asks.
 *   `bucketRepairMinutes` (0 = off) overrides the fleet-wide `useSpeedup` with a per-ship rule: only
 *   repairs at or above the bar spend a bucket, quicker ones wait on the timer.
 * @returns {Promise<{ok: boolean, repaired: Array, skipped: Array, reason?: string}>}
 */
async function repairFleet(deckId, options = {}) {
  // Wait for whatever else is using the client, rather than failing.
  //
  // The refresh only runs when nothing else wants the client, but the two can still meet: the engine
  // decides to refresh on one tick, and a sortie that was blocked (low morale, cooldown) becomes
  // eligible on the next.  Returning an error there failed the whole sortie with "刷新状态 正在执行，
  // 跳过修理", which is a scheduling detail leaking out as a failure.  The refresh takes a few seconds,
  // so waiting is both correct and cheap.
  const deadline = Date.now() + (Number(options.waitMs) || 15000)
  while (preflightRunning && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await require('./pacing').pause(800)
  }
  if (preflightRunning) {
    return { ok: false, repaired: [], skipped: [], reason: `${preflightRunning} 占用中，等待超时` }
  }
  preflightRunning = '入渠修理'
  try {
    return await repairFleetInner(deckId, options)
  } finally {
    preflightRunning = null
  }
}

async function repairFleetInner(deckId, options = {}) {
  const threshold = Number(options.threshold) || REPAIR_BELOW
  const perShip = options.perShip || null
  // A positive bar splits the decision per ship by repair time: long repairs get a bucket, short
  // ones run out on the game timer. 0 keeps the old all-or-nothing `useSpeedup` behaviour.
  const bucketMinutes = Number(options.bucketRepairMinutes) || 0
  const splitByTime = bucketMinutes > 0
  const times = splitByTime ? repairTimes(deckId) : new Map()
  const damaged = needRepair(deckId, { threshold, perShip })
  if (!damaged.length) return { ok: true, repaired: [], skipped: [] }

  const docked = new Set(
    (require('./poi').getDockStatus() || []).map(dock => Number(dock.shipId)).filter(Boolean),
  )
  const todo = damaged.filter(ship => !docked.has(Number(ship.id)))

  // Without buckets the run waits for the slowest repair anyway, so any ship whose own repair fits
  // inside that wait is docked along with it — free, because the waiting is already happening.
  // In split mode there is a set of ships deliberately left to the timer, so the ride-along still
  // applies; but `planDocking` must judge "instant repair" by the per-ship split, not the global flag.
  const allBucket = splitByTime
    ? todo.every(ship => shipUsesBucket(ship, times, options))
    : options.useSpeedup !== false
  const planned = planDocking(deckId, { threshold, perShip, useSpeedup: allBucket })
  const extra = planned.free.filter(ship => !docked.has(Number(ship.id)))
  if (extra.length) {
    const longest = Math.max(
      ...planned.required.map(ship => {
        const info = times.get(Number(ship.id)) || repairTimes(deckId).get(Number(ship.id))
        return info ? info.ms : 0
      }),
    )
    log.info(
      `顺带入渠 ${extra.length} 艘（修理时间短于必须修的 ${Math.round(longest / 60000)} 分钟，不额外占用等待）：` +
        extra.map(ship => ship.name).join('、'),
    )
    // tagged so `dockShip` knows these are being docked for the wait, not for their HP: they sit
    // *above* the threshold by definition, and the threshold filter rejected every one of them
    todo.push(...extra.map(ship => ({ ...ship, forced: true })))
  }
  const skipped = damaged.filter(ship => docked.has(Number(ship.id)))
  if (skipped.length) {
    log.info(`已在入渠中，跳过：${skipped.map(s => s.name).join('、')}`)
  }
  // Every ship that needed repair was already in a dock, so there is nothing new to do here. But
  // "already in the dock" still means this fleet cannot sail yet — and a rotation caller must know
  // that so it can try another entry. Without the pending ids the fleet looks ready and the rotation
  // sails it (or waits on it) instead of moving on. Only report them when the caller asked for the
  // non-blocking pending mode; the plain caller is caught by `beforeSortie`'s dock gate, which waits
  // (or spends a bucket) before letting the fleet out.
  if (!todo.length) {
    if (options.allowPending && skipped.length) {
      return {
        ok: true,
        repaired: [],
        skipped,
        pending: skipped.map(ship => ship.name),
        pendingIds: skipped.map(ship => Number(ship.id)),
      }
    }
    return { ok: true, repaired: [], skipped }
  }

  // Decide bucket vs. wait for each ship, then put the bucket ships first. A ship left to the timer
  // keeps its dock slot until it is done, so docking those first could fill all four slots and leave
  // a ship that is supposed to be sped up with nowhere to go.
  for (const ship of todo) ship.useSpeedup = shipUsesBucket(ship, times, options)
  todo.sort((a, b) => Number(b.useSpeedup) - Number(a.useSpeedup))
  const waiting = todo.filter(ship => !ship.useSpeedup)
  if (splitByTime && waiting.length) {
    log.info(
      `修理时间阈值 ${bucketMinutes} 分钟：${waiting.length} 艘低于阈值，不使用高速修復材，入渠等待：` +
        waiting.map(s => `${s.name} ${Math.round((times.get(Number(s.id)) || { ms: 0 }).ms / 60000)}分钟`).join('、'),
    )
  }

  log.info(`出击前修理 ${todo.length} 艘：${todo.map(s => `${s.name} ${s.hp}/${s.maxHp}`).join('、')}`)

  // Claim and accept quests first.
  //
  // The reason is ordering, not convenience: several daily quests are *about* docking and resupply
  // ("入渠修理N次", "補給N次"), and a docking done before the quest is accepted counts for nothing —
  // the player has to do it again.  This costs one extra stop at the port, before the docks.
  //
  // A failure here is not fatal: the repair is what the caller asked for, and a quest that could not
  // be touched this time will still be there next run.
  if (options.questsFirst !== false) {
    try {
      const questFlow = require('./quest-flow')
      const claimed = await questFlow.runOne({ maxAccept: 2 })
      if (claimed && claimed.ok && claimed.action !== 'none') {
        log.info(`入渠前先处理任务：${claimed.action === 'claim' ? '领取奖励' : '接取'}`)
      }
    } catch (err) {
      log.debug(`入渠前的任务处理失败（不影响修理）：${err && err.message}`)
    }
  }

  // Enter the dock screen before asking which slots are free.  `api_get_member/ndock` is what fills
  // poi's dock list, and it only arrives when the screen is opened — without this the slot query
  // returns nothing and the repair reports "no free slot" on an empty dock.
  const entered = await dockFlow.goToDock().catch(err => ({ ok: false, reason: err && err.message }))
  if (!entered.ok) {
    return { ok: false, repaired: [], skipped, reason: `打不开入渠界面：${entered.reason || '未知原因'}` }
  }

  const repaired = []
  const maxShips = Number(options.maxShips) || 4
  for (const ship of todo.slice(0, maxShips)) {
    // Slots are tried in ascending order.  The reserve is only in the list when the caller is an
    // automatic sortie, and `freeAutoSlots` sorts it last — so the fourth dock is borrowed only when
    // the three ordinary slots are all busy.  A ship the player put there is never touched.
    // eslint-disable-next-line no-await-in-loop
    const free = dockFlow.freeAutoSlots({ includeReserve: Boolean(options.includeReserve) })
    if (!free.length) {
      log.warn('没有空闲入渠栏位，停止修理')
      break
    }
    // `freeAutoSlots` returns dock records, not numbers: `{id, shipId, due}`.  Passing the record
    // straight on made the click land at (380, NaN) — the slot's y is computed from its number, so a
    // record produced NaN and the press was sent to nowhere, which then looked like "the ship never
    // entered the dock".
    const slot = Number(free[0] && free[0].id)
    if (!slot) {
      log.warn('入渠栏位数据异常，停止修理')
      break
    }
    if (slot === dockFlow.RESERVED_SLOT) {
      log.info('前三个入渠栏位都在使用中，自动出击借用预留的第 4 栏位')
    }
    // eslint-disable-next-line no-await-in-loop
    const policy = options.readBucketPolicy?.()
    if (policy?.stopped) return { ok: false, repaired, skipped, reason: '已停止修理' }
    if (policy) {
      ship.useSpeedup = shipUsesBucket(ship, policy.bucketRepairMinutes > 0 ? repairTimes(deckId) : times,
        { useSpeedup: policy.useBucket, bucketRepairMinutes: policy.bucketRepairMinutes })
    }
    const result = await dockFlow
      // the ship is named explicitly: docking "the most damaged ship in the roster" would repair a
      // stranger while this fleet's own 大破 ship stayed ashore, which is the bug that made the
      // sortie stay refused after a repair pass
      //
      // `force: true` because every ship in `todo` was already selected by `needRepair` against its
      // own threshold — the fleet value or a per-ship override.  Without it, `dockShip` re-filters
      // by the fleet threshold and rejects a ship whose *own* bar is higher (e.g. a 50%-per-ship
      // ship at 37% under a 25% fleet bar), logging "不需要修理" and leaving it un-repaired forever.
      .dockShip(slot, Math.round(threshold * 100), {
        // In split mode this is per ship (see shipUsesBucket); otherwise it is the fleet-wide flag.
        useSpeedup: ship.useSpeedup !== undefined ? ship.useSpeedup : options.useSpeedup !== false,
        shipId: ship.id,
        force: true,
      })
      .catch(err => ({ ok: false, reason: err && err.message }))
    if (result.ok) {
      repaired.push({ ...ship, slot, spedUp: Boolean(result.spedUp) })
      // Re-read the dock before the next ship: poi's dock list is what says which slots are free, and
      // it only moves when the client refetches.
      //
      // This used to call `refreshPortStateInner`, which is a full 出撃 → 母港 round trip.  Doing that
      // between ships walked out of the dock screen after every docking — measured, the log showed a
      // navigation pair at 17:23:35 and another at 17:23:57 in the middle of one repair pass, which is
      // also why the screen had to be reopened each time.  Re-entering the dock screen is what actually
      // refetches `api_get_member/ndock`, so that is what this does instead.
      // eslint-disable-next-line no-await-in-loop
      await refreshDockStateLight().catch(() => {})
    } else if (result.skip) {
      // already in a dock, or no longer damaged — either way there is nothing to do for this ship
      log.info(`跳过 ${ship.name}：${result.reason}`)
    } else {
      log.warn(`修理 ${ship.name} 失败：${result.reason || '未知原因'}`)
      break
    }
  }

  // Without instant repair the ships sit in the dock for however long they need.  Waiting is the
  // point of turning buckets off, so it is done here rather than reported as a failure: the caller
  // asked for a repaired fleet, and the only way to get one is to let the timer run.
  // In split mode some ships were deliberately left to the timer, so wait for those even though the
  // global `waitForRepair` flag (tied to useBucket) may be off: the sortie cannot sail with them hurt.
  // `allowPending` overrides all of it: that caller only wants the ships put in the docks and will
  // check back later (the engine's sortie-repair task runs this without blocking the task queue).
  const shouldWait =
    !options.allowPending &&
    (Boolean(options.waitForRepair) || (splitByTime && waiting.length > 0) || repaired.some(ship => !ship.spedUp && options.readBucketPolicy))
  if (shouldWait && repaired.length) {
    const waited = await waitForDocks(deckId, { threshold, perShip, onWait: options.onWait, readBucketPolicy: options.readBucketPolicy })
    if (!waited.ok) {
      return { ok: false, repaired, skipped, reason: waited.reason }
    }
  }

  // the docks are a detour; every caller expects to carry on from the 母港
  await require('./expedition-flow').returnToPort().catch(() => {})

  // the fleet's HP comes from the port snapshot, so read it again before judging the result
  await refreshPortStateInner().catch(() => {})
  const after = needRepair(deckId, { threshold, perShip })
  // `allowPending` is for the caller that only wants the ships *put* in the docks: they finish on the
  // game's timer, and reporting "still damaged" would turn a job well started into an error.  The run
  // that waits for them is the one that asks for the verdict.
  if (after.length && options.allowPending) {
    return {
      ok: true,
      repaired,
      skipped,
      pending: after.map(ship => ship.name),
      // ids let a rotation caller wait for exactly these ships without blocking on unrelated docks
      pendingIds: after.map(ship => Number(ship.id)),
    }
  }
  if (after.length) {
    return {
      ok: false,
      repaired,
      skipped,
      reason: `仍有 ${after.length} 艘未修复：${after.map(s => `${s.name} ${s.hp}/${s.maxHp}`).join('、')}`,
    }
  }
  return { ok: true, repaired, skipped }
}

/**
 * Refetch the dock list without leaving the dock screen.
 *
 * `api_get_member/ndock` arrives when the screen is opened, so closing and reopening it is enough —
 * the 出撃 → 母港 round trip the old code did was a much larger detour that also broke the screen the
 * loop was standing on.
 *
 * @returns {Promise<{ok: boolean}>}
 */
async function refreshDockStateLight() {
  const expedition = require('./expedition-flow')
  // already on the dock screen: step out to the port and straight back in
  const home = await expedition.returnToPort().catch(() => ({ ok: false }))
  if (!home.ok) return { ok: false }
  const back = await dockFlow.goToDock().catch(() => ({ ok: false }))
  return { ok: Boolean(back.ok) }
}

/**
 * Wait for the docks to finish, when no instant-repair material is being used.
 *
 * The fleet cannot sail until its ships are repaired, and a timed repair can take hours.  That is
 * exactly why turning buckets off is a deliberate choice rather than a bug: the run takes as long as
 * the repair takes.
 *
 * Snapshot the affected ids once; the wait reads local timers until a refresh is due.
 *
 * @param {number} deckId
 * @param {{threshold?: number, perShip?: Object<number, number>, maxWaitMs?: number, onWait?: Function}} [options]
 * @returns {Promise<{ok: boolean, reason?: string, waitedMs?: number}>}
 */
async function waitForDocks(deckId, options = {}) {
  const ids = needRepair(deckId, options).map(ship => ship.id)
  return waitForShipsRepaired(ids, { ...options, what: '出击编成' })
}

/**
 * Wait for a specific set of ships to leave the docks, used by fleet rotation after every entry
 * was refused only because its ships were put in for a timed repair.
 *
 * Unlike `waitForDocks` this keys on ship ids rather than a deck's HP threshold: the rotation can
 * have several entries on the same deck with different presets and per-ship bars, so "which ships
 * am I waiting for" is the only stable question. A ship that is no longer docked is done — the
 * caller re-checks the fleet afterwards and reads the finished HP from the refreshed snapshot.
 *
 * @param {number[]} shipIds ships that were put into the docks for a timed repair
 * @param {{maxWaitMs?: number, onWait?: Function}} [options]
 * @returns {Promise<{ok: boolean, reason?: string, waitedMs?: number}>}
 */
async function waitForShipsRepaired(shipIds, options = {}) {
  let previous = options.attemptedPolicy
  let staleRefreshes = 0
  const wanted = new Set((shipIds || []).map(id => Number(id)).filter(Boolean))
  if (!wanted.size) return { ok: true, waitedMs: 0 }
  const maxWaitMs = Number(options.maxWaitMs) || 6 * 60 * 60 * 1000
  const started = Date.now()
  let announced = false

  while (Date.now() - started < maxWaitMs) {
    const docks = (require('./poi').getDockStatus() || []).filter(dock => wanted.has(Number(dock.shipId)))
    if (!docks.length) return { ok: true, waitedMs: Date.now() - started }

    // Re-read local settings without navigating away from port. Attempt each policy once,
    // so a missed click cannot turn into repeated confirmations.
    const policy = options.readBucketPolicy?.()
    if (policy?.stopped) return { ok: false, reason: '已停止等待修理' }
    if (policy) {
      const key = bucketKey(policy)
      if (key !== previous) {
        previous = key
        const targets = docks.filter(d => shouldSpeedUp(d, policy))
        if (targets.length) {
          const ships = targets.map(d => ({ id: d.shipId, slot: d.id, name: '舰娘 #' + d.shipId }))
          await speedUpDockedFleet(null, ships, { ...policy, readBucketPolicy: options.readBucketPolicy })
          continue
        }
      }
    }
    const remain = docks.reduce((max, dock) => Math.max(max, Number(dock.remain) || 0), 0)
    if (!announced) {
      announced = true
      const minutes = Math.ceil(remain / 60000)
      const what = options.what || '轮换编成的船'
      log.info(`${what}都在修理，等待 ${docks.length} 艘完成，预计 ${minutes} 分钟`)
    }
    if (typeof options.onWait === 'function') {
      try {
        options.onWait({ remain, ships: docks.length })
      } catch (_) {
        // a status callback must never break the wait
      }
    }

    if (docks.some(d => d.due || !(d.remain > 0))) {
      if (++staleRefreshes > 3) return { ok: false, reason: '多次刷新仍未确认出渠，暂停出击' }
      await refreshPortStateInner().catch(() => {})
    } else {
      staleRefreshes = 0
    }
    await require('./pacing').pause(3000)
  }

  const limit = Math.round(maxWaitMs / 60000)
  return { ok: false, reason: '等待轮换编成修理超时（' + limit + ' 分钟）' }
}

/**
 * Make the client re-read the port, so morale and HP are current.
 *
 * Morale recovers on a timer (+3 every three minutes), but poi's copy of it only changes when the
 * client fetches the port again — sitting on the 母港 for an hour leaves a stale number in the panel,
 * which is what made the morale table need a manual refresh every five minutes.
 *
 * The trick is the one the expedition refresh already uses: go 出撃 and come straight back. Leaving
 * the port is what makes the client refetch on arrival, so the round trip is the whole mechanism; the
 * destination never matters.
 *
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function refreshPortState() {
  // A repair outranks the refresh: the refresh exists to keep numbers fresh, while a repair is what
  // lets a sortie happen at all.  So this gives up immediately instead of waiting.
  if (preflightRunning) {
    return { ok: false, reason: `${preflightRunning} 正在执行，跳过刷新` }
  }
  preflightRunning = '刷新状态'
  try {
    return await refreshPortStateInner()
  } finally {
    preflightRunning = null
  }
}

async function refreshPortStateInner() {
  const sortieUi = require('./sortie-ui')
  const bridge = require('./bridge')
  const pacing = require('./pacing')
  const expedition = require('./expedition-flow')
  const sortieFlow = require('./sortie-flow')

  // Nothing may be pressed until the port is genuinely up.  Measured: a sortie returned at 04:02:55
  // and this refresh pressed 出撃 in the same second, while the battle-report sequence was still
  // animating — the press landed on whatever was there, walked into the supply screen, and the refresh
  // then reported success without ever having been at the port.
  if (!(await sortieFlow.portIsShowing())) {
    const home = await expedition.returnToPort().catch(() => ({ ok: false }))
    if (!home.ok) return { ok: false, reason: '刷新状态前没能回到母港' }
  }
  // let the port finish drawing before aiming at a button
  await expedition.settleAtPort().catch(() => {})

  // into the sortie menu
  await bridge
    .clickGameDirect(sortieUi.SORTIE_UI.portSortie.gx, sortieUi.SORTIE_UI.portSortie.gy, {
      source: '刷新状态：出撃菜单',
      force: true,
      manual: true,
    })
    .catch(() => {})
  await bridge.hoverAway().catch(() => {})
  await pacing.pause(1500)

  // The sortie menu is announced by `api_get_member/chart_additional_info`.  If it did not arrive the
  // press did not take, and pressing 母港 now would push us somewhere we never entered — the supply
  // screen in the measured case.  So the step is verified rather than assumed.
  const announced = expedition.apiScreen().screen
  if (announced !== 'sortieMenu') {
    // try to get home from wherever that press left us, and report honestly
    await expedition.returnToPort().catch(() => {})
    return { ok: false, reason: `点出撃后没有进入出击菜单（当前 ${announced || '未知'}）` }
  }

  // 母港 leaves the submenu, and the client refetches the port on the way
  await bridge
    .clickGameDirect(107, 386, { source: '刷新状态：返回母港', force: true, manual: true })
    .catch(() => {})
  await bridge.hoverAway().catch(() => {})
  await pacing.pause(1800)

  // and confirm the way back, which the earlier version skipped entirely
  if (!(await sortieFlow.portIsShowing())) {
    const home = await expedition.returnToPort().catch(() => ({ ok: false }))
    if (!home.ok) return { ok: false, reason: '刷新状态后没能回到母港' }
  }
  await expedition.settleAtPort().catch(() => {})
  log.debug('已进出撃刷新母港状态')
  return { ok: true }
}

function readBucketPolicy() {
  const cfg = require('./settings').settings.get()
  return {
    useBucket: cfg.sortie?.useBucket,
    bucketRepairMinutes: cfg.sortie?.bucketRepairMinutes,
    stopped: !cfg.master || require('./bridge').isEmergencyStopped(),
  }
}

function bucketKey(policy) {
  return String(policy.useBucket !== false) + '/' + (Number(policy.bucketRepairMinutes) || 0)
}

function shouldSpeedUp(dock, policy) {
  if (policy.stopped || !dock || dock.due || dock.state !== 1) return false
  const bar = Number(policy.bucketRepairMinutes)
  if (bar > 0 && dock.remain > 0) return dock.remain >= bar * 60000
  return policy.useBucket !== false
}

/**
 * Ships of a deck that are sitting in a dock right now.
 *
 * The rule itself lives in `sortie-plan` so it can be tested without a client; this is the client-side
 * wrapper that reads the fleet and the dock list.
 *
 * @param {number} deckId
 * @returns {Array<object>} the docked ships, each carrying the `slot` it occupies
 */
function dockedFleetShips(deckId) {
  return sortiePlan.dockedInFleet(sortieFlow.fleetShips(deckId), require('./poi').getDockStatus() || [])
}

/** How many 高速修復材 are in hand (0 when the client has not been read yet). */
function bucketCount() {
  try {
    const map = require('./poi').getResourceMap() || {}
    return Number(map['桶'] || 0)
  } catch (_) {
    return 0
  }
}

/**
 * Spend 高速修復材 on this deck's running repairs, so the fleet can sail now.
 *
 * Only used when the player allowed buckets for pre-sortie repairs.  A time bar (`bucketRepairMinutes`)
 * still applies: a repair shorter than the bar is left to the timer, which is the whole point of 省桶.
 *
 * @returns {Promise<Array<object>>} whatever is still docked afterwards — empty when every repair finished
 */
async function speedUpDockedFleet(deckId, docked, options = {}) {
  const bar = Number(options.bucketRepairMinutes) || 0
  const docks = require('./poi').getDockStatus() || []
  const targets = docked.filter(ship => shouldSpeedUp(
    docks.find(record => Number(record.shipId) === Number(ship.id)), options,
  ))
  if (!targets.length) {
    log.info(bar > 0 ? '未达到省桶阈值或修理已到期，等待出渠' : '没有可加速的修理，等待确认出渠')
    return docked
  }
  if (bucketCount() <= 0) {
    log.warn('没有高速修復材，等待修理完成')
    return docked
  }
  const entered = await dockFlow.goToDock().catch(err => ({ ok: false, reason: err && err.message }))
  if (!entered.ok) {
    log.warn(`打不开入渠界面，没法用高速修復材：${entered.reason || '未知原因'}`)
    return docked
  }
  for (const ship of targets) {
    if (bucketCount() <= 0) {
      log.warn('高速修復材不够了，剩下的只能等它修完')
      break
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const fresh = require('./poi').getDockStatus().find(d => Number(d.shipId) === Number(ship.id))
      if (!shouldSpeedUp(fresh, options.readBucketPolicy?.() || options)) continue
      const result = await dockFlow.speedUpDock(fresh.id, '高速修復 ' + ship.name, { shipId: Number(ship.id) })
      if (!result.ok) {
        log.warn(result.reason)
        break
      }
    } catch (err) {
      // A refused press (master switch off, emergency stop, a screen that moved) must not take the
      // sortie down with it — the caller falls back to waiting, which is the answer anyway.
      log.warn(`高速修復 ${ship.name} 失败：${err && err.message}，改为等它修完`)
      break
    }
    // Refresh only if poi did not already clear the row on speedchange.
    // eslint-disable-next-line no-await-in-loop
    if (require('./poi').getDockStatus().some(d => Number(d.shipId) === Number(ship.id))) {
      const refreshed = await refreshDockStateLight().catch(() => ({ ok: false }))
      if (!refreshed.ok) break
    }
    const stillDocked = (require('./poi').getDockStatus() || []).some(
      record => Number(record.shipId) === Number(ship.id),
    )
    if (stillDocked) {
      // the press did nothing — no bucket left, or the row was busy.  Stop rather than press the
      // confirmation dialog blind on the remaining slots.
      log.warn(`高速修復 ${ship.name} 没有生效，停止加速`)
      break
    }
    log.info(`已用高速修復材完成 ${ship.name} 的入渠`)
  }
  // the docks are a detour; the caller expects to carry on from the 母港 with fresh numbers
  await require('./expedition-flow').returnToPort().catch(() => {})
  await refreshPortStateInner().catch(() => {})
  if (deckId) return dockedFleetShips(deckId)
  return sortiePlan.dockedInFleet(docked, require('./poi').getDockStatus())
}

/**
 * May this fleet leave port?  Repairs first, then the roster gate.
 *
 * Order matters: repairing brings a ship *back* to the dock, which does not change the roster count,
 * so the cheap check could run first — but the roster gate is the one that stops the run outright, and
 * doing the repair before discovering there is no room would waste repair material.
 *
 * @param {number} deckId
 * @param {{manual?: boolean, repair?: boolean, minFree?: number, threshold?: number, useBucket?: boolean, bucketRepairMinutes?: number, repairPerShip?: Object<number, number>, allowPending?: boolean}} [options]
 * @returns {Promise<{ok: boolean, action: string, reason?: string}>}
 */
async function beforeSortie(deckId, options = {}) {
  // 1) roster room — refuse before spending anything
  const room = rosterRoom({ minFree: options.minFree })
  if (!room.ok) {
    log.warn(room.reason)
    return { ok: false, action: 'roster-full', reason: room.reason }
  }

  // 2) repairs.  `thresholdPercent` is what the player set, in percent; 0 means "do not repair before
  //    sortieing", which is a real choice for a fleet that is meant to be spent.
  //
  //    `repairPerShip` (percent per ship id) overrides the fleet value for individual ships.  The
  //    fleet-wide 0 still means "no repair", but a ship with its own non-zero override is repaired
  //    even then — that is the point of setting a threshold per ship.
  const percent = Number(options.thresholdPercent)
  const threshold = Number.isFinite(percent) && percent > 0 ? percent / 100 : REPAIR_BELOW
  const perShipPercent = options.repairPerShip && typeof options.repairPerShip === 'object'
    ? options.repairPerShip
    : null
  const perShip = perShipPercent
    ? Object.fromEntries(
        Object.entries(perShipPercent).map(([id, pct]) => [Number(id), Number(pct) / 100]),
      )
    : null
  const anyPerShipRepair = perShip ? Object.values(perShip).some(v => v > 0) : false
  const fleetRepairOn = !(Number(options.thresholdPercent) === 0)
  if (options.repair !== false && (fleetRepairOn || anyPerShipRepair)) {
    const repaired = await repairFleet(deckId, {
      threshold,
      perShip,
      manual: options.manual,
      // The fourth dock belongs to the player.  Only an automated run may borrow it — a 周回出击 or
      // an automatic 1-1 sparkle run, both of which come through here with `manual` unset.  A sortie
      // started from the 出击 button is a deliberate, one-off action and leaves the reserve alone.
      includeReserve: !options.manual,
      // the player's choice: a bucket finishes the repair now, no bucket means waiting for the timer
      useSpeedup: options.useBucket !== false,
      // optional time bar: long repairs get a bucket, short ones wait (省桶). 0/absent = old behaviour.
      bucketRepairMinutes: options.bucketRepairMinutes,
      readBucketPolicy: options.readBucketPolicy,
      waitForRepair: options.useBucket === false,
      // rotation callers set this: put the timed repairs in the docks but do not block here, so the
      // next rotation entry (whose ships may be healthy) can be tried immediately
      allowPending: options.allowPending,
      onWait: options.onWait,
    })
    if (!repaired.ok) {
      return { ok: false, action: 'repair-failed', reason: repaired.reason }
    }
    if (repaired.pending && repaired.pending.length) {
      return {
        ok: false,
        action: 'repair-pending',
        reason: `修理中：${repaired.pending.join('、')}`,
        pending: repaired.pending,
        pendingIds: repaired.pendingIds,
      }
    }
  }

  // 3) A ship in a dock cannot sail at all — whatever its HP says.
  //
  //    The client refuses the sortie and the flow then waits for a 舰队选择 screen that never appears:
  //    measured, six identical "「決定」 后没有出现「舰队选择」" failures at 60-second intervals, each one
  //    preceded by 「已在入渠中，跳过：対馬改」.  The repair pass had called the fleet ready because the only
  //    damaged ship was already in a dock, so the sortie sailed into a refusal and burned the cooldown.
  //
  //    A rotation caller wants the pending answer, so it can sail another entry instead of blocking on
  //    this one.  Everyone else either finishes the repair now with a bucket — the player who turned
  //    buckets on has already said "do not wait" — or waits for the timer, which is the same rule a
  //    repair this flow started itself follows.
  let dockedNow = dockedFleetShips(deckId)
  if (dockedNow.length) {
    const names = dockedNow.map(ship => ship.name)
    const ids = dockedNow.map(ship => Number(ship.id))
    if (options.allowPending) {
      return { ok: false, action: 'repair-pending', reason: `修理中：${names.join('、')}`, pending: names, pendingIds: ids }
    }
    // A run the player started by hand is watched: spend nothing on their behalf, and do not sit on
    // the client for half an hour either — say what is in the way and let them decide.
    if (options.manual) {
      return {
        ok: false,
        action: 'repair-pending',
        reason: `入渠中，无法出击：${names.join('、')}`,
        pending: names,
        pendingIds: ids,
      }
    }
    const policy = options.readBucketPolicy?.() || options
    if (policy.useBucket !== false || policy.bucketRepairMinutes > 0) {
      dockedNow = await speedUpDockedFleet(deckId, dockedNow, { ...options, ...policy })
    }
    if (dockedNow.length) {
      const waiting = dockedNow.map(ship => ship.name)
      log.info(`入渠中的舰娘不能出击，等它修好：${waiting.join('、')}`)
      const waited = await waitForShipsRepaired(dockedNow.map(ship => Number(ship.id)), {
        onWait: options.onWait,
        readBucketPolicy: options.readBucketPolicy,
        attemptedPolicy: bucketKey(policy),
        what: '出击编成',
      })
      if (!waited.ok) {
        return {
          ok: false,
          action: 'repair-pending',
          reason: `入渠中，无法出击：${waiting.join('、')}（${waited.reason}）`,
          pending: waiting,
          pendingIds: dockedNow.map(ship => Number(ship.id)),
        }
      }
      // the fleet's HP comes from the port snapshot, so read it again before the sortie judges it
      await refreshPortStateInner().catch(() => {})
    }
  }

  return { ok: true, action: 'ready', room }
}

module.exports = {
  REPAIR_BELOW,
  MIN_FREE_SLOTS,
  rosterRoom,
  needRepair,
  thresholdFor,
  shipUsesBucket,
  readBucketPolicy,
  repairFleet,
  planDocking,
  repairTimes,
  waitForShipsRepaired,
  dockedFleetShips,
  speedUpDockedFleet,
  refreshPortState,
  isBusy: () => Boolean(preflightRunning),
  beforeSortie,
}
