const { log } = require('./log')

/**
 * Fleet rotation for sorties.
 *
 * The player's rule: when the chosen fleet cannot sail — morale too low, or a ship still under repair —
 * try the next fleet instead of standing still.  The order is the player's, and the composition of each
 * fleet comes from the saved 编成方案, so a rotation fleet is rebuilt from its preset before it sails.
 *
 * The order of checks inside a fleet matters and the player stated it:
 *
 *   1. repair first, buckets included — repairing is what makes a fleet legal
 *   2. only then judge morale
 *
 * so a fleet that could be fixed with a bucket is fixed and used, rather than skipped in favour of the
 * next one.
 */

/** How many fleets a rotation may look at before giving up. */
const MAX_DECKS = 4
/** A rotation longer than this is a configuration mistake, not a plan. */
const MAX_ENTRIES = 12

/** A deck id is only usable when it names a real fleet. */
function validDeck(id) {
  const deckId = Number(id)
  return Number.isInteger(deckId) && deckId >= 1 && deckId <= MAX_DECKS ? deckId : null
}

/** A preset name is a non-empty string, or nothing. */
function validPreset(name) {
  return typeof name === 'string' && name.trim() ? name.trim() : ''
}

/**
 * The rotation as an ordered list of (fleet, preset) entries.
 *
 * This is the shape the 添加式 UI writes: every press of 添加 appends one entry, so the
 * same fleet may legitimately appear more than once with different compositions — a
 * damaged 主力 can be swapped for a lighter 主力 before either is ruled out.
 *
 * Older configurations only have `fleets` (the order) and `fleetPresets` (one preset per
 * fleet).  Those are folded into the same list here, so the rest of the flow has exactly
 * one shape to reason about and no existing setting changes meaning.
 *
 * @param {object} sortieCfg the `sortie` settings block
 * @returns {Array<{deckId: number, preset: string, repairPerShip?: Object<number, number>}>}
 */
function rotationEntries(sortieCfg = {}) {
  const raw = Array.isArray(sortieCfg.rotation) ? sortieCfg.rotation : []
  const entries = []
  for (const item of raw.slice(0, MAX_ENTRIES)) {
    if (!item || typeof item !== 'object') continue
    const deckId = validDeck(item.deckId)
    if (!deckId) continue
    const entry = { deckId, preset: validPreset(item.preset) }
    // per-ship repair thresholds (percent by ship id) travel with the entry, so the same
    // fleet can be sailed with different repair bars under different compositions.  Only
    // attached when present, so the entry keeps its historical shape otherwise.
    if (item.repairPerShip && typeof item.repairPerShip === 'object' && Object.keys(item.repairPerShip).length) {
      entry.repairPerShip = item.repairPerShip
    }
    entries.push(entry)
  }
  if (entries.length) return entries

  // legacy shape: fleets in the player's order, presets keyed by fleet id
  const legacy = []
  for (const item of Array.isArray(sortieCfg.fleets) ? sortieCfg.fleets : []) {
    const deckId = validDeck(item)
    if (!deckId) continue
    if (legacy.some(entry => entry.deckId === deckId)) continue
    legacy.push({ deckId, preset: validPreset((sortieCfg.fleetPresets || {})[String(deckId)]) })
  }
  return legacy
}

/**
 * The fleets a rotation would try, in the player's order, without repeats.
 *
 * Kept as its own reader because two questions need different shapes: "can this run
 * rotate at all?" only needs the distinct fleets, while running the rotation needs
 * every entry — the same fleet twice with two compositions is two attempts.
 *
 * @param {object} sortieCfg the `sortie` settings block
 * @returns {number[]}
 */
function rotationOrder(sortieCfg = {}) {
  const seen = []
  for (const entry of rotationEntries(sortieCfg)) {
    if (!seen.includes(entry.deckId)) seen.push(entry.deckId)
  }
  if (seen.length) return seen
  const single = validDeck(sortieCfg.fleet)
  return single ? [single] : [1]
}

/**
 * Which preset, if any, belongs to a fleet.
 *
 * A preset is just a composition and is not bound to the tab it was saved from, so the match is by the
 * `preset` name the player attached to that fleet in the rotation settings.  Without a name the fleet
 * sails as it is — the flow never rewrites a fleet the player did not ask it to touch.
 *
 * @param {object} sortieCfg
 * @param {number} deckId
 * @returns {string|null}
 */
function presetFor(sortieCfg = {}, deckId) {
  const map = sortieCfg.fleetPresets
  if (!map || typeof map !== 'object') return null
  const name = map[String(deckId)]
  return typeof name === 'string' && name ? name : null
}

/**
 * The composition stored under a preset name.
 *
 * @param {string} name
 * @returns {{fleetId: number, ships: number[], equips: number[][]}|null}
 */
function loadPreset(name) {
  // `require('./settings')` exports a wrapper — readData lives on the instance inside it.
  const { settings } = require('./settings')
  const all = settings.readData('fleetPresets') || {}
  const entry = all[name]
  if (!entry || !Array.isArray(entry.ships)) return null
  return {
    fleetId: Number(entry.fleetId) || 1,
    ships: entry.ships.map(Number).filter(id => Number.isInteger(id) && id > 0),
    equips: Array.isArray(entry.equips) ? entry.equips : [],
  }
}

/**
 * Why a fleet cannot sail, or `null` when it can.
 *
 * Repair happens inside `preflight.beforeSortie` and therefore *before* the morale judgement — the
 * player's stated order.  A fleet with a bucket-able ship is repaired and then judged, not skipped.
 *
 * @param {number} deckId
 * @param {{repair?: boolean, useBucket?: boolean, bucketRepairMinutes?: number, allowPending?: boolean, thresholdPercent?: number, condFloor?: number, runsDone?: number, runsWanted?: number}} options
 * @returns {Promise<{ok: boolean, action?: string, reason?: string}>}
 */
async function checkFleet(deckId, options = {}) {
  const preflight = require('./preflight')
  const ready = await preflight.beforeSortie(deckId, {
    repair: options.repair !== false,
    thresholdPercent: options.thresholdPercent,
    // per-ship thresholds (percent by ship id) for this rotation entry, if any
    repairPerShip: options.repairPerShip,
    readBucketPolicy: options.readBucketPolicy,
    useBucket: options.useBucket,
    bucketRepairMinutes: options.bucketRepairMinutes,
    minFree: options.minFreeSlots,
    // rotation callers ask for non-blocking repair: put timed repairs in the dock and keep walking
    allowPending: options.allowPending,
    onWait: options.onWait,
  })
  if (!ready.ok) {
    return {
      ok: false,
      action: ready.action,
      reason: ready.reason,
      pending: ready.pending,
      pendingIds: ready.pendingIds,
    }
  }

  // morale, read from the one fleet reader that carries it
  const sparkleFlow = require('./sparkle-flow')
  const ships = sparkleFlow.fleetShips(deckId)
  const minCond = ships.length ? Math.min(...ships.map(ship => Number(ship.cond) || 0)) : 0

  // a ship in a dock is mid-repair: its snapshot still shows pre-repair HP, which reads as 大破
  const docked = new Set(
    (require('./poi').getDockStatus() || []).map(dock => Number(dock.shipId)).filter(Boolean),
  )
  const sortiePlan = require('./sortie-plan')
  const verdict = sortiePlan.decideBeforeSortie({
    ships: require('./sortie-flow').fleetShips(deckId).filter(ship => !docked.has(Number(ship.id))),
    minCond,
    condFloor: options.condFloor,
    runsDone: options.runsDone,
    runsWanted: options.runsWanted,
  })
  if (verdict.action !== 'sortie') return { ok: false, action: verdict.action, reason: verdict.reason }
  return { ok: true, minCond }
}

/** Apply a preset's equipment if it specifies any non-empty slots. */
async function applyPresetEquips(deckId, preset, options = {}) {
  if (!Array.isArray(preset.equips) || !preset.equips.some(l => Array.isArray(l) && l.some(id => Number(id) > 0))) return { ok: true }
  const res = await require('./remodel-flow')
    .applyDeckEquipment(deckId, preset.equips, { manual: Boolean(options.manual), ignoreEmptyWithoutRemove: false })
    .catch(err => ({ ok: false, reason: err.message }))
  if (res.home && !res.home.ok) return { ok: false, reason: '换装后未确认回港' }
  if (res.ok && res.changed > 0) log.info(`第 ${deckId} 舰队已按方案换装（${res.changed} 槽）`)
  return res
}

/**
 * Find a fleet that can sail, walking the rotation entries in order.
 *
 * Each entry is judged on its own: the fleet is rebuilt from *that* entry's preset before
 * the check, so listing 第 3 隊 twice with a heavy and then a light composition means the
 * heavy one is tried, refused if it cannot sail, and the light one is then composed and
 * tried.  A fleet is never re-judged without being recomposed first, because a fleet that
 * was just rebuilt is a different question from the one that failed.
 *
 * Timed (省桶) repairs no longer block a single entry: the ships are docked and the next entry is
 * tried immediately. Only when no entry can sail and the sole blocker was such a repair do we wait
 * for those ships once, then retry the whole rotation (`waitedForRepair` guards that retry).
 *
 * @param {object} sortieCfg the `sortie` settings block
 * @param {object} options passed through to the per-fleet checks
 * @param {boolean} [waitedForRepair] internal: true on the retry after waiting for repairs
 * @returns {Promise<{ok: boolean, deckId?: number, preset?: string, index?: number, reason?: string, tried: Array<{deckId: number, preset: string, reason: string, pending?: boolean}>}>}
 */
async function pickFleet(sortieCfg = {}, options = {}, waitedForRepair = false) {
  const entries = rotationEntries(sortieCfg)
  const walked = entries.length ? entries : [{ deckId: rotationOrder(sortieCfg)[0], preset: '' }]
  const tried = []
  // Ships put into the docks for a timed (省桶) repair while walking the entries.  They are NOT a
  // reason to stop walking: the next entry may use different ships that can sail right now.  Only
  // if *every* entry is refused solely because of such a repair do we wait for them once, then retry.
  const pendingIds = new Set()
  for (let index = 0; index < walked.length; index += 1) {
    const entry = walked[index]
    const deckId = entry.deckId

    // Compose from this entry's preset, never from a remembered one: the same fleet may
    // appear again with a different composition, and the previous attempt changed it.
    const preset = entry.preset && options.compose !== false && loadPreset(entry.preset)
    if (entry.preset && options.compose !== false) {
      if (preset) {
        const label = index ? `第 ${deckId} 舰队（第 ${index + 1} 条）` : `第 ${deckId} 舰队`
        log.info(`${label}按方案「${entry.preset}」编成`)
        // eslint-disable-next-line no-await-in-loop
        const composed = await require('./formation-flow')
          .applyDeck(deckId, preset.ships, { manual: Boolean(options.manual) })
          .catch(err => ({ ok: false, reason: err.message }))
        if (!composed.ok) {
          log.warn(label + '编成失败：' + composed.reason)
          tried.push({ deckId, preset: entry.preset, reason: composed.reason })
          continue
        }
      } else {
        const reason = `方案「${entry.preset}」不存在，跳过该编成`
        log.warn(reason)
        tried.push({ deckId, preset: entry.preset, reason })
        continue
      }
    }

    // eslint-disable-next-line no-await-in-loop
    const check = await checkFleet(deckId, {
      ...options,
      // rotation must not block on one entry's timed repair — try the rest first
      allowPending: true,
      // each rotation entry may carry its own per-ship repair thresholds
      repairPerShip: entry.repairPerShip,
    })
    if (check.ok) {
      if (preset) {
        const equipped = await applyPresetEquips(deckId, preset, options)
        if (!equipped.ok) {
          log.warn('换装失败，跳过该编成：' + equipped.reason)
          tried.push({ deckId, preset: entry.preset, reason: equipped.reason })
          continue
        }
      }
      if (tried.length) log.info(`改用第 ${deckId} 舰队出击（前 ${tried.length} 条不可用）`)
      return { ok: true, deckId, preset: entry.preset, index, tried }
    }
    const which = entry.preset ? `第 ${deckId} 舰队（方案「${entry.preset}」）` : `第 ${deckId} 舰队`
    if (check.action === 'repair-pending' && check.pendingIds && check.pendingIds.length) {
      // This entry's ships went into the docks for a timed repair. Keep walking; another entry
      // may sail now. Remember the ids so that, if nobody can sail, we wait for all of them once.
      check.pendingIds.forEach(id => pendingIds.add(Number(id)))
      tried.push({ deckId, preset: entry.preset, reason: check.reason, pending: true })
      log.info(`${which}修理中，先看其他编成`)
      continue
    }
    const reason = check.reason || check.action || '不可用'
    tried.push({ deckId, preset: entry.preset, reason })
    log.info(`${which}不能出击：${reason}`)
  }

  // No entry can sail right now.  If the only thing holding them back was a timed repair we put
  // the ships in the docks for, wait for those ships once and try the whole rotation again.  The
  // guard stops a second wait if the same thing repeats after the timer — that would be a stale
  // dock snapshot, not a repair still in progress, and waiting again would hang the run.
  if (pendingIds.size && !waitedForRepair) {
    const waited = await require('./preflight')
      .waitForShipsRepaired(Array.from(pendingIds), { onWait: options.onWait, readBucketPolicy: options.readBucketPolicy })
    if (!waited.ok) return { ok: false, reason: waited.reason, tried }
    log.info('轮换编成的修理完成，重新检查出击')
    return pickFleet(sortieCfg, options, true)
  }

  const why = tried
    .map(entry =>
      entry.preset
        ? `第${entry.deckId}队「${entry.preset}」：${entry.reason}`
        : `第${entry.deckId}队：${entry.reason}`,
    )
    .join('；')
  return { ok: false, reason: `没有可出击的舰队（${why}）`, tried }
}

module.exports = {
  MAX_DECKS,
  MAX_ENTRIES,
  validDeck,
  validPreset,
  rotationEntries,
  rotationOrder,
  presetFor,
  loadPreset,
  checkFleet,
  pickFleet,
}
